/* global describe, test, expect */
/**
 * activeProduct tool fix T7 (2026-12-02):
 *   - channel from the delivery step / deliverable `type` (participantproduct.js:80-100), not deliverymode, which holds
 *     the product MODE name ("Priority Mode", "Big Mode" — participantmode.js:49)
 *   - deliveryListMissing: activated product with no delivery steps and no deliverables
 *   - event dates in IST days (an event at 20:00 UTC is the next day in India)
 * Pure projection only. No real project is touched.
 */
const { installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");
installFirebaseMocks();

const ref = (p) => ({ path: p, id: p.split("/").pop() });
const NOW = new Date("2026-12-02T06:00:00.000Z");
const AP = () => requireFresh("tools/activeProduct");
const psp = (o = {}) => ({ id: "PP1", profileid: "P1", productref: ref("products/bt"), deliverymode: "Priority Mode", status: "ongoing", ...o });
const seq = (delivery) => ({ products: [{ participantproductid: "PP1", delivery }] });
const run = (raw) => AP().project({ pmd: {}, names: new Map(), deliverables: [], requests: [], ...raw }, { now: NOW }).data;

describe("channelOf", () => {
  test("ready step type wins; label carried", () => {
    expect(AP().channelOf([{ status: "completed", type: "appointment" }, { status: "ready", type: "form", label: "Intake" }], [], "Priority Mode"))
      .toEqual({ channel: "form", channelSource: "delivery step", currentStepLabel: "Intake" });
  });
  test("no steps -> ongoing deliverable type; mode name never becomes a channel", () => {
    expect(AP().channelOf(null, [{ status: "completed", type: "form" }, { status: "ongoing", type: "Queue" }], "Big Mode").channel).toBe("queue");
    expect(AP().channelOf(null, [], "Priority Mode")).toEqual({ channel: null, channelSource: null, currentStepLabel: null });
  });
  test("legacy channel word in deliverymode is the last fallback; null / empty inputs are safe", () => {
    expect(AP().channelOf(undefined, [], "appointment").channelSource).toBe("deliverymode");
    expect(AP().channelOf([], [], null).channel).toBeNull();
    expect(AP().channelOf([{ status: "ready" }], [], undefined).channel).toBeNull(); // step without type
  });
});

describe("next action follows the channel", () => {
  test("ticket scenario: Priority Mode product on an appointment step -> book appointment (before: continue product)", () => {
    const d = run({ psps: [psp()], sequence: seq([{ status: "completed", type: "form" }, { status: "ready", type: "appointment", label: "Session 2" }]) });
    expect(d.summary).toMatchObject({ currentDeliverymode: "Priority Mode", currentChannel: "appointment", currentChannelSource: "delivery step", nextAction: "book appointment" });
    expect(d.summary.headline).toContain("(appointment, ongoing, step 1/2)");
  });
  test("form step -> fill form with its label; report step -> awaiting report; queue step -> in queue", () => {
    expect(run({ psps: [psp()], sequence: seq([{ status: "ready", type: "form", label: "Intake" }]) }).summary.nextAction).toBe('fill form "Intake"');
    expect(run({ psps: [psp()], sequence: seq([{ status: "ready", type: "report" }]) }).summary.nextAction).toBe("awaiting report");
    expect(run({ psps: [psp()], sequence: seq([{ status: "ready", type: "queue" }]) }).summary.nextAction).toBe("in queue");
  });
  test("unknown type / no channel -> continue product (regression)", () => {
    expect(run({ psps: [psp()], sequence: seq([{ status: "ready", type: "unknown" }]) }).summary.nextAction).toBe("continue product");
  });
});

describe("deliveryListMissing", () => {
  test("ongoing with no steps and no deliverables -> flagged, counted, in the headline", () => {
    const d = run({ psps: [psp()], sequence: null });
    expect(d.summary.currentDeliveryListMissing).toBe(true);
    expect(d.counts.deliveryListMissing).toBe(1);
    expect(d.summary.headline).toContain("delivery list MISSING for PP1");
  });
  test("empty delivery[] is missing too; steps or deliverables present -> not missing", () => {
    expect(run({ psps: [psp()], sequence: seq([]) }).summary.currentDeliveryListMissing).toBe(true);
    expect(run({ psps: [psp()], sequence: seq([{ status: "ready", type: "form" }]) }).summary.currentDeliveryListMissing).toBe(false);
    expect(run({ psps: [psp()], deliverables: [{ id: "d1", participantproductid: "PP1", type: "form", status: "ready" }] }).summary.currentDeliveryListMissing).toBe(false);
  });
  test("not started / completed products are never flagged", () => {
    const d = run({ psps: [psp({ status: null }), psp({ id: "PP2", status: "completed" })] });
    expect(d.counts.deliveryListMissing).toBe(0);
    expect(d.summary.headline).not.toContain("MISSING");
  });
});

describe("IST days", () => {
  test("event at 2026-12-10 20:00 UTC is 11 Dec in India", () => {
    const eventref = ref("events/e1");
    const names = new Map([["events/e1", { eventname: "BT Live", startdate: ts("2026-12-10T20:00:00Z"), enddate: ts("2026-12-10T23:00:00Z") }]]);
    const d = AP().project({ pmd: {}, names, deliverables: [], requests: [], psps: [psp({ status: "initiated", eventref })], sequence: seq([{ status: "ready", type: "event" }]) }, { now: NOW }).data;
    expect(d.summary.nextActionDetail.start).toBe("2026-12-10T20:00:00.000Z");
    expect(d.summary.nextAction).toBe("attend BT Live on 2026-12-11"); // UTC slice said 2026-12-10
  });
});
