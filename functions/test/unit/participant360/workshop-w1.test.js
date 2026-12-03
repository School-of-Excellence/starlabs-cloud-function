/* global describe, test, expect */
/**
 * workshop tool W1 (#12018, 2026-12-03): mobile-app enrolment check that mirrors the Flutter app
 * (workshopenrollment.dart workshopConfig() :113-146, Enroll button :1161-1166, enrollWorkshop() :261-339).
 * Pure projection + load against the in-memory Firestore. No real project is touched; nothing is written.
 */
const { makeFirestore, installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");
installFirebaseMocks();

const ref = (p) => ({ path: p, id: p.split("/").pop() });
const NOW = new Date("2026-11-10T06:00:00.000Z");
const W = () => requireFresh("tools/workshop");

const cfg = (over = {}) => ({
  id: "wh", active: true, challenges: [{ title: "Day 1" }],
  journeybased: true, selectedjourneys: ["bigc"], tierbased: false, selectedtiers: [], activeparticipants: true, newusersonly: false,
  detailpage: {
    title: "Winning Heart Workshop for Legendary Leadership", workshopoverview: "Overview",
    registrationStartDate: ts("2026-11-01T00:00:00Z"), registrationEndDate: ts("2026-11-18T18:29:59Z"),
    workshopStartDate: ts("2026-11-18T18:30:00Z"), workshopEndDate: ts("2026-12-03T18:29:59Z"),
  },
  ...over,
});
const md = (over = {}) => ({ profileid: "P", activejourney: "bigc", tier: ["t_gold"], customerstatus: "active", ...over });
const names = new Map([["journey/bigc", { journey: "B!G Continuity" }], ["journey/up", { journey: "uP! Journey" }], ["tier/t_gold", { tier: "Gold" }], ["tier/t_plat", { tier: "Platinum" }]]);
const run = (raw, opts = {}) => W().project({ configs: [cfg()], metadata: md(), profile: { profileid: "P" }, enrolled: [], pws: [], names, ...raw }, { now: NOW, profileid: "P", ...opts }).data;

describe("ticket #12018 scenarios", () => {
  test("two live journeys -> activejourney not set -> blocked at journey, exact app dialog, names in headline", () => {
    const d = run({ metadata: md({ activejourney: null, customerstatus: "none" }) }, { workshop: "winning heart" });
    expect(d.summary).toMatchObject({ matched: 1, verdict: "blocked", firstFailingGate: "journey", teamAction: "check_activejourney", appMessage: { title: "Contact Admin", body: "Your journey is not allowed for this workshop" } });
    expect(d.summary.headline).toContain("activejourney not set; workshop accepts B!G Continuity");
    expect(d.items[0].rules.selectedjourneys).toEqual([{ id: "bigc", name: "B!G Continuity" }]);
  });

  test("eligible on B!G Continuity while registration is open -> eligible, manual_enroll, links flag web rules", () => {
    const d = run({}, { workshop: "Winning Heart" });
    expect(d.summary).toMatchObject({ verdict: "eligible", firstFailingGate: null, teamAction: "manual_enroll" });
    expect(d.items[0].dates).toMatchObject({ registrationOpen: true, registrationEndIst: "2026-11-18", workshopStartIst: "2026-11-19", workshopEndIst: "2026-12-03" });
    expect(d.items[0].links).toEqual({ share: "https://eiflix.com/workshop/wh", whatsapp: "https://eiflix.com/web/workshop/wh", webRulesDiffer: true });
  });

  test("ticket raised after registration closed -> Registration Closed", () => {
    const d = W().project({ configs: [cfg()], metadata: md(), profile: {}, names }, { now: new Date("2026-12-01T06:00:00Z"), profileid: "P" }).data;
    expect(d.summary).toMatchObject({ verdict: "blocked", firstFailingGate: "registration_closed", appMessage: { title: "Registration Closed" } });
    expect(d.summary.headline).toContain("closed 2026-11-18");
  });

  test("already enrolled -> already_enrolled with status, gates still reported", () => {
    const d = run({ enrolled: [{ id: "e1", workshopref: ref("workshopconfiguration/wh"), status: "enrolled", enrollmentdate: ts("2026-11-05T10:00:00Z") }], pws: [{ id: "pw1", workshopref: ref("workshopconfiguration/wh") }] });
    expect(d.items[0]).toMatchObject({ verdict: "already_enrolled", enrolment: { status: "enrolled", enrollmentDocMissing: false, participantWorkshopMissing: false } });
    expect(d.items[0].gates).toHaveLength(9);
  });
});

describe("gate order and messages (enrollWorkshop :261-339)", () => {
  test("each gate fails alone with its app dialog", () => {
    const cases = [
      [{ newusersonly: true }, {}, "new_users_only", "You're not eligible"],
      [{ detailpage: { ...cfg().detailpage, workshopStartDate: null } }, {}, "setup_dates", "Invalid Setup"],
      [{ detailpage: { ...cfg().detailpage, registrationStartDate: ts("2026-11-20T00:00:00Z") } }, {}, "registration_not_started", "Workshop Not Started"],
      [{ challenges: null }, {}, "challenges", "Challenges Not Assigned"],
      [{ selectedjourneys: ["up"] }, {}, "journey", "Contact Admin"],
      [{ tierbased: true, selectedtiers: ["t_plat"] }, {}, "tier", "Upgrade to Access!"],
      [{}, { customerstatus: "non active" }, "active_participants", "Subscription Expired"],
    ];
    for (const [c, m, gate, title] of cases) {
      const d = run({ configs: [cfg(c)], metadata: md(m) });
      expect([d.summary.firstFailingGate, d.summary.appMessage?.title]).toEqual([gate, title]);
    }
  });

  test("first failing gate wins: closed registration AND wrong journey -> registration_closed", () => {
    const d = run({ configs: [cfg({ selectedjourneys: ["up"], detailpage: { ...cfg().detailpage, registrationEndDate: ts("2026-11-05T00:00:00Z") } })] });
    expect(d.summary.firstFailingGate).toBe("registration_closed");
    expect(d.items[0].gates.filter((g) => g.pass === false).map((g) => g.gate)).toEqual(["registration_closed", "journey"]);
  });

  test("missing participant metadata -> Enrollment Failed before gate 1 (the app throws)", () => {
    const d = run({ metadata: null, configs: [cfg({ newusersonly: true })] });
    expect(d.summary).toMatchObject({ firstFailingGate: "participant_metadata", appMessage: { title: "Enrollment Failed" }, teamAction: "check_participant_metadata" });
  });

  test("workshoponly profile skips journey / tier / active gates and the metadata read", () => {
    const d = run({ profile: { workshoponly: true }, metadata: null, configs: [cfg({ newusersonly: true, tierbased: true, selectedtiers: ["t_plat"] })] });
    expect(d.summary.verdict).toBe("eligible");
    expect(d.items[0].gates.filter((g) => ["journey", "tier", "active_participants", "participant_metadata"].includes(g.gate)).every((g) => g.applies === false)).toBe(true);
  });

  test("missing customerstatus passes the active gate (app: subscriptionend != null && != active)", () => {
    expect(run({ metadata: md({ customerstatus: null }) }).summary.verdict).toBe("eligible");
  });

  test("evergreen with no dates passes setup and both registration gates", () => {
    const d = run({ configs: [cfg({ evergreenWorkshop: true, detailpage: { title: "Evergreen", workshopoverview: "x" } })] });
    expect(d.summary.verdict).toBe("eligible");
    expect(d.items[0].dates.registrationOpen).toBe(true);
  });

  test("journeybased with an empty list blocks everyone (not workshoponly)", () => {
    expect(run({ configs: [cfg({ selectedjourneys: [] })] }).summary.firstFailingGate).toBe("journey");
  });
});

describe("visibility and Enroll button", () => {
  test("inactive workshop -> not_visible (listed only with a name filter or includeInactive)", () => {
    expect(run({ configs: [cfg({ active: false })] }).summary.matched).toBe(0);
    const d = run({ configs: [cfg({ active: false })] }, { includeInactive: true });
    expect(d.summary).toMatchObject({ verdict: "not_visible", firstFailingGate: "not_active", teamAction: "check_visibility" });
  });

  test("testmode hides an ACTIVE workshop from non-test users; test user sees it", () => {
    expect(run({ configs: [cfg({ testmode: true, testusers: ["OTHER"] })] }).summary.firstFailingGate).toBe("testmode_not_test_user");
    expect(run({ configs: [cfg({ testmode: true, testusers: ["P"] })] }).summary.verdict).toBe("eligible");
  });

  test("empty workshopoverview -> no Enroll button, no dialog", () => {
    const d = run({ configs: [cfg({ detailpage: { ...cfg().detailpage, workshopoverview: "" } })] });
    expect(d.summary).toMatchObject({ verdict: "blocked", firstFailingGate: "enroll_button_hidden", appMessage: null, teamAction: "add_workshop_overview" });
    expect(d.items[0].enrollButtonShown).toBe(false);
  });
});

describe("filters, counts, null / odd data", () => {
  test("name filter is case-insensitive on detailpage.title; no match -> empty with participant inputs", () => {
    const d = run({ configs: [cfg(), cfg({ id: "other", detailpage: { ...cfg().detailpage, title: "Mindful Money" } })] }, { workshop: "WINNING" });
    expect(d.items.map((i) => i.workshopid)).toEqual(["wh"]);
    const e = run({}, { workshop: "no such" });
    expect(e.summary).toMatchObject({ matched: 0, participant: { activejourney: "bigc", activejourneyName: "B!G Continuity", customerstatus: "active" } });
    expect(e.summary.headline).toContain('No workshop matches "no such"');
  });

  test("several workshops -> counts by verdict, multi headline", () => {
    const d = run({ configs: [cfg(), cfg({ id: "w2", selectedjourneys: ["up"] }), cfg({ id: "w3", testmode: true, active: false, testusers: [] })] });
    expect(d.counts).toMatchObject({ total: 3, eligible: 1, blocked: 1, notVisible: 1, enrolled: 0 });
    expect(d.summary.headline).toMatch(/^3 workshops: 1 eligible, 1 blocked, 0 enrolled, 1 not visible/);
  });

  test("metadata read failed -> unknown, never a guess", () => {
    expect(run({ metadata: null, metadataError: true }).summary.verdict).toBe("unknown");
  });

  test("null detailpage / tier not an array / refs instead of ids -> no throw, refs compared by id", () => {
    const d = run({ configs: [cfg({ detailpage: null, selectedjourneys: [ref("journey/bigc")] })], metadata: md({ tier: "t_gold" }) });
    expect(d.items[0]).toMatchObject({ title: null, enrollButtonShown: false, firstFailingGate: "enroll_button_hidden" });
    expect(d.items[0].gates.find((g) => g.gate === "journey").pass).toBe(true);
    expect(d.items[0].gates.find((g) => g.gate === "setup_dates").detail.missing).toHaveLength(4);
  });

  test("deleted configs are ignored", () => {
    expect(run({ configs: [cfg({ deleted: true })] }).summary.matched).toBe(0);
  });
});

const noId = (o) => { const { id, ...rest } = o; void id; return rest; };

describe("load", () => {
  const seed = () => ({
    workshopconfiguration: { wh: noId(cfg()), old: noId(cfg({ active: false, detailpage: { title: "Old" } })) },
    "participant metadata": { P: md({ activejourney: null }) },
    profile_data: { P: { profileid: "P" } },
    "workshop participant enrolled": { eX: { profileid: "SOMEONE_ELSE", workshopref: ref("workshopconfiguration/wh"), status: "enrolled" } },
    journey: { bigc: { journey: "B!G Continuity" } },
  });
  test("by name: reads config, metadata, names; other participants' enrolments ignored", async () => {
    installFirebaseMocks({ dbs: { default: makeFirestore(seed()) } });
    const d = (await W().load("P", { now: NOW, workshop: "winning heart" })).data;
    expect(d.summary).toMatchObject({ matched: 1, verdict: "blocked", firstFailingGate: "journey" });
    expect(d.items[0].rules.selectedjourneys).toEqual([{ id: "bigc", name: "B!G Continuity" }]);
  });
  test("by doc id", async () => {
    installFirebaseMocks({ dbs: { default: makeFirestore(seed()) } });
    const d = (await W().load("P", { now: NOW, workshop: "wh" })).data;
    expect(d.items.map((i) => i.workshopid)).toEqual(["wh"]);
  });
  test("no configs at all -> empty envelope", async () => {
    installFirebaseMocks({ dbs: { default: makeFirestore({}) } });
    expect((await W().load("P", { now: NOW })).data.summary.headline).toBe("No workshop configuration could be read.");
  });
});
