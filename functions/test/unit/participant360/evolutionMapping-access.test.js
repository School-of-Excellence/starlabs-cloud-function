/* global describe, test, expect */
/**
 * evolutionMapping access (#12009 "make my Evolution Mapping videos available"): the 48-hour window from
 * liveevolutionmapping.lastupdated, the live video list matched by URL, and Scope Enhancement / stage facts.
 */
const path = require("path");
const { installFirebaseMocks, makeFirestore } = require("./helpers/fake-firestore");
installFirebaseMocks();
const EM = () => require(path.join("../../../components/participant360/tools", "evolutionMapping"));
const ts = (iso) => ({ toDate: () => new Date(iso) });
const ref = (p) => ({ path: p, id: p.split("/").pop() });
const NOW = new Date("2026-12-02T10:00:00.000Z"); // 15:30 IST

const VIDEOS = [
  { id: "v1", title: "Part 1", videourl: "https://cdn.example/v1.mp4", created: ts("2026-11-28T00:00:00Z"), urllive: true },
  { id: "v2", title: "Part 2", videourl: "https://cdn.example/v2.mp4", created: ts("2026-11-28T00:00:00Z"), urllive: true },
  { id: "v3", title: "Extra", videourl: "https://cdn.example/v3.mp4", created: ts("2026-11-29T00:00:00Z") },
];
// stagestatus "Approved" + tokenstatus "Active": what the participant page requires (T11 page check)
const EM_TOKEN = { id: "t1", queueref: ref("queue generation/qEM"), tokenstatus: "Active", stagestatus: "Approved", currentstage: "In Evolution Mapping Activity" };
const LOGS = [
  { docid: "t1", logdate: ts("2026-11-25T05:00:00Z"), previousstage: "Session 1", currentstage: "Scope Enhancement" },
  { docid: "t1", logdate: ts("2026-11-27T06:00:00Z"), previousstage: "Scope Enhancement", currentstage: "Evolution Prep Orientation" },
  { docid: "t1", logdate: ts("2026-12-01T04:30:00Z"), previousstage: "Evolution Prep Orientation", currentstage: "In Evolution Mapping Activity" },
];
const P = (raw) => EM().project({ pmd: {}, videos: VIDEOS, tokens: [EM_TOKEN], stageLogs: LOGS, ...raw }, { now: NOW }).data;

describe("evolutionMapping: 48-hour access window", () => {
  test("available: live and inside the window -> end time in IST, hours left, titles from the URL list", () => {
    const d = P({ live: { id: "P1", profileid: "P1", live: true, title: "EM Dec", lastupdated: ts("2026-12-01T04:30:00Z"), videolist: ["https://cdn.example/v1.mp4", "https://cdn.example/v2.mp4"] } });
    expect(d.summary.access).toMatchObject({ state: "available", live: true, enabledAt: "2026-12-01T04:30:00.000Z", enabledAtIst: "2026-12-01 10:00 IST",
      windowEndsAt: "2026-12-03T04:30:00.000Z", windowEndsAtIst: "2026-12-03 10:00 IST", hoursLeft: 18.5 });
    expect(d.summary.liveVideos.map((v) => v.title)).toEqual(["Part 1", "Part 2"]); // before: matched by id, titles came back null
    expect(d.summary.videosNotInLiveList).toEqual([{ id: "v3", title: "Extra" }]);
    expect(d.summary.teamActions).toEqual([]);
    expect(d.summary.headline).toMatch(/^Evolution Mapping videos AVAILABLE until 2026-12-03 10:00 IST \(18\.5 h left, 2 videos\)/);
  });
  test("window_expired: 48 h passed (live still true until the scheduler runs) -> re_enable restarts 48 h", () => {
    const d = P({ live: { id: "P1", live: true, lastupdated: ts("2026-11-29T04:30:00Z"), videolist: ["https://cdn.example/v1.mp4"] } });
    expect(d.summary.access).toMatchObject({ state: "window_expired", windowEndsAtIst: "2026-12-01 10:00 IST", hoursLeft: null });
    expect(d.summary.teamActions[0]).toMatchObject({ action: "re_enable", where: "Evolution Mapping > Live Evolution Mapping (make live)" });
    expect(d.summary.teamActions[0].detail).toMatch(/ended 2026-12-01 10:00 IST.*restarts 48 hours/);
    // turned off by the scheduler after the window: still window_expired, not "disabled"
    expect(P({ live: { id: "P1", live: false, lastupdated: ts("2026-11-29T04:30:00Z") } }).summary.access.state).toBe("window_expired");
  });
  test("not_made_live: in the Evolution Mapping stage but live is not set (the stage only stamps lastupdated)", () => {
    const d = P({ live: { id: "P1", lastupdated: ts("2026-12-01T04:30:00Z") } });
    expect(d.summary.access.state).toBe("not_made_live");
    expect(d.summary.teamActions.map((a) => a.action)).toEqual(["make_live"]);
    expect(d.summary.headline).toMatch(/^In "In Evolution Mapping Activity" but the videos are NOT live/);
  });
  test("disabled: turned off before the 48 h ran out; never_enabled: no record (+ upload_videos when none uploaded)", () => {
    const off = P({ tokens: [], live: { id: "P1", live: false, lastupdated: ts("2026-12-02T08:00:00Z") } });
    expect(off.summary.access.state).toBe("disabled");
    expect(off.summary.teamActions.map((a) => a.action)).toEqual(["make_live"]);
    const none = P({ live: null, videos: [] });
    expect(none.summary.access).toMatchObject({ state: "not_made_live", enabledAt: null }); // she is in the EM stage
    expect(none.summary.teamActions.map((a) => a.action)).toEqual(["make_live", "upload_videos"]);
    const never = P({ live: null, tokens: [], stageLogs: [] });
    expect(never.summary.access.state).toBe("never_enabled");
  });
});

