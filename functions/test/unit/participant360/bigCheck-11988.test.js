/* global describe, test, expect */
/**
 * #11988 "I am CPM, not B!G, but I get B!G messages and my journey shows B!G" — tool fixes T1 + T10.
 *   T1  email archive profileid is an ARRAY -> array-contains (plus == for old string docs), in communication and bigCheck
 *   T10 downgrade "applied" from the downgradefrom purchase status; live-only B!G purchase marker; multiple live journeys /
 *       activejourney missing flagged; arena marker only for B!G queues; BIG_TEXT ignores plain English "big".
 * Pure projections + load() against the in-memory fake Firestore. No real project is touched.
 */
const { installFirebaseMocks, makeFirestore } = require("./helpers/fake-firestore");
installFirebaseMocks();
const PU = require("../../../components/participant360/tools/purchase");
const BC = require("../../../components/participant360/bigCheck");

const NOW = new Date("2026-11-25T10:00:00.000Z");
const ref = (p) => ({ path: p, id: p.split("/").pop() });
const JOURNEYS = [
  { id: "J_CPM", journey: "CPM 2026", atcmodel: "CPM" },
  { id: "J_BIG", journey: "B!G Accelerator", atcmodel: "B!G" },
  { id: "J_LYL", journey: "LYL 2026", atcmodel: "LYL" },
];
const pcOf = (d) => d.summary.programCheck;
const marker = (d, m) => pcOf(d).markers.find((i) => i.marker === m);
const P = ({ pmd, pjps = [], big = {} }) =>
  PU.project({ pmd, pjps, psps: [], names: new Map(), catalog: { journeys: JOURNEYS, products: [] }, big }, { now: NOW }).data;

describe("T10 BIG_TEXT — B!G wording only", () => {
  test.each([
    ["B!G live tonight", true], ["your b!g journey", true], ["BIG Nov broadcast", true], ["BiG Bridge", true], ["Join B!G.", true],
    ["Big news for you", false], ["big savings", false], ["BIGGER results", false], ["Bigger", false], ["", false], [null, false], [undefined, false],
  ])("%p -> %p", (text, hit) => expect(BC.BIG_TEXT.test(text)).toBe(hit));

  test("a CPM email that says 'Big news' is not a B!G message", () => {
    const d = P({ pmd: { activejourney: "J_CPM" }, pjps: [{ id: "pj1", journeyref: ref("journey/J_CPM"), journeystatus: "ongoing" }],
      big: { emails: [{ id: "E1", subject: "Big news from CPM" }, { id: "E2", subject: "B!G event invite" }] } });
    expect(marker(d, "big_messages").detail.latest.map((m) => m.id)).toEqual(["E2"]);
  });
});

describe("T10 downgrade applied", () => {
  const lead = (extra) => ({ id: "L_down", journey: "J_CPM", journeytype: "downgrade", status: "Approved", purchasedate: "2026-11-01T00:00:00Z", downgradefromparticipantjourneyproductid: "pj_big", ...extra });

  test("ticket scenario: to-id equals from-id and the B!G purchase is still ongoing -> NOT applied, flagged, pending", () => {
    const d = P({ pmd: { activejourney: "J_BIG" }, pjps: [{ id: "pj_big", journeyref: ref("journey/J_BIG"), journeystatus: "ongoing" }],
      big: { leads: [lead({ downgradetoparticipantjourneyproductid: "pj_big" })] } });
    const r = pcOf(d).downgradeRequests[0];
    expect(r).toMatchObject({ applied: false, pending: true, downgradeToEqualsFrom: true });
    expect(r.appliedCheck).toMatch(/pj_big journeystatus ongoing/);
    expect(d.summary.headline).toContain("1 downgrade request pending");
  });

  test("the from purchase is downgraded -> applied", () => {
    const d = P({ pmd: { activejourney: "J_CPM" }, pjps: [
      { id: "pj_big", journeyref: ref("journey/J_BIG"), journeystatus: "downgraded" },
      { id: "pj_cpm", journeyref: ref("journey/J_CPM"), journeystatus: "ongoing" }],
    big: { leads: [lead({ downgradetoparticipantjourneyproductid: "pj_big" })] } });
    expect(pcOf(d).downgradeRequests[0]).toMatchObject({ applied: true, pending: false, downgradeToEqualsFrom: true });
  });

  test("the from purchase is not this profile's -> not applied, said so", () => {
    const d = P({ pmd: { activejourney: "J_CPM" }, pjps: [], big: { leads: [lead({ downgradetoparticipantjourneyproductid: "pj_new" })] } });
    expect(pcOf(d).downgradeRequests[0]).toMatchObject({ applied: false, downgradeToEqualsFrom: false });
    expect(pcOf(d).downgradeRequests[0].appliedCheck).toMatch(/not found/);
  });

  test("regression: a new-purchase lead is still applied by its participantjourneyproductid; empty / null leads are safe", () => {
    expect(BC.salesLeadsOf([{ id: "L1", journeytype: "new", participantjourneyproductid: "pj1" }], [{ id: "pj1" }], new Map())[0].applied).toBe(true);
    expect(BC.salesLeadsOf(null, null, new Map())).toEqual([]);
    expect(BC.salesLeadsOf([], [], new Map())).toEqual([]);
  });
});

