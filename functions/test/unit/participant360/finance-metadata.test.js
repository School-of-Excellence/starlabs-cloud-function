/* global describe, test, expect, jest, beforeEach */
/**
 * finance — participant metadata (#11942): totals without Watson, the app's fully-paid rule, the full financedata,
 * financialstatus -> process branch, products + subscription, EMI pause team action.
 */
const { makeFirestore, installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");

installFirebaseMocks();
const NOW = new Date("2026-11-23T10:00:00.000Z");
const PMD = (o = {}) => ({
  financialstatus: "regular", paymentplan: "EMI", lastpaymentdate: ts("2026-11-05T00:00:00Z"),
  pp_totalpurchasevalue: "285000", pp_totalpaid: "207998", currentemi: "9650",
  financedata: { date: ts("2026-12-05T00:00:00Z"), status: "schedule", paymentstatus: "missed", computedamount: 9650, scheduleamount: 9650,
    receipt: 0, lockedemi: 0, revivedreceipts: 0, paymentday: 5, customerstatus: "active", paymentmap: { "2026-11-05": 9650 } },
  consumedproducts: ["diag"], activeproduct: ["live"], unconsumedproducts: ["bacc"], addons: [], gifts: ["gift1"], bonus: [],
  subscriptionstart: ts("2025-07-10T00:00:00Z"), subscriptionend: ts("2027-07-09T00:00:00Z"),
  ...o,
});
const names = new Map([["products/diag", { product: "uP! Diagnostics & Implementation" }], ["products/live", { product: "uP! Live Event" }], ["products/bacc", { product: "Business Accelerator" }]]);
const noWatson = (pmd, opts = {}) => requireFresh("tools/finance").project({ participant: null, purchases: [], payments: [], schedule: [], pmd, names, watsonNote: "Finance unavailable: Watson service account not configured." }, { now: NOW, ...opts }).data;

describe("1. totals from participant metadata when Watson has no record", () => {
  test("value / paid / balance from pp_* (not 0); balance = value - paid; totalsSource", () => {
    const d = noWatson(PMD());
    expect(d.summary).toMatchObject({ totalPurchaseValue: 285000, totalPaid: 207998, balance: 77002, fullyPaid: false, totalsSource: "participant metadata" });
    expect(d.summary.headline).toMatch(/from participant metadata: value ₹2,85,000, paid ₹2,07,998, balance ₹77,002/);
  });
  test("fully paid = balance under 100 (the app's rule) -> payment_completed even if the status lags", () => {
    const d = noWatson(PMD({ pp_totalpaid: "284950" }));
    expect(d.summary).toMatchObject({ balance: 50, fullyPaid: true, financialBranch: "payment_completed" });
  });
});

describe("2. the full next-EMI map (financedata)", () => {
  test("every key the app reads, plus summary.nextEmi from it when there is no Watson schedule", () => {
    const d = noWatson(PMD());
    expect(d.summary.starlabs.nextEmi).toEqual({ date: "2026-12-05T00:00:00.000Z", status: "schedule", paymentstatus: "missed", computedamount: 9650, scheduleamount: 9650,
      receipt: 0, newpaymentamount: null, additionalamount: null, revivedreceipts: 0, lockedemi: 0, paymentday: 5, customerstatus: "active", paymentmap: { "2026-11-05": 9650 } });
    expect(d.summary.nextEmi).toEqual({ date: "2026-12-05T00:00:00.000Z", amount: 9650, paymentstatus: "missed", source: "participant metadata" });
  });
});

describe("3. financialstatus -> process branch", () => {
  test("regular / locked / fully paid / not covered", () => {
    const F = requireFresh("tools/finance");
    expect(["regular", "Locked", "fully paid", "defaulted", "late", "discontinued", "banned", null].map((s) => F.financialBranchOf(s, false)))
      .toEqual(["regular", "locked", "payment_completed", "not_covered", "not_covered", "not_covered", "not_covered", null]);
    expect(noWatson(PMD({ financialstatus: "locked" })).summary.financialBranch).toBe("locked");
  });
});

describe("4. products and subscription from participant metadata", () => {
  test("consumed / active / available with names, gifts / addons / bonus, subscription window", () => {
    const d = noWatson(PMD());
    expect(d.summary.products).toEqual({
      consumed: [{ productid: "diag", productname: "uP! Diagnostics & Implementation" }], active: [{ productid: "live", productname: "uP! Live Event" }],
      available: [{ productid: "bacc", productname: "Business Accelerator" }], gifts: ["gift1"], addons: [], bonus: [] });
    expect(d.summary).toMatchObject({ subscriptionstart: "2025-07-10T00:00:00.000Z", subscriptionend: "2027-07-09T00:00:00.000Z" });
    expect(d.summary.headline).toMatch(/subscription until 2027-07-09 · consumed: uP! Diagnostics & Implementation; available: Business Accelerator/);
  });
});

describe("5. team actions (reported only)", () => {
  test("EMI pause request in the participant's words -> review_emi_pause, subject to approval", () => {
    const d = noWatson(PMD({ financedata: { date: ts("2026-12-05T00:00:00Z"), status: "schedule", computedamount: 9650 } }),
      { issueText: "Also I want to stop the EMI due to my financial crunch situation till further notice" });
    expect(d.summary.teamActions).toEqual([expect.objectContaining({ action: "review_emi_pause", who: "finance team", subjectToApproval: true })]);
    expect(d.summary.teamActions[0].detail).toMatch(/Balance ₹77,002\. Next EMI 2026-12-05\./);
  });
  test("no pause wording -> none; 'not covered' status and a missed EMI are flagged", () => {
    expect(noWatson(PMD({ financedata: null }), { issueText: "Please share my account statement" }).summary.teamActions).toEqual([]);
    const acts = noWatson(PMD({ financialstatus: "defaulted" })).summary.teamActions.map((a) => a.action);
    expect(acts).toEqual(["finance_review_status", "follow_up_missed_emi"]);
    expect(requireFresh("tools/finance").input_schema.properties.issueText.type).toBe("string");
  });
});

describe("Watson present: Watson totals still win; metadata adds branch / products / subscription", () => {
  test("totalsSource watson", () => {
    const d = requireFresh("tools/finance").project({ participant: { id: "W", pp_totalpurchasevalue: 300000, pp_totalpaid: 210000 }, purchases: [], payments: [], schedule: [], pmd: PMD(), names }, { now: NOW }).data;
    expect(d.summary).toMatchObject({ totalPurchaseValue: 300000, totalPaid: 210000, balance: 90000, totalsSource: "watson", financialBranch: "regular", subscriptionend: "2027-07-09T00:00:00.000Z" });
    expect(d.summary.products.available[0].productname).toBe("Business Accelerator");
  });
});

describe("load reads product names for the metadata lists", () => {
  let dbs;
  beforeEach(() => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    dbs = { default: makeFirestore({ "participant metadata": { P1: PMD() }, products: { diag: { product: "uP! Diagnostics & Implementation" }, bacc: { product: "Business Accelerator" } } }) };
    installFirebaseMocks({ dbs });
  });
  test("no Watson configured -> metadata answers with names", async () => {
    const d = (await requireFresh("tools/finance").load("P1", { now: NOW, issueText: "pause my EMI" })).data;
    expect(d.summary).toMatchObject({ totalsSource: "participant metadata", balance: 77002, financialBranch: "regular" });
    expect(d.summary.products.consumed[0].productname).toBe("uP! Diagnostics & Implementation");
    expect(d.summary.teamActions.map((a) => a.action)).toContain("review_emi_pause");
  });
});

