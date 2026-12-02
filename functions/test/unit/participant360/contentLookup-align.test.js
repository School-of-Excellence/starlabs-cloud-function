/* global describe, test, expect, jest, beforeEach */
/**
 * contentLookup (#11646 follow-ups): big level names in howToUnlock, access decided from the participant's COPIES
 * per content type (aligned with recommendation.reconcile), assigned_not_copied, copy expiry, participant status.
 */
const { makeFirestore, installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");

installFirebaseMocks();
const ref = (p) => ({ path: p, id: p.split("/").pop() });
const NOW = new Date("2026-11-18T10:00:00.000Z");
const FUT = ts("2026-12-05T00:00:00Z"), LATER = ts("2027-01-31T00:00:00Z"), PAST = ts("2026-11-01T00:00:00Z");
const Q = "Mega Consultation Masterclass";

const master = (o = {}) => ({ id: "m1", _path: "buffermix archive/m1", title: "July 2026 - Mega Consultation Masterclass", profileid: ["P1"],
  expiredate: LATER, eiflix: [ref("series/s1")], solarvoice: [ref("solar voice playlist/sv1")], generalcontent: [], ...o });
const copy = (o = {}) => ({ id: "c1", profileid: "P1", type: "eiflix", title: "July 2026 - Mega Consultation Masterclass", list: [ref("series/s1")],
  bufferdocref: ref("buffermix archive/m1"), date: ts("2026-11-10T00:00:00Z"), expiredate: FUT, ...o });
const base = (o = {}) => ({ profileid: "P1", pmd: { customerstatus: "active", activejourney: "lyl" }, rules: [], tiers: new Map(), bigLevels: [],
  series: [], masters: [master()], myPlaylists: [copy()], analytics: [], docs: new Map(), ...o });
const run = (raw, opts = {}) => requireFresh("tools/contentLookup").project(raw, { now: NOW, contentName: Q, ...opts }).data;

describe("access from the participant's copies", () => {
  test("live copy -> via_playlist_active; expiry and daysLeft from the COPY, not the master", () => {
    const d = run(base());
    expect(d.summary).toMatchObject({ access: "via_playlist_active", expiresOn: "2026-12-05T00:00:00.000Z", lastDayIst: "2026-12-05", daysLeft: 18 });
    const m = d.items.find((i) => i.kind === "masterPlaylist");
    expect(m).toMatchObject({ accessibleNow: true, accessUntil: "2026-12-05T00:00:00.000Z", missingCopyTypes: ["solarvoice"] });
    expect(m.configIssues.find((i) => i.code === "assignment_not_fanned_out")).toMatchObject({ types: ["solarvoice"] });
    expect(m.configIssues.find((i) => i.code === "assignment_not_fanned_out").detail).toMatch(/no copy of its solarvoice content/);
  });
  test("assigned, master live, NO copy -> assigned_not_copied + create_missing_copy (was wrongly 'active' before)", () => {
    const d = run(base({ myPlaylists: [] }));
    expect(d.summary.access).toBe("assigned_not_copied");
    expect(d.summary.expiresOn).toBeNull();
    expect(d.summary.teamActions.find((a) => a.action === "create_missing_copy")).toMatchObject({ id: "m1", types: ["eiflix", "solarvoice"] });
  });
  test("copy expired while the master is still live -> via_playlist_expired, extend with the copy's date", () => {
    const d = run(base({ myPlaylists: [copy({ expiredate: PAST })] }));
    expect(d.summary.access).toBe("via_playlist_expired");
    expect(d.summary.teamActions.find((a) => a.action === "extend_playlist")).toMatchObject({ expiredate: "2026-11-01T00:00:00.000Z" });
  });
  test("deleted copy is not access; not assigned and no copy -> locked", () => {
    expect(run(base({ myPlaylists: [copy({ delete: true })] })).summary.access).not.toBe("via_playlist_active");
    expect(run(base({ masters: [master({ profileid: [] })], myPlaylists: [] })).summary.access).toBe("locked");
  });
  test("aligned with recommendation: same master + copies give the same missing types", () => {
    const CL = requireFresh("tools/contentLookup"), R = requireFresh("tools/recommendation");
    const fromCl = CL.missingCopyTypes(master(), [copy()], true);
    const fromR = R.reconcile([copy()], [{ ...master(), id: "m1" }], "P1", NOW).missing.map((x) => x.type);
    expect(fromCl).toEqual(fromR);
  });
  test("series inPlaylists: hasCopy only for a live EiFlix copy", () => {
    const S1 = { id: "s1", _path: "series/s1", seriesName: "Mega Consultation Masterclass", tier: [], sequence: [] };
    const d = run(base({ series: [S1], myPlaylists: [copy({ type: "solarvoice" })] }));
    const s = d.items.find((i) => i.kind === "series");
    expect(s.inPlaylists[0]).toMatchObject({ masterid: "m1", hasCopy: false, copyLive: false });
  });
});

describe("participant status (inactive participants keep tiers from lastcompletedjourney)", () => {
  test("active", () => {
    expect(run(base()).summary.participant).toEqual({ customerstatus: "active", isActive: true, activejourney: "lyl", lastcompletedjourney: null, tierJourneySource: "activejourney" });
  });
  // T4 (2026-12-02): the app keeps a live recommended playlist open whatever the status (eiflixHome.dart:843-860)
  test("non active + live app-visible playlist -> via_playlist_active, NOT restricted", () => {
    const d = run(base({ pmd: { customerstatus: "non active", lastcompletedjourney: "lyl" } }));
    expect(d.summary).toMatchObject({ access: "via_playlist_active", accessIfActive: "via_playlist_active", restricted: false,
      participant: { isActive: false, tierJourneySource: "lastcompletedjourney" } });
    expect(d.summary.headline).not.toMatch(/restricted_inactive|restart the journey/);
  });
  test("non active + only an expired playlist: restricted_inactive, underlying verdict kept in accessIfActive, headline says restart", () => {
    const d = run(base({ pmd: { customerstatus: "non active", lastcompletedjourney: "lyl" }, myPlaylists: [copy({ expiredate: PAST })] }));
    expect(d.summary).toMatchObject({ access: "restricted_inactive", accessIfActive: "via_playlist_expired", restricted: true });
    expect(d.summary.headline).toMatch(/access restricted_inactive .*\(would be via_playlist_expired if active\) · participant non active, last journey lyl — restart the journey/);
  });
  test("restricted: no access team actions (grant / copy / extend / tier), setup fixes still listed", () => {
    const d = run(base({ pmd: { customerstatus: "non active", lastcompletedjourney: "lyl" }, myPlaylists: [] }));
    expect(d.summary.accessIfActive).toBe("assigned_not_copied");
    const acts = d.summary.teamActions.map((a) => a.action);
    expect(acts).not.toContain("create_missing_copy");
    expect(acts.every((a) => a === "fix_content_config")).toBe(true);
  });
  test("unknown status (no customerstatus) is not restricted; nothing matched stays not_found", () => {
    expect(run(base({ pmd: {} })).summary).toMatchObject({ access: "via_playlist_active", restricted: false });
    expect(run(base({ pmd: { customerstatus: "non active" }, masters: [], myPlaylists: [] })).summary.access).toBe("not_found");
  });
});

describe("eiflixAccess: same restriction", () => {
  const raw = (pmd) => ({ pmd: { tier: ["T1"], activejourney: null, lastcompletedjourney: "ftm", consumedproducts: ["cpm"], ...pmd },
    rules: [{ id: "r", tierid: "T1", tieraccessby: "product", productaccess: { ftm: [{ productid: "cpm", count: 2 }] } }],
    tiers: new Map([["T1", { id: "T1", tier: "uP" }]]), series: [], analytics: [], playlists: [{ id: "p", title: "Old", list: [], expiredate: ts("2026-10-01T00:00:00Z") }] });
  test("non active: eiflixRestricted, headline first, no team actions", () => {
    const d = requireFresh("tools/eiflixAccess").project(raw({ customerstatus: "non active" }), { now: NOW }).data;
    expect(d.summary).toMatchObject({ eiflixRestricted: true, participant: { isActive: false }, teamActions: [] });
    expect(d.summary.headline).toMatch(/^EiFlix RESTRICTED — participant non active, last journey/);
  });
  test("active: not restricted, team actions as before", () => {
    const d = requireFresh("tools/eiflixAccess").project(raw({ customerstatus: "active" }), { now: NOW }).data;
    expect(d.summary.eiflixRestricted).toBe(false);
    expect(d.summary.teamActions.map((a) => a.action)).toContain("extend_playlist");
  });
});

describe("howToUnlock big level names", () => {
  const S1 = { id: "s1", _path: "series/s1", seriesName: "Mega Consultation Masterclass", tier: [ref("tier/T9")], sequence: [] };
  const rules = [{ id: "r1", tierid: "T9", tieraccessby: "biglevel", biglevel: [{ atcmodel: "x", biglevelid: [ref("biglevel/L3"), ref("biglevel/L4")] }] }];
  test("project: names from biglevel docs, ids kept, unknown id falls back to the id", () => {
    const docs = new Map([["biglevel/L3", { name: "Level 3 – Breakthrough" }]]);
    const d = run(base({ series: [S1], rules, docs, masters: [], myPlaylists: [] }));
    const req = d.items[0].howToUnlock[0].requirements[0];
    expect(req).toMatchObject({ biglevelids: ["L3", "L4"], biglevels: ["Level 3 – Breakthrough", "L4"], met: false });
  });
  let dbs;
  beforeEach(() => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    dbs = { default: makeFirestore({
      "participant metadata": { P1: { customerstatus: "active", activejourney: "lyl", tier: [] } },
      "tier access config": { r1: rules[0] }, series: { s1: S1 }, biglevel: { L3: { level: "Level 3" }, L4: { name: "Level 4" } },
    }) };
    installFirebaseMocks({ dbs });
  });
  test("load fetches the biglevel docs named by the rules", async () => {
    const d = (await requireFresh("tools/contentLookup").load("P1", { now: NOW, contentName: Q })).data;
    expect(d.items[0].howToUnlock[0].requirements[0].biglevels).toEqual(["Level 3", "Level 4"]);
  });
});
