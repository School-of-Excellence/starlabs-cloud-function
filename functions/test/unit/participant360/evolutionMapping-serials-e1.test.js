/* global describe, test, expect */
/**
 * #12030 "Sr. No. 2 is not my data, Sr. No. 4 was nil" — evolutionMapping tool fix E1 (2026-12-03).
 *   - summary.serials: the live list as the participant page numbers it (i + 1; #1 POST VIDEO, others PRE VIDEO —
 *     participant-evolution-mapping.component.html:68-73) with a status per serial: ok | empty_url | not_a_url |
 *     belongs_to_other_profile | duplicate_in_list | deleted | not_her_upload, owners, source recording (event).
 *   - Dropbox: evolutionmappingvideo stores the direct link (convertDropboxUrl), participant videos the typed link.
 *   - team actions replace_video / add_video_link / remove_empty_entry, with how to place a video at a serial.
 * Pure projection + one load against the in-memory Firestore. No real project is touched.
 */
const { makeFirestore, installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");
installFirebaseMocks();

const ref = (p) => ({ path: p, id: p.split("/").pop() });
const NOW = new Date("2026-12-02T10:00:00.000Z");
const EM = "In Evolution Mapping Activity";
const RECENT = ts("2026-12-01T04:30:00Z");
const EMx = () => requireFresh("tools/evolutionMapping");
const u = (n) => `https://cdn.example/${n}.mp4`;
const mine = [1, 3, 4].map((n) => ({ id: `v${n}`, profileid: "USHA", title: `Rec ${n}`, videourl: u(n) }));
const pv = [1, 3].map((n) => ({ id: `pv${n}`, profileid: "USHA", title: `Rec ${n}`, videourl: u(n), type: n === 1 ? "post" : "pre", eventref: ref("event collection/evNov"), uploadedby: "TEAM1", uploadedon: ts("2026-11-20T05:00:00Z"), delete: false }));
const token = { id: "t1", queueref: ref("queue generation/q1"), currentstage: EM, stagestatus: "Approved", tokenstatus: "Active" };
const names = new Map([["profile_data/OTHER", { name: "Ravi Kumar" }], ["event collection/evNov", { name: "A&H Evolution Preparation Event - November 2026" }]]);
const P = (list, raw = {}) => EMx().project({
  pmd: {}, profileid: "USHA", videos: mine, participantVideos: pv, tokens: [token], stageLogs: [], names,
  emOwners: [], pvOwners: [], live: { id: "USHA", profileid: "USHA", live: true, lastupdated: RECENT, title: "EM Nov", videolist: list }, ...raw,
}, { now: NOW }).data;

describe("serials (E1)", () => {
  test("ticket scenario: #2 is another participant's video, #4 empty -> both flagged with serial, owner and actions", () => {
    const d = P([u(1), u(99), u(3), ""], { emOwners: [{ id: "x", profileid: "OTHER", videourl: u(99) }] });
    expect(d.summary.serials.map((s) => [s.serial, s.label, s.status])).toEqual([
      [1, "POST VIDEO", "ok"], [2, "PRE VIDEO", "belongs_to_other_profile"], [3, "PRE VIDEO", "ok"], [4, "PRE VIDEO", "empty_url"],
    ]);
    expect(d.summary.serials[1].owners).toEqual([{ profileid: "OTHER", name: "Ravi Kumar", sources: ["evolutionmappingvideo"] }]);
    expect(d.summary.serials[0].source).toMatchObject({ eventname: "A&H Evolution Preparation Event - November 2026", type: "post", uploadedby: "TEAM1" });
    expect(d.summary.listProblems.map((p) => [p.serial, p.status])).toEqual([[2, "belongs_to_other_profile"], [4, "empty_url"]]);
    expect(d.summary.headline).toContain("list problems: #2 another participant's video (Ravi Kumar); #4 empty (no link)");
    const acts = d.summary.teamActions.filter((a) => a.serial);
    expect(acts.map((a) => [a.action, a.serial])).toEqual([["replace_video", 2], ["remove_empty_entry", 4], ["add_video_link", 4]]);
    expect(acts[0].detail).toMatch(/added at the END of the list — then drag it to this position/);
    expect(d.counts).toMatchObject({ serials: 4, listProblems: 2 });
  });

  test("regression: all four hers -> every serial ok, no list problems, headline unchanged", () => {
    const d = P([u(1), u(3), u(4)]);
    expect(d.summary.serials.every((s) => s.status === "ok")).toBe(true);
    expect(d.summary.listProblems).toEqual([]);
    expect(d.summary.headline).not.toContain("list problems");
  });

  test("owner found only in participant videos (typed Dropbox link) matches the direct link in the list", () => {
    const typed = "https://www.dropbox.com/scl/fi/abc/rec.mp4?rlkey=k&dl=0";
    const direct = EMx().directUrl(typed);
    expect(direct).toBe("https://dl.dropboxusercontent.com/scl/fi/abc/rec.mp4?rlkey=k&raw=1");
    const d = P([u(1), direct], { pvOwners: [{ id: "po", profileid: "OTHER", videourl: typed, delete: false }] });
    expect(d.summary.serials[1]).toMatchObject({ status: "belongs_to_other_profile", owners: [{ profileid: "OTHER", sources: ["participant videos"] }] });
  });

  test("not a url / duplicate / not her upload / deleted", () => {
    const d = P([u(1), "abc", u(1), u(77), u(4)], { videos: [...mine.slice(0, 2), { ...mine[2], deleted: true }] });
    expect(d.summary.serials.map((s) => s.status)).toEqual(["ok", "not_a_url", "duplicate_in_list", "not_her_upload", "deleted"]);
    expect(d.summary.teamActions.find((a) => a.serial === 4)).toMatchObject({ action: "replace_video" });
  });

  test("legacy list of video ids / refs resolves to her videos (not 'not a url')", () => {
    const d = P(["v1", ref("evolutionmappingvideo/v3")]);
    expect(d.summary.serials.map((s) => [s.status, s.videourl])).toEqual([["ok", u(1)], ["ok", u(3)]]);
  });

  test("conflicting: url both hers and another profile's -> still flagged; deleted rows of others ignored", () => {
    expect(P([u(1)], { emOwners: [{ profileid: "OTHER", videourl: u(1) }] }).summary.serials[0].status).toBe("belongs_to_other_profile");
    expect(P([u(1)], { emOwners: [{ profileid: "OTHER", videourl: u(1), deleted: true }], pvOwners: [{ profileid: "OTHER", videourl: u(1), delete: true }] }).summary.serials[0].status).toBe("ok");
  });

  test("null / missing: no live doc, no videolist, null entry, no names -> no throw", () => {
    expect(P(undefined).summary.serials).toEqual([]);
    const d = P([null], { names: undefined, participantVideos: undefined });
    expect(d.summary.serials[0]).toMatchObject({ status: "empty_url", videourl: null, source: null });
    expect(EMx().serialsOf({})).toEqual([]);
  });
});

describe("load (E1)", () => {
  test("reads her participant videos and other profiles' rows by url; other owner named", async () => {
    const dbs = {
      default: makeFirestore({
        liveevolutionmapping: { USHA: { profileid: "USHA", live: true, lastupdated: RECENT, videolist: [u(1), u(99), ""] } },
        evolutionmappingvideo: { v1: { profileid: "USHA", title: "Rec 1", videourl: u(1) }, x: { profileid: "OTHER", title: "Theirs", videourl: u(99) } },
        "participant videos": { pv1: { profileid: "USHA", videourl: u(1), eventref: ref("event collection/evNov"), delete: false } },
        profile_data: { OTHER: { name: "Ravi Kumar" } },
        "event collection": { evNov: { name: "A&H Evolution Preparation Event - November 2026" } },
      }),
    };
    installFirebaseMocks({ dbs });
    const d = (await EMx().load("USHA", { now: NOW })).data;
    expect(d.summary.serials.map((s) => s.status)).toEqual(["ok", "belongs_to_other_profile", "empty_url"]);
    expect(d.summary.serials[1].owners[0]).toMatchObject({ profileid: "OTHER", name: "Ravi Kumar" });
    expect(d.summary.serials[0].source.eventname).toBe("A&H Evolution Preparation Event - November 2026");
  });
});
