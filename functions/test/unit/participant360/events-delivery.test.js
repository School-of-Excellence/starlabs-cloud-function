/* global describe, test, expect, jest, beforeEach */
/**
 * events (#11929): gap 1 — attendance only when RECORDED (never guessed from a past end date);
 * gap 2 — is a request part of the participant's product delivery sequence, and is that delivery still open?
 */
const { makeFirestore, installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");

installFirebaseMocks();
const ref = (p) => ({ path: p, id: p.split("/").pop() });
const NOW = new Date("2026-11-18T10:00:00.000Z");
const PAST = { name: "Business/Career Accelerator", start_date: ts("2026-10-27T00:00:00Z"), end_date: ts("2026-10-28T12:00:00Z") };
const FUTURE = { name: "Next Immersive", start_date: ts("2026-12-10T00:00:00Z"), end_date: ts("2026-12-12T00:00:00Z") };
const names = new Map([["event collection/past", PAST], ["event collection/future", FUTURE]]);
const req = (o) => ({ id: "r1", eventref: ref("event collection/past"), status: "approved", ...o });
const EV = () => requireFresh("tools/events");
const run = (raw) => EV().project({ names, ...raw }, { now: NOW }).data;
const one = (r, extra = {}) => run({ requests: [r], ...extra }).items[0];

describe("gap 1: attendance only when recorded", () => {
  test("recorded sources", () => {
    expect(one(req({ status: "attended" }))).toMatchObject({ attendance: "attended", attendanceSource: "status", attendanceRecorded: true });
    expect(one(req({ status: "unattended" }))).toMatchObject({ attendance: "unattended", attendanceSource: "status" });
    expect(one(req({ attended: true }))).toMatchObject({ attendance: "attended", attendanceSource: "flag" });
    expect(one(req({ attended: false, checkedin: ts("2026-10-27T05:00:00Z") }))).toMatchObject({ attendance: "unattended", attendanceSource: "flag" });
    expect(one(req({ attendance: "present" }))).toMatchObject({ attendance: "attended", attendanceSource: "field" });
    expect(one(req({ attendancestatus: "absent" }))).toMatchObject({ attendance: "unattended", attendanceSource: "field" });
  });
  test("venue QR scan (arena e-ticket log) counts as attended, with its time", () => {
    const scans = [{ profileid: "P1", eventref: ref("event collection/past"), logdate: ts("2026-10-27T04:12:00Z") }, { profileid: "P1", eventref: ref("event collection/other") }];
    expect(one(req(), { scans })).toMatchObject({ attendance: "attended", attendanceSource: "qr_scan", qrScannedAt: "2026-10-27T04:12:00.000Z" });
  });
  test("past event with NO record -> unconfirmed (was guessed 'attended' before); defaults are not records", () => {
    expect(one(req())).toMatchObject({ attendance: "unconfirmed", attendanceSource: "none", attendanceRecorded: false });
    expect(one(req({ attended: false }))).toMatchObject({ attendance: "unconfirmed" });          // default false on new requests
    expect(one(req({ attendance: "not_started" }))).toMatchObject({ attendance: "unconfirmed" }); // default value
  });
  test("future event stays pending (going), even with the default attended:false", () => {
    expect(one(req({ eventref: ref("event collection/future"), attended: false }))).toMatchObject({ attendance: "pending", attendanceSource: null, isGoing: true });
  });
  test("summary: last attended is recorded only; headline warns about unconfirmed; counts", () => {
    const d = run({ requests: [req({ id: "a" }), req({ id: "b", eventref: ref("event collection/future") })] });
    expect(d.summary.lastAttendedEventName).toBeNull();
    expect(d.summary.headline).toMatch(/1 past event\(s\) with no attendance record — do not say "attended"/);
    expect(d.counts).toMatchObject({ unconfirmed: 1, attended: 0, pending: 1 });
  });
});

describe("gap 2: part of the delivery sequence, and still open?", () => {
  const psp = (status) => ({ id: "PP1", profileid: "P1", productref: ref("products/bca"), status });
  const dl = (o = {}) => ({ id: "D1", profileid: "P1", participantproductid: "PP1", type: "event", status: "ongoing", fileref: [ref("event participation request/r1")], ...o });

  test("deliverable.fileref holds the request, product ongoing -> in an OPEN event delivery", () => {
    const d = run({ requests: [req({ status: "attended", participantproductid: "PP1" })], psps: [psp("ongoing")], deliverables: [dl()] });
    expect(d.items[0].delivery).toEqual({ inDeliverySequence: true, how: "deliverable.fileref", participantproductid: "PP1", productStatus: "ongoing", deliveryOpen: true,
      deliverable: { deliverableid: "D1", type: "event", status: "ongoing" } });
    expect(d.summary.eventDelivery).toMatchObject({ currentlyInEventDelivery: true,
      events: [{ eventname: "Business/Career Accelerator", attendance: "attended", attendanceSource: "status", productStatus: "ongoing", deliverableType: "event", linkedBy: "deliverable.fileref" }] });
    expect(d.summary.headline).toMatch(/IN EVENT DELIVERY: Business\/Career Accelerator/);
    expect(d.counts.inEventDelivery).toBe(1);
  });
  test("fallback by participantproductid + an event / fieldwork deliverable; product completed -> linked but closed", () => {
    const d = run({ requests: [req({ participantproductid: "PP1" })], psps: [psp("completed")], deliverables: [dl({ fileref: [], type: "fieldwork", status: "completed" })] });
    expect(d.items[0].delivery).toMatchObject({ inDeliverySequence: true, how: "participantproductid", productStatus: "completed", deliveryOpen: false, deliverable: { type: "fieldwork" } });
    expect(d.summary.eventDelivery.currentlyInEventDelivery).toBe(false);
  });
  test("initiated product counts as open; not-started does not; no link at all; rejected requests never count", () => {
    expect(run({ requests: [req({ participantproductid: "PP1" })], psps: [psp("initiated")], deliverables: [dl()] }).summary.eventDelivery.currentlyInEventDelivery).toBe(true);
    expect(run({ requests: [req({ participantproductid: "PP1" })], psps: [psp(null)], deliverables: [] }).items[0].delivery).toMatchObject({ inDeliverySequence: true, productStatus: "not_started", deliveryOpen: false });
    expect(one(req()).delivery).toEqual({ inDeliverySequence: false, how: null, participantproductid: null, productStatus: null, deliveryOpen: false, deliverable: null });
    expect(run({ requests: [req({ status: "rejected", participantproductid: "PP1" })], psps: [psp("ongoing")], deliverables: [dl()] }).summary.eventDelivery.currentlyInEventDelivery).toBe(false);
  });

  let dbs;
  beforeEach(() => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    dbs = { default: makeFirestore({
      "participant metadata": { P1: {} },
      "event participation request": { r1: { profileid: "P1", eventref: ref("event collection/past"), status: "approved", participantproductid: "PP1" } },
      "event collection": { past: PAST },
      "arena e-ticket log": { s1: { profileid: "P1", eventref: ref("event collection/past"), logdate: ts("2026-10-27T04:12:00Z") }, s2: { profileid: "P9", eventref: ref("event collection/past") } },
      participantsproduct: { PP1: psp("ongoing") },
      deliverables: { D1: dl() },
    }) };
    installFirebaseMocks({ dbs });
  });
  test("load reads the QR scan log, products and deliverables of THIS participant", async () => {
    const d = (await requireFresh("tools/events").load("P1", { now: NOW })).data;
    expect(d.items[0]).toMatchObject({ attendance: "attended", attendanceSource: "qr_scan", delivery: { inDeliverySequence: true, deliveryOpen: true } });
    expect(d.summary.eventDelivery.currentlyInEventDelivery).toBe(true);
  });
});
