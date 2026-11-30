/* global describe, test, expect */
/**
 * programCheck (#11988 "I am CPM, not B!G") — pure projection + load() against the in-memory fake Firestore.
 * No real project is touched.
 */
const { installFirebaseMocks, makeFirestore } = require("./helpers/fake-firestore");
installFirebaseMocks();
const TOOL = "../../../components/participant360/tools/programCheck";
const PC = require(TOOL);

const NOW = new Date("2026-11-25T10:00:00.000Z");
const ref = (p) => ({ path: p, id: p.split("/").pop() });
const JOURNEYS = [
  { id: "J_CPM", journey: "CPM 2026", atcmodel: "CPM" },
  { id: "J_BIG", journey: "B!G Accelerator", atcmodel: "B!G" },
  { id: "J_NAMEBIG", journey: "BiG Bridge", atcmodel: "CPM" }, // named like B!G, configured as CPM
];
const marker = (d, m) => d.items.find((i) => i.marker === m);

describe("programCheck.project", () => {
  test("CPM participant with leftover B!G markers -> non_big_with_big_markers, each marker listed with its effect", () => {
    const d = PC.project({
      pmd: { activejourney: "J_CPM", lastcompletedjourney: "J_BIG", customerstatus: "active", mapatcmodeltobiglevel: { "B!G": "L2", CPM: "L1" } },
      pjps: [
        { id: "pj1", journeyref: ref("journey/J_CPM"), journeystatus: "ongoing" },
        { id: "pj0", journeyref: ref("journey/J_BIG"), journeystatus: "cancelled" },
      ],
      journeys: JOURNEYS,
      cohorts: [{ id: "C1", cohortname: "B!G Cohort 7" }],
      invitations: [{ id: "I1", eventref: ref("event collection/E1"), status: "sent" }],
      arenas: [],
      emails: [{ id: "M1", subject: "Your B!G journey starts", broadcastname: "BIG Nov", date: "2026-11-20T00:00:00Z" }, { id: "M2", subject: "Welcome to CPM" }],
      pushes: [{ id: "N1", title: "B!G live tonight", date: "2026-11-21T00:00:00Z" }],
    }, { now: NOW }).data;

    expect(d.summary.program).toMatchObject({ journeyid: "J_CPM", atcmodel: "CPM", family: "CPM", source: "participant metadata.activejourney" });
    expect(d.summary.verdict).toBe("non_big_with_big_markers");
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
    expect(d.counts).toMatchObject({ total: 7, bigMarkers: 3, bigMessages: 2, bigPurchases: 0, returned: 7 });
    expect(d.summary.headline).toContain("CPM 2026 (CPM; from participant metadata.activejourney)");
    expect(d.summary.headline).toContain("B!G markers: big_cohort_member, big_invitation, big_messages");
    expect(d.items.every((i) => typeof i.effect === "string")).toBe(true);
  });

  test("the system journey itself is B!G -> big_journey_assigned", () => {
    const d = PC.project({ pmd: { activejourney: "J_BIG" }, pjps: [{ id: "pj", journeyref: ref("journey/J_BIG"), journeystatus: "ongoing" }], journeys: JOURNEYS }, { now: NOW }).data;
    expect(d.summary.verdict).toBe("big_journey_assigned");
    expect(marker(d, "activejourney_big").present).toBe(true);
    expect(marker(d, "purchased_big_journey").present).toBe(true);
    expect(d.summary.nextStep).toMatch(/journey mapping is wrong/);
  });

  test("atcmodel wins over a B!G-looking name; no markers -> no_big_markers", () => {
    const d = PC.project({ pmd: { activejourney: "J_NAMEBIG" }, pjps: [], journeys: JOURNEYS }, { now: NOW }).data;
    expect(d.summary.program).toMatchObject({ family: "CPM", matchedBy: "journey.atcmodel" });
    expect(d.summary.verdict).toBe("no_big_markers");
  });

  test("no activejourney: B!G lastcompletedjourney puts them in the B!G lists", () => {
    const d = PC.project({ pmd: { lastcompletedjourney: "J_BIG" }, pjps: [], journeys: JOURNEYS }, { now: NOW }).data;
    expect(marker(d, "lastcompletedjourney_big").present).toBe(true);
    expect(d.summary.program.source).toBe("participant metadata.lastcompletedjourney");
    expect(d.summary.verdict).toBe("big_journey_assigned");
  });

  test("activejourney differs from the live purchase -> flagged; nothing on record -> unknown_program", () => {
    const d = PC.project({ pmd: { activejourney: "J_BIG" }, pjps: [{ id: "pj", journeyref: ref("journey/J_CPM"), journeystatus: "ongoing" }], journeys: JOURNEYS }, { now: NOW }).data;
    expect(d.summary.metadataVsPurchase).toMatchObject({ activejourney: "J_BIG", livePurchaseJourney: "J_CPM" });
    expect(d.summary.headline).toContain("activejourney ≠ live purchase");
    const u = PC.project({ pmd: {}, pjps: [], journeys: JOURNEYS }, { now: NOW }).data;
    expect(u.summary.verdict).toBe("unknown_program");
    expect(u.summary.program).toBeNull();
  });
});

