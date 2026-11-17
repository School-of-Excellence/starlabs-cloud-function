/* global describe, test, expect, jest, beforeEach */
/**
 * participant360/eventEligibility.js — mirrors participantBucket() on the Event Participation Confirmations screen —
 * and the calendar tool's per-part verdicts.
 */
const { makeFirestore, installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");

installFirebaseMocks();
const E = requireFresh("eventEligibility");
const ref = (p) => ({ path: p, id: p.split("/").pop() });
const NOW = new Date("2026-11-17T10:00:00.000Z");

const PART = {
  docid: "ae1", productref: ref("products/live"),
  eligibility: { journeyid: ["lyl"], cohortid: [], customerstatus: ["active"], productconsumption: [{ productid: "cpm", operator: ">=", count: 1 }] },
};
const ctx = (pmd, extra = {}) => ({ profileid: "P1", pmd, ownedProductIds: new Set(["live"]), cohortMembers: new Map(), activeInQueue: false, ...extra });
const ACTIVE = { customerstatus: "active", activejourney: "lyl", consumedproducts: ["cpm"] };

describe("evaluatePart — active participant", () => {
  test("all rules met + owns the product -> eligible", () => {
    const r = E.evaluatePart(PART, ctx(ACTIVE));
    expect(r).toMatchObject({ verdict: "eligible", reasons: [], checks: { journeyMatch: true, cohortMatch: true, consumptionMatch: true, isOwner: true, customerStatusAllowed: true } });
    expect(r.checks.consumption).toEqual([{ productid: "cpm", operator: ">=", count: 1, have: 1, ok: true }]);
  });
  test("consumption fails -> not_eligible (before the journey check)", () => {
    expect(E.evaluatePart(PART, ctx({ ...ACTIVE, activejourney: "big", consumedproducts: [] })).verdict).toBe("not_eligible");
  });
  test("==, <= operators and counting repeats; unknown operator fails", () => {
    const p = (op, count) => ({ ...PART, eligibility: { ...PART.eligibility, productconsumption: [{ productid: "cpm", operator: op, count }] } });
    const pm = { ...ACTIVE, consumedproducts: ["cpm", "cpm"] };
    expect(["==", "<=", ">=", "!="].map((op) => E.evaluatePart(p(op, 2), ctx(pm)).verdict)).toEqual(["eligible", "eligible", "eligible", "not_eligible"]);
    expect(E.evaluatePart(p("<=", 1), ctx(pm)).verdict).toBe("not_eligible");
  });
  test("journey not allowed -> upgrade; lastcompletedjourney used when no active journey", () => {
    expect(E.evaluatePart(PART, ctx({ ...ACTIVE, activejourney: "big" })).verdict).toBe("upgrade");
    expect(E.evaluatePart(PART, ctx({ ...ACTIVE, activejourney: null, lastcompletedjourney: "lyl" })).verdict).toBe("eligible");
    expect(E.evaluatePart({ ...PART, eligibility: { ...PART.eligibility, journeyid: [] } }, ctx({ ...ACTIVE, activejourney: "big" })).verdict).toBe("eligible");
  });
  test("does not own the product -> addon", () => {
    expect(E.evaluatePart(PART, ctx(ACTIVE, { ownedProductIds: new Set() })).verdict).toBe("addon");
  });
  test("cohort: member passes, non-member not_eligible, cohort with no members = no limit (as the screen)", () => {
    const P = { ...PART, eligibility: { ...PART.eligibility, cohortid: ["c1"] } };
    expect(E.evaluatePart(P, ctx(ACTIVE, { cohortMembers: new Map([["c1", new Set(["P1"])]]) })).verdict).toBe("eligible");
    expect(E.evaluatePart(P, ctx(ACTIVE, { cohortMembers: new Map([["c1", new Set(["X"])]]) })).verdict).toBe("not_eligible");
    expect(E.evaluatePart(P, ctx(ACTIVE, { cohortMembers: new Map() })).verdict).toBe("eligible");
  });
  test("screen quirk kept: active participant passes even when 'active' is not ticked; reported in checks", () => {
    const r = E.evaluatePart({ ...PART, eligibility: { ...PART.eligibility, customerstatus: ["non active"] } }, ctx(ACTIVE));
    expect(r).toMatchObject({ verdict: "eligible", checks: { customerStatusAllowed: false } });
  });
});

describe("evaluatePart — non active / missing", () => {
  const NA = { ...ACTIVE, customerstatus: "non active" };
  const allowNA = { ...PART, eligibility: { ...PART.eligibility, customerstatus: ["active", "non active"] } };
  test("'non active' allowed + owner -> eligible; else journey match -> continuity; else upgrade", () => {
    expect(E.evaluatePart(allowNA, ctx(NA)).verdict).toBe("eligible");
    expect(E.evaluatePart(PART, ctx(NA)).verdict).toBe("continuity");
    expect(E.evaluatePart(allowNA, ctx(NA, { ownedProductIds: new Set() })).verdict).toBe("continuity");
    expect(E.evaluatePart(PART, ctx({ ...NA, activejourney: "big" })).verdict).toBe("upgrade");
  });
  test("no metadata / other status -> not_eligible; queue flag carried; no config", () => {
    expect(E.evaluatePart(PART, ctx(null))).toMatchObject({ verdict: "not_eligible", checks: null });
    expect(E.evaluatePart(PART, ctx({ ...ACTIVE, customerstatus: "lead" })).verdict).toBe("not_eligible");
    const q = E.evaluatePart(PART, ctx(ACTIVE, { activeInQueue: true }));
    expect(q).toMatchObject({ verdict: "eligible", alreadyActiveInQueue: true });
    expect(q.reasons[0]).toMatch(/already active/);
    expect(E.configOf({})).toMatchObject({ configured: false, journeyid: [], productconsumption: [] });
  });
});

describe("calendar: per-part verdicts", () => {
  const events = [{ id: "ev1", name: "uP! Live Dec", start_date: ts("2026-12-12T03:30:00Z"), end_date: ts("2026-12-14T12:30:00Z"), arenaeventidlist: ["ae1", "ae2"] }];
  const parts = new Map([
    ["arena events/ae1", { ...PART, id: "ae1", title: "Day 1", startdate: ts("2026-12-12T03:30:00Z") }],
    ["arena events/ae2", { id: "ae2", docid: "ae2", title: "Day 2", productref: ref("products/other"), startdate: ts("2026-12-13T03:30:00Z"),
      eligibility: { journeyid: ["big"], customerstatus: ["active"], productconsumption: [] } }],
  ]);
  test("project: verdict on each part, summary lists eligible parts and counts", () => {
    const CAL = requireFresh("tools/calendar");
    const d = CAL.project({ events, parts, participant: { ...ctx(ACTIVE), activeEventIds: new Set() } }, { now: NOW }).data;
    expect(d.items[0].parts.map((p) => [p.arenaeventid, p.eligibility.verdict])).toEqual([["ae1", "eligible"], ["ae2", "upgrade"]]);
    expect(d.summary).toMatchObject({ eligibilityApplied: true, eligibility: { participantFound: true, customerstatus: "active", journey: "lyl", partsWithoutConfig: 0,
      byVerdict: { eligible: 1, upgrade: 1, addon: 0, continuity: 0, not_eligible: 0 }, eligibleParts: [{ eventid: "ev1", arenaeventid: "ae1", title: "Day 1", alreadyActiveInQueue: false }] } });
    expect(d.summary.headline).toMatch(/eligible for 1 of 2 event parts$/);
    const anon = CAL.project({ events, parts }, { now: NOW }).data;
    expect(anon.summary).toMatchObject({ eligibilityApplied: false, eligibility: null });
    expect(anon.items[0].parts[0].eligibility).toBeNull();
  });

  test("running event: a part already over is listed with isPast and no verdict, and left out of every count", () => {
    const CAL = requireFresh("tools/calendar");
    const running = [{ ...events[0], start_date: ts("2026-11-15T00:00:00Z") }];
    const p2 = new Map([
      ["arena events/ae1", { ...PART, id: "ae1", title: "Day 1", startdate: ts("2026-11-15T03:30:00Z"), enddate: ts("2026-11-15T12:30:00Z") }],
      ["arena events/ae2", { ...PART, id: "ae2", title: "Day 3", startdate: ts("2026-11-18T03:30:00Z") }],
    ]);
    const d = CAL.project({ events: running, parts: p2, participant: { ...ctx(ACTIVE), activeEventIds: new Set() } }, { now: NOW }).data;
    expect(d.items[0].parts.map((p) => [p.title, p.isPast, p.eligibility?.verdict ?? null])).toEqual([["Day 1", true, null], ["Day 3", false, "eligible"]]);
    expect(d.summary.eligibility).toMatchObject({ pastPartsSkipped: 1, byVerdict: { eligible: 1 }, eligibleParts: [{ title: "Day 3" }] });
    expect(d.summary.headline).toMatch(/eligible for 1 of 1 event part$/);
  });

  let dbs;
  beforeEach(() => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    dbs = { default: makeFirestore({
      "event collection": { ev1: events[0] },
      "arena events": { ae1: { ...PART, title: "Day 1", startdate: ts("2026-12-12T03:30:00Z"), eligibility: { ...PART.eligibility, cohortid: ["c1"] } } },
      "participant metadata": { P1: ACTIVE },
      participantsproduct: { x: { profileid: "P1", productref: ref("products/live"), status: null }, y: { profileid: "P1", productref: ref("products/old"), status: "ongoing" } },
      "big cohorts": { c1: { docid: "c1", participantidlist: ["P1"] }, c2: { docid: "c2", participantidlist: [] } },
      queue_token: { t: { profile_id: "P1", queueref: ref("event collection/ev1"), tokenstatus: "Active" } },
    }) };
    installFirebaseMocks({ dbs });
  });
  test("load: reads metadata, owned products (status null only), referenced cohorts and active queue tokens", async () => {
    const CAL = requireFresh("tools/calendar");
    const d = (await CAL.load("P1", { now: NOW })).data;
    const p = d.items[0].parts[0];
    expect(p.eligibility).toMatchObject({ verdict: "eligible", alreadyActiveInQueue: true, checks: { isOwner: true, cohortMatch: true } });
    expect(d.summary.eligibility.eligibleParts).toHaveLength(1);
  });
});
