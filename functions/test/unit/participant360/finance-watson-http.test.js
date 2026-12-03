/* global describe, test, expect, jest, beforeEach */
/**
 * finance — Watson over HTTP (operator decision 2026-11-23): call the Watson endpoint (WATSON_FINANCE_URL, contract in
 * components/participant360/watsonApi.js); if it is not configured or fails, the direct Watson read (only when the
 * secret is set), else participant metadata. summary.watson says which.
 */
const { makeFirestore, installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");

const NOW = new Date("2026-11-23T10:00:00.000Z");
const URL = "https://us-central1-watson-test-19.cloudfunctions.net/getParticipantFinance";
const SA = JSON.stringify({ project_id: "watson-test-19", client_email: "x@y", private_key: "k" });
const participant = { profileid: "P1", email: "asha@example.com" };
const PMD = { financialstatus: "regular", pp_totalpurchasevalue: "285000", pp_totalpaid: "207998", currentemi: "9650", lastpaymentdate: ts("2026-11-05T00:00:00Z"),
  financedata: { date: ts("2026-12-05T00:00:00Z"), status: "schedule", computedamount: 9650, paymentmap: { "2026-11-05": 9650 } } };
const BODY = {
  participant: { id: "WPT9", pp_totalpurchasevalue: 285000, pp_totalpaid: 207998, pp_installmentspaid: 16, pp_installmentsdue: 8, pp_installmentamount: 9650, pp_status: "ongoing",
    pp_lastpayment: { _seconds: Date.parse("2026-11-05T00:00:00Z") / 1000, _nanoseconds: 0 } },
  purchases: [{ id: "WP1", product: "LYL 2026", fee: 241525, gst: 43475, gross: 285000, purchasestatus: "active", purchasedate: "2025-07-10" }],
  payments: [{ id: "PAY1", receipt: 9650, date: { _seconds: Date.parse("2026-11-05T00:00:00Z") / 1000, _nanoseconds: 0 }, status: "success" }],
  schedule: [{ date: "2026-12-05T00:00:00.000Z", amount: 9650, status: "pending" }],
};

let post, mocks;
const KEY = "test-key-123";
function boot({ secrets = { WATSON_FINANCE_URL: URL, WATSON_FINANCE_KEY: KEY }, watson = {}, reply } = {}) {
  mocks = installFirebaseMocks({ secrets, dbs: { default: makeFirestore({ "participant metadata": { P1: PMD } }), watson: makeFirestore(watson) } });
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
  post = jest.fn(reply || (async () => ({ status: 200, data: BODY })));
  requireFresh("watsonApi").setPost(post);
}
const load = async () => (await requireFresh("tools/finance").load("P1", { now: NOW }, { participant })).data;

describe("endpoint answers", () => {
  beforeEach(() => boot());
  test("POSTs {email, profileid} to WATSON_FINANCE_URL with the x-api-key header and an 8 s timeout", async () => {
    await load();
    expect(post).toHaveBeenCalledWith(URL, { email: "asha@example.com", profileid: "P1" }, { timeout: 8000, headers: { "x-api-key": KEY } });
  });
  test("Watson figures win; serialised Firestore timestamps are read; summary.watson via http", async () => {
    const d = await load();
    expect(d.summary).toMatchObject({ watsonparticipantid: "WPT9", totalsSource: "watson", totalPaid: 207998, balance: 77002,
      installmentsPaid: 16, installmentsDue: 8, installmentsRemaining: { value: 8, source: "watson" },
      lastPaymentDate: "2026-11-05T00:00:00.000Z", lastPayment: { amount: 9650, source: "watson payments" },
      nextDueDate: "2026-12-05T00:00:00.000Z", totalFee: 241525, totalGst: 43475,
      watson: { via: "http", status: "ok", error: null } });
    expect(d.items[0]).toMatchObject({ id: "WP1", counts: { payments: 1, scheduleUpcoming: 1 } });
  });
});

describe("no Watson record", () => {
  test("404 -> not_found, metadata answers, and the direct read is NOT tried even with the secret set", async () => {
    boot({ secrets: { WATSON_FINANCE_URL: URL, WATSON_FINANCE_KEY: KEY, WATSON_SERVICE_ACCOUNT: SA }, watson: { Participants: { W1: { email: "asha@example.com", pp_totalpaid: 1 } } }, reply: async () => ({ status: 404, data: "" }) });
    const d = await load();
    expect(d.summary).toMatchObject({ watsonparticipantid: null, totalsSource: "participant metadata", watson: { via: "http", status: "not_found" } });
    expect(d.summary.headline).toMatch(/^No Watson finance record for this participant\./);
  });
  test("200 with participant null -> not_found", async () => {
    boot({ reply: async () => ({ status: 200, data: { participant: null } }) });
    expect((await load()).summary.watson.status).toBe("not_found");
  });
});

describe("endpoint fails -> fallback", () => {
  test("HTTP 500, no secret -> participant metadata, error named in the headline", async () => {
    boot({ reply: async () => ({ status: 500, data: "boom" }) });
    const d = await load();
    expect(d.summary).toMatchObject({ totalsSource: "participant metadata", balance: 77002, installmentsRemaining: { value: 10, /* T9: balance × 1.18 / EMI */ source: "estimate" },
      watson: { via: "http", status: "error", error: "HTTP 500" } });
    expect(d.summary.headline).toMatch(/^Watson endpoint failed \(HTTP 500\)\. · /);
  });
  test("timeout -> 'timeout after 8 s'", async () => {
    boot({ reply: async () => { const e = new Error("timeout of 8000ms exceeded"); e.code = "ECONNABORTED"; throw e; } });
    expect((await load()).summary.watson).toMatchObject({ status: "error", error: "timeout after 8 s" });
  });
  test("bad body -> error, never a crash", async () => {
    boot({ reply: async () => ({ status: 200, data: ["x"] }) });
    expect((await load()).summary.watson).toMatchObject({ status: "error", error: "response is not a JSON object" });
  });
  test("endpoint fails -> participant metadata, never a direct Watson Firestore read (even with the old secret set)", async () => {
    boot({ secrets: { WATSON_FINANCE_URL: URL, WATSON_FINANCE_KEY: KEY, WATSON_SERVICE_ACCOUNT: SA }, reply: async () => ({ status: 503, data: "" }),
      watson: { Participants: { W1: { email: "asha@example.com", pp_totalpurchasevalue: 1, pp_totalpaid: 1 } } } });
    const d = await load();
    expect(d.summary).toMatchObject({ watsonparticipantid: null, totalsSource: "participant metadata", balance: 77002, watson: { via: "http", status: "error", error: "HTTP 503" } });
  });
  test("401 / 403 -> 'unauthorized' (wrong key), metadata answers", async () => {
    boot({ reply: async () => ({ status: 401, data: "unauthorized" }) });
    const d = await load();
    expect(d.summary.watson).toMatchObject({ status: "error", error: "unauthorized (HTTP 401) — check WATSON_FINANCE_KEY matches the Watson key" });
    expect(d.summary.totalsSource).toBe("participant metadata");
  });
});

describe("not configured", () => {
  test("no URL -> not_configured, no call, metadata answers", async () => {
    boot({ secrets: {} });
    const d = await load();
    expect(post).not.toHaveBeenCalled();
    expect(d.summary).toMatchObject({ totalsSource: "participant metadata", watson: { status: "not_configured", error: "WATSON_FINANCE_URL not set" } });
    expect(d.summary.headline).toMatch(/^Finance unavailable: Watson endpoint not configured\./);
  });
  test("URL set but no WATSON_FINANCE_KEY -> not_configured, never called (no unauthenticated call)", async () => {
    boot({ secrets: { WATSON_FINANCE_URL: URL } });
    expect((await load()).summary.watson).toMatchObject({ via: null, status: "not_configured", error: "WATSON_FINANCE_KEY not set" });
    expect(post).not.toHaveBeenCalled();
  });
  test("a non-https URL is refused (never called)", async () => {
    boot({ secrets: { WATSON_FINANCE_URL: "http://evil.example/x", WATSON_FINANCE_KEY: KEY } });
    expect((await load()).summary.watson).toMatchObject({ status: "not_configured", error: "WATSON_FINANCE_URL is not a valid https URL" });
    expect(post).not.toHaveBeenCalled();
  });
  test("no URL and no participant metadata -> empty envelope still carries summary.watson", async () => {
    mocks = installFirebaseMocks({ secrets: {} });
    jest.spyOn(console, "warn").mockImplementation(() => {});
    const d = (await requireFresh("tools/finance").load("NOBODY", { now: NOW }, { participant: { profileid: "NOBODY", email: null } })).data;
    expect(d.summary).toMatchObject({ headline: "Finance unavailable: Watson endpoint not configured.", watson: { status: "not_configured" } });
  });
});

test("revive: serialised Timestamps deep in arrays / objects", () => {
  const { revive } = requireFresh("watsonApi");
  expect(revive({ a: [{ t: { _seconds: 5, _nanoseconds: 1 } }], b: "x" })).toEqual({ a: [{ t: { seconds: 5, nanoseconds: 1 } }], b: "x" });
});

describe("systemBilling uses the same Watson endpoint", () => {
  const bill = async () => (await requireFresh("tools/systemBilling").load("P1", { now: NOW }, { participant })).data;
  test("endpoint answers -> ledger, summary.watson via http", async () => {
    boot();
    const d = await bill();
    expect(d.summary).toMatchObject({ totalPaid: 207998, balance: 77002, nextDueAmount: 9650, variant: "a:participant-ledger", watson: { via: "http", status: "ok" } });
    expect(d.items.map((i) => i.status)).toEqual(["upcoming", "paid"]);
  });
  test("failed / not found / not configured -> empty envelope that says why", async () => {
    boot({ reply: async () => ({ status: 500, data: "" }) });
    expect((await bill()).summary).toMatchObject({ headline: "Billing unavailable: Watson endpoint failed (HTTP 500).", watson: { status: "error" } });
    boot({ reply: async () => ({ status: 404, data: "" }) });
    expect((await bill()).summary.headline).toBe("No billing ledger on record for this participant.");
    boot({ secrets: {} });
    expect((await bill()).summary).toMatchObject({ headline: "Billing unavailable: Watson endpoint not configured.", watson: { status: "not_configured" } });
  });
});

describe("contract with watson-cloud-functions getParticipantFinance (real Watson field shapes)", () => {
  // exactly what participant-finance.js returns: ISO dates, schedule status / installmentno computed by Watson,
  // a cancelled (reversed) payment, a cancelled schedule row, an emi pause
  const WATSON_REPLY = {
    participant: { id: "W1", email: "asha@example.com", pp_totalpurchasevalue: 285000, pp_totalpaid: 207998, pp_balance: 77002,
      pp_installmentamount: 9650, pp_installmentspaid: 16, pp_installmentsdue: 8, pp_paymentday: 5, pp_lastpayment: "2026-11-05T00:00:00.000Z" },
    purchases: [{ id: "PU1", participantid: "W1", product: "LYL 2026", fee: 241525, gst: 43475, gross: 285000, purchasestatus: "active", purchasedate: "2025-07-10" }],
    payments: [
      { id: "PAY2", participantid: "W1", receipt: 9650, date: "2026-10-05" },
      { id: "PAY3", participantid: "W1", receipt: 5000, date: "2026-11-05" },
      { id: "PAYC", participantid: "W1", receipt: 50000, date: "2026-11-06", cancelled: true },
    ],
    schedule: [
      { id: "SC", date: "2026-08-04T18:30:00.000Z", amount: 9650, cancelled: true, status: "cancelled", installmentno: null },
      { id: "S2", date: "2026-10-04T18:30:00.000Z", amount: 9650, status: "paid", installmentno: 1 },
      { id: "S3", date: "2026-11-04T18:30:00.000Z", amount: 9650, status: "overdue", installmentno: 2 },
      { id: "S4", date: "2026-12-04T18:30:00.000Z", amount: 9650, status: "upcoming", installmentno: 3 },
    ],
    emipause: [{ id: "EP1", participantid: "W1", date: "2026-11-30T18:30:00.000Z", reason: "financial crunch" }],
  };
  test("finance: cancelled payment not counted; Watson statuses + instalment numbers used; emi pauses listed", async () => {
    boot({ reply: async () => ({ status: 200, data: WATSON_REPLY }) });
    const d = await load();
    expect(d.counts).toMatchObject({ payments: 3, paymentsSuccess: 2, schedulePaid: 1, scheduleOverdue: 1, scheduleUpcoming: 1 });
    expect(d.summary).toMatchObject({ installmentsPaid: 16, installmentsDue: 8, nextDueDate: "2026-12-04T18:30:00.000Z", nextDueAmount: 9650,
      lastPayment: { amount: 5000, source: "watson payments" },
      emiPauses: [{ id: "EP1", date: "2026-11-30T18:30:00.000Z", reason: "financial crunch" }] });
    expect(d.items[0].schedule.map((s) => s.installmentNo)).toEqual([null, 1, 2, 3]);
  });
  test("systemBilling: no cancelled rows in the ledger", async () => {
    boot({ reply: async () => ({ status: 200, data: WATSON_REPLY }) });
    const d = (await requireFresh("tools/systemBilling").load("P1", { now: NOW }, { participant })).data;
    expect(d.items.map((i) => `${i.id}:${i.status}`).sort()).toEqual(["PAY2:paid", "PAY3:paid", "sch_PU1_2:overdue", "sch_PU1_3:upcoming"]);
    expect(d.summary.overdueAmount).toBe(9650);
  });
});
