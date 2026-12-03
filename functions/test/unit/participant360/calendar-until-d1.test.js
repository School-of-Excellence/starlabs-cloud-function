/* global describe, test, expect */
/**
 * calendar tool fix D1 (#12065, 2026-12-03): `until` = window end (participant deadline, "assignment ends 31 Dec").
 * YYYY-MM-DD = end of that IST day; keeps entries and event parts that START by then; endsByUntil per entry.
 * Pure projection only. No real project is touched.
 */
const { installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");
installFirebaseMocks();

const NOW = new Date("2026-11-17T06:00:00.000Z");
const CAL = () => requireFresh("tools/calendar");
const raw = () => ({
  events: [
    { id: "evDec", name: "Business Accelerator Live", start_date: ts("2026-12-10T04:30:00Z"), end_date: ts("2026-12-12T12:00:00Z"), arenaeventidlist: ["pA", "pB"] },
    { id: "evJan", name: "B!G Accelerator Live Event", start_date: ts("2027-01-15T04:30:00Z"), end_date: ts("2027-01-17T12:00:00Z"), arenaeventidlist: [] },
    { id: "evSpan", name: "Year-end Intensive", start_date: ts("2026-12-28T04:30:00Z"), end_date: ts("2027-01-03T12:00:00Z"), arenaeventidlist: [] },
  ],
  parts: new Map([
    ["arena events/pA", { id: "pA", title: "Day 1", startdate: ts("2026-12-10T04:30:00Z"), enddate: ts("2026-12-10T12:00:00Z") }],
    ["arena events/pB", { id: "pB", title: "Follow-up", startdate: ts("2027-01-05T04:30:00Z"), enddate: ts("2027-01-05T12:00:00Z") }],
  ]),
  workshops: [{ id: "w1", title: "Career Reset", startdate: ts("2026-12-31T15:00:00Z"), enddate: ts("2026-12-31T16:00:00Z"), showinapp: true }],
  queues: [{ id: "q1", queuename: "Undated queue" }],
});
const run = (opts) => CAL().project(raw(), { now: NOW, ...opts }).data;

describe("untilMsOf", () => {
  test("plain date = end of that IST day; timestamps as given; junk / empty -> null", () => {
    expect(new Date(CAL().untilMsOf("2026-12-31")).toISOString()).toBe("2026-12-31T18:29:59.999Z");
    expect(new Date(CAL().untilMsOf("2026-12-31T10:00:00Z")).toISOString()).toBe("2026-12-31T10:00:00.000Z");
    expect(CAL().untilMsOf("not a date")).toBeNull();
    expect(CAL().untilMsOf("")).toBeNull();
    expect(CAL().untilMsOf(undefined)).toBeNull();
  });
});

describe("until window", () => {
  test("ticket scenario: deadline 31 Dec drops the January event, keeps December entries, flags what ends after", () => {
    const d = run({ until: "2026-12-31" });
    expect(d.items.map((i) => i.id)).toEqual(["q1", "evDec", "evSpan", "w1"]);
    expect(d.items.find((i) => i.id === "evDec").parts.map((p) => p.arenaeventid)).toEqual(["pA"]);
    expect(d.items.find((i) => i.id === "evSpan").endsByUntil).toBe(false);
    expect(d.items.find((i) => i.id === "evDec").endsByUntil).toBe(true);
    expect(d.items.find((i) => i.id === "q1").endsByUntil).toBeNull();
    expect(d.summary.window).toMatchObject({ until: "2026-12-31T18:29:59.999Z", untilIst: "2026-12-31" });
    expect(d.summary.headline).toMatch(/^4 upcoming calendar entries starting by 2026-12-31/);
    expect(d.counts.endsByUntil).toBe(2);
  });

  test("IST edge: a workshop at 31 Dec 20:30 IST is inside; 1 Jan 00:30 IST is outside", () => {
    const r = raw(); r.workshops.push({ id: "w2", title: "New Year", startdate: ts("2026-12-31T19:00:00Z"), enddate: ts("2026-12-31T20:00:00Z"), showinapp: true });
    const ids = CAL().project(r, { now: NOW, until: "2026-12-31" }).data.items.map((i) => i.id);
    expect(ids).toContain("w1");
    expect(ids).not.toContain("w2");
  });

  test("regression: without until nothing changes (all five + no endsByUntil, no counts key)", () => {
    const d = run({});
    expect(d.items).toHaveLength(5);
    expect(d.items.every((i) => i.endsByUntil === undefined)).toBe(true);
    expect(d.counts).not.toHaveProperty("endsByUntil");
    expect(d.summary.window.until).toBeNull();
  });

  test("until before every entry -> empty with a clear headline; unreadable until is ignored", () => {
    const d = CAL().project({ ...raw(), queues: [] }, { now: NOW, until: "2026-11-18" }).data;
    expect(d.summary.headline).toBe("No calendar entries starting by 2026-11-18.");
    expect(run({ until: "soon" }).items).toHaveLength(5);
  });
});
