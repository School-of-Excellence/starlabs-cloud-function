/* global describe, test, expect */
/**
 * #11713 — purchase tool fix T6 (2026-12-02): orientationstatus per journey and summary.onboardingLocked, the app's
 * onboarding lock (breakthroughs-flutter home.dart:432-463): exactly one journey purchase, journeystatus null or
 * "initiated", orientationstatus not completed / cancelled, a journeyonboardingdetail doc for the journey.
 * Pure helper + load() against the in-memory fake Firestore. No real project is touched.
 */
const { installFirebaseMocks, makeFirestore, requireFresh } = require("./helpers/fake-firestore");
installFirebaseMocks();

const NOW = new Date("2026-12-02T06:00:00.000Z");
const jref = (id) => ({ path: `journey/${id}`, id });
const lockOf = (pjps, configs) => requireFresh("tools/purchase").onboardingLockOf(pjps, configs);
const pjp = (o = {}) => ({ id: "pj1", journeyref: jref("J_LYL"), journeystatus: "initiated", orientationstatus: "pending", ...o });
const CFG = [{ id: "cfg1", journeyref: jref("J_LYL") }];

describe("onboardingLockOf — the app rule", () => {
  test("ticket scenario: one initiated journey, orientation pending, onboarding configured -> LOCKED", () => {
    expect(lockOf([pjp()], CFG)).toMatchObject({ locked: true, failed: [], journeyCount: 1, participantjourneyproductid: "pj1", orientationstatus: "pending" });
    expect(lockOf([pjp()], CFG).nextStep).toMatch(/only the in-app button sets orientationstatus "completed"/);
  });

  test("journeystatus null / missing also locks; orientationstatus missing also locks", () => {
    expect(lockOf([pjp({ journeystatus: null })], CFG).locked).toBe(true);
    expect(lockOf([pjp({ journeystatus: undefined, orientationstatus: undefined })], CFG).locked).toBe(true);
  });

  test.each([
    ["orientation completed", [pjp({ orientationstatus: "completed" })], CFG, "orientationNotDone"],
    ["orientation cancelled", [pjp({ orientationstatus: "cancelled" })], CFG, "orientationNotDone"],
    ["journey ongoing", [pjp({ journeystatus: "ongoing" })], CFG, "journeyInitiatedOrNull"],
    ["journeystatus 'Initiated' (the app compares exactly)", [pjp({ journeystatus: "Initiated" })], CFG, "journeyInitiatedOrNull"],
    ["journeystatus empty string", [pjp({ journeystatus: "" })], CFG, "journeyInitiatedOrNull"],
    ["two journey purchases", [pjp(), pjp({ id: "pj2", journeystatus: "cancelled" })], CFG, "exactlyOneJourney"],
    ["no onboarding config for the journey", [pjp()], [], "onboardingConfigured"],
    ["no journeyref", [pjp({ journeyref: null })], CFG, "hasJourneyref"],
  ])("%s -> not locked (%s fails)", (_, pjps, cfg, failed) => {
    const r = lockOf(pjps, cfg);
    expect(r.locked).toBe(false);
    expect(r.failed).toContain(failed);
  });

  test("no purchases / null -> not locked; config not checked -> unknown (null)", () => {
    expect(lockOf([], CFG)).toMatchObject({ locked: false, journeyCount: 0 });
    expect(lockOf(null, undefined)).toMatchObject({ locked: false, journeyCount: 0 });
    expect(lockOf([pjp()], undefined)).toMatchObject({ locked: null, failed: [] });
  });
});

describe("purchase.load — onboarding lock end to end", () => {
  const seed = (pjps, configs = {}) => makeFirestore({
    "participant metadata": { P1: { activejourney: "J_LYL", customerstatus: "active" } },
    participantjourneyproduct: Object.fromEntries(pjps.map((p) => [p.id, { profileid: "P1", ...p }])),
    journey: { J_LYL: { journey: "LYL 2026", atcmodel: "LYL" }, J_CPM: { journey: "CPM", atcmodel: "CPM" } },
    journeyonboardingdetail: configs,
  });
  const load = () => require("../../../components/participant360/tools/purchase").load("P1", { now: NOW }, { participant: { profileid: "P1" } });

  test("ticket scenario: locked; headline, summary and the journey's orientationstatus say so", async () => {
    installFirebaseMocks({ dbs: { default: seed([{ id: "pj1", journeyref: jref("J_LYL"), journeystatus: "initiated", orientationstatus: "pending", participantproducts: [] }],
      { cfg1: { journeyref: jref("J_LYL") } }) } });
    const r = await load();
    expect(r.data.summary).toMatchObject({ onboardingLocked: true, orientationstatus: "pending" });
    expect(r.data.items[0].orientationstatus).toBe("pending");
    expect(r.data.summary.headline).toContain("APP LOCKED in journey onboarding (orientationstatus pending)");
  });

  test("config for another journey only -> not locked (onboardingConfigured false)", async () => {
    installFirebaseMocks({ dbs: { default: seed([{ id: "pj1", journeyref: jref("J_LYL"), journeystatus: "initiated", participantproducts: [] }],
      { cfgX: { journeyref: jref("J_CPM") } }) } });
    const r = await load();
    expect(r.data.summary.onboardingLocked).toBe(false);
    expect(r.data.summary.onboarding.failed).toEqual(["onboardingConfigured"]);
    expect(r.data.summary.headline).not.toContain("APP LOCKED");
  });

  test("regression: completed orientation -> not locked, orientationstatus reported", async () => {
    installFirebaseMocks({ dbs: { default: seed([{ id: "pj1", journeyref: jref("J_LYL"), journeystatus: "ongoing", orientationstatus: "completed", participantproducts: [] }],
      { cfg1: { journeyref: jref("J_LYL") } }) } });
    const r = await load();
    expect(r.data.summary).toMatchObject({ onboardingLocked: false, orientationstatus: "completed" });
  });
});
