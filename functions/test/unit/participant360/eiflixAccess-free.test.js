/* global describe, test, expect */
/**
 * #11716 / #11646 — eiflixAccess tool fix T5 (2026-12-02).
 *   - free series (series.type "free") are open to everyone in the app (eiflixHome.dart:843-860): loaded even when no
 *     tier unlocks them, eligibleNow with accessBy "free", still listed as open while the participant is restricted
 *   - TIER_FIX_HOW warns that saving a tier rule re-runs everyone WITHOUT B!G levels (eiflix-tier.js:222)
 *   - playlistsShownInApp / playlistsHiddenByAppDateWindow follow recommendation.appViewOf
 * Pure projection + load() against the in-memory fake Firestore. No real project is touched.
 */
const { installFirebaseMocks, makeFirestore, requireFresh, ts } = require("./helpers/fake-firestore");
installFirebaseMocks();

const ref = (p) => ({ path: p, id: p.split("/").pop() });
const NOW = new Date("2026-12-02T06:00:00.000Z");
const EA = () => requireFresh("tools/eiflixAccess");
const tiers = new Map([["T_UP", { id: "T_UP", tier: "uP Tier" }]]);
const S_TIER = { id: "s_tier", seriesName: "uP Foundations", tier: [ref("tier/T_UP")], sequence: [] };
const S_FREE = { id: "s_free", seriesName: "Welcome to EiFlix", type: "free", tier: [], sequence: [] };
const S_EXCL = { id: "s_excl", seriesName: "Inner Circle", type: "exclusive", tier: [], sequence: [] };
const run = (raw) => EA().project({ rules: [], tiers, bigLevels: [], analytics: [], playlists: [], names: new Map(), episodes: new Map(), ...raw }, { now: NOW }).data;
const ser = (d, id) => d.items.find((i) => i.kind === "series" && i.seriesid === id);

describe("T5 free series", () => {
  test("active participant: free series eligible by 'free', tier series by tier, exclusive not eligible", () => {
    const d = run({ pmd: { customerstatus: "active", activejourney: "J1", tier: ["T_UP"] }, series: [S_TIER, S_FREE, S_EXCL] });
    expect(ser(d, "s_free")).toMatchObject({ free: true, accessBy: "free", eligibleNow: true, seriesType: "free" });
    expect(ser(d, "s_tier")).toMatchObject({ free: false, accessBy: "tier", eligibleNow: true });
    expect(ser(d, "s_excl")).toMatchObject({ free: false, accessBy: null, eligibleNow: false });
    expect(d.summary.freeSeriesNames).toEqual(["Welcome to EiFlix"]);
    expect(d.summary.openWhileRestricted).toBeNull();
  });

  test("ticket scenario: non-active participant -> RESTRICTED, but the free series and live playlists are said to stay open", () => {
    const d = run({ pmd: { customerstatus: "non active", lastcompletedjourney: "J1", tier: ["T_UP"] }, series: [S_TIER, S_FREE],
      playlists: [{ id: "p1", title: "Mega Mix", date: ts("2026-11-25T00:00:00Z"), expiredate: ts("2026-12-20T18:30:00Z"), list: [] }] });
    expect(d.summary.eiflixRestricted).toBe(true);
    expect(d.summary.headline).toMatch(/^EiFlix RESTRICTED — participant non active, last journey J1; restart the journey to regain access \(still open in the app: 1 free series, 1 live recommended playlist\)/);
    expect(d.summary.openWhileRestricted).toEqual({ freeSeries: ["Welcome to EiFlix"], livePlaylists: ["Mega Mix"] });
  });

  test("non-active with nothing free and no live playlist -> plain restricted headline", () => {
    const d = run({ pmd: { customerstatus: "non active", lastcompletedjourney: "J1", tier: ["T_UP"] }, series: [S_TIER] });
    expect(d.summary.headline).toMatch(/restart the journey to regain access( ·|$)/);
    expect(d.summary.headline).not.toContain("still open in the app");
  });

  test("missing / odd type values are not free", () => {
    const d = run({ pmd: { customerstatus: "active", tier: [] }, series: [{ ...S_FREE, id: "a", type: null }, { ...S_FREE, id: "b", type: "FREE" }, { ...S_FREE, id: "c", type: undefined }] });
    expect(["a", "b", "c"].map((id) => ser(d, id).free)).toEqual([false, true, false]);
  });
});

describe("T5 app-visible playlists", () => {
  test("old-dated, not expired playlist counts as hidden by the app's date window, not as shown", () => {
    const d = run({ pmd: { customerstatus: "active", tier: [] }, series: [], playlists: [
      { id: "old", title: "Old", date: ts("2026-08-01T00:00:00Z"), expiredate: ts("2027-01-30T18:30:00Z"), list: [] },
      { id: "new", title: "New", date: ts("2026-11-20T00:00:00Z"), expiredate: ts("2027-01-30T18:30:00Z"), list: [] },
    ] });
    expect(d.summary).toMatchObject({ playlistsActive: 2, playlistsShownInApp: 1, playlistsHiddenByAppDateWindow: 1 });
  });
});

describe("T5 tier fix warning", () => {
  test("TIER_FIX_HOW warns about the bulk re-run dropping B!G-level tiers; correct_tier carries it", () => {
    const E = EA();
    expect(E.TIER_FIX_HOW).toMatch(/No screen sets one participant's tier/);
    expect(E.TIER_FIX_HOW).toMatch(/saving a tier rule re-runs the tier for EVERY participant, and that bulk run ignores B!G levels \(eiflix-tier\.js:222/);
    expect(E.TIER_FIX_HOW).toMatch(/check with tech before editing a rule/);
  });
});

describe("T5 load", () => {
  test("loads free series that no tier unlocks, once each", async () => {
    installFirebaseMocks({ dbs: { default: makeFirestore({
      "participant metadata": { P1: { customerstatus: "active", activejourney: "J1", tier: ["T_UP"] } },
      tier: { T_UP: { id: "T_UP", tier: "uP Tier" } },
      series: {
        s_tier: { seriesName: "uP Foundations", tier: [ref("tier/T_UP")], sequence: [] },
        s_free: { seriesName: "Welcome to EiFlix", type: "free", tier: [], sequence: [] },
        s_both: { seriesName: "Free and tiered", type: "free", tier: [ref("tier/T_UP")], sequence: [] },
        s_other: { seriesName: "Locked", tier: [ref("tier/T_X")], sequence: [] },
      },
    }) } });
    const r = await require("../../../components/participant360/tools/eiflixAccess").load("P1", { now: NOW });
    const ids = r.data.items.filter((i) => i.kind === "series").map((i) => i.seriesid).sort();
    expect(ids).toEqual(["s_both", "s_free", "s_tier"]);
    expect(r.data.summary.freeSeriesNames.sort()).toEqual(["Free and tiered", "Welcome to EiFlix"]);
  });
});
