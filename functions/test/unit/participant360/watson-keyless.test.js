/* global describe, test, expect, jest, beforeEach */
/**
 * Watson without a key (operator, 2026-11-23): WATSON_PROJECT_ID opens the Watson Firestore with the function's own
 * identity (Application Default Credentials; needs roles/datastore.viewer on the Watson project). The secret still wins.
 */
const { makeFirestore, installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");

const NOW = new Date("2026-11-23T10:00:00.000Z");
const WATSON = {
  Participants: { W1: { email: "asha@example.com", profileid: "P1", pp_totalpurchasevalue: 285000, pp_totalpaid: 207998, pp_installmentspaid: 16, pp_installmentsdue: 8 } },
  ParticipantPayments: { PAY1: { participantid: "W1", receipt: 9650, date: ts("2026-11-05T00:00:00Z"), status: "success" } },
};
const participant = { profileid: "P1", email: "asha@example.com" };
let error;
beforeEach(() => { jest.spyOn(console, "warn").mockImplementation(() => {}); error = jest.spyOn(console, "error").mockImplementation(() => {}); });

describe("collection.watsonDb", () => {
  test("WATSON_PROJECT_ID only -> secondary app with projectId and NO credential (function identity)", () => {
    const m = installFirebaseMocks({ secrets: { WATSON_PROJECT_ID: "watson-test-19" }, dbs: { watson: makeFirestore(WATSON) } });
    const { C, dbFor, watsonConnection } = requireFresh("collection");
    expect(dbFor(C.W_PARTICIPANTS)).toBe(m.dbs.watson);
    expect(m.admin.initializeApp).toHaveBeenLastCalledWith({ projectId: "watson-test-19" }, "watson");
    expect(m.admin.credential.cert).not.toHaveBeenCalled();
    expect(watsonConnection()).toEqual({ auth: "function identity", unavailable: null });
  });
  test("the secret wins over WATSON_PROJECT_ID", () => {
    const m = installFirebaseMocks({ secrets: { WATSON_PROJECT_ID: "watson-test-19", WATSON_SERVICE_ACCOUNT: JSON.stringify({ project_id: "watson-test-19" }) } });
    const { C, dbFor, watsonConnection } = requireFresh("collection");
    dbFor(C.W_PARTICIPANTS);
    expect(m.admin.initializeApp).toHaveBeenLastCalledWith({ credential: { __cert: { project_id: "watson-test-19" } } }, "watson");
    expect(watsonConnection().auth).toBe("service account key");
  });
  test("an invalid project id is refused (no app, error logged)", () => {
    const m = installFirebaseMocks({ secrets: { WATSON_PROJECT_ID: "Watson Test!" } });
    const { C, dbFor, watsonConnection } = requireFresh("collection");
    expect(dbFor(C.W_PARTICIPANTS)).toBeNull();
    expect(m.admin.initializeApp).not.toHaveBeenCalledWith(expect.anything(), "watson");
    expect(watsonConnection()).toEqual({ auth: null, unavailable: "WATSON_PROJECT_ID is not a valid project id" });
    expect(error).toHaveBeenCalled();
  });
});

describe("finance with the keyless connection", () => {
  test("no endpoint URL -> reads Watson Firestore via the function identity", async () => {
    installFirebaseMocks({ secrets: { WATSON_PROJECT_ID: "watson-test-19" }, dbs: { default: makeFirestore({ "participant metadata": { P1: { financialstatus: "regular" } } }), watson: makeFirestore(WATSON) } });
    const d = (await requireFresh("tools/finance").load("P1", { now: NOW }, { participant })).data;
    expect(d.summary).toMatchObject({ watsonparticipantid: "W1", totalsSource: "watson", installmentsPaid: 16, installmentsDue: 8, balance: 77002,
      lastPayment: { amount: 9650, source: "watson payments" },
      watson: { via: "firestore", auth: "function identity", status: "ok", endpoint: { status: "not_configured" } } });
  });
  test("permission missing (PERMISSION_DENIED on read) -> error reported, participant metadata answers", async () => {
    const watson = makeFirestore(WATSON);
    installFirebaseMocks({ secrets: { WATSON_PROJECT_ID: "watson-test-19" }, dbs: { default: makeFirestore({ "participant metadata": { P1: { financialstatus: "regular", pp_totalpurchasevalue: "285000", pp_totalpaid: "207998" } } }), watson } });
    const fin = requireFresh("tools/finance");
    jest.spyOn(watson, "collection").mockImplementation(() => { throw new Error("7 PERMISSION_DENIED: Missing or insufficient permissions."); });
    const d = (await fin.load("P1", { now: NOW }, { participant })).data;
    expect(d.summary).toMatchObject({ totalsSource: "participant metadata", balance: 77002, watson: { via: "firestore", auth: "function identity", status: "error" } });
    expect(d.summary.watson.error).toMatch(/PERMISSION_DENIED/);
    expect(d.summary.headline).toMatch(/^Watson read failed \(7 PERMISSION_DENIED/);
  });
});
