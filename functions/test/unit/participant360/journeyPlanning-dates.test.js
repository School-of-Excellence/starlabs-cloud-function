/* global describe, test, expect, jest, beforeEach */
/**
 * journeyPlanning: exact delivery date from participantsproduct.eventref (event collection / queue generation),
 * summary.nextDelivery (event date, else plan month), and participanttentativedate documented as participant-set.
 */
const { makeFirestore, installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");

installFirebaseMocks();
const ref = (p) => ({ path: p, id: p.split("/").pop() });
const NOW = new Date("2026-11-18T10:00:00.000Z");
const names = new Map([
  ["products/bt", { product: "BT Live" }], ["products/up", { product: "uP Live" }], ["products/kick", { product: "Kick-off" }],
  ["event collection/ev1", { name: "BT Live Dec", start_date: ts("2026-12-12T03:30:00Z"), end_date: ts("2026-12-14T12:30:00Z") }],
  ["queue generation/q1", { queuename: "MIG Mumbai", queuestartdate: ts("2027-01-10T00:00:00Z"), queueenddate: ts("2027-01-11T00:00:00Z") }],
  ["event collection/old", { name: "Kick-off Oct", start_date: ts("2026-10-01T00:00:00Z"), end_date: ts("2026-10-02T00:00:00Z") }],
]);
const psp = (o) => ({ id: "PP", profileid: "P1", status: null, ...o });
const run = (psps) => requireFresh("tools/journeyPlanning").project({ psps, plans: [], names }, { now: NOW }).data;

describe("delivery date from eventref", () => {
  test("event collection and queue generation dates per product; none without eventref; missing doc kept", () => {
    const d = run([
      psp({ id: "A", productref: ref("products/bt"), eventref: ref("event collection/ev1"), tentativestart: ts("2026-12-01T00:00:00Z"), status: "initiated" }),
      psp({ id: "B", productref: ref("products/up"), eventref: ref("queue generation/q1"), tentativestart: ts("2027-01-01T00:00:00Z") }),
      psp({ id: "C", productref: ref("products/kick"), tentativestart: ts("2027-02-01T00:00:00Z") }),
      psp({ id: "D", productref: ref("products/kick"), eventref: ref("event collection/gone") }),
    ]);
    const p = (id) => d.items.flatMap((m) => m.products).find((x) => x.participantproductid === id);
    expect(p("A").deliveryDate).toEqual({ eventref: "event collection/ev1", eventname: "BT Live Dec", start: "2026-12-12T03:30:00.000Z", end: "2026-12-14T12:30:00.000Z", source: "event collection" });
    expect(p("B").deliveryDate).toMatchObject({ eventname: "MIG Mumbai", start: "2027-01-10T00:00:00.000Z", source: "queue generation" });
    expect(p("C").deliveryDate).toBeNull();
    expect(d.summary.nextDelivery).toEqual({ participantproductid: "A", productname: "BT Live", status: "initiated", dateSource: "event",
      deliveryDate: { eventref: "event collection/ev1", eventname: "BT Live Dec", start: "2026-12-12T03:30:00.000Z", end: "2026-12-14T12:30:00.000Z", source: "event collection" }, month: "2026-12", planMonth: "2026-12", planOutdated: false, note: null });
    expect(d.summary.headline).toMatch(/next delivery: BT Live at BT Live Dec 2026-12-12–2026-12-14/);
  });
  test("completed products and past events are skipped; no dated product -> next planned product by plan month", () => {
    const d = run([
      psp({ id: "K", productref: ref("products/kick"), eventref: ref("event collection/old"), status: "ongoing", tentativestart: ts("2026-10-01T00:00:00Z") }),
      psp({ id: "X", productref: ref("products/bt"), eventref: ref("event collection/ev1"), status: "completed" }),
      psp({ id: "N", productref: ref("products/up"), tentativestart: ts("2027-01-01T00:00:00Z") }),
    ]);
    expect(d.summary.nextDelivery).toEqual({ participantproductid: "N", productname: "uP Live", status: null, dateSource: "planMonth", deliveryDate: null, month: "2027-01", planMonth: "2027-01", planOutdated: false, note: "not tied to an event yet — month only" });
    expect(d.summary.headline).not.toMatch(/next delivery:/);
  });
  test("nothing planned -> null", () => {
    expect(run([psp({ productref: ref("products/bt"), status: "completed" })]).summary.nextDelivery).toBeNull();
  });
});

describe("load fetches the eventref docs", () => {
  let dbs;
  beforeEach(() => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    dbs = { default: makeFirestore({
      participantsproduct: { A: { profileid: "P1", productref: ref("products/bt"), eventref: ref("event collection/ev1"), status: "initiated", tentativestart: ts("2026-12-01T00:00:00Z") } },
      products: { bt: { product: "BT Live" } },
      "event collection": { ev1: { name: "BT Live Dec", start_date: ts("2026-12-12T03:30:00Z"), end_date: ts("2026-12-14T12:30:00Z") } },
    }) };
    installFirebaseMocks({ dbs });
  });
  test("deliveryDate filled from the real event doc", async () => {
    const d = (await requireFresh("tools/journeyPlanning").load("P1", { now: NOW })).data;
    expect(d.summary.nextDelivery).toMatchObject({ dateSource: "event", deliveryDate: { eventname: "BT Live Dec", start: "2026-12-12T03:30:00.000Z" } });
  });
});

