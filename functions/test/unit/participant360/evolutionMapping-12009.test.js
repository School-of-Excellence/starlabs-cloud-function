/* global describe, test, expect */
/**
 * #12009 "make my Evolution Mapping videos available" — evolutionMapping tool fix T11 (2026-12-02).
 *   - live_not_saved: videos in videolist but live null / missing (Live Evolution Mapping "Make" mode hides the Live
 *     toggle and saves live: null) -> switch_live_on
 *   - summary.page.wouldShow: the participant WEB page needs the token in the stage with stagestatus "Approved" and
 *     tokenstatus "Active" (participant-evolution-mapping.component.ts:136-141)
 *   - dataChecks: liveDocMissingProfileid (CF-stamped doc), deletedVideosStillLive
 * Pure projection only. No real project is touched.
 */
const { installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");
installFirebaseMocks();

const ref = (p) => ({ path: p, id: p.split("/").pop() });
const NOW = new Date("2026-12-02T10:00:00.000Z");
const EM = "In Evolution Mapping Activity";
const VIDEOS = [
  { id: "v1", title: "Part 1", videourl: "https://cdn.example/v1.mp4", created: ts("2026-11-28T00:00:00Z") },
  { id: "v2", title: "Part 2", videourl: "https://cdn.example/v2.mp4", created: ts("2026-11-28T00:00:00Z"), deleted: true },
];
const token = (o = {}) => ({ id: "t1", queueref: ref("queue generation/q1"), currentstage: EM, stagestatus: "Approved", tokenstatus: "Active", ...o });
const P = (raw) => requireFresh("tools/evolutionMapping").project({ pmd: {}, videos: VIDEOS, tokens: [token()], stageLogs: [], ...raw }, { now: NOW }).data;
const RECENT = ts("2026-12-01T04:30:00Z"); // window open until 3 Dec 10:00 IST

describe("live_not_saved", () => {
  test("ticket scenario: CF-stamped doc, made live in Make mode -> videolist set, live null -> live_not_saved + switch_live_on", () => {
    const d = P({ live: { id: "P1", lastupdated: RECENT, live: null, title: "EM Dec", videolist: ["https://cdn.example/v1.mp4"] } });
    expect(d.summary.access.state).toBe("live_not_saved");
    expect(d.summary.teamActions.map((a) => a.action)).toContain("switch_live_on");
    expect(d.summary.teamActions.find((a) => a.action === "switch_live_on").detail).toMatch(/Live toggle is hidden in Make mode/);
    expect(d.summary.headline).toMatch(/^Evolution Mapping videos LISTED \(1 video\) but NOT live/);
    expect(d.summary.page.wouldShow).toBe(false);
    expect(d.summary.dataChecks.liveDocMissingProfileid).toBe(true);
  });

  test("live missing (undefined) with videos -> live_not_saved too; empty videolist -> not_made_live", () => {
    expect(P({ live: { id: "P1", lastupdated: RECENT, videolist: ["https://cdn.example/v1.mp4"] } }).summary.access.state).toBe("live_not_saved");
    expect(P({ live: { id: "P1", lastupdated: RECENT, videolist: [] } }).summary.access.state).toBe("not_made_live");
    expect(P({ live: { id: "P1", lastupdated: RECENT } }).summary.access.state).toBe("not_made_live");
  });

  test("regression: live true stays available; live false after the window stays window_expired", () => {
    expect(P({ live: { id: "P1", profileid: "P1", live: true, lastupdated: RECENT, videolist: ["https://cdn.example/v1.mp4"] } }).summary.access.state).toBe("available");
    expect(P({ live: { id: "P1", live: false, lastupdated: ts("2026-11-20T00:00:00Z"), videolist: ["https://cdn.example/v1.mp4"] } }).summary.access.state).toBe("window_expired");
  });
});

describe("page.wouldShow (participant web page, not the Flutter app)", () => {
  const live = { id: "P1", profileid: "P1", live: true, lastupdated: RECENT, videolist: ["https://cdn.example/v1.mp4"] };

  test("token Approved + Active in the stage and videos available -> wouldShow", () => {
    const d = P({ live });
    expect(d.summary.page).toMatchObject({ wouldShow: true, blockers: [] });
    expect(d.summary.page.where).toMatch(/web page .* not the Flutter app/);
  });

  test("stagestatus not Approved / tokenstatus not Active -> blocked, said in the headline, check_queue_token", () => {
    const d = P({ live, tokens: [token({ stagestatus: "Pending", tokenstatus: "Hold" })] });
    expect(d.summary.page.wouldShow).toBe(false);
    expect(d.summary.page.blockers).toEqual(['token stagestatus is Pending, not "Approved"', 'token tokenstatus is Hold, not "Active"']);
    expect(d.summary.headline).toContain("the participant page will NOT show them");
    expect(d.summary.teamActions.map((a) => a.action)).toContain("check_queue_token");
  });

  test("missing stagestatus / no token in the stage -> blocked with the reason", () => {
    expect(P({ live, tokens: [token({ stagestatus: undefined })] }).summary.page.blockers).toEqual(['token stagestatus is empty, not "Approved"']);
    const d = P({ live, tokens: [token({ currentstage: "Scope Enhancement" })] });
    expect(d.summary.page.blockers[0]).toBe('her token is not in "In Evolution Mapping Activity" (current stage "Scope Enhancement")');
  });

  test("no data at all -> page present in the empty envelope, not showing", () => {
    const d = requireFresh("tools/evolutionMapping").project({}, { now: NOW }).data;
    expect(d.summary.page).toMatchObject({ wouldShow: false });
  });
});

describe("dataChecks", () => {
  test("a deleted video still in the live list is flagged and gets check_video_list", () => {
    const d = P({ live: { id: "P1", profileid: "P1", live: true, lastupdated: RECENT, videolist: ["https://cdn.example/v1.mp4", "https://cdn.example/v2.mp4"] } });
    expect(d.summary.dataChecks).toEqual({ liveDocMissingProfileid: false, deletedVideosStillLive: [{ id: "v2", title: "Part 2" }] });
    expect(d.summary.headline).toContain("1 deleted video still in the live list");
    expect(d.summary.teamActions.find((a) => a.action === "check_video_list").detail).toMatch(/Part 2/);
  });

  test("profileid present -> no flag; empty string -> flagged; no live doc -> not flagged", () => {
    const base = { id: "P1", live: true, lastupdated: RECENT, videolist: [] };
    expect(P({ live: { ...base, profileid: "P1" } }).summary.dataChecks.liveDocMissingProfileid).toBe(false);
    expect(P({ live: { ...base, profileid: "" } }).summary.dataChecks.liveDocMissingProfileid).toBe(true);
    expect(P({ live: null, videos: VIDEOS }).summary.dataChecks.liveDocMissingProfileid).toBe(false);
  });
});
