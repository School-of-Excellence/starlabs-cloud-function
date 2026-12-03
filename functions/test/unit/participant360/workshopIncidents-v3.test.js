/* global describe, test, expect */
/**
 * workshopIncidents tool V3 (#12081, 2026-12-03): other participants' tickets naming the workshop / about playback,
 * and lesson-video viewers, for one IST day against the day before. COUNTS ONLY.
 * Fake Firestore only. No real project is touched.
 */
const { makeFirestore, installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");
installFirebaseMocks();

const ref = (p) => ({ path: p, id: p.split("/").pop() });
const NOW = new Date("2026-12-03T06:00:00.000Z"); // 11:30 IST on 3 Dec
const WI = () => requireFresh("tools/workshopIncidents");
const config = { id: "wh", detailpage: { title: "Winning hearts for Legendary Leadership" }, challenges: [{ challenges: [
  { type: "video", contentref: ref("episodes/e1") }, { type: "video", contentref: ref("episodes/e2") },
] }] };
const tickets = () => [
  { clientid: "P", issue: "Winning hearts videos buffering", reporteddate: ts("2026-12-03T04:00:00Z") }, // own
  { clientid: ref("profile_data/Q1"), issue: "Winning Heart legendary workshop video keeps loading", reporteddate: ts("2026-12-03T03:00:00Z") },
  { clientid: "Q2", issue: "Leadership winning session stuck", reporteddate: ts("2026-12-02T20:00:00Z") }, // 3 Dec 01:30 IST
  { clientid: "Q3", issue: "Payment failed", reporteddate: ts("2026-12-02T10:00:00Z") }, // day before
  { clientid: "Q4", issue: "Winning hearts certificate", reporteddate: ts("2026-12-01T10:00:00Z") }, // outside window
];
const play = (who, id, at, secs = 60) => ({ profileid: who, videoid: id, logdate: ts(at), totaltimespend: secs });
const plays = () => [
  play("A", "e1", "2026-12-02T05:00:00Z"), play("B", "e1", "2026-12-02T06:00:00Z"), play("C", "e2", "2026-12-02T07:00:00Z"), play("D", "e2", "2026-12-02T08:00:00Z"),
  play("P", "e1", "2026-12-03T04:00:00Z", 20),
  play("Z", "other", "2026-12-03T04:00:00Z"),
];

describe("helpers", () => {
  test("istDayWindow: plain day = IST midnight to midnight; default = today in IST", () => {
    expect(WI().istDayWindow("2026-12-03", NOW)).toEqual({ day: "2026-12-03", start: Date.parse("2026-12-02T18:30:00Z"), end: Date.parse("2026-12-03T18:30:00Z") });
    expect(WI().istDayWindow(undefined, new Date("2026-12-02T19:00:00Z")).day).toBe("2026-12-03");
    expect(WI().istDayWindow("junk", NOW).day).toBe("2026-12-03");
  });
  test("title words and matching need 2 words (singular/plural tolerant)", () => {
    const w = WI().titleWordsOf("Winning hearts for Legendary Leadership");
    expect(w).toEqual(["winning", "heart", "legendary", "leadership"]);
    expect(WI().namesWorkshop("winning heart workshop", w)).toBe(true);
    expect(WI().namesWorkshop("winning the lottery", w)).toBe(false);
    expect(WI().namesWorkshop("anything", [])).toBe(false);
  });
});

describe("project", () => {
  const run = (raw = {}, o = {}) => WI().project({ configs: [config], tickets: tickets(), plays: plays(), ...raw }, { now: NOW, profileid: "P", ...o }).data;

  test("ticket scenario: other reports today -> escalate as common issue; own ticket kept apart; counts only", () => {
    const d = run();
    const w = d.summary.workshops[0];
    expect(w.tickets).toEqual({
      day: { total: 2, namesWorkshop: 2, playback: 2, namesWorkshopAndPlayback: 2 },
      previousDay: { total: 1, namesWorkshop: 0, playback: 0, namesWorkshopAndPlayback: 0 },
      thisParticipant: 1,
    });
    expect(w.plays).toEqual({ day: { participants: 1, plays: 1, secondsWatched: 20 }, previousDay: { participants: 4, plays: 4, secondsWatched: 240 } });
    expect(w.verdict).toBe("other_reports");
    expect(w.reasons.join(" ")).toMatch(/2 other ticket\(s\) today name this workshop .*lesson viewers fell from 4 to 1/);
    expect(w.teamAction).toMatch(/escalate to the Tech Team/);
    expect(d.summary.headline).toMatch(/^"Winning hearts for Legendary Leadership" on 2026-12-03 \(IST\): other reports/);
    const json = JSON.stringify(d);
    for (const s of ["Q1", "Q2", "Payment", "keeps loading"]) expect(json).not.toContain(s);
  });

  test("no other tickets but viewers halved -> plays_dropped; nothing -> no_other_reports", () => {
    expect(run({ tickets: [] }).summary.workshops[0].verdict).toBe("plays_dropped");
    const d = run({ tickets: [], plays: [] });
    expect(d.summary.workshops[0]).toMatchObject({ verdict: "no_other_reports", reasons: [] });
    expect(d.summary.workshops[0].teamAction).toMatch(/workshopVideos/);
  });

  test("a chosen earlier day moves the window", () => {
    const w = run({}, { day: "2026-12-02" }).summary.workshops[0];
    expect(w.plays.day.participants).toBe(4);
    expect(w.tickets.day.total).toBe(1);
  });

  test("no workshop -> clear empty envelope", () => {
    expect(WI().project({ configs: [] }, { now: NOW, workshop: "nope" }).data.summary.headline).toBe('No workshop matches "nope".');
  });
});

describe("load (fake Firestore)", () => {
  test("reads tickets by date range and lesson plays by videoid", async () => {
    const seed = {
      workshopconfiguration: { wh: { detailpage: config.detailpage, challenges: config.challenges } },
      clientissue: Object.fromEntries(tickets().map((t, i) => [`t${i}`, t])),
      "content analytics": Object.fromEntries(plays().map((p, i) => [`a${i}`, p])),
    };
    installFirebaseMocks({ dbs: { default: makeFirestore(seed) } });
    const d = (await WI().load("P", { now: NOW, workshop: "winning hearts" })).data;
    expect(d.summary.workshops[0]).toMatchObject({ workshopid: "wh", lessonVideos: 2, verdict: "other_reports" });
    expect(d.summary.workshops[0].plays.previousDay.participants).toBe(4);
  });
});