describe("re-check #11942: no Watson -> nothing reported as 0 that is really unknown", () => {
  test("last payment date + next due from metadata; instalment counts null (Watson-only), not 0", () => {
    const s = noWatson(PMD()).summary;
    expect(s).toMatchObject({ lastPaymentDate: "2026-11-05T00:00:00.000Z", nextDueDate: "2026-12-05T00:00:00.000Z", nextDueAmount: 9650, daysUntilNextDue: 12,
      currentEmi: 9650, paymentDay: 5, installmentAmount: null, installmentsPaid: null, installmentsDue: null });
  });
});

describe("reply line 'N EMIs remaining' + locked 'last payment amount' (#11942)", () => {
  test("no Watson: remaining = ceil(balance × 1.18 / currentemi) (T9: balance excl. GST, EMI incl. GST) as an estimate; last payment amount from paymentmap", () => {
    const s = noWatson(PMD()).summary;
    expect(s).toMatchObject({ installmentsDue: null, installmentsRemainingEstimate: 10, installmentsRemaining: { value: 10, source: "estimate" },
      lastPaymentAmount: 9650, lastPayment: { amount: 9650, date: "2026-11-05", source: "participant metadata paymentmap" } });
    expect(s.headline).toMatch(/about 10 EMIs left \(estimate\) · last payment 2026-11-05 ₹9,650/);
  });
  test("paymentmap key is the IST day (IST midnight stored as 18:30 UTC the day before)", () => {
    const s = noWatson(PMD({ lastpaymentdate: ts("2026-11-04T18:30:00Z") })).summary;
    expect(s.lastPayment).toMatchObject({ amount: 9650, date: "2026-11-05" });
  });
  test("last payment outside this period's map -> amount null (Watson-only); fully paid -> 0 left; no EMI -> null", () => {
    const s = noWatson(PMD({ lastpaymentdate: ts("2026-10-05T00:00:00Z") })).summary;
    expect(s).toMatchObject({ lastPayment: null, lastPaymentAmount: null });
    expect(noWatson(PMD({ pp_totalpaid: "284950" })).summary.installmentsRemainingEstimate).toBe(0);
    expect(noWatson(PMD({ currentemi: null })).summary).toMatchObject({ installmentsRemainingEstimate: null, installmentsRemaining: null });
  });
  test("Watson present: its count and newest paid payment win", () => {
    const d = requireFresh("tools/finance").project({ participant: { id: "W", pp_totalpurchasevalue: 285000, pp_totalpaid: 207998, pp_installmentspaid: 16, pp_installmentsdue: 8, pp_installmentamount: 9650 },
      purchases: [], schedule: [], pmd: PMD(), names,
      payments: [{ id: "p1", receipt: 9650, date: "2026-10-05" }, { id: "p2", receipt: 12000, date: "2026-11-05" }] }, { now: NOW }).data;
    expect(d.summary).toMatchObject({ installmentsPaid: 16, installmentsDue: 8, installmentsRemaining: { value: 8, source: "watson" },
      lastPayment: { amount: 12000, source: "watson payments" }, lastPaymentAmount: 12000 });
  });
});

test("no totals anywhere -> no estimate (an unknown balance is not 'nothing left')", () => {
  const s = noWatson(PMD({ pp_totalpaid: null, pp_totalpurchasevalue: null })).summary;
  expect(s).toMatchObject({ totalsSource: null, installmentsRemainingEstimate: null, installmentsRemaining: null });
  expect(s.headline).not.toMatch(/EMIs left/);
});
