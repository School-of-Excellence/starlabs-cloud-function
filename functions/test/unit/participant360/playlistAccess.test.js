/* global describe, test, expect, jest, beforeEach */
/**
 * recommendation — playlist access from BOTH sides: participant doc (recommended mix playlist copies, what the app
 * shows) and playlist doc (buffermix archive.profileid[], who may access).
 */
const { makeFirestore, installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");

installFirebaseMocks();
const ref = (p) => ({ path: p, id: p.split("/").pop() });
const NOW = new Date("2026-11-17T10:00:00.000Z");
const FUT = ts("2026-12-31T00:00:00Z"), PAST = ts("2026-11-01T00:00:00Z");

const masters = [
  // m1: eiflix + solarvoice; only the eiflix copy exists -> solarvoice assigned but not copied
  { id: "m1", title: "Nov focus", profileid: ["P1"], date: ts("2026-11-10T00:00:00Z"), expiredate: FUT, eiflix: [ref("series/s1")], solarvoice: [ref("solar voice playlist/sv1")], generalcontent: [] },
  // m2: copy has a different expiry -> out of sync, and copy expired
  { id: "m2", title: "Oct focus", profileid: ["P1"], date: ts("2026-10-10T00:00:00Z"), expiredate: FUT, eiflix: [ref("series/s1")], solarvoice: [], generalcontent: [] },
  // m3: disabled master -> no copy expected
  { id: "m3", title: "Old", profileid: ["P1"], delete: true, date: ts("2026-09-10T00:00:00Z"), eiflix: [ref("series/s1")], solarvoice: [], generalcontent: [] },
];
const copies = [
  { id: "c1", profileid: "P1", type: "eiflix", title: "Nov focus", list: [ref("series/s1")], bufferdocref: ref("buffermix archive/m1"), expiredate: FUT, date: ts("2026-11-10T00:00:00Z"), personalised: true },
  { id: "c2", profileid: "P1", type: "eiflix", title: "Oct focus", list: [ref("series/s1")], bufferdocref: ref("buffermix archive/m2"), expiredate: PAST, date: ts("2026-10-10T00:00:00Z"), personalised: true },
  // copy of a master the participant is no longer listed in
  { id: "c3", profileid: "P1", type: "eiflix", title: "Removed", list: [], bufferdocref: ref("buffermix archive/mGone"), expiredate: FUT, date: ts("2026-11-01T00:00:00Z"), personalised: true },
  // mode-based copy, no master
  { id: "c4", profileid: "P1", type: "eiflix", title: "Mode list", list: ["e1"], date: ts("2026-11-05T00:00:00Z") },
];
const episodes = new Map([["series/s1", { seriesName: "S1", sequence: [ref("episodes/e1")] }], ["episodes/e1", { title: "E1" }],
  ["solar voice playlist/sv1", { name: "Calm", sequence: [ref("solar voice audios/a1")] }], ["solar voice audios/a1", { title: "A1" }]]);

describe("recommendation access: participant doc x playlist doc", () => {
  const R = () => requireFresh("tools/recommendation");
  test("per copy: source, accessible now, issues", () => {
    const d = R().project({ playlists: copies, masters, episodes, analytics: [], profileid: "P1" }, { now: NOW }).data;
    const a = (id) => d.items.find((i) => i.playlistid === id).access;
    expect(a("c1")).toMatchObject({ source: "both", masterid: "m1", assignedInPlaylistDoc: true, accessibleNow: true, reason: "live", issues: [] });
    expect(a("c2")).toMatchObject({ source: "both", accessibleNow: false, reason: "expired" });
    expect(a("c2").issues[0]).toMatch(/expiry out of sync/);
    expect(a("c3")).toMatchObject({ source: "participantDocOnly", fromCuratedPlaylist: true, assignedInPlaylistDoc: false, accessibleNow: true });
    expect(a("c4")).toMatchObject({ source: "participantDocOnly", fromCuratedPlaylist: false, masterid: null, assignedInPlaylistDoc: null, issues: [] });
  });
  test("assigned but not copied -> item built from the master with contents, not accessible; disabled master ignored", () => {
    const d = R().project({ playlists: copies, masters, episodes, analytics: [], profileid: "P1" }, { now: NOW }).data;
    const miss = d.items.filter((i) => i.kind === "assignedNotCopied");
    expect(miss).toHaveLength(1);
    expect(miss[0]).toMatchObject({ playlistid: null, type: "solarvoice", title: "Nov focus", access: { source: "playlistDocOnly", masterid: "m1", accessibleNow: false } });
    expect(miss[0].contents[0]).toMatchObject({ kind: "solarvoicePlaylist", name: "Calm" });
    expect(d.counts.assignedNotCopied).toBe(1);
  });
  test("summary.access + headline; latest stays an app-visible playlist", () => {
    const d = R().project({ playlists: copies, masters, episodes, analytics: [], profileid: "P1" }, { now: NOW }).data;
    const s = d.summary.access;
    expect(s).toMatchObject({ assignedInPlaylistDoc: 3, assignedLive: 2, copiesInParticipantDoc: 4, disabledCopies: 0 });
    expect(s.accessibleNow.map((x) => x.playlistid).sort()).toEqual(["c1", "c3", "c4"]);
    expect(s.expired.map((x) => x.playlistid)).toEqual(["c2"]);
    expect(s.assignedNotCopied).toEqual([{ masterid: "m1", title: "Nov focus", type: "solarvoice", expiredate: "2026-12-31T00:00:00.000Z", expireDayIst: "2026-12-31" }]);
    expect(s.copiesNotAssigned.map((x) => x.playlistid)).toEqual(["c3"]);
    expect(s.outOfSync.map((x) => x.playlistid).sort()).toEqual(["c2", "c3"]);
    expect(d.summary.latestPlaylistId).toBe("c1");
    expect(d.summary.headline).toMatch(/access: 3 accessible now, 1 assigned but not copied, 2 out of sync$/);
  });
  test("delete out of sync both ways", () => {
    const m = [{ ...masters[1], delete: true, expiredate: PAST }];
    const c = [{ ...copies[1], delete: false }];
    const d = R().project({ playlists: c, masters: m, episodes, analytics: [], profileid: "P1" }, { now: NOW }).data;
    expect(d.items[0].access.issues).toContain("master playlist disabled but this copy is still live");
  });

  let dbs;
  beforeEach(() => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    dbs = { default: makeFirestore({
      "recommended mix playlist": { c1: copies[0] },
      "buffermix archive": { m1: masters[0], other: { ...masters[1], id: "other", profileid: ["P9"] } },
      series: { s1: { seriesName: "S1", sequence: [ref("episodes/e1")] } }, episodes: { e1: { title: "E1" } },
      "solar voice playlist": { sv1: { name: "Calm", sequence: [ref("solar voice audios/a1")] } }, "solar voice audios": { a1: { title: "A1" } },
    }) };
    installFirebaseMocks({ dbs });
  });
  test("load: masters by profileid array-contains (others' playlists not read), master-only lists expanded", async () => {
    const d = (await requireFresh("tools/recommendation").load("P1", { now: NOW })).data;
    expect(d.summary.access).toMatchObject({ assignedInPlaylistDoc: 1, assignedNotCopied: [{ masterid: "m1", type: "solarvoice" }] });
    expect(d.items.find((i) => i.kind === "assignedNotCopied").contents[0].items[0]).toMatchObject({ videoid: "a1", title: "A1" });
  });
  test("load: only a master assignment (no copies at all) is still reported, not an empty envelope", async () => {
    dbs.default._store.set("recommended mix playlist", new Map());
    const d = (await requireFresh("tools/recommendation").load("P1", { now: NOW })).data;
    expect(d.summary.access.assignedNotCopied.map((x) => x.type)).toEqual(["eiflix", "solarvoice"]);
  });
});