describe("planMatchesEvent (tentativestart month vs eventref month)", () => {
  test("same month -> true; different month -> false and listed; no event or no plan -> null; completed not listed", () => {
    const d = run([
      psp({ id: "A", productref: ref("products/bt"), eventref: ref("event collection/ev1"), tentativestart: ts("2026-11-30T18:30:00Z"), status: "initiated" }), // 1 Dec IST
      psp({ id: "B", productref: ref("products/up"), eventref: ref("queue generation/q1"), tentativestart: ts("2026-11-30T18:30:00Z") }),                  // plan Dec, queue Jan
      psp({ id: "C", productref: ref("products/kick"), tentativestart: ts("2027-02-01T00:00:00Z") }),                                                      // no event
      psp({ id: "D", productref: ref("products/kick"), eventref: ref("event collection/ev1") }),                                                           // no plan
      psp({ id: "E", productref: ref("products/bt"), eventref: ref("queue generation/q1"), tentativestart: ts("2026-11-30T18:30:00Z"), status: "completed" }),
    ]);
    const p = (id) => d.items.flatMap((m) => m.products).find((x) => x.participantproductid === id) || null;
    expect([p("A").planMatchesEvent, p("B").planMatchesEvent, p("C").planMatchesEvent]).toEqual([true, false, null]);
    expect(p("B")).toMatchObject({ planMonth: "2026-12", eventMonth: "2027-01" });
    expect(d.summary.planEventMismatch).toEqual([{ participantproductid: "B", productname: "uP Live", status: null, planMonth: "2026-12", eventMonth: "2027-01", eventname: "MIG Mumbai", eventStart: "2027-01-10T00:00:00.000Z" }]);
    expect(d.counts.planEventMismatch).toBe(1);
    expect(d.summary.headline).toMatch(/plan ≠ event: uP Live planned 2026-12, event 2027-01/);
  });
});

describe("effectiveDelivery: event dates when approved for an event, else the plan month; event wins on mismatch", () => {
  const prods = () => [
    psp({ id: "EV", productref: ref("products/bt"), eventref: ref("event collection/ev1"), tentativestart: ts("2026-11-30T18:30:00Z"), status: "initiated" }), // plan Dec = event Dec
    psp({ id: "MM", productref: ref("products/up"), eventref: ref("queue generation/q1"), tentativestart: ts("2026-11-30T18:30:00Z") }),                  // plan Dec, event Jan
    psp({ id: "PL", productref: ref("products/kick"), tentativestart: ts("2027-01-31T18:30:00Z") }),                                                     // plan Feb, no event
    psp({ id: "NO", productref: ref("products/kick") }),                                                                                                  // nothing
  ];
  const all = (d) => d.items.flatMap((m) => m.products.map((p) => [m.month, p]));
  const P = (d, id) => all(d).find(([, p]) => p.participantproductid === id);

  test("per product: source, month, dates, outdated note", () => {
    const d = run(prods());
    expect(P(d, "EV")[1].effectiveDelivery).toEqual({ source: "event", month: "2026-12", start: "2026-12-12T03:30:00.000Z", end: "2026-12-14T12:30:00.000Z", eventname: "BT Live Dec", planOutdated: false, note: null });
    expect(P(d, "MM")[1].effectiveDelivery).toEqual({ source: "event", month: "2027-01", start: "2027-01-10T00:00:00.000Z", end: "2027-01-11T00:00:00.000Z", eventname: "MIG Mumbai", planOutdated: true,
      note: "planned 2026-12, but the event is 2027-01 — use the event dates" });
    expect(P(d, "PL")[1].effectiveDelivery).toMatchObject({ source: "planMonth", month: "2027-02", start: null, planOutdated: false, note: "not tied to an event yet — month only" });
    expect(d.summary.unplannedProducts).toBe(1); // NO only
  });
  test("a product sits in the month of its effective date (the event month, not the outdated plan month)", () => {
    const d = run(prods());
    expect(P(d, "MM")[0]).toBe("2027-01");
    expect(d.items.find((m) => m.month === "2026-12").products.map((p) => p.participantproductid)).toEqual(["EV"]);
  });
  test("next planned / next delivery use the effective date; outdated plan is flagged; future event is not overdue", () => {
    const d = run(prods());
    expect(d.summary.nextPlannedProduct).toMatchObject({ participantproductid: "MM", effectiveDelivery: { source: "event", planOutdated: true } });
    expect(d.summary.nextDelivery).toMatchObject({ participantproductid: "EV", dateSource: "event", month: "2026-12", planOutdated: false });
    expect(d.summary.headline).toMatch(/next planned: uP Live \(event 2027-01-10\)/);
    const late = run([psp({ id: "L", productref: ref("products/up"), eventref: ref("queue generation/q1"), tentativestart: ts("2026-10-01T00:00:00Z") })]);
    expect(late.items.flatMap((m) => m.products)[0]).toMatchObject({ isOverdue: false, effectiveDelivery: { planOutdated: true } }); // plan month passed, event still to come
  });
});