describe("T10 live B!G purchase and journey consistency", () => {
  test("a completed B!G purchase is history, not a marker", () => {
    const d = P({ pmd: { activejourney: "J_CPM" }, pjps: [
      { id: "pj_b", journeyref: ref("journey/J_BIG"), journeystatus: "completed" },
      { id: "pj_c", journeyref: ref("journey/J_CPM"), journeystatus: "ongoing" }] });
    expect(marker(d, "purchased_big_journey").present).toBe(false);
    expect(pcOf(d).pastBigPurchases.map((p) => p.participantjourneyproductid)).toEqual(["pj_b"]);
  });

  test("an initiated B!G purchase is a marker", () => {
    const d = P({ pmd: { activejourney: "J_CPM" }, pjps: [{ id: "pj_b", journeyref: ref("journey/J_BIG"), journeystatus: "initiated" }] });
    expect(marker(d, "purchased_big_journey").present).toBe(true);
  });

  test("ticket scenario: CPM and B!G both live, activejourney null -> both flags, headline and next step say so", () => {
    const d = P({ pmd: { activejourney: null, lastcompletedjourney: "J_BIG" }, pjps: [
      { id: "pj_b", journeyref: ref("journey/J_BIG"), journeystatus: "ongoing" },
      { id: "pj_c", journeyref: ref("journey/J_CPM"), journeystatus: "initiated" }] });
    const jc = pcOf(d).journeyConsistency;
    expect(jc).toMatchObject({ multipleLiveJourneys: true, activejourneyMissing: true });
    expect(jc.liveJourneys.map((j) => j.journeyid).sort()).toEqual(["J_BIG", "J_CPM"]);
    expect(d.summary.headline).toContain("2 live journeys");
    expect(d.summary.headline).toContain("activejourney not set");
    expect(pcOf(d).nextStep).toMatch(/2 journey purchases are initiated \/ ongoing at once/);
    expect(pcOf(d).counts.liveJourneys).toBe(2);
  });

  test("activejourney matches one of two live purchases -> no metadataVsPurchase, still multiple live", () => {
    const d = P({ pmd: { activejourney: "J_CPM" }, pjps: [
      { id: "pj_b", journeyref: ref("journey/J_BIG"), journeystatus: "ongoing" },
      { id: "pj_c", journeyref: ref("journey/J_CPM"), journeystatus: "ongoing" }] });
    expect(pcOf(d).metadataVsPurchase).toBeNull();
    expect(pcOf(d).journeyConsistency.multipleLiveJourneys).toBe(true);
  });

  test("one live purchase matching metadata -> no flags, no note; no purchases -> empty", () => {
    const d = P({ pmd: { activejourney: "J_CPM" }, pjps: [{ id: "pj", journeyref: ref("journey/J_CPM"), journeystatus: "ongoing" }] });
    expect(pcOf(d).journeyConsistency).toMatchObject({ multipleLiveJourneys: false, activejourneyMissing: false, note: null });
    expect(d.summary.headline).not.toMatch(/live journeys|activejourney not set/);
  });
});

