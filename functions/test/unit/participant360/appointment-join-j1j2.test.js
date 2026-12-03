/* global describe, test, expect */
/**
 * appointment tool fixes J1 / J2 (#12091, 2026-12-03):
 *   J1 join details — platform (openvidu → LiveKit room; else the Zoom path whose Join button fails, Angular
 *      list-openvidu-room :181), join page listing rules (bookedby REFERENCE, cancelled/attended stored false,
 *      first listed only, button 5 min before), emailed link (CF appointment.js:577), phone = web browser.
 *   J2 IST times, minutesToStart, startsSoon, inProgress; video recognises zoomurl and an openvidu call before
 *      its room exists.
 * Pure projection only. No real project is touched.
 */
const { installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");
installFirebaseMocks();

const ref = (p) => ({ path: p, id: p.split("/").pop() });
const NOW = new Date("2026-12-03T10:45:00.000Z"); // 16:15 IST
const AP = () => requireFresh("tools/appointment");
const appt = (id, startUtc, o = {}) => ({
  id, bookedby: ref("profile_data/P"), starttime: ts(startUtc), endtime: ts(new Date(Date.parse(startUtc) + 45 * 60000).toISOString()),
  cancelled: false, attended: false, journeycoach: true, onboarding: false, platform: "openvidu", hosts: [], ...o,
});
const run = (appointments) => AP().project({ appointments, names: new Map(), rooms: new Map(), pjps: [], pmd: null }, { now: NOW }).data;

describe("J2 times", () => {
  test("istTimeOf: UTC instant -> participant clock", () => {
    expect(AP().istTimeOf("2026-12-03T11:30:00.000Z")).toBe("2026-12-03 17:00");
    expect(AP().istTimeOf(null)).toBeNull();
  });
  test("ticket scenario: 5 PM IST call, 45 min away -> startsSoon, headline in IST", () => {
    const d = run([appt("a1", "2026-12-03T11:30:00Z")]);
    expect(d.items[0]).toMatchObject({ startIst: "2026-12-03 17:00", endIst: "2026-12-03 17:45", minutesToStart: 45, startsSoon: true, inProgress: false });
    expect(d.summary).toMatchObject({ nextStartIst: "2026-12-03 17:00", nextMinutesToStart: 45, nextStartsSoon: true });
    expect(d.summary.headline).toMatch(/next appointment on 2026-12-03 17:00 IST — STARTS IN 45 MIN \(openvidu: join page OK\)/);
  });
  test("a call that started 10 min ago is inProgress (status stays as before)", () => {
    const d = run([appt("a1", "2026-12-03T10:35:00Z")]);
    expect(d.items[0]).toMatchObject({ inProgress: true, startsSoon: false, minutesToStart: -10 });
    expect(d.items[0].join.joinPath).toBe("livekit_room");
    expect(d.summary.inProgress).toHaveLength(1);
    expect(d.summary.headline).toMatch(/IN PROGRESS now/);
  });
});

describe("J1 join details", () => {
  test("openvidu Journey Coach call, first on the join page -> share the join page", () => {
    const j = run([appt("a1", "2026-12-03T11:30:00Z")]).items[0].join;
    expect(j).toMatchObject({ platform: "openvidu", joinPath: "livekit_room", listedOnJoinPage: true, firstOnJoinPage: true, joinButtonFromIst: "2026-12-03 16:55", emailedLink: "join_page", issues: [] });
    expect(j.teamAction).toMatch(/^share https:\/\/breakthroughs\.app\/participantstudio/);
    expect(j.mobile).toMatch(/web browser/);
  });
  test("Flutter booking (no platform) -> Zoom path, Join button broken; host Zoom link is the fallback", () => {
    const j = run([appt("a1", "2026-12-03T11:30:00Z", { platform: undefined, zoomurl: "https://zoom.us/j/1" })]).items[0].join;
    expect(j).toMatchObject({ platform: null, joinPath: "zoom_path", hostZoomLinkSet: true });
    expect(j.issues).toEqual([expect.stringMatching(/^join_button_broken/)]);
    expect(j.teamAction).toMatch(/host to share their Zoom link/);
    expect(JSON.stringify(j)).not.toContain("zoom.us");
  });
  test("not listed: bookedby stored as a string, or cancelled field missing", () => {
    expect(run([appt("a1", "2026-12-03T11:30:00Z", { bookedby: "P" })]).items[0].join.issues[0]).toMatch(/bookedby is not a profile reference/);
    const x = appt("a1", "2026-12-03T11:30:00Z"); delete x.cancelled;
    expect(run([x]).items[0].join).toMatchObject({ listedOnJoinPage: false, firstOnJoinPage: false });
    expect(run([x]).items[0].join.teamAction).toMatch(/no host Zoom link/);
  });
  test("an earlier listed appointment takes the Join button", () => {
    const d = run([appt("late", "2026-12-03T11:30:00Z"), appt("early", "2026-12-03T10:30:00Z", { journeycoach: false })]);
    expect(d.items.find((i) => i.appointmentid === "late").join.issues[0]).toMatch(/^not_first_on_join_page/);
    expect(d.items.find((i) => i.appointmentid === "early").join).toMatchObject({ firstOnJoinPage: true, emailedLink: "none" });
  });
  test("past / cancelled appointments carry no join; video before the room exists and with zoomurl", () => {
    const d = run([appt("old", "2026-11-01T11:30:00Z", { attended: true }), appt("c", "2026-12-04T11:30:00Z", { cancelled: true }), appt("z", "2026-12-05T11:30:00Z", { platform: "zoom", zoomurl: "u", zoomid: "z9" })]);
    expect(d.items.find((i) => i.appointmentid === "old").join).toBeNull();
    expect(d.items.find((i) => i.appointmentid === "c").join).toBeNull();
    expect(d.items.find((i) => i.appointmentid === "z").video).toEqual({ provider: "zoom", roomid: "z9" });
    expect(run([appt("a1", "2026-12-03T11:30:00Z")]).items[0].video).toEqual({ provider: "openvidu", roomid: null, roomCreated: false });
  });
});
