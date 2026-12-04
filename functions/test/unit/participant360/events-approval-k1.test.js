/* global describe, test, expect */
/**
 * events tool fix K1 (#12108, 2026-12-03): every pending request carries `approval` — mirrors the Angular Product
 * Funnel (product-funnel.component.ts): listed only with arenaeventid + status exactly "requested" (:527-528, :582);
 * approvable only when the bucket is eligible, not active in the event's queue (:639) and the participant holds the
 * part's product (:1004). Tier / mode are not criteria. Fake Firestore only. No real project is touched.
 */
const { makeFirestore, installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");
installFirebaseMocks();

const ref = (p) => ({ path: p, id: p.split("/").pop() });
const NOW = new Date("2026-12-04T06:00:00.000Z");
const EV = () => requireFresh("tools/events");
const part = (o = {}) => ({ id: "vp1", title: "Vantage Point January", eventref: ref("event collection/vp"), productref: ref("products/bigvp"),
  eligibility: { journeyid: ["bigc"], cohortid: [], customerstatus: ["active"], productconsumption: [] }, ...o });
const names = (p = part()) => new Map([
  ["event collection/vp", { id: "vp", name: "B!G Vantage Point", start_date: ts("2027-01-20T04:30:00Z"), end_date: ts("2027-01-22T12:00:00Z") }],
  ["arena events/vp1", p],
]);
const who = (o = {}) => ({ profileid: "P", pmd: { activejourney: "bigc", customerstatus: "active", consumedproducts: [] },
  ownedProductIds: new Set(["bigvp"]), cohortMembers: new Map(), activeEventIds: new Set(), ...o });
const req = (o = {}) => ({ id: "r1", profileid: "P", eventref: ref("event collection/vp"), arenaeventid: "vp1", status: "requested", doccreateddate: ts("2026-11-24T05:00:00Z"), ...o });
const run = (o = {}) => EV().project({ pmd: {}, requests: [req(o.req)], names: o.names ?? names(), participant: "who" in o ? o.who : who() }, { now: NOW }).data;

describe("approval of a pending request (K1)", () => {
  test("ticket scenario: eligible, holds the product, not in queue -> approvable; days pending; tier/mode note", () => {
    const d = run();
    const a = d.items[0].approval;
    expect(a).toMatchObject({ daysPending: 10, onApprovalScreen: true, approvable: true, blocker: null, inActiveQueue: false, ownsProduct: true, partTitle: "Vantage Point January" });
    expect(a.eligibility.verdict).toBe("eligible");
    expect(a.teamAction).toMatch(/^eligible and approvable — approve on the Product Funnel/);
    expect(a.criteriaNote).toMatch(/tier and mode are not eligibility criteria/);
    expect(d.summary.pendingRequests).toEqual([expect.objectContaining({ requestid: "r1", daysPending: 10, approvable: true, verdict: "eligible" })]);
    expect(d.counts).toMatchObject({ pendingRequests: 1, pendingApprovable: 1 });
    expect(d.summary.headline).toMatch(/PENDING: Vantage Point January 10d — eligible, approvable/);
  });

  test("journey not allowed -> upgrade, never approvable on the funnel", () => {
    const a = run({ who: who({ pmd: { activejourney: "lyl", customerstatus: "active" } }) }).items[0].approval;
    expect(a).toMatchObject({ approvable: false, blocker: "upgrade" });
    expect(a.teamAction).toMatch(/^upgrade — cannot be approved on the Product Funnel/);
  });

  test("eligible journey but product not held -> addon; already active in the queue -> in_active_queue", () => {
    expect(run({ who: who({ ownedProductIds: new Set() }) }).items[0].approval).toMatchObject({ approvable: false, blocker: "addon", ownsProduct: false });
    expect(run({ who: who({ activeEventIds: new Set(["vp"]) }) }).items[0].approval).toMatchObject({ approvable: false, blocker: "in_active_queue", inActiveQueue: true });
  });

  test("not on the funnel: no arenaeventid, missing part, or a different status spelling", () => {
    expect(run({ req: { arenaeventid: undefined } }).items[0].approval).toMatchObject({ onApprovalScreen: false, approvable: false, blocker: "no_arenaeventid" });
    expect(run({ names: new Map([...names()].filter(([k]) => !k.startsWith("arena"))) }).items[0].approval.blocker).toBe("part_missing");
    expect(run({ req: { status: "pending" } }).items[0].approval).toMatchObject({ onApprovalScreen: false, blocker: "status_spelling" });
  });

  test("approved / rejected requests carry no approval block; no participant context -> unknown", () => {
    expect(run({ req: { status: "approved" } }).items[0].approval).toBeNull();
    expect(run({ req: { status: "rejected" } }).summary.pendingRequests).toEqual([]);
    expect(run({ who: null }).items[0].approval).toMatchObject({ approvable: null, blocker: "unknown" });
  });
});

describe("load (fake Firestore)", () => {
  test("reads the part, metadata, products, queue tokens and computes approval", async () => {
    const seed = {
      "event participation request": { r1: req() },
      "event collection": { vp: { name: "B!G Vantage Point", start_date: ts("2027-01-20T04:30:00Z"), end_date: ts("2027-01-22T12:00:00Z") } },
      "arena events": { vp1: { ...part(), id: undefined } },
      "participant metadata": { P: { profileid: "P", activejourney: "bigc", customerstatus: "active" } },
      participantsproduct: { pp1: { profileid: "P", productref: ref("products/bigvp"), status: null } },
      queue_token: { t1: { profile_id: "P", queueref: ref("event collection/vp"), tokenstatus: "Active" } },
    };
    delete seed["arena events"].vp1.id;
    installFirebaseMocks({ dbs: { default: makeFirestore(seed) } });
    const d = (await EV().load("P", { now: NOW })).data;
    expect(d.items[0].approval).toMatchObject({ onApprovalScreen: true, inActiveQueue: true, approvable: false, blocker: "in_active_queue" });
  });
});
