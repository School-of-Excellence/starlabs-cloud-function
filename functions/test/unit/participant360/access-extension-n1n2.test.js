/* global describe, test, expect */
/**
 * #11956 tool fixes N1 / N2 (2026-12-04):
 *   N1 purchase summary.extension — the journey an app-access extension applies to (Angular Participant Intelligence ->
 *      Extend subscription), whether one was applied (extendreason / subscription extend log), whether it would make
 *      her active again (customerstatus rule: one live journey, no completed / cancelled ones), teamAction.
 *   N2 eiflixAccess watchableNow / lockedWhileRestricted — as the app decides (episode.dart:101-108).
 * Fake Firestore only. No real project is touched.
 */
const { installFirebaseMocks, makeFirestore, requireFresh, ts } = require("./helpers/fake-firestore");
installFirebaseMocks();

const ref = (p) => ({ path: p, id: p.split("/").pop() });
const NOW = new Date("2026-12-04T06:00:00.000Z");
const PU = () => requireFresh("tools/purchase");
const pjp = (o = {}) => ({ id: "J1", profileid: "P", journeyref: ref("journey/cpm"), journeystatus: "completed", subscriptionstart: ts("2025-12-01T00:00:00Z"), subscriptionend: ts("2026-11-30T18:29:00Z"), participantproducts: [], ...o });

describe("N1 extensionOf", () => {
  const ext = (pjps, pmd, logs = []) => PU().extensionOf(pjps, logs, pmd, NOW);

  test("ticket scenario: subscription ended, completed by the expiry job, no extension -> apply it in Participant Intelligence", () => {
    const e = ext([pjp()], { customerstatus: "non active" });
    expect(e).toMatchObject({ participantjourneyproductid: "J1", expired: true, completedAfterEnd: true, applied: false, wouldBeActiveAfterExtension: true, notActiveReason: null, customerstatus: "non active" });
    expect(e.teamAction).toMatch(/^extension needs approval; apply it in Participant Intelligence → Extend subscription .* tell her only after customerstatus shows active$/);
  });

  test("another completed journey -> an extension would NOT make her active (warning)", () => {
    const e = ext([pjp(), pjp({ id: "J0", subscriptionend: ts("2024-11-30T18:29:00Z") })], { customerstatus: "none" });
    expect(e).toMatchObject({ participantjourneyproductid: "J1", wouldBeActiveAfterExtension: false });
    expect(e.notActiveReason).toMatch(/1 other completed \/ cancelled and 0 other live journey/);
    expect(e.teamAction).toMatch(/WARNING: she has 1 other completed/);
  });

  test("extension applied: extendreason + log row -> applied, previous end from the log", () => {
    const e = ext([pjp({ journeystatus: "ongoing", subscriptionend: ts("2027-01-30T18:29:00Z"), extendreason: "missed videos" })], { customerstatus: "active" },
      [{ docid: "J1", subscriptionend: ts("2026-11-30T18:29:00Z"), extendreason: "missed videos" }, { docid: "OTHER", subscriptionend: ts("2020-01-01T00:00:00Z") }]);
    expect(e).toMatchObject({ applied: true, expired: false, extendreason: "missed videos", previousEnds: ["2026-11-30T18:29:00.000Z"] });
    expect(e.teamAction).toMatch(/subscription runs until 2027-01-30|extension applied/);
  });

  test("still active and not ended -> no extension needed; cancelled / no end date ignored", () => {
    expect(ext([pjp({ journeystatus: "ongoing", subscriptionend: ts("2027-03-01T00:00:00Z") })], { customerstatus: "active" }).teamAction).toMatch(/no extension needed/);
    expect(ext([pjp({ journeystatus: "cancelled" }), pjp({ id: "J2", subscriptionend: null })], {})).toBeNull();
  });

  test("project: summary.extension + headline", () => {
    const d = PU().project({ pmd: { customerstatus: "non active", lastcompletedjourney: "cpm" }, pjps: [pjp()], psps: [], names: new Map() }, { now: NOW }).data;
    expect(d.summary.extension).toMatchObject({ applied: false, expired: true });
    expect(d.summary.headline).toMatch(/subscription ended 2026-11-30; extension none on record/);
  });

  test("load reads subscription extend log by profileid", async () => {
    installFirebaseMocks({ dbs: { default: makeFirestore({
      "participant metadata": { P: { customerstatus: "active" } },
      participantjourneyproduct: { J1: (({ id, ...rest }) => rest)(pjp({ journeystatus: "ongoing", subscriptionend: ts("2027-01-30T18:29:00Z"), extendreason: "missed videos" })) },
      "subscription extend log": { L1: { profileid: "P", docid: "J1", subscriptionend: ts("2026-11-30T18:29:00Z"), extendreason: "missed videos" } },
    }) } });
    const d = (await PU().load("P", { now: NOW })).data;
    expect(d.summary.extension).toMatchObject({ applied: true, previousEnds: ["2026-11-30T18:29:00.000Z"] });
  });
});

describe("N2 eiflixAccess watchableNow", () => {
  const EA = () => requireFresh("tools/eiflixAccess");
  const tiers = new Map([["T_CPM", { id: "T_CPM", tier: "CPM Tier" }]]);
  const S_A = { id: "s_a", seriesName: "CPM Feb'20", tier: [ref("tier/T_CPM")], sequence: [] };
  const S_B = { id: "s_b", seriesName: "CPM Sep'22", tier: [ref("tier/T_CPM")], sequence: [] };
  const S_FREE = { id: "s_free", seriesName: "Welcome", type: "free", tier: [], sequence: [] };
  const live = { id: "pl", title: "Reframing", date: ts("2026-11-25T00:00:00Z"), expiredate: ts("2026-12-20T18:30:00Z"), list: [ref("series/s_b")] };
  const run = (pmd) => EA().project({ rules: [], tiers, bigLevels: [], analytics: [], names: new Map(), episodes: new Map(), series: [S_A, S_B, S_FREE], playlists: [live], pmd }, { now: NOW }).data;
  const ser = (d, id) => d.items.find((i) => i.kind === "series" && i.seriesid === id);

  test("ticket scenario: non active -> tier series locked unless in a live playlist; free open; headline says never list them", () => {
    const d = run({ customerstatus: "non active", lastcompletedjourney: "cpm", tier: ["T_CPM"] });
    expect(ser(d, "s_a")).toMatchObject({ watchableNow: false, lockedWhileRestricted: true });
    expect(ser(d, "s_b")).toMatchObject({ watchableNow: true, inLivePlaylist: true, lockedWhileRestricted: false });
    expect(ser(d, "s_free")).toMatchObject({ watchableNow: true });
    expect(d.summary.watchableNowNames.sort()).toEqual(["CPM Sep'22", "Welcome"]);
    expect(d.summary.lockedWhileRestrictedNames).toEqual(["CPM Feb'20"]);
    expect(d.summary.headline).toMatch(/1 tier series LOCKED while not active \(never list them as available\) · watchable now: 2/);
  });

  test("active -> tier series watchable, nothing locked", () => {
    const d = run({ customerstatus: "active", activejourney: "cpm", tier: ["T_CPM"] });
    expect(d.summary.lockedWhileRestrictedNames).toEqual([]);
    expect(d.summary.watchableNowNames.sort()).toEqual(["CPM Feb'20", "CPM Sep'22", "Welcome"]);
    expect(d.summary.headline).not.toMatch(/LOCKED while not active/);
  });
});
