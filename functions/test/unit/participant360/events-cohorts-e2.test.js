/* global describe, test, expect */
/**
 * events tool fix E2 (#12030, 2026-12-03): summary.cohorts = her B!G cohorts (big cohorts.participantidlist) with
 * name and cohort event; also on the "no event participation" envelope. Reported only — no rule gates Evolution
 * Mapping videos by cohort. Pure projection + load against the in-memory Firestore. No real project is touched.
 */
const { makeFirestore, installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");
installFirebaseMocks();

const ref = (p) => ({ path: p, id: p.split("/").pop() });
const NOW = new Date("2026-12-03T06:00:00.000Z");
const EV = () => requireFresh("tools/events");

describe("cohortsOf", () => {
  test("ticket scenario: one cohort with its event name", () => {
    const names = new Map([["event collection/evNov", { name: "A&H Evolution Preparation Event - November 2026" }]]);
    expect(EV().cohortsOf([{ docid: "c1", name: "Nov Cohort A", eventref: ref("event collection/evNov") }], names))
      .toEqual([{ id: "c1", name: "Nov Cohort A", eventid: "evNov", eventname: "A&H Evolution Preparation Event - November 2026" }]);
  });
  test("null / missing: no cohorts, no name, no eventref, no names map", () => {
    expect(EV().cohortsOf(undefined)).toEqual([]);
    expect(EV().cohortsOf([{ id: "c2" }])).toEqual([{ id: "c2", name: null, eventid: null, eventname: null }]);
  });
});

describe("projection + load", () => {
  test("regression: summary.cohorts present, counts.cohorts, other summary keys untouched", () => {
    const d = EV().project({ requests: [], cohorts: [{ docid: "c1", name: "A" }, { docid: "c2", name: "B" }] }, { now: NOW }).data;
    expect(d.summary.cohorts.map((c) => c.name)).toEqual(["A", "B"]);
    expect(d.counts.cohorts).toBe(2);
    expect(d.summary).toHaveProperty("eventDelivery");
  });

  test("no event requests at all -> empty envelope still lists her cohorts (named via the cohort event)", async () => {
    installFirebaseMocks({ dbs: { default: makeFirestore({
      "big cohorts": { c1: { docid: "c1", name: "Nov Cohort A", eventref: ref("event collection/evNov"), participantidlist: ["USHA"] }, c9: { docid: "c9", name: "Other", participantidlist: ["X"] } },
      "event collection": { evNov: { name: "A&H Evolution Preparation Event - November 2026", start_date: ts("2026-11-20T00:00:00Z") } },
    }) } });
    const d = (await EV().load("USHA", { now: NOW })).data;
    expect(d.summary.headline).toBe("No event participation on record for this profile.");
    expect(d.summary.cohorts).toEqual([{ id: "c1", name: "Nov Cohort A", eventid: "evNov", eventname: "A&H Evolution Preparation Event - November 2026" }]);
    expect(d.counts.cohorts).toBe(1);
  });
});
