/* global describe, test, expect */
/**
 * content tool fix V2 (#12081, 2026-12-03): each play carries `from`, positionSec (Dart Duration in lastwatchedtime)
 * and runtimeSec; workshop plays are grouped by enrolled workshop (lesson episodes from workshopconfiguration);
 * resumeLookup counts workshop plays the app's resume cannot find (written `from`, read `contentfrom` —
 * AppServices.dart :2368 vs :2644). Fake Firestore only. No real project is touched.
 */
const { makeFirestore, installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");
installFirebaseMocks();

const ref = (p) => ({ path: p, id: p.split("/").pop() });
const NOW = new Date("2026-12-03T06:00:00.000Z");
const CT = () => requireFresh("tools/content");
const config = { id: "wh", detailpage: { title: "Winning hearts for Legendary Leadership" }, challenges: [{ challenges: [
  { type: "video", contentref: ref("episodes/e1") }, { type: "video", contentref: ref("episodes/e2") }, { type: "form" },
] }] };
const play = (o) => ({ profileid: "P", type: "eiflix", from: "eiflixworkshop", totaltimespend: 60, ...o });
const analytics = () => [
  play({ videoid: "e1", videoname: "Welcome", logdate: ts("2026-12-02T19:00:00Z"), lastwatchedtime: "0:04:00.000000", totalruntime: 600 }),
  play({ videoid: "e1", videoname: "Welcome", logdate: ts("2026-12-01T10:00:00Z"), lastwatchedtime: "0:01:00.000000", totalruntime: 600 }),
  play({ videoid: "e2", videoname: "Lesson 2", logdate: ts("2026-12-01T09:00:00Z"), lastwatchedtime: "0:10:00.000000", totalruntime: 600, contentfrom: "eiflixworkshop" }),
  play({ videoid: "x9", videoname: "Other workshop lesson", logdate: ts("2026-11-20T09:00:00Z") }),
  { profileid: "P", type: "eiflixcontent", from: "eiflix", videoid: "s1", videoname: "Series ep", logdate: ts("2026-11-30T09:00:00Z"), totaltimespend: 30 },
];
const run = (raw = {}) => CT().project({ analytics: analytics(), episodes: new Map(), workshops: [], enrolled: [], configs: [config], ...raw }, { now: NOW }).data;

describe("plays carry from / position (V2)", () => {
  test("from, positionSec, runtimeSec, resumeLookupMiss per play", () => {
    const d = run();
    expect(d.items[0]).toMatchObject({ videoid: "e1", from: "eiflixworkshop", positionSec: 240, runtimeSec: 600, resumeLookupMiss: true });
    expect(d.items.find((i) => i.videoid === "e2").resumeLookupMiss).toBe(false);
    expect(d.items.find((i) => i.videoid === "s1")).toMatchObject({ from: "eiflix", positionSec: null, resumeLookupMiss: false });
  });
});

describe("workshopPlays (V2)", () => {
  test("ticket scenario: plays grouped by workshop, latest position per lesson, partially watched", () => {
    const s = run().summary;
    expect(s.workshopPlays).toEqual([{
      workshopid: "wh", title: "Winning hearts for Legendary Leadership", lessonVideos: 2, lessonsPlayed: 2, plays: 3,
      lastPlayedAt: "2026-12-02T19:00:00.000Z", lastPlayedDayIst: "2026-12-03", secondsWatched: 180,
      partiallyWatched: [{ videoid: "e1", videoname: "Welcome", positionSec: 240, runtimeSec: 600 }],
    }]);
    expect(s.unmatchedWorkshopPlays).toBe(1);
    expect(s.resumeLookup).toMatchObject({ workshopPlays: 4, missingContentfrom: 3 });
    expect(s.resumeLookup.note).toMatch(/contentfrom/);
  });
  test("no configs / no workshop plays -> empty groups, no note; counts", () => {
    const d = run({ configs: [], analytics: [analytics()[4]] });
    expect(d.summary.workshopPlays).toEqual([]);
    expect(d.summary.resumeLookup).toEqual({ workshopPlays: 0, missingContentfrom: 0, note: null });
    expect(d.counts).toMatchObject({ workshopPlays: 0, resumeLookupMisses: 0 });
  });
});

describe("load reads the enrolled workshops' configs", () => {
  test("enrolment workshopref -> workshopconfiguration -> grouping", async () => {
    const seed = {
      workshopconfiguration: { wh: { detailpage: config.detailpage, challenges: config.challenges } },
      "workshop participant enrolled": { en1: { profileid: "P", workshopref: ref("workshopconfiguration/wh"), status: "enrolled" } },
      "content analytics": Object.fromEntries(analytics().map((a, i) => [`a${i}`, a])),
    };
    installFirebaseMocks({ dbs: { default: makeFirestore(seed) } });
    const d = (await CT().load("P", { now: NOW })).data;
    expect(d.summary.workshopPlays.map((w) => [w.workshopid, w.plays])).toEqual([["wh", 3]]);
  });
});
