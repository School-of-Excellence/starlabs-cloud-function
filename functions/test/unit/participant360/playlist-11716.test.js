/* global describe, test, expect */
/**
 * #11716 / #11646 — tool fixes T3 (playlist expiry + app visibility) and T4 (contentLookup access rules), 2026-12-02.
 *   T3 the app shows a copy THROUGH its expiry day (date-only compare, home.dart:561-566) and loads only copies dated
 *      after today − 2 months (home.dart:547-552); with no expiry it displays date + 2 months.
 *   T4 a live app-visible playlist and a free series are never restricted_inactive; free / exclusive series need no tier.
 * Pure projections only. No real project is touched.
 */
const { installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");
installFirebaseMocks();

const ref = (p) => ({ path: p, id: p.split("/").pop() });
const rec = () => requireFresh("tools/recommendation");
const CL = () => requireFresh("tools/contentLookup");
const NOW = new Date("2026-12-02T06:00:00.000Z"); // 2 Dec 11:30 IST; app window: copies dated after 2026-10-02

describe("T3 validityOf — the app shows the playlist through the picked day (IST)", () => {
  const PICKED_5_DEC = ts("2026-12-04T18:30:00Z"); // admin picked 5 Dec (midnight IST)
  test.each([
    ["4 Dec 12:00 IST", "2026-12-04T06:30:00Z", false, 2],
    ["5 Dec 00:01 IST (the picked day)", "2026-12-04T18:31:00Z", false, 1],
    ["5 Dec 23:59 IST", "2026-12-05T18:29:00Z", false, 1],
    ["6 Dec 00:01 IST", "2026-12-05T18:31:00Z", true, 0],
  ])("%s -> isExpired %p, daysLeft %p", (_, at, expired, left) => {
    expect(rec().validityOf({ expiredate: PICKED_5_DEC }, new Date(at))).toEqual({
      expiredate: "2026-12-04T18:30:00.000Z", expireDayIst: "2026-12-05", lastDayIst: "2026-12-05", isExpired: expired, daysLeft: left });
  });
  test("no / null / missing expiredate -> open-ended; null playlist is safe", () => {
    const open = { expiredate: null, expireDayIst: null, lastDayIst: null, isExpired: false, daysLeft: null };
    expect(rec().validityOf({}, NOW)).toEqual(open);
    expect(rec().validityOf({ expiredate: null }, NOW)).toEqual(open);
    expect(rec().validityOf(null, NOW)).toEqual(open);
  });
});

describe("T3 appViewOf — the app's own query", () => {
  const view = (pl, now = NOW) => rec().appViewOf(pl, now);

  test("ticket scenario: dated 3 months ago, expiry in the future -> NOT shown, reason names the date window", () => {
    const v = view({ date: ts("2026-09-01T00:00:00Z"), expiredate: ts("2027-01-30T18:30:00Z") });
    expect(v).toMatchObject({ appVisible: false, appDateCutoffIst: "2026-10-02" });
    expect(v.appHiddenReason).toMatch(/dated 2026-09-01 — the app loads only copies dated after 2026-10-02 .* although the expiry is 2027-01-31/);
  });
  test("dated inside the window -> shown; last day = the earlier of expiry day and window end", () => {
    expect(view({ date: ts("2026-11-20T04:00:00Z"), expiredate: ts("2026-12-09T18:30:00Z") })).toMatchObject({ appVisible: true, appHiddenReason: null, appLastDayIst: "2026-12-10", appShownExpiryIst: "2026-12-10" });
    // window ends 20 Jan, expiry 31 Mar -> last day 20 Jan
    expect(view({ date: ts("2026-11-20T04:00:00Z"), expiredate: ts("2027-03-30T18:30:00Z") }).appLastDayIst).toBe("2027-01-20");
  });
  test("a date at exactly midnight IST drops out a day earlier (date > cutoff, not >=)", () => {
    // dated 2 Oct 00:00 IST = cutoff today -> not loaded; dated 2 Oct 00:01 IST -> loaded, last day 2 Dec
    expect(view({ date: ts("2026-10-01T18:30:00Z") }).appVisible).toBe(false);
    expect(view({ date: ts("2026-10-01T18:31:00Z") })).toMatchObject({ appVisible: true, appLastDayIst: "2026-12-02" });
  });
  test("no expiredate -> the app displays date + 2 months; month-end rolls over like Dart", () => {
    expect(view({ date: ts("2026-11-15T00:00:00Z") })).toMatchObject({ appVisible: true, appShownExpiryIst: "2027-01-15" });
    expect(view({ date: ts("2026-12-31T00:00:00Z") }, new Date("2027-01-05T00:00:00Z")).appShownExpiryIst).toBe("2027-03-03");
  });
  test("deleted / no date / expired / null -> hidden with the reason", () => {
    expect(view({ delete: true, date: ts("2026-11-20T00:00:00Z") }).appHiddenReason).toBe("disabled (delete: true)");
    expect(view({ expiredate: ts("2027-01-01T00:00:00Z") }).appHiddenReason).toMatch(/^no date/);
    expect(view({ date: ts("2026-11-20T00:00:00Z"), expiredate: ts("2026-11-30T18:30:00Z") }).appHiddenReason).toBe("expired (last day 2026-12-01 IST)");
    expect(view(null)).toMatchObject({ appVisible: false, appLastDayIst: null, appShownExpiryIst: null });
  });
});

describe("T3 recommendation — accessible = what the app shows", () => {
  test("old-dated live copy -> not accessible, listed under hiddenByAppDateWindow, headline says not shown", () => {
    const d = rec().project({ playlists: [
      { id: "old", title: "Mega Consultation Masterclass", personalised: true, date: ts("2026-09-01T00:00:00Z"), expiredate: ts("2027-01-30T18:30:00Z"), list: [] },
    ] }, { now: NOW }).data;
    expect(d.items[0]).toMatchObject({ isExpired: false, appVisible: false, access: { accessibleNow: false } });
    expect(d.summary.access.accessibleNow).toEqual([]);
    expect(d.summary.access.expired).toEqual([]);
    expect(d.summary.access.hiddenByAppDateWindow.map((p) => p.playlistid)).toEqual(["old"]);
    expect(d.summary.headline).toMatch(/NOT shown in the app: dated 2026-09-01/);
    expect(d.summary.headline).toContain("0 accessible now, 1 hidden by the app's 2-month date window");
  });
  test("regression: a recent copy with a future expiry is accessible and reports the picked day", () => {
    const d = rec().project({ playlists: [{ id: "p", title: "T", date: ts("2026-11-25T00:00:00Z"), expiredate: ts("2026-12-04T18:30:00Z"), list: [] }] }, { now: NOW }).data;
    expect(d.summary.access.accessibleNow.map((p) => [p.playlistid, p.lastDayIst, p.appLastDayIst])).toEqual([["p", "2026-12-05", "2026-12-05"]]);
    expect(d.summary.nextExpiringPlaylist).toMatchObject({ lastDayIst: "2026-12-05", daysLeft: 4 });
  });
});

describe("T3 + T4 contentLookup", () => {
  const Q = "Mega Consultation Masterclass";
  const series = (o = {}) => ({ id: "s1", _path: "series/s1", seriesName: Q, tier: [ref("tier/T_BIG")], sequence: [], ...o });
  const master = (o = {}) => ({ id: "m1", _path: "buffermix archive/m1", title: `July 2026 - ${Q}`, profileid: ["P1"], date: ts("2026-11-20T00:00:00Z"), expiredate: ts("2027-01-30T18:30:00Z"), eiflix: [ref("series/s1")], ...o });
  const copy = (o = {}) => ({ id: "c1", profileid: "P1", type: "eiflix", title: `July 2026 - ${Q}`, list: [ref("series/s1")], bufferdocref: ref("buffermix archive/m1"), date: ts("2026-11-20T00:00:00Z"), expiredate: ts("2027-01-30T18:30:00Z"), ...o });
  const base = (o = {}) => ({ profileid: "P1", pmd: { customerstatus: "active", activejourney: "lyl" }, rules: [], tiers: new Map([["T_BIG", { id: "T_BIG", tier: "BiG" }]]), bigLevels: [],
    series: [series()], masters: [master()], myPlaylists: [copy()], analytics: [], docs: new Map(), ...o });
  const run = (raw) => CL().project(raw, { now: NOW, contentName: Q }).data;

  test("ticket scenario: copy dated 3 months ago, not expired -> via_playlist_hidden_old_date + recreate_playlist (not extend)", () => {
    const old = ts("2026-09-01T00:00:00Z");
    const d = run(base({ masters: [master({ date: old })], myPlaylists: [copy({ date: old })] }));
    expect(d.summary.access).toBe("via_playlist_hidden_old_date");
    const acts = d.summary.teamActions.map((a) => a.action);
    expect(acts).toContain("recreate_playlist");
    expect(acts).not.toContain("extend_playlist");
    expect(d.summary.teamActions.find((a) => a.action === "recreate_playlist").detail).toMatch(/Extending the expiry does not help/);
    expect(d.items.find((i) => i.kind === "masterPlaylist")).toMatchObject({ accessibleNow: false, hiddenOldDate: true });
  });

  test("recent copy -> via_playlist_active through the picked day", () => {
    const d = run(base({ myPlaylists: [copy({ expiredate: ts("2026-12-04T18:30:00Z") })] }));
    expect(d.summary).toMatchObject({ access: "via_playlist_active", expiresOnIst: "2026-12-05", lastDayIst: "2026-12-05", daysLeft: 4 });
    expect(d.summary.headline).toContain("last day in the app 2026-12-05 IST");
  });

  test("T4: non-active participant with a live app-visible playlist -> not restricted", () => {
    const d = run(base({ pmd: { customerstatus: "non active", lastcompletedjourney: "lyl" } }));
    expect(d.summary).toMatchObject({ access: "via_playlist_active", restricted: false });
  });

  test("T4: free series -> free_series for an active AND a non-active participant; no tier issue", () => {
    for (const pmd of [{ customerstatus: "active" }, { customerstatus: "non active", lastcompletedjourney: "lyl" }]) {
      const d = run(base({ pmd, series: [series({ type: "free", tier: [] })], masters: [], myPlaylists: [] }));
      expect(d.summary).toMatchObject({ access: "free_series", restricted: false });
      expect(d.items[0]).toMatchObject({ free: true, accessBy: "free", eligibleNow: true });
      expect(d.items[0].configIssues.map((i) => i.code)).not.toContain("series_no_tier");
      expect(d.summary.headline).toContain("open to everyone in the app");
    }
  });

  test("T4: exclusive series without a tier -> no series_no_tier; a normal series without a tier still flagged", () => {
    const codes = (s) => run(base({ series: [s], masters: [], myPlaylists: [] })).items[0].configIssues.map((i) => i.code);
    expect(codes(series({ type: "exclusive", tier: [] }))).not.toContain("series_no_tier");
    expect(codes(series({ type: "Exclusive", tier: [] }))).not.toContain("series_no_tier");
    expect(codes(series({ tier: [] }))).toContain("series_no_tier");
    expect(codes(series({ type: null, tier: [] }))).toContain("series_no_tier");
  });

  test("T4 regression: tier-only access for a non-active participant stays restricted_inactive", () => {
    const d = run(base({ pmd: { customerstatus: "non active", lastcompletedjourney: "lyl", tier: ["T_BIG"] }, masters: [], myPlaylists: [] }));
    expect(d.summary).toMatchObject({ accessIfActive: "eligible_by_tier", access: "restricted_inactive", restricted: true });
  });

  test("conflict: copy deleted while the master is live -> not accessible, delete_out_of_sync reported", () => {
    const d = run(base({ myPlaylists: [copy({ delete: true })] }));
    expect(d.summary.access).not.toBe("via_playlist_active");
    expect(d.items.find((i) => i.kind === "masterPlaylist").configIssues.map((i) => i.code)).toContain("delete_out_of_sync");
  });
});
