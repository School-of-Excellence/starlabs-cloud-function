/* global describe, test, expect */
/**
 * The tool gaps found in the schema review (Support Ticket Tooling Report, 2 Dec 2026), one test per fix.
 * Pure projections, plus one load() against the in-memory fake Firestore. No real project is touched.
 */
const path = require("path");
const { installFirebaseMocks, makeFirestore } = require("./helpers/fake-firestore");
installFirebaseMocks();
const T = (n) => require(path.join("../../../components/participant360/tools", n));
const NOW = new Date("2026-12-02T10:00:00.000Z");
const ts = (iso) => ({ toDate: () => new Date(iso) });
const ref = (p) => ({ path: p, id: p.split("/").pop() });

describe("eiflixAccess: tier fix wording and one 'active subscriber' rule", () => {
  test("correct_tier never points at the view-only Participant Tier Access screen", () => {
    const E = T("eiflixAccess");
    expect(E.TIER_FIX_WHERE).not.toMatch(/^Content > Participant Tier Access$/);
    expect(E.TIER_FIX_WHERE).toMatch(/Tier Access Config/);
    expect(E.TIER_FIX_HOW).toMatch(/No screen sets one participant's tier/);
  });
  test("customerstatus decides 'active subscriber' (no more 'active' + 'RESTRICTED' together)", () => {
    const E = T("eiflixAccess");
    const inactive = E.project({ pmd: { activejourney: "J1", customerstatus: "non active" } }, { now: NOW }).data.summary;
    expect(inactive).toMatchObject({ eiflixRestricted: true, isActiveSubscriber: false, hasActiveJourney: true });
    expect(inactive.headline).toMatch(/NOT active subscriber \(customerstatus non active\)/);
    expect(inactive.headline).not.toMatch(/· active subscriber/);
    const active = E.project({ pmd: { customerstatus: "active", lastcompletedjourney: "J1" } }, { now: NOW }).data.summary;
    expect(active).toMatchObject({ isActiveSubscriber: true, hasActiveJourney: false });
    expect(active.headline).toMatch(/· active subscriber \(customerstatus active, no active journey\)/);
    // no customerstatus: falls back to the active journey
    expect(E.project({ pmd: { activejourney: "J1" } }, { now: NOW }).data.summary.isActiveSubscriber).toBe(true);
  });
  test("since filters the view rows only; viewingRowsCapped flags the 1,000-row cap", () => {
    const E = T("eiflixAccess");
    const analytics = [
      { videoid: "e1", type: "eiflixcontent", logdate: ts("2026-11-30T00:00:00Z"), totaltimespend: 60 },
      { videoid: "e2", type: "eiflixcontent", logdate: ts("2026-10-01T00:00:00Z"), totaltimespend: 60 },
    ];
    const d = E.project({ pmd: { activejourney: "J1" }, analytics }, { now: NOW, since: "2026-11-01" }).data;
    expect(d.items.filter((i) => i.kind === "view").map((v) => v.videoid)).toEqual(["e1"]);
    expect(d.counts).toMatchObject({ views: 2, viewsReturned: 1 });
    expect(d.summary.viewingRowsCapped).toBe(false);
  });
});

describe("queue: since, completed count, activity per token", () => {
  const raw = {
    tokens: [
      { id: "tA", queueref: ref("queue generation/q1"), tokenstatus: "completed", createdon: ts("2026-01-10T00:00:00Z") },
      { id: "tB", queueref: ref("queue generation/q1"), tokenstatus: "active", currentstage: "Session 1", createdon: ts("2026-06-01T00:00:00Z") },
      { id: "tC", queueref: ref("queue generation/q2"), tokenstatus: "cancelled", createdon: ts("2025-03-01T00:00:00Z") },
    ],
    stageLogs: [
      { id: "sl1", docid: "tA", logdate: ts("2026-02-01T00:00:00Z"), currentstage: "Delivered" },
      { id: "sl2", docid: "tB", logdate: ts("2026-11-20T00:00:00Z"), currentstage: "Session 1" },
      { id: "sl3", docid: "tC", logdate: ts("2025-03-05T00:00:00Z"), currentstage: "Cancelled" },
    ],
    activities: [
      { id: "a1", queueid: "q1", sourceref: ref("queue stage log/sl1"), activitydate: ts("2026-02-01T00:00:00Z"), activity: "via stage log" },
      { id: "a2", queueid: "q1", activitydate: ts("2026-07-01T00:00:00Z"), activity: "after tB entered" },
      { id: "a3", queueid: "q1", activitydate: ts("2026-03-01T00:00:00Z"), activity: "after tA, before tB" },
      { id: "a4", queueid: "q2", activitydate: ts("2025-03-02T00:00:00Z"), activity: "only token" },
    ],
  };
  test("each activity goes to ONE token (stage log link, else the token entered before it)", () => {
    const d = T("queue").project(raw, { now: NOW }).data;
    const acts = (id) => d.items.find((i) => i.tokenid === id).activityLog.map((a) => [a.activity, a.linkedBy]);
    expect(acts("tA")).toEqual([["after tA, before tB", "token entered before"], ["via stage log", "stage log"]]);
    expect(acts("tB")).toEqual([["after tB entered", "token entered before"]]);
    expect(acts("tC")).toEqual([["only token", "only token in queue"]]);
    expect(d.counts.activities).toBe(4); // each counted once (before: q1's rows were counted on both tokens)
  });
  test("completed counts completed / delivered tokens; since filters items by last stage change", () => {
    const d = T("queue").project(raw, { now: NOW, since: "2026-01-01" }).data;
    expect(d.counts).toMatchObject({ total: 3, completed: 1, attended: 1, cancelled: 1 });
    expect(d.items.map((i) => i.tokenid).sort()).toEqual(["tA", "tB"]); // tC last moved in 2025
    expect(T("queue").project(raw, { now: NOW }).data.items).toHaveLength(3);
  });
  test("load reads activity by profileid (whose activity), not participantid (token owner)", async () => {
    installFirebaseMocks({ dbs: { default: makeFirestore({
      queue_token: { tB: { profile_id: "P1", queueref: ref("queue generation/q1"), tokenstatus: "active" } },
      "queue activity log": {
        mine: { profileid: "P1", participantid: "P2", queueid: "q1", activity: "P1 in P2's session", activitydate: ts("2026-11-01T00:00:00Z") },
        partner: { profileid: "P2", participantid: "P1", queueid: "q1", activity: "P2 in P1's session", activitydate: ts("2026-11-01T00:00:00Z") },
        legacy: { participantid: "P1", queueid: "q1", activity: "old row without profileid", activitydate: ts("2026-10-01T00:00:00Z") },
      },
    }) } });
    const r = await require(path.join("../../../components/participant360/tools", "queue")).handler({ profileid: "P1" }, { now: NOW });
    const got = r.data.items[0].activityLog.map((a) => a.activity).sort();
    expect(got).toEqual(["P1 in P2's session", "old row without profileid"]);
  });
});

describe("activeProduct: since and status counts", () => {
  const psps = [
    { id: "pp1", productref: ref("products/a"), status: "ongoing", statusdate: { ongoing: ts("2026-11-20T00:00:00Z") }, sequenceorder: 1 },
    { id: "pp2", productref: ref("products/b"), status: "completed", statusdate: { completed: ts("2026-03-01T00:00:00Z") }, sequenceorder: 2 },
    { id: "pp3", productref: ref("products/c"), status: "paused", statusdate: { paused: ts("2026-11-25T00:00:00Z") }, sequenceorder: 3 },
  ];
  test("no `ready` count; unknown statuses counted in `other`", () => {
    const c = T("activeProduct").project({ psps }, { now: NOW }).data.counts;
    expect(c).not.toHaveProperty("ready");
    expect(c).toMatchObject({ total: 3, ongoing: 1, completed: 1, other: 1 });
  });
  test("since keeps products changed on/after it, and always the current one", () => {
    const d = T("activeProduct").project({ psps }, { now: NOW, since: "2026-11-22" }).data;
    expect(d.items.map((i) => i.participantproductid)).toEqual(["pp1", "pp3"]); // pp1 is current (changed 20 Nov)
    expect(d.counts.total).toBe(3);
  });
});

describe("content: workshops, since and tier", () => {
  const analytics = Array.from({ length: 25 }, (_, i) => ({ videoid: `v${i}`, type: "eiflixcontent", logdate: ts(`2026-11-${String(i + 1).padStart(2, "0")}T00:00:00Z`), totaltimespend: 10 }));
  const workshops = [{ id: "w1", name: "Money workshop", enrolledon: ts("2026-11-10T00:00:00Z") }, { id: "w2", name: "Old one", enrolledon: ts("2025-01-01T00:00:00Z") }, { id: "w3", name: "No date" }];
  test("workshops are not cut off by the play limit", () => {
    const d = T("content").project({ analytics, workshops }, { now: NOW }).data;
    expect(d.items.filter((i) => i.kind === "activity")).toHaveLength(20);
    expect(d.items.filter((i) => i.kind === "workshop").map((w) => w.workshopid)).toEqual(["w1", "w2", "w3"]);
    expect(d.counts).toMatchObject({ total: 28, workshops: 3, workshopsReturned: 3 });
  });
  test("since filters workshops by their own dates (undated kept) instead of dropping them all", () => {
    const d = T("content").project({ analytics, workshops }, { now: NOW, since: "2026-11-20" }).data;
    expect(d.items.filter((i) => i.kind === "workshop").map((w) => w.workshopid)).toEqual(["w3"]);
    expect(d.items.filter((i) => i.kind === "activity")).toHaveLength(6); // 20–25 Nov
  });
  test("dead tier fields removed; playsCapped reported", () => {
    const s = T("content").project({ analytics, workshops }, { now: NOW }).data.summary;
    expect(s).not.toHaveProperty("tier");
    expect(s).not.toHaveProperty("tierid");
    expect(s.playsCapped).toBe(false);
  });
});

describe("communication: seen in-app messages counted", () => {
  test("seen + unseen add up to the in-app total", () => {
    const c = T("communication").project({ inApp: [
      { id: "i1", title: "a", date: ts("2026-11-01T00:00:00Z"), seen: true },
      { id: "i2", title: "b", date: ts("2026-11-02T00:00:00Z") },
    ] }, { now: NOW }).data.counts;
    expect(c).toMatchObject({ inApp: 2, seen: 1, unseen: 1 });
  });
});

describe("appointment: video rooms for every appointment", () => {
  test("rooms are looked up in chunks of 30, so the 31st+ appointment keeps its video", async () => {
    const appointments = {}, rooms = {};
    for (let i = 0; i < 35; i++) {
      appointments[`ap${i}`] = { bookedby: "P1", starttime: ts(`2026-0${(i % 9) + 1}-10T10:00:00Z`) };
      rooms[`r${i}`] = { appointmentid: `ap${i}`, roomid: `room${i}`, livekit: true };
    }
    installFirebaseMocks({ dbs: { default: makeFirestore({ appointments, openviduroom: rooms }) } });
    const r = await require(path.join("../../../components/participant360/tools", "appointment")).handler({ profileid: "P1", limit: 100 }, { now: NOW });
    expect(r.data.items).toHaveLength(35);
    expect(r.data.items.every((a) => a.video && a.video.provider === "livekit")).toBe(true);
  });
});

describe("recommendation: since", () => {
  test("since filters recommendations by date; counts still cover all", () => {
    const d = T("recommendation").project({ playlists: [
      { id: "p_new", title: "New", date: ts("2026-11-20T00:00:00Z"), list: [] },
      { id: "p_old", title: "Old", date: ts("2026-06-01T00:00:00Z"), list: [] },
    ] }, { now: NOW, since: "2026-11-01" }).data;
    expect(d.items.map((i) => i.playlistid)).toEqual(["p_new"]);
    expect(d.counts.total).toBe(2);
    expect(d.summary.viewingRowsCapped).toBe(false);
  });
});

describe("events: her zone at each event (submitted, else derived from her B!G cohort)", () => {
  const E = () => T("events");
  const zones = [
    { id: "zA", eventref: ref("event collection/ev1"), zonename: "Zone A", cohorts: ["c1"] },
    { id: "zB", eventref: ref("event collection/ev1"), zonename: "Zone B", cohorts: ["c2", "c3"] },
    { id: "zC", eventref: ref("event collection/ev2"), zonename: "Zone C", cohorts: ["c9"] },
  ];
  test("submitted zone wins (Zone Management submit)", () => {
    const z = E().zoneOf("ev1", zones, [{ eventref: ref("event collection/ev1"), selectedzone: "zB", addedflow: "manual", eligiliblecohorts: ["c2"] }], new Set(["c1"]));
    expect(z).toMatchObject({ status: "submitted", zoneid: "zB", zonename: "Zone B", addedflow: "manual", viaCohorts: ["c2"] });
  });
  test("not submitted: derived from her cohort; conflict when her cohorts sit in two zones; none; no zones", () => {
    expect(E().zoneOf("ev1", zones, [], new Set(["c3"]))).toMatchObject({ status: "derived", zoneid: "zB", zonename: "Zone B", viaCohorts: ["c3"] });
    expect(E().zoneOf("ev1", zones, [], new Set(["c1", "c2"]))).toMatchObject({ status: "conflict", zonename: null, candidates: [{ zoneid: "zA", zonename: "Zone A" }, { zoneid: "zB", zonename: "Zone B" }] });
    expect(E().zoneOf("ev1", zones, [], new Set(["c9"]))).toMatchObject({ status: "not_in_any_zone", zonename: null });
    expect(E().zoneOf("ev3", zones, [], new Set(["c1"]))).toMatchObject({ status: "no_zones" });
  });
  test("load: zone per request + summary.nextEventZone, from event participant zones and big cohorts", async () => {
    installFirebaseMocks({ dbs: { default: makeFirestore({
      "event participation request": {
        r1: { profileid: "P1", eventref: ref("event collection/ev1"), status: "approved" },
        r2: { profileid: "P1", eventref: ref("event collection/ev2"), status: "approved" },
      },
      "event collection": { ev1: { name: "Live Dec", start_date: ts("2026-12-20T04:30:00Z"), end_date: ts("2026-12-21T12:00:00Z"), venue: "Mumbai" },
        ev2: { name: "Live Jan", start_date: ts("2027-01-20T04:30:00Z"), end_date: ts("2027-01-21T12:00:00Z"), venue: "Pune" } },
      "event zones": Object.fromEntries(zones.map((z) => [z.id, z])),
      "event participant zones": { "P1 - ev2": { profileid: "P1", eventref: ref("event collection/ev2"), selectedzone: "zC", addedflow: "automatic" } },
      "big cohorts": { c2: { docid: "c2", participantidlist: ["P1"] }, c1: { docid: "c1", participantidlist: ["P9"] } },
    }) } });
    const r = await require(path.join("../../../components/participant360/tools", "events")).handler({ profileid: "P1" }, { now: NOW });
    const zoneOfReq = (id) => r.data.items.find((i) => i.requestid === id).zone;
    expect(zoneOfReq("r1")).toMatchObject({ status: "derived", zonename: "Zone B" });
    expect(zoneOfReq("r2")).toMatchObject({ status: "submitted", zonename: "Zone C", addedflow: "automatic" });
    expect(r.data.summary.nextEventZone).toMatchObject({ status: "derived", zonename: "Zone B" });
  });
});

describe("appointment: call notes (onboarding report + general notes)", () => {
  const raw = {
    appointments: [{ id: "ap_onb", bookedby: "P1", journeycoach: true, onboarding: true, attended: true, starttime: ts("2026-10-05T05:00:00Z") }],
    pjps: [
      { id: "pj1", journeyref: ref("journey/J_BIG"), appointmentid: "ap_onb", onboardedby: ["H1"], onboardedtime: ts("2026-10-05T06:00:00Z"),
        onboardingreport: "Discussed her goals. She asked to move to CPM.", opportunities: ["Upgrade"],
        onboardingreportlog: [{ updated: ts("2026-10-05T06:00:00Z"), report: "Discussed her goals." }, { updated: ts("2026-10-06T06:00:00Z"), report: "Discussed her goals. She asked to move to CPM." }] },
      { id: "pj0", journeyref: ref("journey/J_OLD") },
    ],
    pmd: { generalnotes: [
      { note: "Called, no answer", updatedby: "H2", updated: ts("2026-11-01T10:00:00Z") },
      { note: "Wants a downgrade to CPM", updatedby: "H1", updated: ts("2026-11-10T10:00:00Z") },
    ] },
    names: new Map([["profile_data/H1", { name: "Coach Asha" }], ["profile_data/H2", { name: "Coach Ravi" }], ["journey/J_BIG", { journey: "B!G Accelerator" }]]),
  };
  test("onboarding report on the onboarding appointment and in summary.notes, newest log first", () => {
    const d = T("appointment").project(raw, { now: NOW }).data;
    expect(d.items[0].onboardingReport).toMatchObject({ participantjourneyproductid: "pj1", journeyname: "B!G Accelerator", report: "Discussed her goals. She asked to move to CPM.",
      opportunities: ["Upgrade"], onboardedby: [{ profileid: "H1", name: "Coach Asha" }], mentionsJourneyChange: true });
    expect(d.items[0].onboardingReport.reportLog.map((l) => l.updated)).toEqual(["2026-10-06T06:00:00.000Z", "2026-10-05T06:00:00.000Z"]);
    expect(d.summary.notes.onboardingReports).toHaveLength(1); // pj0 has no report
    expect(d.counts).toMatchObject({ onboardingReports: 1, generalNotes: 2 });
  });
  test("general notes newest first with who wrote them; journeyChange lists where it is mentioned", () => {
    const n = T("appointment").project(raw, { now: NOW }).data.summary.notes;
    expect(n.generalNotes.map((g) => [g.note, g.updatedby.name, g.mentionsJourneyChange])).toEqual([["Wants a downgrade to CPM", "Coach Asha", true], ["Called, no answer", "Coach Ravi", false]]);
    expect(n.journeyChange.mentioned).toBe(true);
    expect(n.journeyChange.where.map((w) => w.source)).toEqual(["onboarding report", "general note"]);
    expect(T("appointment").project(raw, { now: NOW }).data.summary.headline).toMatch(/3 call notes \(latest 2026-11-10\), a journey change is mentioned$/);
  });
  test("no notes -> empty lists, 'no call notes'; notes without appointments still load", async () => {
    const none = T("appointment").project({ appointments: raw.appointments }, { now: NOW }).data.summary;
    expect(none.notes).toMatchObject({ onboardingReports: [], generalNotes: [], journeyChange: { mentioned: false, where: [] } });
    expect(none.headline).toMatch(/ · no call notes$/);
    installFirebaseMocks({ dbs: { default: makeFirestore({ "participant metadata": { P1: { generalnotes: [{ note: "Follow up in Jan", updated: ts("2026-11-20T00:00:00Z") }] } } }) } });
    const r = await require(path.join("../../../components/participant360/tools", "appointment")).handler({ profileid: "P1" }, { now: NOW });
    expect(r.data.summary.notes.generalNotes.map((g) => g.note)).toEqual(["Follow up in Jan"]);
    expect(r.data.counts.total).toBe(0);
  });
});
