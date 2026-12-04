/* global describe, test, expect */
/**
 * events tool fix K2 (2026-12-04): requestOrigin — what the participant asked for (ctatype from the Flutter Master
 * Calendar: confirmparticipation | addon | upgrade | continuity), initiatedfrom, the likely screen and missing fields;
 * pending requests carry requestedAs and whether it matches the eligibility verdict. Pure projection only.
 */
const { installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");
installFirebaseMocks();

const ref = (p) => ({ path: p, id: p.split("/").pop() });
const NOW = new Date("2026-12-04T06:00:00.000Z");
const EV = () => requireFresh("tools/events");
const part = { id: "vp1", title: "Vantage Point January", eventref: ref("event collection/vp"), productref: ref("products/bigvp"),
  eligibility: { journeyid: ["bigc"], cohortid: [], customerstatus: ["active"], productconsumption: [] } };
const names = new Map([
  ["event collection/vp", { id: "vp", name: "B!G Vantage Point", start_date: ts("2027-01-20T04:30:00Z"), end_date: ts("2027-01-22T12:00:00Z") }],
  ["arena events/vp1", part],
]);
const who = { profileid: "P", pmd: { activejourney: "lyl", customerstatus: "active", consumedproducts: [] }, ownedProductIds: new Set(), cohortMembers: new Map(), activeEventIds: new Set() };
const req = (o = {}) => ({ id: "r1", profileid: "P", eventref: ref("event collection/vp"), arenaeventid: "vp1", status: "requested", doccreateddate: ts("2026-11-24T05:00:00Z"), ...o });
const run = (o) => EV().project({ pmd: {}, requests: [req(o)], names, participant: who }, { now: NOW }).data;

describe("requestOrigin (K2)", () => {
  test("Master Calendar locked sheet: asked as upgrade, verdict upgrade -> matches; shown in headline", () => {
    const d = run({ ctatype: "upgrade", initiatedfrom: "app", participantproductid: "pp1" });
    expect(d.items[0].requestOrigin).toMatchObject({ ctatype: "upgrade", requestedAs: "upgrade", initiatedfrom: "app", screen: "Master Calendar (locked event: upgrade)", missingFields: [] });
    expect(d.items[0].requestOrigin.note).toMatch(/not read by the Product Funnel/);
    expect(d.items[0].approval).toMatchObject({ requestedAs: "upgrade", askedMatchesVerdict: true, blocker: "upgrade" });
    expect(d.summary.pendingRequests[0]).toMatchObject({ requestedAs: "upgrade", askedMatchesVerdict: true, screen: "Master Calendar (locked event: upgrade)" });
    expect(d.summary.headline).toMatch(/10d \(asked as upgrade\) — NOT approvable \(upgrade\)/);
  });

  test("asked as addon but the verdict is upgrade -> mismatch", () => {
    expect(run({ ctatype: "addon", initiatedfrom: "app" }).items[0].approval.askedMatchesVerdict).toBe(false);
  });

  test("plain participation request: requestedAs participation, no mismatch flag, headline unchanged", () => {
    const d = run({ ctatype: "confirmparticipation", initiatedfrom: "app" });
    expect(d.items[0].requestOrigin).toMatchObject({ requestedAs: "participation", screen: "Master Calendar", missingFields: ["participantproductid"] });
    expect(d.items[0].approval.askedMatchesVerdict).toBeNull();
    expect(d.summary.headline).not.toMatch(/asked as/);
  });

  test("EventPlanning-style request: no ctatype / initiatedfrom / participantproductid", () => {
    expect(run({}).items[0].requestOrigin).toMatchObject({ ctatype: null, requestedAs: null, screen: "probably EventPlanning (no ctatype / initiatedfrom)", missingFields: ["ctatype", "initiatedfrom", "participantproductid"] });
  });
});
