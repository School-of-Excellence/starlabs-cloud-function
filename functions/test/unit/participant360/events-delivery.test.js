/* global describe, test, expect, jest, beforeEach */
/**
 * events — operator rules for #11929:
 *  1. attendance only from request status attended / unattended; approved + ended without it = "approved, attendance not marked"
 *  2. in an event delivery NOW = the deliverable whose fileref holds the request is ongoing
 *  3. the delivery date of an event-based delivery = the linked event's start / end
 */
const { makeFirestore, installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");

installFirebaseMocks();
const ref = (p) => ({ path: p, id: p.split("/").pop() });
const NOW = new Date("2026-11-18T10:00:00.000Z");
const BCA = { name: "Business/Career Accelerator", start_date: ts("2026-10-27T00:00:00Z"), end_date: ts("2026-10-28T12:00:00Z") };
const CPI = { name: "Conversational Programming Immersive", start_date: ts("2026-10-30T00:00:00Z"), end_date: ts("2026-11-01T12:00:00Z") };
const NEXT = { name: "Next Immersive", start_date: ts("2026-12-10T00:00:00Z"), end_date: ts("2026-12-12T00:00:00Z") };
const names = new Map([["event collection/bca", BCA], ["event collection/cpi", CPI], ["event collection/next", NEXT], ["products/p1", { product: "Breakthrough Live" }]]);
const req = (o) => ({ id: "r1", eventref: ref("event collection/bca"), productref: ref("products/p1"), status: "approved", ...o });
const run = (raw) => requireFresh("tools/events").project({ names, ...raw }, { now: NOW }).data;
const one = (r, extra = {}) => run({ requests: [r], ...extra }).items[0];

describe("rule 1: attendance from the request status only", () => {
  test("status attended / unattended; attendedAt from eventdate.attended", () => {
    expect(one(req({ status: "attended", eventdate: { approved: ts("2026-10-20T00:00:00Z"), attended: ts("2026-10-28T13:00:00Z") } })))
      .toMatchObject({ attendance: "attended", attendanceLabel: "attended", attendedAt: "2026-10-28T13:00:00.000Z",
        statusDates: { approved: "2026-10-20T00:00:00.000Z", attended: "2026-10-28T13:00:00.000Z" } });
    expect(one(req({ status: "unattended" }))).toMatchObject({ attendance: "unattended", attendedAt: null });
  });
  test("approved + event ended without status attended -> 'approved, attendance not marked' (never inferred)", () => {
    expect(one(req())).toMatchObject({ attendance: "not_marked", attendanceLabel: "approved, attendance not marked" });
    // nothing else turns it into attended: old flags, attendance fields or a QR scan are not the record
    const scans = [{ eventref: ref("event collection/bca"), logdate: ts("2026-10-27T04:12:00Z") }];
    expect(one(req({ attended: true, attendance: "present" }), { scans })).toMatchObject({ attendance: "not_marked", qrScannedAt: "2026-10-27T04:12:00.000Z" });
  });
  test("future -> pending (going); never approved and over -> none", () => {
    expect(one(req({ eventref: ref("event collection/next") }))).toMatchObject({ attendance: "pending", isGoing: true });
    expect(one(req({ status: "requested" }))).toMatchObject({ attendance: "none" });
    expect(one(req({ status: "rejected" }))).toMatchObject({ attendance: "none" });
  });
  test("Vani's case: two approved past events, neither marked -> headline says do not say attended", () => {
    const d = run({ requests: [req({ id: "a" }), req({ id: "b", eventref: ref("event collection/cpi") })] });
    expect(d.counts).toMatchObject({ notMarked: 2, attended: 0 });
    expect(d.summary.lastAttendedEventName).toBeNull();
    expect(d.summary.headline).toMatch(/2 approved, attendance not marked — do not say "attended"/);
  });
  test("participant metadata.productevent { productid: [eventid] } — listed, cross-checked, mismatches reported", () => {
    const pmd = { productevent: { p1: ["bca"] } };
    const d = run({ pmd, requests: [req({ id: "a", status: "attended" }), req({ id: "b", eventref: ref("event collection/cpi") })] });
    expect(d.summary.productEvents).toEqual([{ productid: "p1", productname: "Breakthrough Live", eventids: ["bca"] }]);
    expect(d.items.find((i) => i.requestid === "a").attendedPerMetadata).toBe(true);
    expect(d.items.find((i) => i.requestid === "b").attendedPerMetadata).toBe(false);
    expect(d.summary.metadataMismatch).toEqual([]);
    const off = run({ pmd, requests: [req({ id: "a" })] }); // metadata says attended, status does not
    expect(off.summary.metadataMismatch).toEqual([{ requestid: "a", eventname: "Business/Career Accelerator", status: "approved", attendedPerMetadata: true }]);
  });
});

describe("rule 2: in an event delivery NOW = linked deliverable ongoing", () => {
  const psp = (status = "ongoing") => ({ id: "PP1", profileid: "P1", productref: ref("products/p1"), status });
  const dl = (o = {}) => ({ id: "D1", profileid: "P1", participantproductid: "PP1", type: "event", status: "ongoing", fileref: [ref("event participation request/r1")], ...o });

  // #11710 (2026-12-02): "now" also needs the event not ended — the ended case is in events-11710.test.js
  test("deliverable.fileref holds the request, is ongoing and the event has not ended -> in delivery now", () => {
    const d = run({ requests: [req({ participantproductid: "PP1", eventref: ref("event collection/next") })], psps: [psp()], deliverables: [dl()] });
    expect(d.items[0].delivery).toEqual({ linked: true, how: "deliverable.fileref", participantproductid: "PP1", productStatus: "ongoing",
      deliverable: { deliverableid: "D1", type: "event", status: "ongoing" }, inDeliveryNow: true, ongoingAfterEvent: false,
      deliveryDate: { start: "2026-12-10T00:00:00.000Z", end: "2026-12-12T00:00:00.000Z" } });
    expect(d.summary.eventDelivery).toMatchObject({ inEventDeliveryNow: true,
      current: [{ eventname: "Next Immersive", attendance: "pending", deliverableStatus: "ongoing", productname: "Breakthrough Live", linkedBy: "deliverable.fileref" }] });
    expect(d.summary.headline).toMatch(/IN EVENT DELIVERY NOW: Next Immersive/);
    expect(d.counts.inEventDeliveryNow).toBe(1);
  });
  test("deliverable completed (attended) -> linked, not in it now; not started -> not now either", () => {
    const done = run({ requests: [req({ status: "attended", participantproductid: "PP1" })], psps: [psp()], deliverables: [dl({ status: "completed" })] });
    expect(done.items[0].delivery).toMatchObject({ linked: true, inDeliveryNow: false, deliverable: { status: "completed" } });
    expect(done.summary.eventDelivery.inEventDeliveryNow).toBe(false);
    expect(run({ requests: [req()], deliverables: [dl({ status: null })] }).items[0].delivery).toMatchObject({ linked: true, inDeliveryNow: false, deliverable: { status: "not_started" } });
  });
  test("fallback link by participantproductid + event / fieldwork deliverable; no deliverable -> not linked", () => {
    expect(run({ requests: [req({ participantproductid: "PP1" })], deliverables: [dl({ fileref: [], type: "fieldwork" })] }).items[0].delivery).toMatchObject({ linked: true, how: "participantproductid" });
    expect(one(req()).delivery).toMatchObject({ linked: false, how: null, inDeliveryNow: false, deliverable: null, deliveryDate: null });
  });
});

describe("rule 3: delivery date = the linked event's dates", () => {
  test("next event-based delivery = earliest linked event whose deliverable is not completed and not over", () => {
    const requests = [
      req({ id: "r1", status: "attended" }),                                   // BCA, deliverable completed
      req({ id: "r2", eventref: ref("event collection/next") }),               // upcoming, deliverable not started
    ];
    const deliverables = [
      { id: "D1", participantproductid: "PP1", type: "event", status: "completed", fileref: [ref("event participation request/r1")] },
      { id: "D2", participantproductid: "PP1", type: "event", status: "not_started", fileref: [ref("event participation request/r2")] },
    ];
    const d = run({ requests, deliverables, psps: [{ id: "PP1", status: "ongoing" }] });
    expect(d.summary.eventDelivery.nextDelivery).toMatchObject({ requestid: "r2", eventname: "Next Immersive", deliverableStatus: "not_started",
      deliveryDate: { start: "2026-12-10T00:00:00.000Z", end: "2026-12-12T00:00:00.000Z" } });
    expect(d.summary.headline).toMatch(/next event delivery: Next Immersive 2026-12-10–2026-12-12/);
  });
  test("no linked open deliverable -> no next delivery", () => {
    expect(run({ requests: [req()] }).summary.eventDelivery.nextDelivery).toBeNull();
  });
});

describe("load", () => {
  let dbs;
  beforeEach(() => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    dbs = { default: makeFirestore({
      "participant metadata": { P1: { productevent: { p1: ["bca"] } } },
      "event participation request": { r1: { profileid: "P1", eventref: ref("event collection/bca"), productref: ref("products/p1"), status: "attended", participantproductid: "PP1" } },
      "event collection": { bca: BCA }, products: { p1: { product: "Breakthrough Live" } },
      participantsproduct: { PP1: { profileid: "P1", status: "ongoing" } },
      deliverables: { D1: { profileid: "P1", participantproductid: "PP1", type: "event", status: "completed", fileref: [ref("event participation request/r1")] },
        X: { profileid: "P9", participantproductid: "PP9", type: "event", status: "ongoing", fileref: [ref("event participation request/r1")] } },
    }) };
    installFirebaseMocks({ dbs });
  });
  test("reads THIS participant's deliverables and products; productevent product names fetched", async () => {
    const d = (await requireFresh("tools/events").load("P1", { now: NOW })).data;
    expect(d.items[0]).toMatchObject({ attendance: "attended", attendedPerMetadata: true, delivery: { linked: true, inDeliveryNow: false, deliverable: { status: "completed" } } });
    expect(d.summary.productEvents).toEqual([{ productid: "p1", productname: "Breakthrough Live", eventids: ["bca"] }]);
  });
});
