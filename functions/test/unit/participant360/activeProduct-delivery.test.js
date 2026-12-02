/* global describe, test, expect, jest, beforeEach */
/**
 * activeProduct gaps (2026-11-18): dates (plan month, eventref dates, effectiveDelivery), the event a deliverable
 * belongs to (fileref -> event participation request), and nextAction that follows the event state.
 */
const { makeFirestore, installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");

installFirebaseMocks();
const ref = (p) => ({ path: p, id: p.split("/").pop() });
const NOW = new Date("2026-11-18T10:00:00.000Z");
const EV = (start, end, name = "BT Live") => ({ name, start_date: ts(start), end_date: ts(end) });
const names = new Map([
  ["products/bt", { product: "BT Live Product" }],
  ["event collection/future", EV("2026-12-12T03:30:00Z", "2026-12-14T12:30:00Z", "BT Live Dec")],
  ["event collection/now", EV("2026-11-17T03:30:00Z", "2026-11-19T12:30:00Z", "BT Live Nov")],
  ["event collection/past", EV("2026-10-27T00:00:00Z", "2026-10-28T12:00:00Z", "Business/Career Accelerator")],
]);
const psp = (o) => ({ id: "PP1", profileid: "P1", productref: ref("products/bt"), deliverymode: "event", status: "initiated", ...o });
const dl = (o) => ({ id: "D1", profileid: "P1", participantproductid: "PP1", type: "event", status: "ongoing", fileref: [ref("event participation request/R1")], ...o });
const req = (o) => ({ id: "R1", profileid: "P1", eventref: ref("event collection/future"), status: "approved", ...o });
const run = (raw) => requireFresh("tools/activeProduct").project({ names, ...raw }, { now: NOW }).data;
const cur = (raw) => run(raw).items[0];

describe("dates on every product", () => {
  test("plan month, event dates from eventref, effectiveDelivery (event wins, plan outdated)", () => {
    const p = cur({ psps: [psp({ tentativestart: ts("2026-10-31T18:30:00Z"), eventref: ref("event collection/future") })] });
    expect(p).toMatchObject({ tentativestart: "2026-10-31T18:30:00.000Z", planMonth: "2026-11", eventMonth: "2026-12", planMatchesEvent: false,
      deliveryDate: { eventname: "BT Live Dec", start: "2026-12-12T03:30:00.000Z", source: "event collection" },
      effectiveDelivery: { source: "event", month: "2026-12", planOutdated: true } });
    expect(cur({ psps: [psp({ tentativestart: ts("2027-01-31T18:30:00Z"), deliverymode: "appointment" })] }).effectiveDelivery).toMatchObject({ source: "planMonth", month: "2027-02" });
  });
  test("summary.currentEffectiveDelivery", () => {
    expect(run({ psps: [psp({ eventref: ref("event collection/future") })] }).summary.currentEffectiveDelivery).toMatchObject({ source: "event", eventname: "BT Live Dec" });
  });
});

describe("deliverable ↔ event request", () => {
  test("fileref holds the request -> event name / dates / attendance; ongoing = in that delivery now", () => {
    const d = run({ psps: [psp()], deliverables: [dl()], requests: [req()] });
    expect(d.items[0].deliverables[0].event).toEqual({ requestid: "R1", eventref: "event collection/future", eventname: "BT Live Dec",
      start: "2026-12-12T03:30:00.000Z", end: "2026-12-14T12:30:00.000Z", requestStatus: "approved", attendance: "pending", eventOver: false, inDeliveryNow: true, ongoingAfterEvent: false });
    expect(d.items[0].inEventDeliveryNow).toBe(true);
    expect(d.summary).toMatchObject({ inEventDeliveryNow: true, eventDeliveriesNow: [{ participantproductid: "PP1", productname: "BT Live Product", deliverableid: "D1", eventname: "BT Live Dec", attendance: "pending" }] });
  });
  test("attendance from the request status only; no event request in fileref -> event null", () => {
    expect(cur({ psps: [psp()], deliverables: [dl({ status: "completed" })], requests: [req({ status: "attended", eventref: ref("event collection/past") })] }).deliverables[0].event)
      .toMatchObject({ attendance: "attended", inDeliveryNow: false });
    expect(cur({ psps: [psp()], deliverables: [dl()], requests: [req({ eventref: ref("event collection/past") })] }).deliverables[0].event.attendance).toBe("not_marked");
    expect(cur({ psps: [psp()], deliverables: [dl({ fileref: [ref("forms/F1")] })] }).deliverables[0].event).toBeNull();
  });
});

describe("nextAction follows the event", () => {
  const act = (raw) => { const d = run(raw); return [d.items[0].nextAction, d.summary.nextAction]; };
  test("approved, event ahead -> attend on <date>; running -> at the event now; over -> attendance not marked / did not attend", () => {
    expect(act({ psps: [psp()], deliverables: [dl()], requests: [req()] })).toEqual(["attend BT Live Dec on 2026-12-12", "attend BT Live Dec on 2026-12-12"]);
    expect(act({ psps: [psp()], deliverables: [dl()], requests: [req({ eventref: ref("event collection/now") })] })[0]).toBe("at BT Live Nov now");
    expect(act({ psps: [psp()], deliverables: [dl()], requests: [req({ eventref: ref("event collection/past") })] })[0]).toBe("event over — attendance not marked");
    expect(act({ psps: [psp()], deliverables: [dl()], requests: [req({ eventref: ref("event collection/past"), status: "unattended" })] })[0]).toBe("did not attend — reschedule the event");
  });
  test("linked deliverable completed (attended) -> continue; detail carries the event", () => {
    const d = run({ psps: [psp({ status: "ongoing" })], deliverables: [dl({ status: "completed" })], requests: [req({ status: "attended", eventref: ref("event collection/past") })] });
    expect(d.summary.nextAction).toBe("event attended — continue product");
    expect(d.summary.nextActionDetail).toMatchObject({ attendance: "attended", source: "linked deliverable" });
  });
  test("eventref but no linked deliverable -> by the event dates; not approved yet -> awaiting approval / in queue; others unchanged", () => {
    expect(act({ psps: [psp({ eventref: ref("event collection/future") })] })[0]).toBe("attend BT Live Dec on 2026-12-12");
    expect(act({ psps: [psp({ eventref: ref("event collection/past") })] })[0]).toBe("event over — check attendance");
    expect(act({ psps: [psp()] })[0]).toBe("awaiting event approval");
    expect(act({ psps: [psp({ deliverymode: "queue" })] })[0]).toBe("in queue");
    expect(act({ psps: [psp({ deliverymode: "appointment" })] })[0]).toBe("book appointment");
    expect(act({ psps: [psp({ status: "completed" })] })[0]).toBeNull();
  });
});

describe("load", () => {
  let dbs;
  beforeEach(() => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    dbs = { default: makeFirestore({
      "participant metadata": { P1: {} },
      participantsproduct: { PP1: psp({ eventref: ref("event collection/future") }) },
      deliverables: { D1: dl() },
      "event participation request": { R1: req(), R9: { profileid: "P9", eventref: ref("event collection/past"), status: "attended" } },
      products: { bt: { product: "BT Live Product" } },
      "event collection": { future: names.get("event collection/future") },
    }) };
    installFirebaseMocks({ dbs });
  });
  test("reads this participant's requests and the event docs", async () => {
    const d = (await requireFresh("tools/activeProduct").load("P1", { now: NOW })).data;
    expect(d.summary).toMatchObject({ nextAction: "attend BT Live Dec on 2026-12-12", inEventDeliveryNow: true, currentEffectiveDelivery: { source: "event" } });
    expect(d.items[0].deliverables[0].event).toMatchObject({ requestid: "R1", eventname: "BT Live Dec" });
  });
});