describe("T10 arena marker by the queue's program", () => {
  const arena = (id, models) => ({ id, queueid: `Q_${id}`, status: "active", _atcmodels: models, _queuename: `Queue ${id}` });

  test("only B!G-queue arenas set the marker; CPM and unresolved arenas are counted", () => {
    const d = P({ pmd: { activejourney: "J_CPM" }, pjps: [{ id: "pj", journeyref: ref("journey/J_CPM"), journeystatus: "ongoing" }],
      big: { arenas: [arena("A1", ["B!G"]), arena("A2", ["CPM"]), arena("A3", []), { id: "A4", queueid: null }] } });
    const m = marker(d, "arena_participant");
    expect(m.present).toBe(true);
    expect(m.detail.big.map((a) => a.id)).toEqual(["A1"]);
    expect(m.detail).toMatchObject({ notBig: 1, unresolved: 2 });
    expect(pcOf(d).counts).toMatchObject({ arenaParticipations: 4, bigArenaParticipations: 1 });
  });

  test("a CPM-only arena is not a B!G marker", () => {
    const d = P({ pmd: { activejourney: "J_CPM" }, big: { arenas: [arena("A2", ["CPM"])] } });
    expect(marker(d, "arena_participant").present).toBe(false);
  });

  test("arenaProgramsOf follows queue -> arena events -> products.atcmodel; a broken chain is unresolved, never dropped", async () => {
    installFirebaseMocks({ dbs: { default: makeFirestore({
      "queue generation": { QB: { queuename: "B!G Live", arenaeventidlist: ["AE1", "AE2"] }, QC: { queuename: "CPM Day", arenaeventidlist: ["AE3"] }, QE: { queuename: "No parts" } },
      "arena events": { AE1: { productref: ref("products/PB") }, AE2: { productref: ref("products/PX") }, AE3: { productref: ref("products/PC") } },
      products: { PB: { atcmodel: "B!G" }, PX: { atcmodel: "" }, PC: { atcmodel: "CPM" } },
    }) } });
    const BCf = require("../../../components/participant360/bigCheck");
    const out = await BCf.arenaProgramsOf([
      { id: "a1", queueid: "QB" }, { id: "a2", queueid: "QC" }, { id: "a3", queueid: "QE" }, { id: "a4", queueid: "MISSING" }, { id: "a5" }]);
    expect(out.map((a) => [a.id, a._atcmodels, a._queuename])).toEqual([
      ["a1", ["B!G"], "B!G Live"], ["a2", ["CPM"], "CPM Day"], ["a3", [], "No parts"], ["a4", [], null], ["a5", [], null]]);
    expect(await BCf.arenaProgramsOf([])).toEqual([]);
  });
});

describe("T1 email archive by array profileid", () => {
  const db = () => makeFirestore({
    "email archive": {
      M_ARR: { profileid: ["P1", "P2"], subject: "B!G live this Friday", date: "2026-11-20T00:00:00Z" },
      M_STR: { profileid: "P1", subject: "Welcome to CPM", date: "2026-11-10T00:00:00Z" },
      M_OTHER: { profileid: ["P9"], subject: "B!G for someone else", date: "2026-11-21T00:00:00Z" },
      M_NONE: { subject: "no profile" },
    },
  });

  test("emailArchiveOf finds array docs and old string docs, once each, only this profile's; no profileid -> []", async () => {
    installFirebaseMocks({ dbs: { default: db() } });
    const BCf = require("../../../components/participant360/bigCheck");
    expect((await BCf.emailArchiveOf("P1")).map((d) => d.id).sort()).toEqual(["M_ARR", "M_STR"]);
    expect(await BCf.emailArchiveOf(null)).toEqual([]);
    expect(await BCf.emailArchiveOf("NOBODY")).toEqual([]);
  });

  test("ticket scenario: communication lists the array-profileid B!G email", async () => {
    installFirebaseMocks({ dbs: { default: db() } });
    const comm = require("../../../components/participant360/tools/communication");
    const r = await comm.load("P1", { now: NOW }, { participant: { profileid: "P1" } });
    const emails = r.data.items.filter((i) => i.kind === "email").map((i) => i.id).sort();
    expect(emails).toEqual(["M_ARR", "M_STR"]);
  });

  test("ticket scenario: programCheck counts the array-profileid B!G email as a B!G message", async () => {
    const jref = (id) => ({ path: `journey/${id}`, id });
    installFirebaseMocks({ dbs: { default: makeFirestore({
      "participant metadata": { P1: { activejourney: "J_CPM" } },
      participantjourneyproduct: { pj1: { profileid: "P1", journeyref: jref("J_CPM"), journeystatus: "ongoing" } },
      journey: Object.fromEntries(JOURNEYS.map((j) => [j.id, j])),
      "email archive": {
        M_ARR: { profileid: ["P1", "P2"], subject: "B!G live this Friday", date: "2026-11-20T00:00:00Z" },
        M_STR: { profileid: "P1", subject: "Welcome to CPM", date: "2026-11-10T00:00:00Z" },
      },
    }) } });
    const r = await require("../../../components/participant360/tools/purchase").handler({ profileid: "P1" }, { now: NOW, participant: { profileid: "P1" } });
    expect(marker(r.data, "big_messages").detail.latest.map((m) => m.id)).toEqual(["M_ARR"]);
    expect(pcOf(r.data).verdict).toBe("non_big_with_big_markers");
  });
});
