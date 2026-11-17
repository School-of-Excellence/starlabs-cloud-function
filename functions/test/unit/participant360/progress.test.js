/* global describe, test, expect, jest, beforeEach */
/**
 * participant360/progress.js — the one progress model shared by recommendation, eiflixAccess, journeyPlanning
 * and contentLookup. Field names as the admin Content Analytics screen reads them.
 */
const { makeFirestore, installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");

installFirebaseMocks();
const P = requireFresh("progress");
const ref = (p) => ({ path: p, id: p.split("/").pop() });
const NOW = new Date("2026-09-17T10:00:00.000Z");

describe("parsePosition", () => {
  test("seconds, numeric strings and Dart Duration strings", () => {
    expect([P.parsePosition(754), P.parsePosition("754"), P.parsePosition("0:12:34.500000"), P.parsePosition("1:02:03"), P.parsePosition(""), P.parsePosition(null), P.parsePosition("x")])
      .toEqual([754, 754, 754.5, 3723, 0, 0, 0]);
  });
});

describe("progressMap + itemProgress", () => {
  const rows = [
    { videoid: "a", totaltimespend: 100, lastwatchedtime: "0:01:40", totalruntime: 600, logdate: ts("2026-09-01T00:00:00Z") },
    { videoid: "a", totaltimespend: 200, lastwatchedtime: "0:05:00", totalruntime: 600, logdate: ts("2026-09-05T00:00:00Z") },  // latest view
    { videoid: "a", totaltimespend: 50, lastwatchedtime: 400, totalruntime: 600, logdate: ts("2026-09-03T00:00:00Z") },
    { videoid: "flag", totaltimespend: 10, lastwatchedtime: 10, totalruntime: 900, status: "complete", logdate: ts("2026-09-02T00:00:00Z") },
    { videoid: "reach", totaltimespend: 30, lastwatchedtime: "0:09:00", totalruntime: 600, logdate: ts("2026-09-02T00:00:00Z") },
    { videoid: "time", totaltimespend: 560, lastwatchedtime: 100, totalruntime: 600, logdate: ts("2026-09-02T00:00:00Z") },
    { videoid: "rewatch", totaltimespend: 2000, lastwatchedtime: 200, totalruntime: 600, logdate: ts("2026-09-02T00:00:00Z") },
    { videoid: "nort", totaltimespend: 540, lastwatchedtime: 0, logdate: ts("2026-09-02T00:00:00Z") },      // no totalruntime -> episodes.duration
    { videoid: "opened", totaltimespend: 0, lastwatchedtime: 0, totalruntime: 600, logdate: ts("2026-09-04T00:00:00Z") },
  ];
  const pm = P.progressMap(rows);
  test("aggregate per item: time summed, last position from the most recent view, furthest position, runtime, flag", () => {
    expect(pm.get("a")).toEqual({ totaltimespend: 350, lastWatched: "2026-09-05T00:00:00.000Z", lastPosition: 300, furthestPosition: 400, runtime: 600, completeFlag: false, views: 3 });
  });
  test("completed = status 'complete', or >= 90% watched / reached of totalruntime (fallback episodes.duration); progress % otherwise", () => {
    const st = (id, dur) => { const r = P.itemProgress(pm.get(id), dur); return [r.status, r.progressPct, r.lastPosition]; };
    expect(st("a")).toEqual(["inProgress", 67, 300]);           // max(400 reached, 350 spent) / 600
    expect(st("flag")).toEqual(["completed", 100, 10]);         // app flag
    expect(st("reach")).toEqual(["completed", 100, 540]);       // 540 / 600 reached
    expect(st("time")).toEqual(["completed", 100, 100]);        // 560 / 600 watched
    expect(st("rewatch")).toEqual(["completed", 100, 200]);     // over 100% watched -> capped
    expect(st("nort", 600)).toEqual(["completed", 100, 0]);     // runtime from episodes.duration
    expect(st("nort")).toEqual(["inProgress", null, 0]);        // no runtime at all -> watched but no %
    expect(st("opened")).toEqual(["notStarted", 0, 0]);
    expect(P.itemProgress(undefined, 600)).toMatchObject({ status: "notStarted", progressPct: 0, lastPosition: null, views: 0 });
  });
  test("summarize: counts, completed / started / average progress %, last watched only from started items", () => {
    const items = ["a", "flag", "opened", "missing"].map((id) => P.itemFor(id, `episodes/${id}`, "eiflixcontent", pm, new Map()));
    expect(P.summarize(items)).toEqual({ totalItems: 4, completed: 1, inProgress: 1, notStarted: 2, completedPct: 25, startedPct: 50, averageProgressPct: 56, lastWatched: "2026-09-05T00:00:00.000Z" });
    expect(P.summarize([])).toMatchObject({ totalItems: 0, completedPct: 0, averageProgressPct: null, lastWatched: null });
  });
});

describe("expandEntry", () => {
  const docs = new Map([["series/s1", { seriesName: "S", sequence: [ref("episodes/e1"), "e2"] }], ["episodes/e1", { title: "One", duration: 100 }], ["episodes/e2", { title: "Two" }]]);
  test("series expanded into its episodes, all-time completed flag from the rollup", () => {
    const pm = P.progressMap([{ videoid: "e1", totaltimespend: 95 }]);
    const c = P.expandEntry(ref("series/s1"), pm, docs, new Set(["s1"]));
    expect(c).toMatchObject({ kind: "series", name: "S", exists: true, completedAllTime: true, progress: { totalItems: 2, completed: 1, notStarted: 1 } });
    expect(c.items.map((i) => [i.videoid, i.title, i.status])).toEqual([["e1", "One", "completed"], ["e2", "Two", "notStarted"]]);
  });
});

describe("loadAllTimeSeries (participant content analytics rollup)", () => {
  let dbs;
  beforeEach(() => {
    dbs = { default: makeFirestore({ "participant content analytics": { P1: { eiflixseries: [ref("series/s1"), "s2"] }, P2: {} } }) };
    installFirebaseMocks({ dbs });
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });
  test("ids of completed series; no rollup doc is reported as such, not as zero", async () => {
    const PP = requireFresh("progress");
    expect(await PP.loadAllTimeSeries("P1")).toEqual({ hasRollup: true, ids: ["s1", "s2"] });
    expect(await PP.loadAllTimeSeries("P2")).toEqual({ hasRollup: true, ids: [] });
    expect(await PP.loadAllTimeSeries("NONE")).toEqual({ hasRollup: false, ids: [] });
  });
});

describe("tools use the rollup", () => {
  test("eiflixAccess: series completed all-time even when recent views don't show every episode; summary lists them", () => {
    const EA = requireFresh("tools/eiflixAccess");
    const d = EA.project({
      pmd: { activejourney: "ftm", consumedproducts: ["cpm"], tier: ["T1"] },
      rules: [{ id: "r", tierid: "T1", tieraccessby: "product", productaccess: { ftm: [{ productid: "cpm", count: 1 }] } }],
      tiers: new Map([["T1", { id: "T1", tier: "uP" }]]),
      series: [{ id: "s1", seriesName: "Old Series", tier: [ref("tier/T1")], sequence: [ref("episodes/e1"), ref("episodes/e2")] }],
      analytics: [{ videoid: "e1", totaltimespend: 30, lastwatchedtime: 30, totalruntime: 600, logdate: ts("2026-09-01T00:00:00Z") }],
      allTime: { hasRollup: true, ids: ["s1"] },
    }, { now: NOW }).data;
    const s = d.items.find((i) => i.kind === "series");
    expect(s).toMatchObject({ completedAllTime: true, status: "completed", completedEpisodes: 0, inProgressEpisodes: 1, averageProgressPct: 5, nextEpisode: { videoid: "e1", status: "inProgress", progressPct: 5, lastPosition: 30 } });
    expect(d.summary.allTimeCompletedSeries).toEqual({ hasRollup: true, count: 1, series: [{ seriesid: "s1", name: "Old Series" }] });
    const v = d.items.find((i) => i.kind === "view");
    expect(v).toMatchObject({ position: 30, totalruntime: 600 });
  });
  test("contentLookup + recommendation carry completedAllTime and per-item progress", () => {
    const CL = requireFresh("tools/contentLookup");
    const S1 = { id: "s1", _path: "series/s1", seriesName: "Old Series", tier: [], sequence: [ref("episodes/e1")] };
    const s = CL.project({ profileid: "P", pmd: {}, rules: [], tiers: new Map(), bigLevels: [], masters: [], myPlaylists: [],
      series: [S1], analytics: [], docs: new Map([["series/s1", S1]]), allTime: { ids: ["s1"] } }, { now: NOW, contentName: "old series" }).data.items[0]; // load() puts the catalogue into docs
    expect(s).toMatchObject({ completedAllTime: true, progress: { totalItems: 1, notStarted: 1, items: [{ videoid: "e1", status: "notStarted" }] } });
    const R = requireFresh("tools/recommendation");
    const p = R.project({ playlists: [{ id: "p", list: [ref("series/s1")] }], analytics: [{ videoid: "e1", totaltimespend: 60, lastwatchedtime: "0:01:00", totalruntime: 600, logdate: ts("2026-09-02T00:00:00Z") }],
      episodes: new Map([["series/s1", { seriesName: "Old Series", sequence: [ref("episodes/e1")] }], ["episodes/e1", { title: "E1" }]]), allTime: { ids: ["s1"] } }, { now: NOW }).data;
    expect(p.items[0].contents[0]).toMatchObject({ completedAllTime: true, averageProgressPct: 10 });
    expect(p.items[0].videos[0]).toMatchObject({ status: "inProgress", progressPct: 10, lastPosition: 60, runtime: 600 });
    expect(p.items[0]).toMatchObject({ progressPct: 0, startedPct: 100, averageProgressPct: 10 });
    expect(p.summary).toMatchObject({ allTimeCompletedSeries: 1, lastWatchedPosition: 60, overallStartedPct: 100 });
  });
});
