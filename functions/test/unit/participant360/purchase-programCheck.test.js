/* global describe, test, expect */
/**
 * purchase.summary.programCheck (#11988 "I am CPM, not B!G"; was the programCheck tool, merged into purchase).
 * Pure projection + load() against the in-memory fake Firestore. No real project is touched.
 */
const { installFirebaseMocks, makeFirestore } = require("./helpers/fake-firestore");
installFirebaseMocks();
const TOOL = "../../../components/participant360/tools/purchase";
const PU = require(TOOL);
const { pickLead } = require("../../../components/participant360/bigCheck");

const NOW = new Date("2026-11-25T10:00:00.000Z");
const ref = (p) => ({ path: p, id: p.split("/").pop() });
const JOURNEYS = [
  { id: "J_CPM", journey: "CPM 2026", atcmodel: "CPM" },
  { id: "J_BIG", journey: "B!G Accelerator", atcmodel: "B!G" },
  { id: "J_NAMEBIG", journey: "BiG Bridge", atcmodel: "CPM" }, // named like B!G, configured as CPM
];
const pcOf = (d) => d.summary.programCheck;
const marker = (d, m) => pcOf(d).markers.find((i) => i.marker === m);
/** purchase.project with the B!G extras (big = what bigCheck.loadBigRaw returns). */
const P = ({ pmd, pjps = [], big = {} }) =>
  PU.project({ pmd, pjps, psps: [], names: new Map(), catalog: { journeys: JOURNEYS, products: [] }, big }, { now: NOW }).data;

describe("purchase.programCheck (pure)", () => {
  test("CPM participant with leftover B!G markers -> non_big_with_big_markers, each marker listed with its effect", () => {
    const d = P({
      pmd: { activejourney: "J_CPM", lastcompletedjourney: "J_BIG", customerstatus: "active", mapatcmodeltobiglevel: { "B!G": "L2", CPM: "L1" } },
      pjps: [
        { id: "pj1", journeyref: ref("journey/J_CPM"), journeystatus: "ongoing" },
        { id: "pj0", journeyref: ref("journey/J_BIG"), journeystatus: "cancelled" },
      ],
      big: {
        cohorts: [{ id: "C1", cohortname: "B!G Cohort 7" }],
        invitations: [{ id: "I1", eventref: ref("event collection/E1"), status: "sent" }],
        emails: [{ id: "M1", subject: "Your B!G journey starts", broadcastname: "BIG Nov", date: "2026-11-20T00:00:00Z" }, { id: "M2", subject: "Welcome to CPM" }],
        pushes: [{ id: "N1", title: "B!G live tonight", date: "2026-11-21T00:00:00Z" }],
      },
    });

    // the program is purchase's own journeyFamily — one rule, not a second copy
    expect(d.summary.journeyFamily).toMatchObject({ journeyid: "J_CPM", atcmodel: "CPM", family: "CPM" });
    expect(pcOf(d).program).toMatchObject({ journeyid: "J_CPM", atcmodel: "CPM", family: "CPM", source: "activejourney" });
    expect(pcOf(d).verdict).toBe("non_big_with_big_markers");
    expect(marker(d, "activejourney_big").present).toBe(false);
    // lastcompletedjourney is B!G but activejourney is set -> not in the B!G lists
    expect(marker(d, "lastcompletedjourney_big").present).toBe(false);
    // the cancelled B!G purchase does not count
    expect(marker(d, "purchased_big_journey").present).toBe(false);
    expect(marker(d, "big_cohort_member")).toMatchObject({ present: true, detail: [{ cohortid: "C1", name: "B!G Cohort 7" }] });
    expect(marker(d, "big_invitation").present).toBe(true);
    expect(marker(d, "arena_participant").present).toBe(false);
    // the B!G level map is a HIDDEN_KEY (ATC-derived): never read, never returned
    expect(marker(d, "big_level")).toBeUndefined();
    expect(JSON.stringify(d)).not.toMatch(/mapatcmodeltobiglevel|Level 2|"L2"/);
    expect(marker(d, "big_messages").detail.latest.map((m) => m.id)).toEqual(["N1", "M1"]);
    expect(pcOf(d).markers).toHaveLength(7);
    expect(pcOf(d).counts).toMatchObject({ bigMarkers: 3, bigMessages: 2, bigPurchases: 0 });
    expect(d.counts).toMatchObject({ total: 2, bigMarkers: 3 });
    expect(d.summary.headline).toContain("program CPM · B!G markers: big_cohort_member, big_invitation, big_messages");
    expect(pcOf(d).markers.every((i) => typeof i.effect === "string")).toBe(true);
  });

  test("the system journey itself is B!G -> big_journey_assigned", () => {
    const d = P({ pmd: { activejourney: "J_BIG" }, pjps: [{ id: "pj", journeyref: ref("journey/J_BIG"), journeystatus: "ongoing" }] });
    expect(pcOf(d).verdict).toBe("big_journey_assigned");
    expect(marker(d, "activejourney_big").present).toBe(true);
    expect(marker(d, "purchased_big_journey").present).toBe(true);
    expect(pcOf(d).nextStep).toMatch(/journey mapping is wrong/);
  });

  test("atcmodel wins over a B!G-looking name; no markers -> no_big_markers", () => {
    const d = P({ pmd: { activejourney: "J_NAMEBIG" } });
    expect(pcOf(d).program).toMatchObject({ family: "CPM", matchedBy: "journey.atcmodel" });
    expect(pcOf(d).verdict).toBe("no_big_markers");
  });

  test("no activejourney: B!G lastcompletedjourney puts them in the B!G lists", () => {
    const d = P({ pmd: { lastcompletedjourney: "J_BIG" } });
    expect(marker(d, "lastcompletedjourney_big").present).toBe(true);
    expect(pcOf(d).program.source).toBe("lastcompletedjourney");
    expect(pcOf(d).verdict).toBe("big_journey_assigned");
  });

  test("activejourney differs from the live purchase -> flagged; nothing on record -> unknown_program", () => {
    const d = P({ pmd: { activejourney: "J_BIG" }, pjps: [{ id: "pj", journeyref: ref("journey/J_CPM"), journeystatus: "ongoing" }] });
    expect(pcOf(d).metadataVsPurchase).toMatchObject({ activejourney: "J_BIG", livePurchaseJourney: "J_CPM" });
    expect(d.summary.headline).toContain("activejourney ≠ live purchase");
    const u = P({ pmd: {} });
    expect(pcOf(u).verdict).toBe("unknown_program");
    expect(pcOf(u).program).toBeNull();
  });
});

