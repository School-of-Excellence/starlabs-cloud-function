/* global describe, test, expect, jest, beforeEach */
/**
 * purchase aligned with the shared rules: per-product dates (delivery.js — plan month / eventref dates /
 * effectiveDelivery / planMatchesEvent) and the participant active / EiFlix-restricted flag (eiflixAccess.statusOf).
 */
const { makeFirestore, installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");

installFirebaseMocks();
const ref = (p) => ({ path: p, id: p.split("/").pop() });
const NOW = new Date("2026-11-18T10:00:00.000Z");
const names = new Map([
  ["journey/lyl", { journey: "LYL 2026" }], ["products/bt", { product: "BT Live" }], ["products/up", { product: "uP Live" }],
  ["event collection/ev1", { name: "BT Live Jan", start_date: ts("2027-01-10T03:30:00Z"), end_date: ts("2027-01-12T12:30:00Z") }],
]);
const pjp = { id: "J1", journeyref: ref("journey/lyl"), journeystatus: "ongoing", subscriptionstart: ts("2026-01-10T00:00:00Z"), subscriptionend: ts("2027-01-09T00:00:00Z"),
  participantproducts: [{ participantproductid: "A", productref: ref("products/bt") }, { participantproductid: "B", productref: ref("products/up") }, { participantproductid: "GONE", productref: ref("products/up") }] };
const psps = [
  { id: "A", productref: ref("products/bt"), status: "initiated", sequenceorder: 1, tentativestart: ts("2026-11-30T18:30:00Z"), eventref: ref("event collection/ev1") }, // plan Dec, event Jan
  { id: "B", productref: ref("products/up"), status: null, sequenceorder: 2, tentativestart: ts("2027-01-31T18:30:00Z") },                                            // plan Feb, no event
];
const run = (pmd) => requireFresh("tools/purchase").project({ pmd, pjps: [pjp], psps, names }, { now: NOW }).data;
const prod = (d, id) => d.items[0].products.find((p) => p.participantproductid === id);

describe("per-product dates on the shared rule", () => {
  test("event dates win over an outdated plan month; plan month when not tied to an event; missing enrollment empty", () => {
    const d = run({ customerstatus: "active", activejourney: "lyl" });
    expect(prod(d, "A")).toMatchObject({ tentativestart: "2026-11-30T18:30:00.000Z", planMonth: "2026-12", eventMonth: "2027-01", planMatchesEvent: false,
      deliveryDate: { eventname: "BT Live Jan", start: "2027-01-10T03:30:00.000Z" },
      effectiveDelivery: { source: "event", month: "2027-01", planOutdated: true, note: "planned 2026-12, but the event is 2027-01 — use the event dates" } });
    expect(prod(d, "B")).toMatchObject({ planMonth: "2027-02", deliveryDate: null, planMatchesEvent: null, effectiveDelivery: { source: "planMonth", month: "2027-02" } });
    expect(prod(d, "GONE")).toMatchObject({ status: "missing_enrollment", effectiveDelivery: { source: null, note: "no enrollment doc" } });
  });
  test("summary.planEventMismatch + count + headline", () => {
    const d = run({ customerstatus: "active" });
    expect(d.summary.planEventMismatch).toEqual([{ participantproductid: "A", productname: "BT Live", status: "initiated", planMonth: "2026-12", eventMonth: "2027-01", eventname: "BT Live Jan" }]);
    expect(d.counts.planEventMismatch).toBe(1);
    expect(d.summary.headline).toMatch(/plan ≠ event: BT Live planned 2026-12, event 2027-01/);
  });
});

describe("participant active / EiFlix restricted (same rule as eiflixAccess / contentLookup)", () => {
  test("active", () => {
    const d = run({ customerstatus: "active", activejourney: "lyl" });
    expect(d.summary).toMatchObject({ participant: { customerstatus: "active", isActive: true, activejourney: "lyl" }, eiflixRestricted: false });
    expect(d.summary.headline).not.toMatch(/EiFlix restricted/);
  });
  test("non active -> restricted, named in the headline; no customerstatus -> unknown, not restricted", () => {
    const d = run({ customerstatus: "non active", lastcompletedjourney: "lyl" });
    expect(d.summary).toMatchObject({ participant: { isActive: false, tierJourneySource: "lastcompletedjourney" }, eiflixRestricted: true });
    expect(d.summary.headline).toMatch(/participant non active \(EiFlix restricted; last journey lyl\)/);
    expect(run({}).summary).toMatchObject({ participant: { isActive: null }, eiflixRestricted: false });
  });
});

describe("load fetches the eventref docs", () => {
  let dbs;
  beforeEach(() => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    dbs = { default: makeFirestore({
      "participant metadata": { P1: { customerstatus: "active" } },
      participantjourneyproduct: { J1: { ...pjp, profileid: "P1", participantproducts: [{ participantproductid: "A", productref: ref("products/bt") }] } },
      participantsproduct: { A: { ...psps[0], profileid: "P1" } },
      journey: { lyl: { journey: "LYL 2026" } }, products: { bt: { product: "BT Live" } },
      "event collection": { ev1: { name: "BT Live Jan", start_date: ts("2027-01-10T03:30:00Z"), end_date: ts("2027-01-12T12:30:00Z") } },
    }) };
    installFirebaseMocks({ dbs });
  });
  test("deliveryDate from the real event doc", async () => {
    const d = (await requireFresh("tools/purchase").load("P1", { now: NOW })).data;
    expect(d.items[0].products[0]).toMatchObject({ deliveryDate: { eventname: "BT Live Jan" }, effectiveDelivery: { source: "event" } });
  });
});