describe("evolutionMapping: Scope Enhancement and stage", () => {
  test("Scope Enhancement completed = first move out of it; current stage and EM stage entry from the token and log", () => {
    const s = P({ live: null }).summary.scopeEnhancement;
    expect(s).toMatchObject({ scopeEnhancementCompleted: true, scopeEnhancementStartedAt: "2026-11-25T05:00:00.000Z", scopeEnhancementCompletedAt: "2026-11-27T06:00:00.000Z",
      nextStageAfterScopeEnhancement: "Evolution Prep Orientation", currentStage: "In Evolution Mapping Activity", inEvolutionMappingStage: true,
      evolutionMappingStageEnteredAt: "2026-12-01T04:30:00.000Z", currentQueueId: "qEM" });
    expect(P({ live: null }).summary.headline).toContain("Scope Enhancement completed 2026-11-27 11:30 IST");
  });
  test("still in Scope Enhancement -> not completed; no queue at all -> 'no Scope Enhancement on record'", () => {
    const inSE = P({ live: null, tokens: [{ id: "t1", tokenstatus: "Active", currentstage: "Scope Enhancement" }], stageLogs: [LOGS[0]] }).summary;
    expect(inSE.scopeEnhancement).toMatchObject({ scopeEnhancementCompleted: false, currentStage: "Scope Enhancement", inEvolutionMappingStage: false });
    expect(inSE.headline).toContain("Scope Enhancement not completed");
    expect(P({ live: null, tokens: [], stageLogs: [] }).summary.headline).toContain("no Scope Enhancement on record");
  });
});

describe("evolutionMapping.load (fake Firestore)", () => {
  test("reads liveevolutionmapping by doc id (= profileid), videos, token and stage log", async () => {
    installFirebaseMocks({ dbs: { default: makeFirestore({
      liveevolutionmapping: { P1: { live: true, title: "EM Dec", lastupdated: ts("2026-12-01T04:30:00Z"), videolist: ["https://cdn.example/v1.mp4"] } },
      evolutionmappingvideo: Object.fromEntries(VIDEOS.map((v) => [v.id, { ...v, profileid: "P1" }])),
      queue_token: { t1: { ...EM_TOKEN, profile_id: "P1" } },
      "queue stage log": Object.fromEntries(LOGS.map((l, i) => [`l${i}`, { ...l, profile_id: "P1" }])),
    }) } });
    const r = await EM().handler({ profileid: "P1" }, { now: NOW });
    expect(r.data.summary.access).toMatchObject({ state: "available", windowEndsAtIst: "2026-12-03 10:00 IST" });
    expect(r.data.summary.liveVideos.map((v) => v.title)).toEqual(["Part 1"]);
    expect(r.data.summary.scopeEnhancement.scopeEnhancementCompleted).toBe(true);
  });
});