describe("purchase.programCheck: sales record (salesleads, allow-listed)", () => {
  const LEAD_CPM = {
    id: "L_cpm", journey: "J_CPM", journeytype: "new", purchaselabel: "CPM 2026", status: "Approved", purchasedate: "2026-01-10T00:00:00Z", salespersonname: "Ravi",
    totalpurchasevalue: 354000, phonenumber: "9999999999", email: "sangita@example.com", billingaddress: "x", notes: "secret", gstno: "G1",
  };

  test("sales sold CPM, system journey is B!G -> mismatch; next step says correct the journey", () => {
    const d = P({
      pmd: { activejourney: "J_BIG" },
      pjps: [{ id: "pj_big", journeyref: ref("journey/J_BIG"), journeystatus: "ongoing", salesleadsref: ref("salesleads/L_cpm") }],
      big: { leads: [LEAD_CPM] },
    });
    expect(pcOf(d).soldProgram).toMatchObject({ leadid: "L_cpm", journeyid: "J_CPM", family: "CPM", journeytype: "new", status: "approved", applied: true });
    expect(pcOf(d).salesVsSystem).toBe("mismatch");
    expect(pcOf(d).verdict).toBe("big_journey_assigned");
    expect(pcOf(d).nextStep).toMatch(/sales sold CPM 2026 \(CPM, new\) — the journey mapping is wrong/);
    expect(d.summary.headline).toContain("sales: CPM 2026 (CPM, new, approved) ≠ system");
    expect(d.counts).toMatchObject({ salesLeads: 1, pendingDowngrades: 0 });
  });

  test("only allow-listed lead fields come out (no amounts, phone, email, billing, notes)", () => {
    const d = P({ pmd: { activejourney: "J_CPM" }, big: { leads: [LEAD_CPM] } });
    const out = JSON.stringify(d);
    for (const s of ["354000", "9999999999", "sangita@example.com", "secret", "billingaddress", "gstno"]) expect(out).not.toContain(s);
    expect(pickLead(LEAD_CPM)).toEqual({ id: "L_cpm", journey: "J_CPM", journeytype: "new", purchaselabel: "CPM 2026", status: "Approved", purchasedate: "2026-01-10T00:00:00Z", salespersonname: "Ravi" });
    expect(pcOf(d).salesVsSystem).toBe("match");
  });

  test("downgrade request not applied -> pending; rejected leads never count as sold", () => {
    const leads = [
      LEAD_CPM,
      { id: "L_down", journey: "J_CPM", journeytype: "downgrade", status: null, purchasedate: "2026-11-01T00:00:00Z", downgradefromparticipantjourneyproductid: "pj_big", downgradetoparticipantjourneyproductid: "pj_new" },
      { id: "L_rej", journey: "J_BIG", journeytype: "upgrade", status: "Rejected", purchasedate: "2026-11-20T00:00:00Z" },
    ];
    const d = P({ pmd: { activejourney: "J_BIG" }, pjps: [{ id: "pj_big", journeyref: ref("journey/J_BIG"), journeystatus: "ongoing" }], big: { leads } });
    expect(pcOf(d).soldProgram).toMatchObject({ leadid: "L_down", journeytype: "downgrade", status: "pending", applied: false, family: "CPM" });
    expect(pcOf(d).downgradeRequests).toEqual([expect.objectContaining({ leadid: "L_down", pending: true, status: "pending" })]);
    expect(d.counts.pendingDowngrades).toBe(1);
    expect(d.summary.headline).toContain("1 downgrade request pending");
    expect(pcOf(d).nextStep).toMatch(/A downgrade request is registered and not applied yet \(lead L_down, pending\)/);
    expect(pcOf(d).salesLeads.map((l) => l.leadid)).toEqual(["L_rej", "L_down", "L_cpm"]); // newest first
  });

  test("downgrade applied once its target journey purchase exists; no leads -> escalate to sales", () => {
    const lead = { id: "L_down", journey: "J_CPM", journeytype: "downgrade", status: "Approved", purchasedate: "2026-11-01T00:00:00Z", downgradetoparticipantjourneyproductid: "pj_new" };
    const d = P({ pmd: { activejourney: "J_CPM" }, pjps: [{ id: "pj_new", journeyref: ref("journey/J_CPM"), journeystatus: "ongoing" }], big: { leads: [lead] } });
    expect(pcOf(d).downgradeRequests[0]).toMatchObject({ applied: true, pending: false });
    const n = P({ pmd: { activejourney: "J_CPM" } });
    expect(n.summary.headline).toContain("no sales lead");
    expect(pcOf(n).nextStep).toMatch(/No sales lead on record — escalate to sales/);
    expect(pcOf(n).salesVsSystem).toBe("unknown");
  });
});

