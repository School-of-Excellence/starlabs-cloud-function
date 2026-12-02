/* global describe, test, expect */
/**
 * #11710 / #11929 — events tool fix T2 (2026-12-02).
 *   - a past event is never the "next delivery" (the old fallback offered openLinked[0] even when it had ended)
 *   - in an event delivery NOW needs the deliverable ongoing AND the event not ended (also delivery.eventLinkOf)
 *   - status "revoked" (product-funnel: product cancelled) is never next / going
 *   - attendance_state "no_show" (status stays "approved") -> unattended
 *   - attendedAt from the statuslog "attended" mark (approve screen), else eventdate.attended
 * Pure projections only. No real project is touched.
 */
const { installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");
installFirebaseMocks();

const ref = (p) => ({ path: p, id: p.split("/").pop() });
const NOW = new Date("2026-11-18T10:00:00.000Z");
const PAST = { name: "Business/Career Accelerator", start_date: ts("2026-10-27T00:00:00Z"), end_date: ts("2026-10-28T12:00:00Z") };
const NEXT = { name: "Next Immersive", start_date: ts("2026-12-10T00:00:00Z"), end_date: ts("2026-12-12T00:00:00Z") };
const NOEND = { name: "Open-ended Lab", start_date: ts("2026-11-01T00:00:00Z") };
const names = new Map([["event collection/past", PAST], ["event collection/next", NEXT], ["event collection/noend", NOEND], ["products/p1", { product: "Breakthrough Live" }]]);
const req = (o) => ({ id: "r1", eventref: ref("event collection/past"), productref: ref("products/p1"), status: "approved", participantproductid: "PP1", ...o });
const dl = (id, rid, status = "ongoing") => ({ id, participantproductid: "PP1", type: "event", status, fileref: [ref(`event participation request/${rid}`)] });
const run = (raw) => requireFresh("tools/events").project({ names, psps: [{ id: "PP1", status: "ongoing" }], ...raw }, { now: NOW }).data;

describe("next delivery is never a past event", () => {
  test("ticket scenario: only an ended, approved, unmarked event with an ongoing deliverable -> no next delivery, reported as over", () => {
    const d = run({ requests: [req()], deliverables: [dl("D1", "r1")] });
    const ed = d.summary.eventDelivery;
    expect(ed.nextDelivery).toBeNull();
    expect(ed.inEventDeliveryNow).toBe(false);
    expect(ed.overNotCompleted).toEqual([expect.objectContaining({ requestid: "r1", eventname: "Business/Career Accelerator",
      attendanceLabel: "approved, attendance not marked", deliverableStatus: "ongoing", ongoingAfterEvent: true })]);
    expect(d.items[0].delivery).toMatchObject({ inDeliveryNow: false, ongoingAfterEvent: true });
    expect(d.summary.headline).toContain("no upcoming event delivery");
    expect(d.summary.headline).toContain("1 event delivery over, deliverable not completed: Business/Career Accelerator ended 2026-10-28 (approved, attendance not marked)");
    expect(d.summary.headline).not.toMatch(/IN EVENT DELIVERY NOW|next event delivery:/);
    expect(d.counts).toMatchObject({ inEventDeliveryNow: 0, eventDeliveriesOverNotCompleted: 1 });
  });

  test("past and upcoming both open -> next is the upcoming one, the past one is listed as over", () => {
    const d = run({ requests: [req(), req({ id: "r2", eventref: ref("event collection/next") })], deliverables: [dl("D1", "r1"), dl("D2", "r2", "not_started")] });
    expect(d.summary.eventDelivery.nextDelivery).toMatchObject({ requestid: "r2", eventname: "Next Immersive" });
    expect(d.summary.eventDelivery.overNotCompleted.map((i) => i.requestid)).toEqual(["r1"]);
    expect(d.summary.headline).toMatch(/next event delivery: Next Immersive 2026-12-10–2026-12-12/);
  });

  test("an event with no end date is not over (missing data never closes it)", () => {
    const d = run({ requests: [req({ eventref: ref("event collection/noend") })], deliverables: [dl("D1", "r1")] });
    expect(d.summary.eventDelivery.nextDelivery).toMatchObject({ requestid: "r1" });
    expect(d.items[0]).toMatchObject({ eventOver: false, delivery: { inDeliveryNow: true } });
  });

  test("no requests / no deliverables -> nothing next, nothing over", () => {
    const d = run({ requests: [req({ eventref: ref("event collection/next") })], deliverables: [] });
    expect(d.summary.eventDelivery).toMatchObject({ nextDelivery: null, overNotCompleted: [] });
    expect(d.summary.headline).not.toContain("no upcoming event delivery");
  });
});

describe("revoked and no_show", () => {
  test("a revoked upcoming request is not next, not going, attendance revoked, counted", () => {
    const d = run({ requests: [req({ id: "rv", status: "revoked", eventref: ref("event collection/next") })], deliverables: [dl("D1", "rv", "not_started")] });
    expect(d.items[0]).toMatchObject({ status_norm: "revoked", attendance: "revoked", attendanceLabel: "revoked (product cancelled)", isGoing: false });
    expect(d.summary.nextEventId).toBeNull();
    expect(d.summary.eventDelivery.nextDelivery).toBeNull();
    expect(d.counts).toMatchObject({ revoked: 1, going: 0 });
  });

  test("attendance_state no_show with status approved -> unattended (past and upcoming)", () => {
    const d = run({ requests: [req({ attendance_state: "no_show" }), req({ id: "r2", eventref: ref("event collection/next"), attendance_state: "no_show" })] });
    expect(d.items.map((i) => [i.requestid, i.attendance, i.attendance_state])).toEqual([["r2", "unattended", "no_show"], ["r1", "unattended", "no_show"]]);
    expect(d.counts.notMarked).toBe(0);
  });

  test("conflict: status attended + attendance_state no_show -> the status wins (attended)", () => {
    expect(run({ requests: [req({ status: "attended", attendance_state: "no_show" })] }).items[0].attendance).toBe("attended");
  });

  test("regression: attendance_state empty / missing on an approved past event -> not_marked", () => {
    expect(run({ requests: [req({ attendance_state: "" })] }).items[0].attendance).toBe("not_marked");
    expect(run({ requests: [req()] }).items[0].attendance).toBe("not_marked");
  });
});

describe("attendedAt from statuslog", () => {
  const attended = (o) => run({ requests: [req({ status: "attended", ...o })] }).items[0].attendedAt;

  test("the latest statuslog 'attended' mark wins; other statuses ignored", () => {
    expect(attended({ statuslog: [
      { status: "approved", updatedon: ts("2026-10-20T00:00:00Z") },
      { status: "attended", updatedon: ts("2026-10-28T09:00:00Z") },
      { status: "attended", updatedon: ts("2026-10-29T11:00:00Z") },
    ], eventdate: { attended: ts("2026-10-01T00:00:00Z") } })).toBe("2026-10-29T11:00:00.000Z");
  });

  test("no attended mark in statuslog -> eventdate.attended; neither -> null; malformed statuslog is ignored", () => {
    expect(attended({ statuslog: [{ status: "approved", updatedon: ts("2026-10-20T00:00:00Z") }], eventdate: { attended: ts("2026-10-28T12:00:00Z") } })).toBe("2026-10-28T12:00:00.000Z");
    expect(attended({})).toBeNull();
    expect(attended({ statuslog: null })).toBeNull();
    expect(attended({ statuslog: { status: "attended" } })).toBeNull();
    expect(attended({ statuslog: [null, { status: "attended" }] })).toBeNull();
  });

  test("not attended -> attendedAt null even with a stale statuslog mark", () => {
    expect(run({ requests: [req({ status: "approved", statuslog: [{ status: "attended", updatedon: ts("2026-10-28T09:00:00Z") }] })] }).items[0].attendedAt).toBeNull();
  });
});

describe("delivery.eventLinkOf (activeProduct)", () => {
  const { eventLinkOf } = requireFresh("delivery");
  const link = (r, status = "ongoing") => eventLinkOf(dl("D1", "r1", status), new Map(r ? [["r1", r]] : []), names, NOW);

  test("ended event + ongoing deliverable -> not in delivery now, ongoingAfterEvent", () => {
    expect(link(req())).toMatchObject({ attendance: "not_marked", eventOver: true, inDeliveryNow: false, ongoingAfterEvent: true });
  });
  test("upcoming event + ongoing deliverable -> in delivery now", () => {
    expect(link(req({ eventref: ref("event collection/next") }))).toMatchObject({ attendance: "pending", eventOver: false, inDeliveryNow: true, ongoingAfterEvent: false });
  });
  test("revoked / no_show / missing request", () => {
    expect(link(req({ status: "revoked" })).attendance).toBe("revoked");
    expect(link(req({ attendance_state: "no_show" })).attendance).toBe("unattended");
    expect(link(null)).toMatchObject({ attendance: null, eventOver: false, inDeliveryNow: true });
  });
});