describe("programCheck.load (fake Firestore)", () => {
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
    expect(r.data.summary.program).toMatchObject({ journeyid: "J_CPM", family: "CPM" });
    expect(marker(r.data, "big_cohort_member").detail.map((c) => c.cohortid).sort()).toEqual(["C1", "C2"]);
    expect(marker(r.data, "big_invitation").detail.map((i) => i.id)).toEqual(["I1"]);
    expect(marker(r.data, "purchased_big_journey").present).toBe(false);
    expect(r.data.counts.bigMessages).toBe(1);
    expect(r.data.summary.verdict).toBe("non_big_with_big_markers");
    expect(JSON.stringify(r.data)).not.toMatch(/mapatcmodeltobiglevel/);
  });

  test("nothing on record -> empty envelope with verdict unknown_program", async () => {
    installFirebaseMocks({ dbs: { default: makeFirestore({}) } });
    const r = await require(TOOL).handler({ profileid: "NOPE" }, { now: NOW, participant: { profileid: "NOPE" } });
    expect(r.data.summary.verdict).toBe("unknown_program");
    expect(r.data.items).toEqual([]);
  });
});

describe("programCheck: sales record (salesleads, allow-listed)", () => {
  const LEAD_CPM = {
    id: "L_cpm", journey: "J_CPM", journeytype: "new", purchaselabel: "CPM 2026", status: "Approved", purchasedate: "2026-01-10T00:00:00Z", salespersonname: "Ravi",
    totalpurchasevalue: 354000, phonenumber: "9999999999", email: "sangita@example.com", billingaddress: "x", notes: "secret", gstno: "G1",
  };

  test("sales sold CPM, system journey is B!G -> mismatch; next step says correct the journey", () => {
    const d = PC.project({
      pmd: { activejourney: "J_BIG" },
      pjps: [{ id: "pj_big", journeyref: ref("journey/J_BIG"), journeystatus: "ongoing", salesleadsref: ref("salesleads/L_cpm") }],
      journeys: JOURNEYS, leads: [LEAD_CPM],
    }, { now: NOW }).data;
    expect(d.summary.soldProgram).toMatchObject({ leadid: "L_cpm", journeyid: "J_CPM", family: "CPM", journeytype: "new", status: "approved", applied: true });
    expect(d.summary.salesVsSystem).toBe("mismatch");
    expect(d.summary.verdict).toBe("big_journey_assigned");
    expect(d.summary.nextStep).toMatch(/sales sold CPM 2026 \(CPM, new\) — the journey mapping is wrong/);
    expect(d.summary.headline).toContain("sales: CPM 2026 (CPM, new, approved) ≠ system");
    expect(d.counts).toMatchObject({ salesLeads: 1, pendingDowngrades: 0 });
  });

  test("only allow-listed lead fields come out (no amounts, phone, email, billing, notes)", () => {
    const d = PC.project({ pmd: { activejourney: "J_CPM" }, pjps: [], journeys: JOURNEYS, leads: [LEAD_CPM] }, { now: NOW }).data;
    const out = JSON.stringify(d);
    for (const s of ["354000", "9999999999", "sangita@example.com", "secret", "billingaddress", "gstno"]) expect(out).not.toContain(s);
    expect(PC.pickLead(LEAD_CPM)).toEqual({ id: "L_cpm", journey: "J_CPM", journeytype: "new", purchaselabel: "CPM 2026", status: "Approved", purchasedate: "2026-01-10T00:00:00Z", salespersonname: "Ravi" });
    expect(d.summary.salesVsSystem).toBe("match");
  });

  test("downgrade request not applied -> pending; rejected leads never count as sold", () => {
    const leads = [
      LEAD_CPM,
      { id: "L_down", journey: "J_CPM", journeytype: "downgrade", status: null, purchasedate: "2026-11-01T00:00:00Z", downgradefromparticipantjourneyproductid: "pj_big", downgradetoparticipantjourneyproductid: "pj_new" },
      { id: "L_rej", journey: "J_BIG", journeytype: "upgrade", status: "Rejected", purchasedate: "2026-11-20T00:00:00Z" },
    ];
    const d = PC.project({ pmd: { activejourney: "J_BIG" }, pjps: [{ id: "pj_big", journeyref: ref("journey/J_BIG"), journeystatus: "ongoing" }], journeys: JOURNEYS, leads }, { now: NOW }).data;
    expect(d.summary.soldProgram).toMatchObject({ leadid: "L_down", journeytype: "downgrade", status: "pending", applied: false, family: "CPM" });
    expect(d.summary.downgradeRequests).toEqual([expect.objectContaining({ leadid: "L_down", pending: true, status: "pending" })]);
    expect(d.counts.pendingDowngrades).toBe(1);
    expect(d.summary.headline).toContain("1 downgrade request pending");
    expect(d.summary.nextStep).toMatch(/A downgrade request is registered and not applied yet \(lead L_down, pending\)/);
    expect(d.summary.salesLeads.map((l) => l.leadid)).toEqual(["L_rej", "L_down", "L_cpm"]); // newest first
  });

  test("downgrade applied once its target journey purchase exists; no leads -> escalate to sales", () => {
    const lead = { id: "L_down", journey: "J_CPM", journeytype: "downgrade", status: "Approved", purchasedate: "2026-11-01T00:00:00Z", downgradetoparticipantjourneyproductid: "pj_new" };
    const d = PC.project({ pmd: { activejourney: "J_CPM" }, pjps: [{ id: "pj_new", journeyref: ref("journey/J_CPM"), journeystatus: "ongoing" }], journeys: JOURNEYS, leads: [lead] }, { now: NOW }).data;
    expect(d.summary.downgradeRequests[0]).toMatchObject({ applied: true, pending: false });
    const n = PC.project({ pmd: { activejourney: "J_CPM" }, pjps: [], journeys: JOURNEYS, leads: [] }, { now: NOW }).data;
    expect(n.summary.headline).toContain("no sales lead");
    expect(n.summary.nextStep).toMatch(/No sales lead on record — escalate to sales/);
    expect(n.summary.salesVsSystem).toBe("unknown");
  });

  test("load reads salesleads by profileid and keeps only the allow-list", async () => {
    const db = makeFirestore({
      "participant metadata": { P1: { activejourney: "J_BIG" } },
      journey: Object.fromEntries(JOURNEYS.map((j) => [j.id, j])),
      salesleads: { L_cpm: { ...LEAD_CPM, profileid: "P1" }, L_other: { journey: "J_BIG", journeytype: "new", profileid: "P9" } },
    });
    installFirebaseMocks({ dbs: { default: db } });
    const r = await require(TOOL).handler({ profileid: "P1" }, { now: NOW, participant: { profileid: "P1" } });
    expect(r.data.summary.salesLeads.map((l) => l.leadid)).toEqual(["L_cpm"]);
    expect(r.data.summary.salesVsSystem).toBe("mismatch");
    expect(JSON.stringify(r.data)).not.toMatch(/9999999999|sangita@example\.com|354000/);
  });
});