describe("purchase.load with programCheck (fake Firestore)", () => {
  test("reads cohorts by profileid and by uid and dedupes them; only this participant's docs", async () => {
    const jref = (id) => ({ path: `journey/${id}`, id });
    const db = makeFirestore({
      "participant metadata": { P1: { activejourney: "J_CPM", mapatcmodeltobiglevel: { "B!G": "L2" } } },
      participantjourneyproduct: { pj1: { profileid: "P1", journeyref: jref("J_CPM"), journeystatus: "ongoing" }, pjX: { profileid: "P9", journeyref: jref("J_BIG"), journeystatus: "ongoing" } },
      journey: Object.fromEntries(JOURNEYS.map((j) => [j.id, j])),
      "big cohorts": {
        C1: { cohortname: "B!G 7", participantidlist: ["P1"], members: ["U1"] },
        C2: { cohortname: "B!G 8", participantidlist: [], members: ["U1"] },
        C3: { cohortname: "other", participantidlist: ["P9"], members: ["U9"] },
      },
      biginvitation: { I1: { profileid: "P1", status: "sent" }, I9: { profileid: "P9" } },
      "email archive": { M1: { profileid: "P1", subject: "B!G live", date: "2026-11-20T00:00:00Z" } },
    });
    installFirebaseMocks({ dbs: { default: db } });
    const tool = require(TOOL);
    const r = await tool.handler({ profileid: "P1" }, { now: NOW, participant: { profileid: "P1", uid: "U1" } });
    expect(pcOf(r.data).program).toMatchObject({ journeyid: "J_CPM", family: "CPM" });
    expect(marker(r.data, "big_cohort_member").detail.map((c) => c.cohortid).sort()).toEqual(["C1", "C2"]);
    expect(marker(r.data, "big_invitation").detail.map((i) => i.id)).toEqual(["I1"]);
    expect(marker(r.data, "purchased_big_journey").present).toBe(false);
    expect(pcOf(r.data).counts.bigMessages).toBe(1);
    expect(pcOf(r.data).verdict).toBe("non_big_with_big_markers");
    expect(JSON.stringify(r.data)).not.toMatch(/mapatcmodeltobiglevel/);
  });

  test("nothing on record -> the usual empty envelope, no programCheck", async () => {
    installFirebaseMocks({ dbs: { default: makeFirestore({}) } });
    const r = await require(TOOL).handler({ profileid: "NOPE" }, { now: NOW, participant: { profileid: "NOPE" } });
    expect(r.data.summary.headline).toBe("No journey purchase on record for this profile.");
    expect(r.data.summary.programCheck).toBeUndefined();
    expect(r.data.items).toEqual([]);
  });

  test("no journey purchase but a sales lead -> still answers program, sales record and verdict", async () => {
    const LEAD = { journey: "J_CPM", journeytype: "new", status: "Approved", purchasedate: "2026-01-10T00:00:00Z", profileid: "P1", phonenumber: "9999999999", totalpurchasevalue: 354000 };
    const db = makeFirestore({
      "participant metadata": { P1: { activejourney: "J_BIG" } },
      journey: Object.fromEntries(JOURNEYS.map((j) => [j.id, j])),
      salesleads: { L_cpm: LEAD, L_other: { journey: "J_BIG", journeytype: "new", profileid: "P9" } },
    });
    installFirebaseMocks({ dbs: { default: db } });
    const r = await require(TOOL).handler({ profileid: "P1" }, { now: NOW, participant: { profileid: "P1" } });
    expect(r.data.counts.total).toBe(0);
    expect(r.data.summary.headline).toMatch(/^No journey purchase on record for this profile\. · program B!G/);
    expect(pcOf(r.data).salesLeads.map((l) => l.leadid)).toEqual(["L_cpm"]);
    expect(pcOf(r.data).salesVsSystem).toBe("mismatch");
    expect(pcOf(r.data).verdict).toBe("big_journey_assigned");
    expect(JSON.stringify(r.data)).not.toMatch(/9999999999|354000/);
  });
});

