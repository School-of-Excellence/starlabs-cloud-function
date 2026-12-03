/* global describe, test, expect */
/**
 * content tool fix W2 (#12018, 2026-12-03): workshop rows.
 *   - the app writes the title only inside `detailpage` (copied from workshopconfiguration) — name was always null;
 *   - the enrolment status lives on `workshop participant enrolled` (Flutter workshopenrollment.dart:392-401,
 *     Angular enroll.component.ts:96), linked both ways (workshopparticipantenrolledRef / participantworkshopref).
 * Pure projection + one load against the in-memory Firestore. No real project is touched.
 */
const { makeFirestore, installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");

installFirebaseMocks();

const ref = (p) => ({ path: p, id: p.split("/").pop() });
const NOW = new Date("2026-12-03T06:00:00.000Z");
const CT = () => requireFresh("tools/content");
const WS = ref("workshopconfiguration/winningheart");

const pw = (over = {}) => ({
  id: "pw1", docref: ref("participant workshop/pw1"), profileid: "P", workshopref: WS,
  detailpage: { title: "Winning Heart Workshop" }, created: ts("2026-11-18T10:00:00Z"),
  workshopparticipantenrolledRef: ref("workshop participant enrolled/e1"), ...over,
});
const enr = (over = {}) => ({
  id: "e1", profileid: "P", workshopref: WS, participantworkshopref: ref("participant workshop/pw1"),
  status: "enrolled", enrollmentdate: ts("2026-11-18T10:00:01Z"), workshopStartedAt: ts("2026-11-18T10:00:01Z"), ...over,
});
const rows = (raw) => CT().project({ analytics: [], ...raw }, { now: NOW }).data;

describe("workshop row (W2)", () => {
  test("ticket scenario: app enrolment -> name from detailpage.title, status from the enrolment doc", () => {
    const d = rows({ workshops: [pw()], enrolled: [enr()] });
    expect(d.items).toHaveLength(1);
    expect(d.items[0]).toMatchObject({
      kind: "workshop", workshopid: "winningheart", name: "Winning Heart Workshop", status: "enrolled",
      statusSource: "workshop participant enrolled", enrollmentDocMissing: false, participantWorkshopMissing: false,
      enrolledAt: "2026-11-18T10:00:01.000Z", evergreen: false,
    });
    expect(d.counts).toMatchObject({ workshops: 1, enrollmentDocMissing: 0, participantWorkshopMissing: 0 });
  });

  test("category-based workshop not started yet -> enrollednotstarted (not 'enrolled')", () => {
    expect(rows({ workshops: [pw()], enrolled: [enr({ status: "enrollednotstarted" })] }).items[0].status).toBe("enrollednotstarted");
  });

  test("no back-link on pw (Angular manual enrol writes it, older docs may not) -> matched by participantworkshopref", () => {
    const d = rows({ workshops: [pw({ workshopparticipantenrolledRef: null })], enrolled: [enr()] });
    expect(d.items[0]).toMatchObject({ status: "enrolled", enrollmentDocMissing: false });
    expect(d.counts.participantWorkshopMissing).toBe(0);
  });

  test("regression: legacy pw with name / status and no enrolment doc keeps them, flagged", () => {
    const d = rows({ workshops: [{ id: "ws1", name: "EI Masterclass", status: "enrolled", created: ts("2026-07-14T00:00:00Z") }] });
    expect(d.items[0]).toMatchObject({ name: "EI Masterclass", status: "enrolled", statusSource: "participant workshop", enrollmentDocMissing: true });
  });

  test("enrolment doc wins over a status copied onto pw (Flutter category step writes both)", () => {
    expect(rows({ workshops: [pw({ status: "enrolled" })], enrolled: [enr({ status: "enrollednotstarted" })] }).items[0])
      .toMatchObject({ status: "enrollednotstarted", statusSource: "workshop participant enrolled" });
  });

  test("enrolment doc with no pw (half-written enrolment) -> its own row, participantWorkshopMissing", () => {
    const d = rows({ workshops: [], enrolled: [enr({ id: "e9", participantworkshopref: ref("participant workshop/gone") })] });
    expect(d.items[0]).toMatchObject({ workshopid: "winningheart", name: null, status: "enrolled", participantWorkshopMissing: true, enrollmentDocMissing: false });
    expect(d.counts).toMatchObject({ workshops: 1, participantWorkshopMissing: 1 });
  });

  test("null / empty / missing: no detailpage, null status, no dates -> nulls, never throws", () => {
    const d = rows({ workshops: [{ id: "pwX", detailpage: null }], enrolled: [enr({ id: "eX", participantworkshopref: ref("participant workshop/pwX"), status: null, enrollmentdate: null, workshopStartedAt: null })] });
    expect(d.items[0]).toMatchObject({ name: null, status: null, statusSource: null, enrolledAt: null, workshopStartedAt: null, enrollmentDocMissing: false });
    expect(rows({}).items).toEqual([]);
  });

  test("conflicting: back-link points at another enrolment -> that one is used, the unlinked one is its own row", () => {
    const d = rows({ workshops: [pw({ workshopparticipantenrolledRef: ref("workshop participant enrolled/e2") })], enrolled: [enr(), enr({ id: "e2", status: "enrollednotstarted" })] });
    expect(d.items.map((i) => [i.status, i.participantWorkshopMissing])).toEqual([["enrollednotstarted", false], ["enrolled", true]]);
  });
});

describe("load reads workshop participant enrolled", () => {
  test("one participant, other profile ignored", async () => {
    const dbs = {
      default: makeFirestore({
        "participant workshop": { pw1: { profileid: "P", workshopref: WS, detailpage: { title: "Winning Heart Workshop" }, workshopparticipantenrolledRef: ref("workshop participant enrolled/e1") } },
        "workshop participant enrolled": {
          e1: { profileid: "P", workshopref: WS, participantworkshopref: ref("participant workshop/pw1"), status: "enrolled" },
          eOther: { profileid: "SOMEONE_ELSE", workshopref: WS, status: "enrolled" },
        },
      }),
    };
    installFirebaseMocks({ dbs });
    const d = (await CT().load("P", { now: NOW })).data;
    expect(d.items).toHaveLength(1);
    expect(d.items[0]).toMatchObject({ name: "Winning Heart Workshop", status: "enrolled", enrollmentDocMissing: false });
  });
});
