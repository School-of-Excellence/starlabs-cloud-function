/* global describe, test, expect */
/**
 * finance tool fix T9 (2026-12-02):
 *   - value / balance are EXCL. GST (pp_balance = value - ceil(initialpayment / 1.18), create-watson-profile:1452),
 *     EMI amounts INCL. GST -> EMIs left = ceil(balance × 1.18 / EMI); headline says "excl. GST"; amountsBasis
 *   - review_emi_reschedule when the participant asks to reschedule / restructure the EMI
 *   - emiPauses carry pausestatus + kind (Watson service.js:624: null / "" / "emipause" = pause, else skip)
 *   - statementAvailable: false
 * Pure projection only. No real project is touched.
 */
const { installFirebaseMocks, requireFresh } = require("./helpers/fake-firestore");
installFirebaseMocks();

const NOW = new Date("2026-11-23T06:00:00.000Z");
const F = () => requireFresh("tools/finance");
const W = (o = {}) => ({ id: "W1", pp_totalpurchasevalue: 100000, pp_totalpaid: 41000, pp_balance: 59000, pp_installmentamount: 13924, pp_status: "ongoing", ...o });
const run = (raw = {}, opts = {}) => F().project({ participant: W(), purchases: [], payments: [], schedule: [], emipause: [], ...raw }, { now: NOW, ...opts }).data;

describe("remainingEstimateOf (balance excl. GST, EMI incl. GST)", () => {
  test("ticket scenario: ₹59,000 excl. GST at ₹13,924 EMI (₹11,800 + GST) = exactly 5 EMIs", () => {
    expect(F().remainingEstimateOf(59000, 13924)).toBe(5);
    expect(F().remainingEstimateOf(59001, 13924)).toBe(6);
    expect(F().remainingEstimateOf(59000, 11800)).toBe(6); // 5.9 -> 6 (before: 5);
  });
  test("fully paid (< ₹100) -> 0; no balance / zero / negative / missing EMI -> null", () => {
    expect(F().remainingEstimateOf(50, 11800)).toBe(0);
    expect(F().remainingEstimateOf(null, 11800)).toBeNull();
    expect(F().remainingEstimateOf(59000, 0)).toBeNull();
    expect(F().remainingEstimateOf(59000, -5)).toBeNull();
    expect(F().remainingEstimateOf(59000, undefined)).toBeNull();
  });
  test("float noise does not add an EMI (100 × 1.18 / 118 = 1)", () => {
    expect(F().remainingEstimateOf(100, 118)).toBe(1);
  });
});

describe("summary", () => {
  test("headline labels the balance excl. GST; amountsBasis; statementAvailable false", () => {
    const s = run().summary;
    expect(s.headline).toContain("balance ₹59,000 excl. GST");
    expect(s.amountsBasis).toMatchObject({ totalPurchaseValue: "excl. GST", balance: "excl. GST", installmentAmount: "incl. GST" });
    expect(s.statementAvailable).toBe(false);
    expect(s.installmentsRemainingEstimate).toBe(5);
  });
  test("emiPauses: pausestatus as stored + kind by the Watson rule", () => {
    const s = run({ emipause: [
      { id: "E1", date: "2026-10-01", pausestatus: "emipause" }, { id: "E2", date: "2026-09-01", pausestatus: "emiskip" },
      { id: "E3", date: "2026-08-01" }, { id: "E4", date: "2026-07-01", pausestatus: "" }] }).summary;
    expect(s.emiPauses.map((e) => [e.id, e.pausestatus, e.kind])).toEqual([
      ["E1", "emipause", "emipause"], ["E2", "emiskip", "emiskip"], ["E3", null, "emipause"], ["E4", "", "emipause"]]);
  });
  test("no emipause rows / missing key -> empty list", () => {
    expect(F().project({ participant: W(), purchases: [], payments: [], schedule: [] }, { now: NOW }).data.summary.emiPauses).toEqual([]);
  });
});

describe("review_emi_reschedule", () => {
  const acts = (issueText) => run({}, { issueText }).summary.teamActions.map((a) => a.action);
  test.each([
    "Please reschedule my EMI to the 15th",
    "can you restructure the installment plan",
    "I want my payments rescheduled",
    "EMI re-schedule please",
  ])("'%s' -> review_emi_reschedule", (t) => expect(acts(t)).toContain("review_emi_reschedule"));
  test("event reschedule, empty text and no text -> none; pause request still review_emi_pause only", () => {
    expect(acts("please reschedule my event session")).not.toContain("review_emi_reschedule");
    expect(acts("")).toEqual([]);
    expect(acts(undefined)).toEqual([]);
    expect(acts("please pause my EMI for 2 months")).toEqual(["review_emi_pause"]);
  });
});