describe("purchase.programCheck: Watson (finance) program vs the system journey", () => {
  // Watson purchases as the endpoint returns them (fetchFinance -> { status, raw: { purchases } })
  const W = (purchases) => ({ status: "ok", raw: { participant: { id: "W1" }, purchases } });
  const CPM_W = { id: "wp_cpm", product: "CPM.", purchasestatus: "active", purchasetype: "journey", purchasedate: "2026-01-10" };

  test("Watson CPM, sales CPM, system B!G -> Watson and sales agree, the StarLabs journey is the one to correct", () => {
    const d = P({ pmd: { activejourney: "J_BIG" }, pjps: [{ id: "pj", journeyref: ref("journey/J_BIG"), journeystatus: "ongoing" }],
      big: { leads: [{ id: "L1", journey: "J_CPM", journeytype: "new", status: "Approved", purchasedate: "2026-01-09T00:00:00Z" }], watson: W([CPM_W]) } });
    expect(pcOf(d).watsonProgram).toMatchObject({ status: "ok", current: { purchaseid: "wp_cpm", label: "CPM.", family: "CPM", role: "journey" } });
    expect(pcOf(d)).toMatchObject({ watsonVsSystem: "mismatch", watsonVsSales: "match", salesVsSystem: "mismatch",
      programsCompared: { system: "BiG", sales: "CPM", watson: "CPM", allAgree: false } });
    expect(pcOf(d).nextStep).toMatch(/Watson \(finance\) holds CPM\. \(CPM\), not the system journey's B!G — Watson and sales agree, so the StarLabs journey is the one to correct\./);
    expect(d.summary.headline).toContain("· Watson: CPM. (CPM) ≠ system");
  });

  test("an upgraded-from or add-on purchase is not the current program; cancelled ones are ignored", () => {
    const d = P({ pmd: { activejourney: "J_CPM" }, big: { watson: W([
      { id: "old", product: "B!G", purchasestatus: "upgrade", purchasedate: "2025-05-01" },
      { id: "add", product: "WiSH", purchasestatus: "addons", purchasetype: "addons", purchasedate: "2026-03-01" },
      { id: "x", product: "uP!", cancelled: true, purchasedate: "2026-04-01" },
      CPM_W,
    ]) } });
    expect(pcOf(d).watsonProgram.current.purchaseid).toBe("wp_cpm");
    expect(pcOf(d).watsonProgram.others.map((o) => o.purchaseid)).toEqual(["add", "old"]);
    expect(pcOf(d)).toMatchObject({ watsonVsSystem: "match", programsCompared: { system: "CPM", watson: "CPM", allAgree: null } }); // no sales lead -> null
    expect(d.counts.watsonLivePurchases).toBe(3);
  });

  test("Watson agrees with the system, only the sales lead differs -> confirm with sales", () => {
    const d = P({ pmd: { activejourney: "J_CPM" }, big: { leads: [{ id: "L1", journey: "J_BIG", journeytype: "new", status: "Approved", purchasedate: "2026-01-09T00:00:00Z" }], watson: W([CPM_W]) } });
    expect(pcOf(d).nextStep).toMatch(/Watson \(finance\) agrees with the system \(CPM\. \(CPM\)\); only the sales lead differs — confirm with sales\./);
  });

  test("a label no rule recognises cannot be compared; Watson not configured / not found is said, never guessed", () => {
    const other = P({ pmd: { activejourney: "J_CPM" }, big: { watson: W([{ id: "w", product: "CTD", purchasestatus: "active", purchasedate: "2026-02-01" }]) } });
    expect(pcOf(other)).toMatchObject({ watsonVsSystem: "unknown", programsCompared: { watson: null } });
    const nc = P({ pmd: { activejourney: "J_CPM" }, big: { watson: { status: "not_configured", error: "WATSON_FINANCE_URL not set" } } });
    expect(pcOf(nc)).toMatchObject({ watsonVsSystem: "unknown", watsonProgram: { status: "not_configured", current: null } });
    expect(pcOf(nc).nextStep).toMatch(/Watson not checked \(finance endpoint not configured\) — compare with the Watson purchase by hand\./);
    expect(nc.summary.headline).toContain("· Watson not checked (not_configured)");
    expect(pcOf(P({ pmd: { activejourney: "J_CPM" }, big: { watson: { status: "not_found" } } })).nextStep).toMatch(/no Watson record/);
  });

  test("load calls the Watson endpoint with her email and profileid", async () => {
    installFirebaseMocks({ dbs: { default: makeFirestore({
      "participant metadata": { P1: { activejourney: "J_BIG" } },
      participantjourneyproduct: { pj: { profileid: "P1", journeyref: ref("journey/J_BIG"), journeystatus: "ongoing" } },
      journey: Object.fromEntries(JOURNEYS.map((j) => [j.id, j])),
    }) } });
    const watsonApi = require("../../../components/participant360/watsonApi");
    const calls = [];
    watsonApi.setUrl("https://watson.example.test/getParticipantFinance"); watsonApi.setKey("k");
    watsonApi.setPost(async (url, body) => { calls.push(body); return { status: 200, data: { participant: { id: "W1" }, purchases: [CPM_W] } }; });
    try {
      const r = await require(TOOL).handler({ profileid: "P1" }, { now: NOW, participant: { profileid: "P1", email: "p1@example.com" } });
      expect(calls).toEqual([{ email: "p1@example.com", profileid: "P1" }]);
      expect(pcOf(r.data)).toMatchObject({ watsonVsSystem: "mismatch", watsonProgram: { current: { family: "CPM" } } });
    } finally { watsonApi.setUrl(null); watsonApi.setKey(null); watsonApi.setPost(null); }
  });
});
