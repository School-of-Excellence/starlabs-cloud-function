/* global describe, test, expect */
/**
 * workshopVideos tool V1 (#12081, 2026-12-03): lesson videos of a workshop → episode → what the app plays
 * (Flutter AppServices.dart :2622-2628 — Publitio HLS when responsepublitio, else `url`), HLS retry
 * (CF content.js UnconvertedUrltoHLS: convertedtohls == false AND no responsepublitio), resume position.
 * Fake Firestore only. No real project is touched.
 */
const { makeFirestore, installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");
installFirebaseMocks();

const ref = (p) => ({ path: p, id: p.split("/").pop() });
const NOW = new Date("2026-12-03T06:00:00.000Z");
const WV = () => requireFresh("tools/workshopVideos");
const config = (o = {}) => ({
  detailpage: { title: "Winning hearts for Legendary Leadership", titleVideo: "https://firebasestorage/x.mp4" },
  challenges: [
    { heading: "Day 1", challenges: [
      { challengeid: "c1", name: "Welcome", type: "video", contentref: ref("episodes/e1") },
      { challengeid: "c2", name: "Reflect", type: "form", contentref: ref("forms/f1") },
      { challengeid: "c3", name: "Lesson 2", type: "video", contentref: ref("episodes/e2") },
    ] },
    { heading: "Day 2", challenges: [
      { challengeid: "c4", name: "Lesson 3", type: "video", contentref: ref("episodes/e3") },
      { challengeid: "c5", name: "Lesson 4", type: "video", contentref: "" },
      { challengeid: "c6", name: "Lesson 5", type: "video", contentref: ref("episodes/gone") },
    ] },
  ],
  ...o,
});
const hls = (id) => ({ responsepublitio: { id }, convertedtohls: true, videoUrl: "https://storage/v.mp4?token=x" });
const episodes = () => new Map([
  ["episodes/e1", { title: "Welcome", ...hls("pubA") }],
  ["episodes/e2", { title: "Lesson 2", videoUrl: "https://storage/v2.mp4", convertedtohls: false }],
  ["episodes/e3", { title: "Lesson 3", videoUrl: "https://storage/v3.mp4", url: "https://storage/legacy.mp4" }],
  ["episodes/gone", null],
]);

describe("helpers", () => {
  test("positionSecOf reads the Dart Duration string the app stores", () => {
    expect(WV().positionSecOf("0:12:34.567000")).toBe(754);
    expect(WV().positionSecOf("1:00:00.000000")).toBe(3600);
    expect(WV().positionSecOf(90)).toBe(90);
    expect(WV().positionSecOf("soon")).toBeNull();
    expect(WV().positionSecOf(null)).toBeNull();
  });
  test("playbackOf mirrors the app URL choice and the 6-hourly retry rule", () => {
    expect(WV().playbackOf(hls("pubA"))).toMatchObject({ playsAs: "hls", playUrl: "https://media.publit.io/file/pubA.m3u8", hlsRetry: null });
    expect(WV().playbackOf({ videoUrl: "v", convertedtohls: false })).toMatchObject({ playsAs: "none", hlsRetry: "pending", sourceFileSet: true });
    expect(WV().playbackOf({ videoUrl: "v" })).toMatchObject({ playsAs: "none", hlsRetry: "skipped" });
    expect(WV().playbackOf({ url: "u" })).toMatchObject({ playsAs: "mp4_fallback", sourceFileSet: false });
    expect(WV().playbackOf(null).playsAs).toBe("none");
  });
});

describe("project", () => {
  const run = (raw = {}) => WV().project({ configs: [{ id: "wh", ...config() }], episodes: episodes(), plays: [], ...raw }, { now: NOW }).data;

  test("ticket scenario: every lesson listed in curriculum order with status and team action; storage URLs never returned", () => {
    const d = run();
    const v = d.items.filter((i) => i.kind === "video");
    expect(v.map((i) => [`${i.set}.${i.activity}`, i.status])).toEqual([
      ["1.1", "ok"], ["1.3", "no_playable_url"], ["2.1", "not_converted"], ["2.2", "no_content_link"], ["2.3", "episode_missing"],
    ]);
    expect(v[0]).toMatchObject({ setTitle: "Day 1", episodeTitle: "Welcome", playsAs: "hls", playUrl: "https://media.publit.io/file/pubA.m3u8" });
    expect(v[1].teamAction).toMatch(/^reconvert_to_hls/);
    expect(JSON.stringify(d)).not.toContain("token=x");
    const w = d.summary.workshops[0];
    expect(w).toMatchObject({ videos: 5, problemScope: "some_videos", promoVideos: 1, hostCheck: null });
    expect(d.summary.headline).toMatch(/^"Winning hearts for Legendary Leadership": 5 lesson videos .* PROBLEM some videos: 1\.3 no_playable_url/);
    expect(d.counts).toMatchObject({ videos: 5, ok: 1, problems: 4, promos: 1 });
  });

  test("all lessons on HLS -> problemScope none and the host check is spelled out", () => {
    const cfg = { id: "wh", detailpage: { title: "W" }, challenges: [{ challenges: [{ type: "Video", contentref: ref("episodes/e1") }] }] };
    const d = WW(cfg);
    expect(d.summary.workshops[0]).toMatchObject({ problemScope: "none" });
    expect(d.summary.workshops[0].hostCheck).toMatch(/Publitio account/);
    function WW(c) { return WV().project({ configs: [c], episodes: episodes(), plays: [] }, { now: NOW }).data; }
  });

  test("participant's last play per lesson: resume position and partially watched", () => {
    const d = run({ plays: [
      { videoid: "e1", logdate: ts("2026-12-01T10:00:00Z"), lastwatchedtime: "0:01:00.000000", totalruntime: 600, totaltimespend: 60 },
      { videoid: "e1", logdate: ts("2026-12-02T19:00:00Z"), lastwatchedtime: "0:05:00.000000", totalruntime: 600, totaltimespend: 240 },
    ] });
    const e1 = d.items.find((i) => i.episodeid === "e1");
    expect(e1.participantPlay).toEqual({ lastPlayedAt: "2026-12-02T19:00:00.000Z", lastPlayedDayIst: "2026-12-03", positionSec: 300, runtimeSec: 600, partiallyWatched: true, secondsWatched: 240 });
    expect(d.summary.workshops[0].partiallyWatched).toEqual([{ set: 1, activity: 1, name: "Welcome", positionSec: 300, runtimeSec: 600 }]);
  });

  test("no workshop -> clear empty envelope", () => {
    expect(WV().project({ configs: [] }, { now: NOW, workshop: "nope" }).data.summary.headline).toBe('No workshop matches "nope".');
  });
});

describe("load (fake Firestore)", () => {
  const seed = () => ({
    workshopconfiguration: { wh: config(), other: { detailpage: { title: "Other" }, challenges: [] } },
    episodes: { e1: { title: "Welcome", ...hls("pubA") }, e2: { videoUrl: "v", convertedtohls: false }, e3: { videoUrl: "v3" } },
    "workshop participant enrolled": { en1: { profileid: "P", workshopref: ref("workshopconfiguration/wh") } },
    "content analytics": { a1: { profileid: "P", videoid: "e1", logdate: ts("2026-12-02T19:00:00Z"), lastwatchedtime: "0:00:30.000000", totalruntime: 100 } },
  });
  test("by title part, by id, and default = enrolled workshops", async () => {
    installFirebaseMocks({ dbs: { default: makeFirestore(seed()) } });
    expect((await WV().load("P", { now: NOW, workshop: "winning hearts" })).data.counts.videos).toBe(5);
    installFirebaseMocks({ dbs: { default: makeFirestore(seed()) } });
    expect((await WV().load("P", { now: NOW, workshop: "wh" })).data.summary.workshops[0].workshopid).toBe("wh");
    installFirebaseMocks({ dbs: { default: makeFirestore(seed()) } });
    const d = (await WV().load("P", { now: NOW })).data;
    expect(d.summary.workshops.map((w) => w.workshopid)).toEqual(["wh"]);
    expect(d.items.find((i) => i.episodeid === "e1").participantPlay.positionSec).toBe(30);
  });
});
