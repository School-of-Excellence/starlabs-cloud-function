/* global describe, test, expect */
/**
 * #11975 tool fixes P1 / P2 (2026-12-04):
 *   P1 contentLookup series.playback + configIssues episode_no_playable_url / episode_not_hls — what the EiFlix player
 *      can play (episodePlayer.dart:505-512: Publitio HLS, else the episode url; videoUrl is only the upload source).
 *   P2 crashes: the ticket's attachments (files[] written by the app's uploadMedia) — counts and types only.
 * Pure projections. No real project is touched.
 */
const { installFirebaseMocks, makeFirestore, requireFresh, ts } = require("./helpers/fake-firestore");
installFirebaseMocks();

const NOW = new Date("2026-12-04T06:00:00.000Z");

describe("P1 series playback", () => {
  const CL = () => requireFresh("tools/contentLookup");
  const S = { id: "cpi", seriesName: "CPI", tier: [], type: "free", sequence: ["e1", "e2", "e3", "e4"].map((id) => ({ path: `episodes/${id}`, id })) };
  const docs = new Map([
    ["episodes/e1", { title: "One", responsepublitio: { id: "p1" }, convertedtohls: true }],
    ["episodes/e2", { title: "Two", url: "https://x/two.mp4", convertedtohls: false }],
    ["episodes/e3", { title: "Three", videoUrl: "https://storage/three.mp4", convertedtohls: false }],
    ["episodes/e4", null],
  ]);

  test("counts and verdict; issues per episode", () => {
    expect(CL().playbackSummaryOf(S, docs)).toEqual({ episodes: 4, hls: 1, mp4Fallback: 1, none: 1, missing: 1, notFetched: 0, verdict: "some_episodes_broken" });
    const issues = CL().seriesIssues(S, docs, new Map());
    expect(issues.map((i) => [i.code, i.episodeid ?? null])).toEqual([["episode_not_hls", "e2"], ["episode_no_playable_url", "e3"], ["episode_missing", null]]);
    expect(issues[1].detail).toMatch(/source file uploaded: re-convert to HLS/);
  });

  test("verdicts: all HLS, nothing plays, no episodes", () => {
    const one = (ep) => CL().playbackSummaryOf({ sequence: [{ id: "e" }] }, new Map([["episodes/e", ep]])).verdict;
    expect(one({ responsepublitio: { id: "p" } })).toBe("all_hls");
    expect(one({ videoUrl: "v" })).toBe("nothing_plays");
    expect(one({ url: "u" })).toBe("some_not_hls");
    expect(CL().playbackSummaryOf({ sequence: [] }, new Map()).verdict).toBe("no_episodes");
  });
});

describe("P2 ticket attachments", () => {
  const CR = () => requireFresh("tools/crashes");
  test("counts by type, never the URL or file name", () => {
    const a = CR().attachmentsOf({ files: [
      { filename: "Screenshot_2026.png", filetype: "png", fileurl: "https://firebasestorage/secret", mediatype: "image" },
      { filename: "rec.mp4", filetype: "mp4", fileurl: "https://firebasestorage/secret2" },
    ] });
    expect(a).toMatchObject({ count: 2, images: 1, videos: 1, other: 0 });
    expect(a.teamAction).toMatch(/open the ticket's 2 attachments \(1 image, 1 video\) to read the error — the AI cannot see images/);
    expect(JSON.stringify(a)).not.toMatch(/firebasestorage|Screenshot/);
  });
  test("no files -> ask for the error text", () => {
    expect(CR().attachmentsOf({})).toMatchObject({ count: 0 });
    expect(CR().attachmentsOf({ files: null }).teamAction).toMatch(/ask for the exact error text and the video name/);
  });
  test("load with ticketNo: attachments on the complaint's ticket and in the headline", async () => {
    installFirebaseMocks({ dbs: { default: makeFirestore({
      clientissue: { T1: { issueno: 11975, clientid: "P", issue: "error message when opening CPI video", reporteddate: ts("2026-12-03T05:00:00Z"),
        files: [{ filename: "s.jpg", filetype: "jpg", fileurl: "https://firebasestorage/x", mediatype: "image" }] } },
    }) } });
    const d = (await CR().load("P", { now: NOW, ticketNo: "11975" })).data;
    expect(d.summary.match.ticket.attachments).toMatchObject({ count: 1, images: 1 });
    expect(d.summary.headline).toMatch(/ticket has 1 attachment\(s\) — read the error there/);
    expect(JSON.stringify(d)).not.toContain("firebasestorage");
  });
});
