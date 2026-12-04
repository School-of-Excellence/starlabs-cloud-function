/* global describe, test, expect, jest */
/**
 * Pure-projection tests: every tool's project() is fed synthetic Firestore-shaped docs and must
 * return the locked envelope { ok, version, generatedAt, data: { summary, counts, items } } with
 * summary.headline (string), counts.total/returned (int) and counts.returned == items.length.
 * No Firestore is touched.
 */
// All Firebase packages are replaced by in-memory mocks — nothing here touches a real project.
const { installFirebaseMocks } = require("./helpers/fake-firestore");
installFirebaseMocks();
const path = require("path");
const NOW = new Date("2026-09-17T10:00:00.000Z");
const ts = (iso) => ({ toDate: () => new Date(iso) });
const ref = (p) => ({ path: p, id: p.split("/").pop() });
const PID = "P7Kq2mX9aLd3";
const T = (n) => require(path.join("../../../components/participant360/tools", n));

function expectLocked(r) {
  expect(r.ok).toBe(true);
  expect(Object.keys(r)).toEqual(["ok", "version", "generatedAt", "data"]);
  expect(Object.keys(r.data)).toEqual(["summary", "counts", "items"]);
  expect(typeof r.data.summary.headline).toBe("string");
  expect(r.data.summary.headline.length).toBeGreaterThan(0);
  expect(Number.isInteger(r.data.counts.total)).toBe(true);
  expect(r.data.counts.returned).toBe(r.data.items.length);
  return r.data;
}

describe("purchase.project", () => {
  const names = new Map([
    ["journey/uP_2026", { journey: "uP! Journey 2026" }], ["journey/BT_2025", { journey: "Breakthroughs 2025" }],
    ["products/up_kickoff", { name: "Kick-off Session" }], ["products/up_triple_atc", { name: "Triple ATC" }], ["products/ghost", { name: "Ghost" }],
    ["package/up_gold", { name: "uP! Gold" }],
  ]);
  const raw = {
    pmd: { customerstatus: "active", lastcompletedjourney: "Breakthroughs 2025", addons: ["up_triple_atc"], atcsummary: "MUST NOT LEAK", currentjourney: "dead" },
    pjps: [
      { id: "pjp_1", journeyref: ref("journey/uP_2026"), journeystatus: "ongoing", onboarded: true, subscriptionstart: ts("2026-03-02T00:00:00Z"), subscriptionend: ts("2027-03-01T23:59:59Z"),
        participantproducts: [{ participantproductid: "pp_a1", productref: ref("products/up_kickoff") }, { participantproductid: "pp_a2", productref: ref("products/up_triple_atc") }, { participantproductid: "pp_missing", productref: ref("products/ghost") }] },
      { id: "pjp_0", journeyref: ref("journey/BT_2025"), journeystatus: "completed", subscriptionstart: ts("2025-01-15T00:00:00Z"), subscriptionend: ts("2026-01-14T23:59:59Z"), participantproducts: [] },
    ],
    psps: [
      { id: "pp_a1", productref: ref("products/up_kickoff"), packageref: ref("package/up_gold"), status: "completed", sequenceorder: 1, deliverymode: "appointment", statusdate: ts("2026-03-08T11:00:00Z") },
      { id: "pp_a2", productref: ref("products/up_triple_atc"), packageref: ref("package/up_gold"), status: "ongoing", sequenceorder: 2, deliverymode: "queue", statusdate: { ongoing: ts("2026-06-20T08:45:00Z") } },
      { id: "pp_unlinked", productref: ref("products/up_kickoff"), status: null, sequenceorder: 9 },
    ],
    names,
  };
  test("active journey first, statuses from CF vocabulary, drift surfaced, ATC keys stripped", () => {
    const d = expectLocked(T("purchase").project(raw, { now: NOW }));
    expect(d.items[0].participantjourneyproductid).toBe("pjp_1");
    expect(d.items[0].isActive).toBe(true);
    expect(d.items[0].journeystatus).toBe("ongoing");
    expect(d.items[0].package.packagename).toBe("uP! Gold");
    expect(d.items[0].products.map((p) => p.status)).toEqual(["completed", "ongoing", "missing_enrollment"]);
    expect(d.items[0].products[1].kind).toBe("addon");
    expect(d.items[0].products[1].statusdate).toEqual({ ongoing: "2026-06-20T08:45:00.000Z" });
    expect(d.items[1].subscriptionStatus).toBe("expired");
    expect(d.summary.activeJourneyName).toBe("uP! Journey 2026");
    expect(d.summary.daysRemaining).toBe(166);
    expect(d.counts).toMatchObject({ total: 2, ongoing: 1, completed: 1, expired: 1, unlinkedProducts: 1, missingEnrollments: 1, addons: 1 });
    expect(JSON.stringify(d)).not.toMatch(/MUST NOT LEAK|dead/);
    expect(d.summary.headline).toMatch(/Active journey uP! Journey 2026 \(ongoing/);
  });
  test("limit and empty", () => {
    expect(T("purchase").project(raw, { now: NOW, limit: 1 }).data.counts).toMatchObject({ total: 2, returned: 1 });
    expect(T("purchase").project({ pjps: [], psps: [] }, { now: NOW }).data.summary.headline).toMatch(/No journey purchase/);
  });
});

describe("finance.project", () => {
  const raw = {
    participant: { id: "WPT-1", customerstatus: "active", pp_status: "ongoing", pp_frequency: "monthly", pp_installmentamount: 12500, pp_installmentspaid: 6, pp_installmentsdue: 6, pp_totalpurchasevalue: 150000, pp_totalpaid: 75000, pp_balance: 75000, nachrecieved: true, paymentcommitment: "NACH", billingname: "Asha" },
    purchases: [{ id: "WP-1", purchasedate: ts("2026-03-02T00:00:00Z"), purchaselabel: "uP! Gold 2026", journeytype: "uP", totalPurchaseValue: 150000, installmentstartdate: ts("2026-04-05T00:00:00Z") }],
    payments: [{ id: "PAY-1", paymentdate: ts("2026-09-05T00:00:00Z"), amount: 12500, paymentmode: "NACH", status: "success", purchaseid: "WP-1" }, { id: "PAY-0", paymentdate: ts("2026-03-02T00:00:00Z"), amount: 25000, mode: "UPI" }],
    schedule: [{ date: ts("2026-10-05T00:00:00Z"), amount: 12500, status: "pending", purchaseid: "WP-1" }, { date: ts("2026-08-05T00:00:00Z"), amount: 12500, status: "pending", purchaseid: "WP-1" }, { date: ts("2026-09-05T00:00:00Z"), amount: 12500, status: "paid" }],
  };
  test("EMI plan from pp_* fields, payments and schedule nested inside the purchase", () => {
    const d = expectLocked(T("finance").project(raw, { now: NOW }));
    expect(d.summary).toMatchObject({ watsonparticipantid: "WPT-1", totalPurchaseValue: 150000, totalPaid: 75000, balance: 75000, emiStatus: "ongoing", installmentsPaid: 6, nachReceived: true, nextDueDate: "2026-10-05T00:00:00.000Z", daysUntilNextDue: 18 });
    expect(d.items[0].payments.length).toBe(2);
    expect(d.items[0].schedule.map((s) => s.status)).toEqual(["overdue", "paid", "upcoming"]);
    expect(d.counts).toMatchObject({ total: 1, payments: 2, paymentsSuccess: 2, scheduleUpcoming: 1, scheduleOverdue: 1, schedulePaid: 1 });
    expect(d.summary.headline).toMatch(/EMI ongoing/);
  });
});

describe("activeProduct.project", () => {
  const raw = {
    pmd: { unconsumedproducts: ["up_live_event"] },
    psps: [
      { id: "pp_a1", productref: ref("products/up_kickoff"), status: "completed", sequenceorder: 1, deliverymode: "appointment", statusdate: ts("2026-03-08T11:00:00Z") },
      { id: "pp_a2", productref: ref("products/up_triple_atc"), status: "ongoing", sequenceorder: 2, deliverymode: "queue" },
      { id: "pp_a3", productref: ref("products/up_live_event"), status: null, sequenceorder: 3, deliverymode: "event" },
    ],
    names: new Map([["products/up_triple_atc", { name: "Triple ATC" }]]),
    sequence: { products: [{ participantproductid: "pp_a2", sequenceref: ref("productToDeliverySequence/seq_triple"), sequence: [{ status: "completed" }, { status: "completed" }, { status: "pending" }, {}] }] },
    deliverables: [{ id: "dl_1", participantproductid: "pp_a2", type: "form", status: "submitted", deliveryref: ref("delivery forms/df") }, { id: "dl_0", participantproductid: "pp_a1", type: "appointment", status: "completed" }],
  };
  test("current product first with step position and next action", () => {
    const d = expectLocked(T("activeProduct").project(raw, { now: NOW }));
    expect(d.items[0]).toMatchObject({ participantproductid: "pp_a2", isCurrent: true, status: "ongoing", delivery: { currentStep: 2, totalSteps: 4, progressPct: 50 } });
    expect(d.items[0].deliverables.length).toBe(1);
    expect(d.items.find((p) => p.participantproductid === "pp_a3")).toMatchObject({ status: "not_started", isUnconsumed: true });
    expect(d.summary).toMatchObject({ currentProductName: "Triple ATC", nextAction: "fill form" /* T7: channel = the current deliverable type, not deliverymode */, currentStep: 2, totalSteps: 4 });
    expect(d.counts).toMatchObject({ total: 3, completed: 1, ongoing: 1, not_started: 1, unconsumed: 1, deliverables: 2, deliverablesCompleted: 1 });
    expect(d.summary).toMatchObject({ statusBreakdown: { completed: 1, ongoing: 1, null: 1 }, activeStatuses: ["ongoing", "initiated"] });
  });
  test("initiated (activated, delivery not started) is the active product; every raw status and status date listed", () => {
    const d = expectLocked(T("activeProduct").project({
      psps: [
        { id: "pp_k", productref: ref("products/kick"), status: "completed", sequenceorder: 1, statusdate: { initiated: ts("2026-02-01T00:00:00Z"), ongoing: ts("2026-02-03T00:00:00Z"), completed: ts("2026-03-01T00:00:00Z") } },
        { id: "pp_w", productref: ref("products/wish"), status: "initiated", sequenceorder: 2, deliverymode: "appointment", statusdate: { initiated: ts("2026-08-11T05:00:00Z") } },
        { id: "pp_x", productref: ref("products/x"), status: "Shifted", sequenceorder: 3 },
        { id: "pp_n", productref: ref("products/n"), status: null, sequenceorder: 4 },
      ],
      names: new Map([["products/wish", { product: "WiSH" }]]),
    }, { now: NOW }));
    expect(d.summary).toMatchObject({ currentParticipantproductid: "pp_w", currentProductName: "WiSH", currentStatus: "initiated", nextAction: "book appointment",
      statusBreakdown: { completed: 1, initiated: 1, Shifted: 1, null: 1 } });
    expect(d.summary.headline).toMatch(/^Active product WiSH .* by status: /);
    expect(d.items[0]).toMatchObject({ participantproductid: "pp_w", isCurrent: true, rawStatus: "initiated", statusdates: { initiated: "2026-08-11T05:00:00.000Z" }, statusdate: "2026-08-11T05:00:00.000Z" });
    expect(d.items.find((p) => p.participantproductid === "pp_k").statusdates).toEqual({ initiated: "2026-02-01T00:00:00.000Z", ongoing: "2026-02-03T00:00:00.000Z", completed: "2026-03-01T00:00:00.000Z" });
    expect(d.items.find((p) => p.participantproductid === "pp_x")).toMatchObject({ rawStatus: "Shifted", status: "shifted", isCurrent: false });
    expect(d.items.find((p) => p.participantproductid === "pp_n")).toMatchObject({ rawStatus: null, status: "not_started", statusdates: null });
    expect(d.counts).toMatchObject({ total: 4, initiated: 1, completed: 1 });
  });
  test("ongoing beats initiated; only not-started / completed products -> no active product (no fallback)", () => {
    const both = T("activeProduct").project({ psps: [
      { id: "a", productref: ref("products/a"), status: "initiated", sequenceorder: 1 },
      { id: "b", productref: ref("products/b"), status: "ongoing", sequenceorder: 2 },
    ] }, { now: NOW }).data;
    expect(both.summary.currentParticipantproductid).toBe("b");
    const none = expectLocked(T("activeProduct").project({ psps: [
      { id: "c", productref: ref("products/c"), status: "completed", sequenceorder: 1 },
      { id: "d", productref: ref("products/d"), status: null, sequenceorder: 2 },
    ] }, { now: NOW }));
    expect(none.summary).toMatchObject({ currentParticipantproductid: null, currentStatus: null, nextAction: null });
    expect(none.summary.headline).toMatch(/^No active product \(none with status ongoing \| initiated\)/);
    expect(none.items.every((p) => p.isCurrent === false)).toBe(true);
    const done = T("activeProduct").project({ psps: [{ id: "e", productref: ref("products/e"), status: "completed" }] }, { now: NOW }).data;
    expect(done.summary.headline).toMatch(/^All products completed/);
  });
});

describe("forms.project", () => {
  const raw = {
    forms: [
      { id: "fb_1", formname: "Intake", status: "submitted", submittedon: ts("2026-03-20T07:44:10Z"), answers: { a: 1, b: 2 }, fileref: [ref("x/y")] },
      { id: "fb_2", formName: "Reflection", status: "draft", updated: ts("2026-09-14T18:20:05Z"), answers: [1, 2, 3] },
    ],
    quizzes: [{ id: "qz_1", title: "EI Basics", score: 8, maxscore: 10, date: ts("2026-04-11T09:30:00Z") }],
  };
  test("submitted vs draft, quizzes as kind", () => {
    const d = expectLocked(T("forms").project(raw, { now: NOW }));
    expect(d.items.map((i) => [i.kind, i.status])).toEqual([["form", "draft"], ["quiz", "submitted"], ["form", "submitted"]]); // newest lastSavedAt first
    expect(d.counts).toMatchObject({ total: 3, submitted: 2, drafts: 1, quizzes: 1, withAttachments: 1 });
    expect(d.summary.lastDraftForm).toBe("Reflection");
    expect(T("forms").project(raw, { now: NOW, status: "draft" }).data.counts).toMatchObject({ total: 1, returned: 1 });
  });
});

describe("appointment.project", () => {
  const names = new Map([["appointmenttype/at_k", { name: "Kick-off" }], ["products/p", { name: "Prod" }], ["profile_data/EIS_1", { name: "Ravi" }]]);
  const raw = {
    appointments: [
      { id: "ap_up", appointment: ref("appointmenttype/at_k"), productid: ref("products/p"), starttime: ts("2026-09-22T09:00:00Z"), endtime: ts("2026-09-22T09:45:00Z"), hosts: [ref("profile_data/EIS_1")], attended: false, cancelled: false, zoomdata: { id: "zm1" } },
      { id: "ap_att", appointment: ref("appointmenttype/at_k"), starttime: ts("2026-03-08T10:00:00Z"), endtime: ts("2026-03-08T11:00:00Z"), hosts: ["EIS_1"], attended: true, cancelled: false },
      { id: "ap_can", starttime: ts("2026-03-06T10:00:00Z"), attended: false, cancelled: true },
      { id: "ap_miss", starttime: ts("2026-05-06T10:00:00Z"), attended: false, cancelled: false },
    ],
    names, rooms: new Map(),
  };
  test("derived status and next/last summary", () => {
    const d = expectLocked(T("appointment").project(raw, { now: NOW }));
    expect(Object.fromEntries(d.items.map((i) => [i.appointmentid, i.status]))).toEqual({ ap_up: "upcoming", ap_att: "attended", ap_can: "cancelled", ap_miss: "missed" });
    expect(d.items[0]).toMatchObject({ appointmenttype: "Kick-off", productname: "Prod", durationMin: 45, hosts: [{ profileid: "EIS_1", name: "Ravi" }], video: { provider: "zoom", roomid: "zm1" } });
    expect(d.summary).toMatchObject({ nextAppointmentId: "ap_up", nextHost: "Ravi", lastAttendedType: "Kick-off", attendanceRatePct: 50 });
    expect(d.counts).toMatchObject({ total: 4, attended: 1, cancelled: 1, upcoming: 1, missed: 1, journeyCoach: 0 });
    expect(d.items.every((i) => i.callType === null && i.journeycoach === false)).toBe(true);
    expect(d.summary.latestJourneyCoachCall).toBeNull();
    expect(d.summary.headline).toMatch(/no Journey Coach call on record/);
  });
  test("Journey Coach calls: journeycoach flag, onboarding vs coaching, latest of each with status and host", () => {
    const d = expectLocked(T("appointment").project({
      appointments: [
        { id: "onb", journeycoach: true, onboarding: true, starttime: ts("2026-08-24T06:00:00Z"), hosts: ["EIS_1"], attended: true, cancelled: false },
        { id: "jc_old", journeycoach: true, starttime: ts("2026-06-10T06:00:00Z"), hosts: ["EIS_1"], attended: true, cancelled: false },
        { id: "jc_new", journeycoach: true, onboarding: null, starttime: ts("2026-09-10T06:00:00Z"), created: ts("2026-09-01T00:00:00Z"), hosts: ["EIS_1"], attended: false, cancelled: false },
        { id: "other", starttime: ts("2026-09-15T06:00:00Z"), attended: true, cancelled: false }, // not a Journey Coach call
        { id: "flag_only_onb", onboarding: true, starttime: ts("2026-09-16T06:00:00Z") }, // onboarding without journeycoach -> not counted
      ],
      names, rooms: new Map(),
    }, { now: NOW }));
    expect(Object.fromEntries(d.items.map((i) => [i.appointmentid, i.callType]))).toEqual({ flag_only_onb: null, other: null, jc_new: "journey_coaching", onb: "onboarding", jc_old: "journey_coaching" });
    expect(d.summary.latestJourneyCoachCall).toEqual({ appointmentid: "jc_new", callType: "journey_coaching", starttime: "2026-09-10T06:00:00.000Z", created: "2026-09-01T00:00:00.000Z", status: "missed", host: "Ravi" });
    expect(d.summary.latestOnboardingCall).toMatchObject({ appointmentid: "onb", status: "attended", host: "Ravi" });
    expect(d.summary.latestCoachingCall.appointmentid).toBe("jc_new");
    expect(d.summary.headline).toMatch(/latest Journey Coach call: journey_coaching on 2026-09-10 \(missed\) with Ravi/);
    expect(d.counts).toMatchObject({ journeyCoach: 3, onboarding: 1, coaching: 2 });
  });
});

describe("journeyPlanning.project", () => {
  const JP = () => T("journeyPlanning");
  const raw = {
    psps: [
      { id: "pp_k", productref: ref("products/kick"), packageref: ref("package/gold"), status: "completed", sequenceorder: 1, tentativestart: ts("2026-05-31T18:30:00Z"), // = 1 Jun IST
        statusdate: { initiated: ts("2026-06-02T05:00:00Z"), completed: ts("2026-06-12T05:00:00Z") } },
      { id: "pp_sv", productref: ref("products/sv"), packageref: ref("package/gold"), status: "ongoing", sequenceorder: 2, tentativestart: ts("2026-08-14T00:00:00Z"),
        statusdate: { initiated: ts("2026-08-20T05:00:00Z"), ongoing: ts("2026-08-21T05:00:00Z") } },
      { id: "pp_w", productref: ref("products/wish"), status: null, sequenceorder: 3, tentativestart: ts("2026-10-04T00:00:00Z") },
      { id: "pp_late", productref: ref("products/late"), status: null, sequenceorder: 4, tentativestart: ts("2026-09-01T00:00:00Z") },
      { id: "pp_un", productref: ref("products/un"), status: null, sequenceorder: 5 },
    ],
    plans: [
      { id: "P_08_2026", profileid: "P", lasteditedon: ts("2026-08-24T06:00:00Z"), lasteditedby: "EIS_7",
        solarvoice: [{ playlist: ref("solar voice playlist/sv1"), preferredday: "all", preferredtime: "07:00", completedcontent: ["a", "b"], completedplaylist: [] }],
        eiflix: [{ playlist: ref("series/s1"), preferredday: "Mon", preferredtime: "all" }], generalcontent: [], workshop: [ref("workshopconfiguration/w1")] },
      { id: "P_07_2026", profileid: "P", lasteditedon: ts("2026-07-02T06:00:00Z"), lasteditedby: "EIS_8", eiflix: [{ playlist: ref("series/s1") }] },
    ],
    sequence: { products: [{ participantproductid: "pp_sv", delivery: [{ status: "completed", label: "Kick-off" }, { status: "ready", label: "Session 2" }, { status: null, label: "Session 3" }] }] },
    templates: [{ product: ref("products/wish"), deliveryoptions: [{ deliverytype: "a", deliverysequence: [{ label: "A1" }] }, { deliverytype: "b", deliverysequence: [{ label: "B1" }, { label: "B2" }] }] }],
    names: new Map([
      ["products/kick", { name: "Kick-off" }], ["products/sv", { name: "Solar Voice" }], ["products/wish", { product: "WiSH" }], ["package/gold", { package: "uP! Gold" }],
      ["profile_data/EIS_7", { name: "Shree Harini" }], ["solar voice playlist/sv1", { name: "Morning Walk" }], ["series/s1", { title: "Owning" }], ["workshopconfiguration/w1", { name: "EI Masterclass" }],
    ]),
  };
  test("months from tentativestart (IST) and participantplanning, newest first; summary answers the Query 2 branches", () => {
    const d = expectLocked(JP().project(raw, { now: NOW }));
    expect(d.items.map((m) => [m.month, m.isPast, m.isCurrent, m.counts.products])).toEqual([
      ["2026-10", false, false, 1], ["2026-09", false, true, 1], ["2026-08", true, false, 1], ["2026-07", true, false, 0], ["2026-06", true, false, 1],
    ]);
    expect(d.summary).toMatchObject({
      planStatus: "current", planLastEditedOn: "2026-08-24T06:00:00.000Z", planLastEditedBy: { profileid: "EIS_7", name: "Shree Harini" },
      firstPlannedMonth: "2026-06", lastPlannedMonth: "2026-10",
      currentMonth: { month: "2026-09", products: ["products/late"] },
      nextPlannedProduct: { participantproductid: "pp_w", productname: "WiSH", status: null, tentativestart: "2026-10-04T00:00:00.000Z" },
      lastCompletedProduct: { participantproductid: "pp_k", productname: "Kick-off", completedAt: "2026-06-12T05:00:00.000Z" },
      activeProduct: { participantproductid: "pp_sv", productname: "Solar Voice", status: "ongoing" }, unplannedProducts: 1,
    });
    expect(d.summary.headline).toMatch(/^Plan last updated 2026-08-24 by Shree Harini · 2026-06 – 2026-10: /);
    expect(d.summary.headline).toMatch(/last completed: Kick-off \(2026-06-12\) · next planned: WiSH \(2026-10\) · 1 product not planned$/); // not tied to an event -> month only
    expect(d.counts).toMatchObject({ total: 5, returned: 5, pastMonths: 3, currentAndFutureMonths: 2, plannedProducts: 4, productsCompleted: 1, productsActive: 1, productsNotStarted: 3, overdueProducts: 1, unplannedProducts: 1 });
  });
  test("month item: products with package, plan adherence, delivery; content with names and editor", () => {
    const d = JP().project(raw, { now: NOW }).data;
    const aug = d.items.find((m) => m.month === "2026-08");
    expect(aug).toMatchObject({ planningid: "P_08_2026", lasteditedon: "2026-08-24T06:00:00.000Z", lasteditedby: { profileid: "EIS_7", name: "Shree Harini" },
      counts: { products: 1, solarvoice: 1, eiflix: 1, generalcontent: 0, workshop: 1 } });
    expect(aug.products[0]).toMatchObject({ participantproductid: "pp_sv", packagename: "uP! Gold", status: "ongoing", startedOnPlan: true, isOverdue: false,
      statusdates: { initiated: "2026-08-20T05:00:00.000Z", ongoing: "2026-08-21T05:00:00.000Z" },
      delivery: { source: "participantdeliverysequence", completedSteps: 1, totalSteps: 3, currentStep: "Session 2", currentStepStatus: "ready" } });
    expect(aug.content.solarvoice[0]).toEqual({ playlist: "solar voice playlist/sv1", name: "Morning Walk", preferredday: "all", preferredtime: "07:00", completedcontent: 2, completedplaylist: 0, completed: 0, playlistCompleted: false,
      liveProgress: { totalItems: 0, watched: 0, completed: 0, inProgress: 0, notStarted: 0, pct: 0, completedPct: 0, averageProgressPct: null, lastWatched: null, watchedInPlannedMonth: 0, completedAllTime: null, items: [] } }); // no sequence / no views in this fixture
    expect(aug.content.eiflix[0]).toMatchObject({ name: "Owning", completedcontent: 0 });
    expect(aug.content.workshop).toEqual([{ ref: "workshopconfiguration/w1", name: "EI Masterclass" }]);
    expect(d.items.find((m) => m.month === "2026-07").lasteditedby).toEqual({ profileid: "EIS_8", name: null });
    const oct = d.items.find((m) => m.month === "2026-10");
    expect(oct.content).toBeNull();
    expect(oct.products[0].delivery).toEqual({ source: "productToDeliverySequence", completedSteps: 0, totalSteps: 2, currentStep: "B1", currentStepStatus: null }); // no deliverytype -> last option
    expect(d.items.find((m) => m.month === "2026-09").products[0]).toMatchObject({ isOverdue: true, startedOnPlan: null });
    expect(d.items.find((m) => m.month === "2026-06").products[0].startedOnPlan).toBe(true); // 1 Jun IST plan, started 2 Jun
  });
  test("live plan progress from content analytics: series / Solar Voice playlist / general content items, completed only where duration is known", () => {
    const d = expectLocked(JP().project({
      plans: [{ id: "P_09_2026", lasteditedon: ts("2026-09-01T06:00:00Z"), lasteditedby: "EIS_7",
        eiflix: [{ playlist: ref("series/s1"), completedcontent: [] }], solarvoice: [{ playlist: ref("solar voice playlist/sv1") }], generalcontent: [{ playlist: ref("content_urls/c1") }] }],
      names: new Map([
        ["series/s1", { seriesName: "Owning", sequence: [ref("episodes/e1"), ref("episodes/e2"), ref("episodes/e3")] }],
        ["solar voice playlist/sv1", { name: "Morning Walk", sequence: [ref("audio/a1"), "a2"] }],
        ["content_urls/c1", { title: "Article" }],
      ]),
      analytics: [
        { videoid: "e1", totaltimespend: 600, logdate: ts("2026-09-10T05:00:00Z") },
        { videoid: "e2", totaltimespend: 100, logdate: ts("2026-08-20T05:00:00Z") }, // watched before the planned month
        { videoid: "e3", totaltimespend: 0, logdate: ts("2026-09-11T05:00:00Z") },   // opened, nothing watched
        { videoid: "a1", totaltimespend: 50, logdate: ts("2026-09-12T05:00:00Z") },
        { videoid: "c1", totaltimespend: 30, logdate: ts("2026-09-01T05:00:00Z") },
        { videoid: "zz", totaltimespend: 999, logdate: ts("2026-09-01T05:00:00Z") }, // not in the plan
      ],
      episodes: new Map([["episodes/e1", { duration: 600 }], ["episodes/e2", { duration: 600 }]]),
    }, { now: NOW }));
    const sep = d.items.find((m) => m.month === "2026-09");
    const eif = sep.content.eiflix[0].liveProgress;
    expect(eif).toMatchObject({ totalItems: 3, watched: 2, completed: 1, inProgress: 1, notStarted: 1, pct: 67, completedPct: 33, averageProgressPct: 59, lastWatched: "2026-09-10T05:00:00.000Z", watchedInPlannedMonth: 1, completedAllTime: false });
    expect(eif.items.map((i) => [i.videoid, i.status, i.progressPct])).toEqual([["e1", "completed", 100], ["e2", "inProgress", 17], ["e3", "notStarted", null]]);
    expect(sep.content.solarvoice[0].liveProgress).toMatchObject({ totalItems: 2, watched: 1, completed: 0, inProgress: 1, pct: 50, completedPct: 0, averageProgressPct: null, lastWatched: "2026-09-12T05:00:00.000Z", watchedInPlannedMonth: 1, completedAllTime: null });
    expect(sep.content.generalcontent[0].liveProgress).toMatchObject({ totalItems: 1, watched: 1, completed: 0, inProgress: 1, pct: 100, watchedInPlannedMonth: 1 });
    expect(sep.contentProgress).toEqual({ totalItems: 6, watched: 4, pct: 67, watchedInPlannedMonth: 3, completed: 1, inProgress: 3, notStarted: 2, completedPct: 17, averageProgressPct: 59 });
    expect(d.summary.currentMonth.contentProgress).toEqual(sep.contentProgress);
    expect(JP().project({ plans: [{ id: "P_09_2026" }] }, { now: NOW }).data.items[0].contentProgress).toBeNull(); // empty plan doc -> no content
  });
  test("expired plan (only past months) and no plan at all", () => {
    const exp = expectLocked(JP().project({ psps: [raw.psps[0]], plans: [raw.plans[1]], names: raw.names }, { now: NOW }));
    expect(exp.summary.planStatus).toBe("expired");
    expect(exp.summary.headline).toMatch(/no plan from 2026-09/);
    const none = expectLocked(JP().project({ psps: [raw.psps[4]] }, { now: NOW }));
    expect(none.summary).toMatchObject({ planStatus: "none", planLastEditedBy: null, firstPlannedMonth: null, unplannedProducts: 1 });
    expect(none.summary.headline).toMatch(/^No journey plan on record · 1 product not planned$/);
    expect(none.items).toEqual([]);
  });
  test("IST month buckets, planning month from doc id, matching deliverytype option, limit/since", () => {
    const jp = JP();
    expect(jp.monthKeyOf(new Date("2026-07-31T18:30:00Z"))).toBe("2026-08");
    expect(jp.monthKeyOf(new Date("2026-07-31T18:29:00Z"))).toBe("2026-07");
    expect(jp.monthKeyOf(null)).toBeNull();
    expect(jp.planningMonthOf({ id: "PID_X_11_2026" })).toBe("2026-11");
    expect(jp.planningMonthOf({ id: "odd", monthstartdate: ts("2026-12-01T00:00:00Z") })).toBe("2026-12");
    expect(jp.deliveryOf({ id: "x", productref: ref("products/wish"), deliverytype: "a" }, null, raw.templates)).toMatchObject({ totalSteps: 1, currentStep: "A1" });
    expect(jp.deliveryOf({ id: "x", productref: ref("products/none") }, null, [])).toEqual({ source: null, completedSteps: 0, totalSteps: null, currentStep: null, currentStepStatus: null });
    const lim = expectLocked(jp.project(raw, { now: NOW, limit: 2 }));
    expect(lim.items.map((m) => m.month)).toEqual(["2026-10", "2026-09"]);
    expect(lim.counts.total).toBe(5);
    expect(jp.project(raw, { now: NOW, since: "2026-08-15" }).data.items.map((m) => m.month)).toEqual(["2026-10", "2026-09"]);
  });
});

describe("calendar.project", () => {
  const CAL = () => T("calendar");
  const raw = {
    events: [
      { id: "ev1", name: "uP! Live Dec", event_id: "up!_live_chennai_3", venue: "Chennai", address: "Anna Nagar", start_date: ts("2026-12-12T03:30:00Z"), end_date: ts("2026-12-14T12:30:00Z"),
        lastregistrationdate: ts("2026-12-01T00:00:00Z"), hosts: [ref("profile_data/EIS_1")], arenaeventidlist: ["ae1", "ae2", "aeDel", "aeMissing"], addtocalendar: true },
      { id: "evHidden", name: "Hidden", start_date: ts("2026-10-01T00:00:00Z"), end_date: ts("2026-10-02T00:00:00Z"), addtocalendar: false },
      { id: "evPast", name: "Past", start_date: ts("2026-08-01T00:00:00Z"), end_date: ts("2026-09-01T00:00:00Z") },
      { id: "evRunning", name: "Readiness", venue: "Zoom", start_date: ts("2026-09-16T00:00:00Z"), end_date: ts("2026-09-18T00:00:00Z") },
    ],
    parts: new Map([
      ["arena events/ae1", { id: "ae1", title: "Day 2", productref: ref("products/live"), startdate: ts("2026-12-13T03:30:00Z"), enddate: ts("2026-12-13T12:30:00Z"), heroevent: true }],
      ["arena events/ae2", { id: "ae2", title: "Day 1", startdate: ts("2026-12-12T03:30:00Z") }],
      ["arena events/aeDel", { id: "aeDel", title: "Removed", delete: true }],
    ]),
    workshops: [
      { id: "w1", title: "EI Masterclass", type: "t1", location: "l1", note: "Bring a notebook", startdate: ts("2026-10-05T00:00:00Z"), enddate: ts("2026-10-05T00:00:00Z"), allday: true, showinapp: true, deleted: false },
      { id: "wHidden", title: "Internal", startdate: ts("2026-10-06T00:00:00Z"), showinapp: false, deleted: false },
      { id: "wDel", title: "Deleted", startdate: ts("2026-10-07T00:00:00Z"), showinapp: true, deleted: true },
      { id: "wRaw", title: "Campaign", type: "Unmapped Type", startdate: ts("2026-11-01T00:00:00Z"), showinapp: true },
    ],
    queues: [{ id: "q1", queuename: "uP! Queue Nov", venue: "Mumbai", queuestartdate: ts("2026-11-20T00:00:00Z"), queueenddate: ts("2026-11-21T00:00:00Z"), lastregistrationdate: ts("2026-09-10T00:00:00Z"), eventid: "ev1" }],
    names: new Map([["profile_data/EIS_1", { name: "Ravi" }], ["products/live", { name: "uP! Live" }], ["newusertags/t1", { name: "Workshop" }], ["newusertags/l1", { name: "Chennai Centre" }]]),
  };
  test("every calendar except appointments, upcoming only, earliest first; hidden / deleted / past entries dropped", () => {
    const d = expectLocked(CAL().project(raw, { now: NOW }));
    expect(d.items.map((i) => [i.kind, i.id])).toEqual([["event", "evRunning"], ["workshop", "w1"], ["workshop", "wRaw"], ["queue", "q1"], ["event", "ev1"]]);
    expect(d.counts).toEqual({ total: 5, returned: 5, ongoing: 1, event: 2, workshop: 2, queue: 1 });
    expect(d.summary).toMatchObject({ nextEntry: { kind: "workshop", id: "w1", name: "EI Masterclass", venue: "Chennai Centre", daysUntil: 18 }, window: { from: NOW.toISOString() }, eligibilityApplied: false });
    expect(d.summary.headline).toBe("5 upcoming calendar entries (2 event, 2 workshop, 1 queue) · 1 running now · next: EI Masterclass on 2026-10-05 (Chennai Centre)");
  });
  test("item shapes: event parts + hosts + registration, workshop tag names, queue link to its event", () => {
    const d = CAL().project(raw, { now: NOW }).data;
    const ev = d.items.find((i) => i.id === "ev1");
    expect(ev).toMatchObject({ source: "event collection", name: "uP! Live Dec", event_id: "up!_live_chennai_3", venue: "Chennai", address: "Anna Nagar", start: "2026-12-12T03:30:00.000Z", end: "2026-12-14T12:30:00.000Z",
      isOngoing: false, registrationOpen: true, hosts: [{ profileid: "EIS_1", name: "Ravi" }] });
    expect(ev.parts).toEqual([
      { arenaeventid: "ae2", title: "Day 1", productref: null, productname: null, startdate: "2026-12-12T03:30:00.000Z", enddate: null, heroevent: false, isPast: false, eligibility: null },
      { arenaeventid: "ae1", title: "Day 2", productref: "products/live", productname: "uP! Live", startdate: "2026-12-13T03:30:00.000Z", enddate: "2026-12-13T12:30:00.000Z", heroevent: true, isPast: false, eligibility: null },
    ]);
    expect(d.items.find((i) => i.id === "evRunning")).toMatchObject({ isOngoing: true, daysUntil: 0, registrationOpen: null });
    expect(d.items.find((i) => i.id === "w1")).toMatchObject({ source: "workshopcampaigncalendar", type: "Workshop", location: "Chennai Centre", note: "Bring a notebook", allday: true });
    expect(d.items.find((i) => i.id === "wRaw")).toMatchObject({ type: "Unmapped Type", location: null, end: "2026-11-01T00:00:00.000Z" });
    expect(d.items.find((i) => i.id === "q1")).toMatchObject({ source: "queue generation", name: "uP! Queue Nov", venue: "Mumbai", registrationOpen: false, eventids: ["ev1"] });
  });
  test("calendarKind filter, since window, limit, empty", () => {
    const c = CAL();
    expect(c.project(raw, { now: NOW, calendarKind: "workshop" }).data.items.map((i) => i.id)).toEqual(["w1", "wRaw"]);
    expect(c.project(raw, { now: NOW, since: "2026-11-01" }).data.items.map((i) => i.id)).toEqual(["wRaw", "q1", "ev1"]);
    const lim = expectLocked(c.project(raw, { now: NOW, limit: 2 }));
    expect(lim.items.map((i) => i.id)).toEqual(["evRunning", "w1"]);
    expect(lim.counts.total).toBe(5);
    expect(c.input_schema.properties.calendarKind.enum).toEqual(["event", "workshop", "queue"]);
    const none = expectLocked(c.project({}, { now: NOW }));
    expect(none.summary).toMatchObject({ headline: "No upcoming calendar entries.", nextEntry: null });
  });
});

describe("recommendation: playlist validity", () => {
  test("expiredate -> isExpired / daysLeft, soft-deleted playlists left out and counted", () => {
    const d = expectLocked(T("recommendation").project({ playlists: [
      { id: "p_exp", title: "BiG taster", personalised: true, date: ts("2026-08-01T00:00:00Z"), expiredate: ts("2026-09-10T00:00:00Z"), list: ["e1"] },
      { id: "p_live", title: "Mode list", date: ts("2026-09-01T00:00:00Z"), expiredate: ts("2026-09-27T10:00:00Z"), list: ["e2"] },
      { id: "p_open", title: "No end", date: ts("2026-07-01T00:00:00Z"), list: [] },
      { id: "p_del", title: "Removed", date: ts("2026-09-15T00:00:00Z"), delete: true, list: [] },
    ] }, { now: NOW }));
    expect(d.items.map((p) => [p.playlistid, p.isExpired, p.daysLeft])).toEqual([["p_live", false, 11], ["p_exp", true, 0], ["p_open", false, null]]);
    expect(d.items.find((p) => p.playlistid === "p_exp").expiredate).toBe("2026-09-10T00:00:00.000Z");
    expect(d.counts).toMatchObject({ total: 3, expired: 1, deleted: 1 });
    expect(d.summary).toMatchObject({ latestPlaylistId: "p_live", latestPlaylistIsExpired: false, latestPlaylistExpiredate: "2026-09-27T10:00:00.000Z",
      nextExpiringPlaylist: { playlistid: "p_live", title: "Mode list", daysLeft: 11 } });
    // p_open is dated 2026-07-01: the app loads only copies dated after 2026-07-17 (2 months before NOW) -> hidden (#11716)
    expect(d.summary.headline).toMatch(/latest "Mode list" 0% done, 0% started, 11 days left \(last day 2026-09-27 IST\) · 1 expired · access: 1 accessible now, 1 hidden by the app's 2-month date window$/);
  });

  test("#11646 / #11716: date picked as 5 Dec (midnight IST, stored 4 Dec 18:30Z) -> expireDayIst 5 Dec, the app shows it THROUGH 5 Dec", () => {
    const rec = T("recommendation");
    const v = rec.validityOf({ expiredate: ts("2026-12-04T18:30:00Z") }, new Date("2026-11-30T06:00:00Z"));
    expect(v).toEqual({ expiredate: "2026-12-04T18:30:00.000Z", expireDayIst: "2026-12-05", lastDayIst: "2026-12-05", isExpired: false, daysLeft: 6 });
    // a time inside the day: that same IST day is both the expiry day and the last day access works
    expect(rec.validityOf({ expiredate: ts("2026-12-05T10:00:00Z") }, NOW)).toMatchObject({ expireDayIst: "2026-12-05", lastDayIst: "2026-12-05" });
    expect(rec.validityOf({}, NOW)).toEqual({ expiredate: null, expireDayIst: null, lastDayIst: null, isExpired: false, daysLeft: null });
    const d = rec.project({ playlists: [{ id: "p", title: "Mega Consultation Masterclass", date: ts("2026-11-01T00:00:00Z"), expiredate: ts("2026-12-04T18:30:00Z"), list: [] }] },
      { now: new Date("2026-11-30T06:00:00Z") }).data;
    expect(d.summary.headline).toContain("6 days left (last day 2026-12-05 IST)");
    expect(d.summary.headline).not.toContain("2026-12-04T");
    expect(d.summary.nextExpiringPlaylist).toMatchObject({ expireDayIst: "2026-12-05", lastDayIst: "2026-12-05" });
  });
});

describe("recommendation: curated playlist contents (list = series / solar voice playlist / content_urls)", () => {
  const SER = ref("series/s_mega"), SVP = ref("solar voice playlist/sv1"), CU = ref("content_urls/c1"), GONE = ref("series/s_gone");
  const docs = new Map([
    ["series/s_mega", { seriesName: "Mega Consultation Masterclass", sequence: [ref("episodes/e1"), ref("episodes/e2"), ref("episodes/e3")] }],
    ["episodes/e1", { title: "Session 1", duration: 600 }], ["episodes/e2", { title: "Session 2", duration: 600 }], ["episodes/e3", { title: "Session 3", duration: 600 }],
    ["solar voice playlist/sv1", { name: "Morning Walk", sequence: [ref("solar voice audios/a1"), "a2"] }],
    ["solar voice audios/a1", { name: "Walk 1" }], ["solar voice audios/a2", { name: "Walk 2" }],
    ["content_urls/c1", { title: "Masterclass notes" }],
    ["series/s_gone", null],
  ]);
  const analytics = [
    { videoid: "e1", totaltimespend: 600, logdate: ts("2026-09-10T00:00:00Z") },
    { videoid: "e2", totaltimespend: 100, logdate: ts("2026-09-11T00:00:00Z") },
    { videoid: "a1", totaltimespend: 50, logdate: ts("2026-09-12T00:00:00Z") },
  ];
  test("each entry expanded into what is inside it, with names and per-item progress", () => {
    const d = expectLocked(T("recommendation").project({ playlists: [
      { id: "p_eif", title: "July 2026 – Mega Consultation Masterclass", type: "eiflix", date: ts("2026-09-01T00:00:00Z"), expiredate: ts("2026-12-05T00:00:00Z"), list: [SER, GONE] },
      { id: "p_sv", title: "Mix", type: "solarvoice", date: ts("2026-08-01T00:00:00Z"), list: [SVP] },
      { id: "p_gc", title: "Notes", type: "generalcontent", date: ts("2026-07-01T00:00:00Z"), list: [CU] },
    ], analytics, episodes: docs }, { now: NOW }));
    const eif = d.items.find((p) => p.playlistid === "p_eif");
    expect(eif.contentNames).toEqual(["Mega Consultation Masterclass"]);
    expect(eif.contents.map((c) => [c.kind, c.path, c.name, c.exists, c.counts.items, c.progressPct])).toEqual([
      ["series", "series/s_mega", "Mega Consultation Masterclass", true, 3, 33], ["series", "series/s_gone", null, false, 0, 0],
    ]);
    expect(eif.contents[0].items.map((v) => [v.videoid, v.title, v.status])).toEqual([["e1", "Session 1", "completed"], ["e2", "Session 2", "inProgress"], ["e3", "Session 3", "notStarted"]]);
    expect(eif).toMatchObject({ progressPct: 33, counts: { videos: 3, completed: 1, inProgress: 1, notStarted: 1, contents: 2 }, isExpired: false, daysLeft: 80 });
    const sv = d.items.find((p) => p.playlistid === "p_sv");
    expect(sv.contents[0]).toMatchObject({ kind: "solarvoicePlaylist", name: "Morning Walk", counts: { items: 2, inProgress: 1, notStarted: 1 } });
    expect(sv.contents[0].items.map((v) => [v.videoid, v.title, v.type])).toEqual([["a1", "Walk 1", "solarvoice"], ["a2", "Walk 2", "solarvoice"]]);
    expect(d.items.find((p) => p.playlistid === "p_gc").contents[0]).toMatchObject({ kind: "content", name: "Masterclass notes", counts: { items: 1, notStarted: 1 } });
  });
  test("old-style lists (episode ids / {id, title}) still work as direct videos", () => {
    const d = T("recommendation").project({ playlists: [{ id: "old", list: ["e1", { id: "e2", title: "Two" }] }], analytics, episodes: docs }, { now: NOW }).data;
    expect(d.items[0].contents.map((c) => [c.kind, c.path, c.name])).toEqual([["video", "episodes/e1", "Session 1"], ["video", "episodes/e2", "Two"]]);
    expect(d.items[0].videos.map((v) => v.status)).toEqual(["completed", "inProgress"]);
  });
});

describe("eiflixAccess.project", () => {
  const EA = () => T("eiflixAccess");
  const eps = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => ref(`episodes/e${from + i}`));
  const rules = [
    { id: "r_big", tierid: "T_BIG", tieraccessby: "biglevel", biglevel: [{ atcmodel: "m1", biglevelid: ["L2", "L3"] }] },
    { id: "r_cpm", tierid: "T_SILVER", tieraccessby: "product", productaccess: { ftm: [{ productid: "cpm", count: 1 }], big: [{ productid: "acc", count: 1 }] } },
    { id: "r_gold", tierid: "T_GOLD", tieraccessby: "product", productaccess: { ftm: [{ productid: "cpm", count: 3 }] } },
    { id: "r_lyl", tierid: "T_LYL", tieraccessby: "product", productaccess: { lyl: [{ productid: "x", count: 1 }] } },
  ];
  const tiers = new Map([
    ["T_SILVER", { id: "T_SILVER", tier: "Silver" }],
    ["T_GOLD", { id: "T_GOLD", tier: "Gold", tiereligibilitymessage: "Complete CPM three times" }],
    ["T_BIG", { id: "T_BIG", tier: "BiG", tiereligibilitymessage: "BiG participants who completed at least one Accelerator" }],
    ["T_LYL", { id: "T_LYL", tier: "LYL" }],
  ]);
  const series = [
    { id: "s_jan", seriesName: "CPM - Jan'19", tier: [ref("tier/T_SILVER")], sequence: eps(1, 7) },
    { id: "s_prep", seriesName: "CPM - Preparation", tier: [ref("tier/T_SILVER")], sequence: eps(8, 9) },
    { id: "s_done", seriesName: "Intro to CPM", tier: [ref("tier/T_SILVER"), ref("tier/T_GOLD")], sequence: eps(10, 10) },
    { id: "s_gold", seriesName: "Gold only", tier: [ref("tier/T_GOLD")], sequence: eps(11, 11) },
  ];
  const episodes = new Map([["episodes/e1", { title: "Ep 1", duration: 600 }], ["episodes/e2", { title: "Ep 2", duration: 600 }], ["episodes/e3", { title: "Ep 3", duration: 600 }], ["episodes/e10", { title: "Intro", duration: 500 }]]);
  const analytics = [
    { videoid: "e1", videoname: "Ep 1", type: "eiflixcontent", totaltimespend: 600, logdate: ts("2026-07-10T00:00:00Z") },
    { videoid: "e2", videoname: "Ep 2", type: "eiflixcontent", totaltimespend: 100, logdate: ts("2026-07-11T00:00:00Z") },
    { videoid: "e3", videoname: "Ep 3", type: "eiflixcontent", totaltimespend: 300, logdate: ts("2026-07-12T00:00:00Z") },
    { videoid: "e3", videoname: "Ep 3", type: "eiflixcontent", totaltimespend: 300, logdate: ts("2026-07-13T00:00:00Z") },
    { videoid: "e10", videoname: "Intro", type: "eiflixcontent", totaltimespend: 500, logdate: ts("2026-06-01T00:00:00Z") },
    { videoid: "sv1", videoname: "Walk", type: "solarvoice", totaltimespend: 900, logdate: ts("2026-09-01T00:00:00Z") }, // not EiFlix -> not a view
  ];
  const playlists = [
    { id: "p1", title: "BiG taster", personalised: true, date: ts("2026-08-01T00:00:00Z"), expiredate: ts("2026-09-10T00:00:00Z"), list: ["e11"] },
    { id: "p2", title: "Mode list", date: ts("2026-09-01T00:00:00Z"), expiredate: ts("2026-09-27T10:00:00Z"), list: ["e8"] },
    { id: "p3", title: "Gone", delete: true, list: [] },
  ];
  const names = new Map([["journey/ftm", { journey: "FTM" }], ["products/cpm", { name: "Conversational Programming Mastery" }], ["biglevel/L2", { name: "Level 2" }]]);
  const raw = (pmd, extra = {}) => ({ pmd, rules, tiers, bigLevels: [], series, analytics, episodes, playlists, names, ...extra });

  test("right tier: rules re-run, eligible series with progress per series, locked tiers with their message, playlists with expiry", () => {
    const d = expectLocked(EA().project(raw({ activejourney: "ftm", consumedproducts: ["cpm", "cpm", "kick"], tier: ["T_SILVER"] }), { now: NOW }));
    expect(d.summary).toMatchObject({
      isActiveSubscriber: true, basisJourney: { journeyid: "ftm", name: "FTM", source: "activejourney" }, consumedProductCount: 3,
      currentTiers: [{ tierid: "T_SILVER", name: "Silver" }], expectedTiers: [{ tierid: "T_SILVER", name: "Silver", reason: "product rule", ruleid: "r_cpm" }],
      tierMismatch: false, missingTiers: [], extraTiers: [],
      eligibleSeriesNames: ["CPM - Jan'19", "Intro to CPM", "CPM - Preparation"],
      seriesInProgress: [{ name: "CPM - Jan'19", watched: 3, total: 7 }], playlistsActive: 1, playlistsExpired: 1,
    });
    expect(d.summary.lockedTiers).toEqual([
      { tierid: "T_GOLD", name: "Gold", eligibilitymessage: "Complete CPM three times" },
      { tierid: "T_BIG", name: "BiG", eligibilitymessage: "BiG participants who completed at least one Accelerator" },
      { tierid: "T_LYL", name: "LYL", eligibilitymessage: null },
    ]);
    expect(d.summary.headline).toBe("Tier Silver (matches the rules) · active subscriber (customerstatus unknown), basis journey FTM · 3 eligible series: 1 in progress, 1 completed, 1 not started (latest: CPM - Jan'19 3/7) · 2 playlists (1 expired) · locked tiers: Gold, BiG, LYL · team actions: extend_playlist");
    expect(d.counts).toMatchObject({ tiers: 4, rules: 4, series: 4, eligibleSeries: 3, seriesInProgress: 1, seriesCompleted: 1, seriesNotStarted: 1, playlists: 2, playlistsExpired: 1, playlistsDeleted: 1, views: 5, viewsReturned: 5 });
  });
  test("item kinds: series progress (raw + per series), rules with requirements, views, playlists", () => {
    const d = EA().project(raw({ activejourney: "ftm", consumedproducts: ["cpm", "cpm"], tier: ["T_SILVER"] }), { now: NOW }).data;
    const jan = d.items.find((i) => i.kind === "series" && i.seriesid === "s_jan");
    expect(jan).toMatchObject({ name: "CPM - Jan'19", eligibleNow: true, eligibleWithExpectedTier: true, viaTiers: [{ tierid: "T_SILVER", name: "Silver" }],
      totalEpisodes: 7, watchedEpisodes: 3, completedEpisodes: 2, notStartedEpisodes: 4, progressPct: 29, status: "inProgress", lastWatched: "2026-07-13T00:00:00.000Z" });
    expect(jan.watched.map((w) => [w.videoid, w.status, w.totaltimespend])).toEqual([["e3", "completed", 600], ["e2", "inProgress", 100], ["e1", "completed", 600]]);
    expect(d.items.find((i) => i.seriesid === "s_gold")).toMatchObject({ eligibleNow: false, eligibleWithExpectedTier: false, status: "notStarted", viaTiers: [] });
    expect(d.items.filter((i) => i.kind === "series").map((s) => s.seriesid)).toEqual(["s_jan", "s_done", "s_prep", "s_gold"]);
    const cpm = d.items.find((i) => i.kind === "rule" && i.ruleid === "r_cpm");
    expect(cpm).toMatchObject({ by: "product", tiername: "Silver", appliesToJourney: true, evaluated: true, met: true,
      requirements: [{ productid: "cpm", productname: "Conversational Programming Mastery", count: 1, consumed: 2, met: true }] });
    expect(d.items.find((i) => i.ruleid === "r_gold")).toMatchObject({ met: false, requirements: [{ count: 3, consumed: 2, met: false }] });
    expect(d.items.find((i) => i.ruleid === "r_lyl")).toMatchObject({ appliesToJourney: false, evaluated: false, met: false, requirements: [] });
    expect(d.items.find((i) => i.ruleid === "r_big")).toMatchObject({ by: "biglevel", evaluated: false, met: false, requirements: [{ biglevels: ["Level 2", "L3"], matchedLevels: [], met: false }] });
    const views = d.items.filter((i) => i.kind === "view");
    expect(views.map((v) => [v.videoid, v.logdate.slice(0, 10), v.seriesids])).toEqual([["e3", "2026-07-13", ["s_jan"]], ["e3", "2026-07-12", ["s_jan"]], ["e2", "2026-07-11", ["s_jan"]], ["e1", "2026-07-10", ["s_jan"]], ["e10", "2026-06-01", ["s_done"]]]);
    const pls = d.items.filter((i) => i.kind === "playlist");
    expect(pls.map((p) => [p.playlistid, p.playlistKind, p.isExpired, p.daysLeft])).toEqual([["p2", "modeBased", false, 11], ["p1", "personal", true, 0]]);
    expect(JSON.stringify(d)).not.toMatch(/atcmodel|"m1"/);
  });
  test("wrong tier: mismatch flagged, series the expected tier would unlock marked, limit caps raw views only", () => {
    const d = expectLocked(EA().project(raw({ activejourney: "ftm", consumedproducts: ["cpm", "cpm", "cpm"], tier: ["T_SILVER"] }), { now: NOW, limit: 2 }));
    expect(d.summary).toMatchObject({ tierMismatch: true, missingTiers: ["Gold"], extraTiers: [] });
    expect(d.summary.headline).toMatch(/^Tier Silver — MISMATCH: rules give Silver, Gold · /);
    expect(d.items.find((i) => i.seriesid === "s_gold")).toMatchObject({ eligibleNow: false, eligibleWithExpectedTier: true, viaTiers: [{ tierid: "T_GOLD", name: "Gold" }] });
    expect(d.items.find((i) => i.kind === "tier" && i.tierid === "T_GOLD")).toMatchObject({ status: "expected_not_held", expectedReason: "product rule" });
    expect(d.items.filter((i) => i.kind === "view")).toHaveLength(2);
    expect(d.counts).toMatchObject({ views: 5, viewsReturned: 2, returned: d.items.length });
  });
  test("evaluateTiers mirrors eiflix-tier.js: big level first (+ the active fallback), product rules, every fallback, lastcompletedjourney", () => {
    const ev = EA().evaluateTiers;
    const A = EA().DEFAULT_TIER_ACTIVE, N = EA().DEFAULT_TIER_NO_JOURNEY;
    const lvl = ev({ activejourney: "big", consumedproducts: ["acc"] }, rules, [{ atcmodel: "m1", level: ref("biglevel/L2") }]);
    expect(lvl.expected.map((e) => e.tierid)).toEqual(["T_BIG", A]); // product stage skipped, CF still adds the active fallback
    expect(lvl.results.find((r) => r.ruleid === "r_cpm")).toMatchObject({ appliesToJourney: true, evaluated: false, met: false });
    expect(ev({ activejourney: "big", consumedproducts: ["acc"] }, rules, [{ atcmodel: "OTHER", level: ref("biglevel/L2") }]).expected.map((e) => e.tierid)).toEqual(["T_SILVER"]);
    expect(ev({}, rules, []).expected).toEqual([{ tierid: N, reason: "default: no active or completed journey", ruleid: null }]);
    expect(ev({ activejourney: "ftm", consumedproducts: [] }, rules, []).expected).toEqual([{ tierid: A, reason: "default: journey, nothing consumed yet", ruleid: null }]);
    expect(ev({ activejourney: "ftm", consumedproducts: ["kick"] }, rules, []).expected).toEqual([{ tierid: A, reason: "default: journey, no product rule met", ruleid: null }]);
    const last = EA().project(raw({ lastcompletedjourney: "ftm", consumedproducts: ["cpm"], tier: ["T_SILVER"] }), { now: NOW }).data.summary;
    expect(last).toMatchObject({ isActiveSubscriber: false, basisJourney: { journeyid: "ftm", source: "lastcompletedjourney" }, tierMismatch: false });
    expect(last.headline).toMatch(/NOT active subscriber/);
  });
});

describe("mode: next mode date, integration period, participanttentativedate", () => {
  const INT = ref("products/int");
  const raw = {
    pmd: { participantmode: "Integration Mode" },
    psps: [
      { id: "pp_int", productref: INT, status: "completed", mode: "Integration Mode", nextmode: "Performance Mode", nextmodedate: ts("2026-09-20T18:30:00Z"), sequenceorder: 1,
        deliverymode: "Priority Mode", statusdate: { completed: ts("2026-09-01T00:00:00Z"), integrationmode: ts("2026-09-01T00:00:00Z"), prioritymode: ts("2026-08-01T00:00:00Z") } },
      { id: "pp_stuck", productref: ref("products/stuck"), status: null, mode: "Preparation Mode", nextmode: "Priority Mode", nextmodedate: ts("2026-09-10T00:00:00Z"), sequenceorder: 2 },
      { id: "pp_tent", productref: ref("products/tent"), status: null, mode: "Journey Planning Mode", participanttentativedate: ts("2026-10-27T00:00:00Z"), tentativestart: ts("2026-10-20T00:00:00Z"), sequenceorder: 3 },
    ],
    names: new Map([["products/int", { name: "WiSH", integrationdays: 30, performancedays: 60, extendedperformancedays: 90 }], ["products/stuck", { name: "Stuck" }]]),
  };
  test("per product: next mode date + days, overdue when the daily job missed it, integration / performance windows", () => {
    const d = expectLocked(T("mode").project(raw, { now: NOW }));
    const int = d.items.find((i) => i.participantproductid === "pp_int");
    expect(int).toMatchObject({
      nextmode: "Performance Mode", nextmodedate: "2026-09-20T18:30:00.000Z", daysToNextMode: 4, nextModeOverdue: false, deliverymode: "Priority Mode",
      modeDates: { prioritymode: "2026-08-01T00:00:00.000Z", completed: "2026-09-01T00:00:00.000Z", integrationmode: "2026-09-01T00:00:00.000Z", integrationcompleteddate: null },
      integrationPeriod: { integrationdays: 30, performancedays: 60, extendedperformancedays: 90, start: "2026-09-01T00:00:00.000Z",
        integrationEnd: "2026-10-01T00:00:00.000Z", performanceEnd: "2026-11-30T00:00:00.000Z", extendedPerformanceEnd: "2027-02-28T00:00:00.000Z", inIntegration: true, daysLeftInCurrentPhase: 14 },
    });
    expect(d.items.find((i) => i.participantproductid === "pp_stuck")).toMatchObject({ nextModeOverdue: true, daysToNextMode: -7, integrationPeriod: { integrationdays: null, start: null, daysLeftInCurrentPhase: null } });
    expect(d.summary.nextModeChange).toEqual({ participantproductid: "pp_int", productname: "WiSH", from: "Integration Mode", to: "Performance Mode", on: "2026-09-20T18:30:00.000Z", daysToNextMode: 4 });
    expect(d.summary.overdueModeChanges).toEqual([{ participantproductid: "pp_stuck", productname: "Stuck", mode: "Preparation Mode", nextmode: "Priority Mode", nextmodedate: "2026-09-10T00:00:00.000Z" }]);
    expect(d.summary.headline).toMatch(/Stuck: Preparation Mode \[no_config\] → Priority Mode 2026-09-10 \(OVERDUE\)/);
    expect(d.summary.headline).toMatch(/1 mode change overdue \(daily job missed\)/);
    expect(d.counts).toMatchObject({ nextModeOverdue: 1, withTentativeDate: 1, inIntegration: 1 });
  });
  test("participanttentativedate: reported with the mode the engine would give (>=30 / >=15 / else); note when no product has it", () => {
    const d = T("mode").project(raw, { now: NOW }).data;
    expect(d.items.find((i) => i.participantproductid === "pp_tent")).toMatchObject({ participanttentativedate: "2026-10-27T00:00:00.000Z", daysToTentativeDate: 39, expectedModeByTentativeDate: "Early Preparation Mode", tentativestart: "2026-10-20T00:00:00.000Z" });
    expect(d.summary).toMatchObject({ participantTentativeDateSet: true, participantTentativeDateNote: null });
    const tof = (iso) => T("mode").tentativeOf({ participanttentativedate: ts(iso) }, NOW).expectedModeByTentativeDate;
    expect([tof("2026-10-17T10:00:00Z"), tof("2026-10-16T09:00:00Z"), tof("2026-10-02T10:00:00Z"), tof("2026-10-01T09:00:00Z")]).toEqual(["Early Preparation Mode", "Preparation Mode", "Preparation Mode", "Priority Mode"]);
    expect(T("mode").tentativeOf({}, NOW)).toEqual({ participanttentativedate: null, daysToTentativeDate: null, expectedModeByTentativeDate: null });
    const none = T("mode").project({ ...raw, psps: raw.psps.slice(0, 2) }, { now: NOW }).data.summary;
    expect(none.participantTentativeDateSet).toBe(false);
    expect(none.participantTentativeDateNote).toMatch(/has not picked a preferred date in the app/);
  });
  test("journeyPlanning carries participanttentativedate per product and counts it", () => {
    const d = T("journeyPlanning").project({ psps: raw.psps }, { now: NOW }).data;
    const tent = d.items.flatMap((m) => m.products).find((p) => p.participantproductid === "pp_tent");
    expect(tent.participanttentativedate).toBe("2026-10-27T00:00:00.000Z");
    expect(d.summary.participantTentativeDates).toBe(1);
  });
});

describe("purchase: journey family (LYL vs BiG reply wording)", () => {
  test("family from the journey name; journey type (DFU / NDFU / Eco system) returned as-is", () => {
    const jf = T("purchase").journeyFamilyOf;
    const cat = (name, type = "DFU") => ({ journeys: [{ id: "j", journey: name, type }] });
    expect([
      "BiG Accelerator", "B!G 2026", "LYL 2026", "Launch Your Legacy", "FTM", "uP! Journey 2026", "Bigger Picture", "Startup Mix",
    ].map((n) => jf("j", cat(n)).family)).toEqual(["BiG", "BiG", "LYL", "LYL", "FTM", "uP", "other", "other"]);
    expect(jf("j", cat("BiG", "Eco system"))).toEqual({ family: "BiG", journeyid: "j", journeyname: "BiG", journeytype: "Eco system", atcmodel: null, matchedBy: "journey name" });
    expect(jf(null, cat("BiG"))).toEqual({ family: null, journeyid: null, journeyname: null, journeytype: null, atcmodel: null, matchedBy: null });
    expect(jf("missing", cat("BiG"))).toMatchObject({ family: "other", journeyname: null, matchedBy: null });
    const d = T("purchase").project({ pmd: { activejourney: "j" }, psps: [], catalog: cat("LYL Legacy", "NDFU") }, { now: NOW }).data;
    expect(d.summary.journeyFamily).toMatchObject({ family: "LYL", journeytype: "NDFU" });
  });

  test("#11988: journey.atcmodel wins over the name; CPM is a family (atcmodel or name)", () => {
    const jf = T("purchase").journeyFamilyOf;
    const cat = (name, atcmodel) => ({ journeys: [{ id: "j", journey: name, type: "DFU", ...(atcmodel !== undefined ? { atcmodel } : {}) }] });
    expect(jf("j", cat("Communication Path Mastery", "CPM"))).toEqual({ family: "CPM", journeyid: "j", journeyname: "Communication Path Mastery", journeytype: "DFU", atcmodel: "CPM", matchedBy: "journey.atcmodel" });
    // a journey NAMED like B!G but configured as CPM is CPM (the app's B!G screens filter on atcmodel)
    expect(jf("j", cat("BiG Bridge 2026", "CPM")).family).toBe("CPM");
    expect([["x", "B!G"], ["x", "LYL"], ["x", "uP!"], ["x", " cpm "], ["x", "CI"], ["x", ""], ["x", null]].map(([n, m]) => jf("j", cat(n, m)).family))
      .toEqual(["BiG", "LYL", "uP", "CPM", "other", "other", "other"]);
    expect(jf("j", cat("CI", "CI"))).toMatchObject({ family: "other", atcmodel: "CI", matchedBy: "journey.atcmodel" });
    expect(["CPM 2026", "Advanced CPM", "CPMX"].map((n) => jf("j", cat(n)).family)).toEqual(["CPM", "CPM", "other"]);
  });
});

describe("eiflixAccess: team actions (reported only) and support text from the tier record", () => {
  test("wrong tier -> correct_tier, expired playlist -> extend_playlist; tier.customersupport for held tiers", () => {
    const EA = T("eiflixAccess");
    const tiers = new Map([["T_SILVER", { id: "T_SILVER", tier: "Silver", customersupport: ["Open EiFlix and search the series name", "  "] }], ["T_GOLD", { id: "T_GOLD", tier: "Gold", customersupport: ["Gold only"] }]]);
    const d = expectLocked(EA.project({
      pmd: { activejourney: "ftm", consumedproducts: ["cpm", "cpm", "cpm"], tier: ["T_SILVER"] },
      rules: [{ id: "r1", tierid: "T_SILVER", tieraccessby: "product", productaccess: { ftm: [{ productid: "cpm", count: 1 }] } }, { id: "r2", tierid: "T_GOLD", tieraccessby: "product", productaccess: { ftm: [{ productid: "cpm", count: 3 }] } }],
      tiers, playlists: [{ id: "p1", title: "BiG taster", expiredate: ts("2026-09-10T00:00:00Z"), list: [] }, { id: "p2", title: "Open", list: [] }],
    }, { now: NOW }));
    expect(d.summary.supportGuidance).toEqual([{ tierid: "T_SILVER", tier: "Silver", text: "Open EiFlix and search the series name" }]);
    expect(d.summary.teamActions).toEqual([
      { action: "correct_tier", who: "team", where: T("eiflixAccess").TIER_FIX_WHERE, current: ["Silver"], expected: ["Silver", "Gold"],
        detail: `Tier is Silver; the rules give Silver, Gold. ${T("eiflixAccess").TIER_FIX_HOW}` },
      { action: "extend_playlist", who: "team", where: "App Engagement > Manage Recommended Playlist", playlistid: "p1", title: "BiG taster", expiredate: "2026-09-10T00:00:00.000Z", expireDayIst: "2026-09-10",
        detail: "Playlist \"BiG taster\" expired on 2026-09-10 (IST) — extend its expiry date if the participant still needs it." },
    ]);
    expect(d.summary.headline).toMatch(/team actions: correct_tier, extend_playlist$/);
    expect(d.items.find((i) => i.kind === "tier" && i.tierid === "T_GOLD").customersupport).toEqual(["Gold only"]);
    const clean = EA.project({ pmd: { activejourney: "ftm", consumedproducts: ["cpm"], tier: ["T_SILVER"] }, rules: [{ id: "r1", tierid: "T_SILVER", tieraccessby: "product", productaccess: { ftm: [{ productid: "cpm", count: 1 }] } }], tiers }, { now: NOW }).data.summary;
    expect(clean.teamActions).toEqual([]);
    expect(clean.headline).not.toMatch(/team actions/);
  });
});

describe("contentLookup.project", () => {
  const CL = () => T("contentLookup");
  const Q = "July 2026 – Mega Consultation Masterclass";
  const tiers = new Map([["T_UP", { id: "T_UP", tier: "uP" }], ["T_BIG", { id: "T_BIG", tier: "BiG", tiereligibilitymessage: "BiG participants who completed one Accelerator" }]]);
  const rules = [
    { id: "r_up", tierid: "T_UP", tieraccessby: "product", productaccess: { ftm: [{ productid: "cpm", count: 1 }] } },
    { id: "r_big", tierid: "T_BIG", tieraccessby: "biglevel", biglevel: [{ atcmodel: "m1", biglevelid: ["L2"] }] },
  ];
  const MEGA = { id: "s_mega", _path: "series/s_mega", seriesName: "Mega Consultation Masterclass - July 2026", tier: [ref("tier/T_BIG")], sequence: [ref("episodes/e1"), ref("episodes/e2"), ref("episodes/e9")] };
  const CPM = { id: "s_cpm", _path: "series/s_cpm", seriesName: "CPM Jan'19", tier: [ref("tier/T_UP")], sequence: [ref("episodes/e5")] };
  const M1 = { id: "m1", _path: "buffermix archive/m1", title: "July 2026 - Mega Consultation Masterclass", eiflix: [ref("series/s_mega")], solarvoice: [], generalcontent: [], profileid: ["X", "Y"], expiredate: ts("2026-12-05T00:00:00Z") };
  const docs = new Map([["series/s_mega", MEGA], ["series/s_cpm", CPM], ["episodes/e1", { title: "Ep1", duration: 600, videoUrl: "u1", responsepublitio: { id: "p1" } }], ["episodes/e2", { title: "Ep2", videoUrl: "" }], ["episodes/e9", null], ["episodes/e5", { title: "Ep5", videoUrl: "u5", responsepublitio: { id: "p5" } }]]);
  const base = (over = {}) => ({ profileid: "P", pmd: { activejourney: "ftm", consumedproducts: ["cpm"], tier: ["T_UP"] }, rules, tiers, bigLevels: [], series: [MEGA, CPM], masters: [M1], myPlaylists: [], docs,
    analytics: [{ videoid: "e1", totaltimespend: 600, logdate: ts("2026-09-01T00:00:00Z") }], ...over });

  test("locked: found by name (series any tier + master playlist), unlocked by BiG with the rule, grant_playlist + setup issues reported", () => {
    const d = expectLocked(CL().project(base(), { now: NOW, contentName: Q }));
    expect(d.items.map((i) => [i.kind, i.id, i.score])).toEqual([["masterPlaylist", "m1", 3], ["series", "s_mega", 1]]);
    expect(d.summary).toMatchObject({ query: Q, access: "locked", bestMatch: { kind: "masterPlaylist", id: "m1", name: "July 2026 - Mega Consultation Masterclass" }, expiresOn: null,
      currentTiers: [{ tierid: "T_UP", name: "uP" }], unlockTiers: [{ tierid: "T_BIG", name: "BiG", eligibilitymessage: "BiG participants who completed one Accelerator", held: false, expected: false }], configIssues: 2 });
    const s = d.items.find((i) => i.id === "s_mega");
    expect(s).toMatchObject({ eligibleNow: false, eligibleWithExpectedTier: false, progress: { totalItems: 3, watched: 1, completed: 1, pct: 33 },
      howToUnlock: [{ ruleid: "r_big", tiername: "BiG", by: "biglevel", met: false }],
      inPlaylists: [{ masterid: "m1", assigned: false, hasCopy: false, deleted: false, isExpired: false, daysLeft: 80 }] });
    expect(s.configIssues.map((i) => i.code)).toEqual(["episode_no_playable_url", "episode_missing"]); // P1: e2 has nothing the app can play
    expect(d.items[0]).toMatchObject({ assigned: false, participantCopies: 0, assignedCount: 2, contents: { eiflix: [{ path: "series/s_mega", name: MEGA.seriesName, exists: true }] }, configIssues: [] });
    expect(d.summary.teamActions.map((a) => [a.action, a.id ?? null, a.code ?? null])).toEqual([["grant_playlist", "m1", null], ["fix_content_config", "s_mega", "episode_no_playable_url"], ["fix_content_config", "s_mega", "episode_missing"]]);
    expect(d.summary.headline).toBe(`"${Q}": 2 matches — best masterPlaylist "July 2026 - Mega Consultation Masterclass" · access locked · unlocked by BiG · team actions: grant_playlist, fix_content_config`);
    // #11646: an existing curated playlist cannot take a new participant (copies are made only on create) -> new playlist
    const grant = d.summary.teamActions.find((a) => a.action === "grant_playlist");
    expect(grant.where).toBe("Participants Analytics > map recommended playlist to participant");
    expect(grant.detail).toMatch(/^Create a new curated playlist for this participant with the content of "July 2026 - Mega Consultation Masterclass" and an expiry date/);
    expect(grant.detail).toMatch(/Adding them to the existing playlist does not work/);
    expect(grant.detail).not.toMatch(/Add the participant to master playlist/);
  });
  test("#11646: expiry picked as 5 Dec (stored 4 Dec 18:30Z) -> expiresOnIst 5 Dec, last day 4 Dec, never the UTC day", () => {
    const m = { ...M1, profileid: ["P"] };
    const copy = { id: "c1", profileid: "P", bufferdocref: ref("buffermix archive/m1"), type: "eiflix", title: M1.title, date: ts("2026-09-01T00:00:00Z"), expiredate: ts("2026-12-04T18:30:00Z"), list: [ref("series/s_mega")] };
    const d = CL().project(base({ masters: [{ ...m, expiredate: ts("2026-12-04T18:30:00Z") }], myPlaylists: [copy] }), { now: NOW, contentName: Q }).data;
    // the app's 2-month window (copy dated 1 Sep) ends on 1 Nov, before the 5 Dec expiry -> last day in the app 1 Nov
    expect(d.summary).toMatchObject({ access: "via_playlist_active", expiresOn: "2026-12-04T18:30:00.000Z", expiresOnIst: "2026-12-05", lastDayIst: "2026-11-01" });
    expect(d.summary.headline).toMatch(/access via_playlist_active · last day in the app 2026-11-01 IST \(expiry 2026-12-05, but the app's 2-month date window ends first\)/);
  });
  test("granted: on the master + own copy, active -> via_playlist_active with expiry (the #11646 reply)", () => {
    const m = { ...M1, profileid: ["P"] };
    const copy = { id: "c1", profileid: "P", bufferdocref: ref("buffermix archive/m1"), type: "eiflix", title: M1.title, date: ts("2026-09-16T00:00:00Z"), expiredate: ts("2026-12-05T00:00:00Z"), list: [ref("series/s_mega")] };
    const d = CL().project(base({ masters: [m], myPlaylists: [copy] }), { now: NOW, contentName: Q }).data;
    expect(d.summary).toMatchObject({ access: "via_playlist_active", expiresOn: "2026-12-05T00:00:00.000Z", lastDayIst: "2026-11-16", daysLeft: 61 });
    expect(d.items.find((i) => i.id === "m1")).toMatchObject({ assigned: true, participantCopies: 1, configIssues: [] });
    expect(d.counts).toMatchObject({ participantPlaylists: 0 }); // the copy belongs to the matched master
    expect(d.summary.teamActions.map((a) => a.action)).not.toContain("grant_playlist");
    expect(d.summary.headline).toMatch(/access via_playlist_active · last day in the app 2026-11-16 IST \(expiry 2026-12-05/);
  });
  test("expired / out of sync / not copied -> via_playlist_expired, extend_playlist, setup issues", () => {
    const m = { ...M1, profileid: ["P"], expiredate: ts("2026-09-10T00:00:00Z") };
    const copy = { id: "c1", profileid: "P", bufferdocref: ref("buffermix archive/m1"), type: "eiflix", title: M1.title, expiredate: ts("2026-09-01T00:00:00Z"), list: [] };
    const d = CL().project(base({ masters: [m], myPlaylists: [copy] }), { now: NOW, contentName: Q }).data;
    expect(d.summary.access).toBe("via_playlist_expired");
    expect(d.items.find((i) => i.id === "m1").configIssues.map((i) => i.code)).toEqual(["playlist_expired", "expiry_out_of_sync"]);
    // the participant's own copy decides (it expired 1 Sep, before the master's 10 Sep)
    expect(d.summary.teamActions[0]).toMatchObject({ action: "extend_playlist", id: "m1", expireDayIst: "2026-09-01" });
    expect(d.summary.teamActions[0].detail).toMatch(/\(expired 2026-09-01 IST\)/);
    expect(d.items.find((i) => i.id === "m1").configIssues[0].detail).toBe("Master playlist expired on 2026-09-10 (IST).");
    const notCopied = CL().project(base({ masters: [{ ...M1, profileid: ["P"] }] }), { now: NOW, contentName: Q }).data;
    expect(notCopied.items.find((i) => i.id === "m1").configIssues.map((i) => i.code)).toEqual(["assignment_not_fanned_out"]);
  });
  test("eligible by tier; wrong tier -> correct_tier + no curated playlist holds it; not found; no query", () => {
    expect(CL().project(base(), { now: NOW, contentName: "CPM Jan" }).data.summary).toMatchObject({ access: "eligible_by_tier", teamActions: [] });
    const wrong = CL().project(base({ pmd: { activejourney: "ftm", consumedproducts: ["cpm"], tier: [] } }), { now: NOW, contentName: "cpm jan 19" }).data.summary;
    expect(wrong.access).toBe("locked");
    expect(wrong.teamActions.map((a) => a.action)).toEqual(["grant_playlist", "correct_tier"]);
    expect(wrong.teamActions[0].detail).toMatch(/No curated playlist holds "CPM Jan'19"/);
    expect(CL().project(base(), { now: NOW, contentName: "Quantum Yoga" }).data.summary).toMatchObject({ access: "not_found", bestMatch: null, headline: 'No series or playlist matches "Quantum Yoga".' });
    expect(expectLocked(CL().project(base(), { now: NOW })).summary.headline).toBe("No content name given (contentName).");
  });
  test("matchScore and the setup checks one by one", () => {
    const { matchScore, seriesIssues, masterIssues } = CL();
    expect([matchScore("Mega Masterclass", "MEGA masterclass"), matchScore("mega", "Mega Consultation"), matchScore("masterclass mega", "Mega Consultation Masterclass"),
      matchScore("July 2026 Mega Consultation Masterclass playlist", "Mega Consultation Masterclass"), matchScore("yoga", "Mega"), matchScore("", "x")]).toEqual([3, 2, 1, 1, 0, 0]);
    expect(seriesIssues({ tier: [ref("tier/T_GONE")], sequence: [] }, new Map(), tiers).map((i) => i.code)).toEqual(["series_unknown_tier", "series_no_episodes"]);
    expect(seriesIssues({}, new Map(), tiers).map((i) => i.code)).toEqual(["series_no_tier", "series_no_episodes"]);
    const dead = { delete: true, eiflix: [ref("series/gone")] };
    expect(masterIssues(dead, [{ delete: false }], false, NOW, new Map([["series/gone", null]])).map((i) => i.code)).toEqual(["playlist_deleted", "playlist_content_missing", "copy_without_assignment", "delete_out_of_sync"]);
    expect(masterIssues({}, [], false, NOW, new Map()).map((i) => i.code)).toEqual(["playlist_empty"]);
  });
});

describe("purchase: product status counts", () => {
  test("initiated counted (activated, not started), no 'ready' bucket, unknown values land in other", () => {
    const P = (id, status) => ({ id, productref: ref(`products/${id}`), status, sequenceorder: 1 });
    const d = expectLocked(T("purchase").project({
      pjps: [{ id: "pjp1", journeyref: ref("journey/big"), journeystatus: "ongoing", subscriptionend: ts("2027-01-01T00:00:00Z"),
        participantproducts: ["a", "b", "c", "d", "e", "f", "gone"].map((x) => ({ participantproductid: x, productref: ref(`products/${x}`) })) }],
      psps: [P("a", null), P("b", "initiated"), P("c", "ongoing"), P("d", "completed"), P("e", "Shifted"), P("f", "ready")],
    }, { now: NOW }));
    expect(d.items[0].counts).toEqual({ products: 7, completed: 1, ongoing: 1, initiated: 1, not_started: 1, cancelled: 0, missing_enrollment: 1, other: 2 });
    expect(d.counts).toMatchObject({ products: 7, productsCompleted: 1, productsOngoing: 1, productsInitiated: 1, productsNotStarted: 1, productsCancelled: 0, productsOther: 2, missingEnrollments: 1 });
    expect(d.counts).not.toHaveProperty("productsReady");
    expect(d.items[0].counts).not.toHaveProperty("ready");
  });
});

describe("purchase: approved by the team (salesleads.initialpaymentapproved)", () => {
  test("approved / pending / not set / missing lead / no lead; only the flag leaves the sales lead", () => {
    const J = (id, lead) => ({ id, journeyref: ref("journey/big"), journeystatus: id === "a" ? "ongoing" : "completed", subscriptionend: ts("2027-05-01T00:00:00Z"), salesleadsref: lead ? ref(`salesleads/${lead}`) : undefined, participantproducts: [] });
    const names = new Map([
      ["salesleads/L1", { initialpaymentapproved: true, name: "Sagar", phone: "+91999" }],
      ["salesleads/L2", { initialpaymentapproved: false }],
      ["salesleads/L3", { notes: "no flag" }],
    ]);
    const d = expectLocked(T("purchase").project({ pjps: [J("a", "L1"), J("b", "L2"), J("c", "L3"), J("d", "L404"), J("e", null)], names }, { now: NOW }));
    expect(Object.fromEntries(d.items.map((j) => [j.participantjourneyproductid, j.approval]))).toEqual({
      a: { status: "approved", initialpaymentapproved: true }, b: { status: "pending", initialpaymentapproved: false },
      c: { status: "not_set", initialpaymentapproved: null }, d: { status: "sales_lead_missing", initialpaymentapproved: null }, e: { status: "no_sales_lead", initialpaymentapproved: null },
    });
    expect(d.summary.approval).toEqual({ status: "approved", initialpaymentapproved: true }); // the active journey's
    expect(JSON.stringify(d)).not.toMatch(/\+91999|Sagar|no flag/);
  });
});

describe("purchase: eligibleProducts (journey add-ons / upgrades)", () => {
  const catalog = {
    journeys: [
      { id: "big", journey: "BiG", addonproducts: ["A&H Expanding Horizon Consultation", "WiSH  Diagnostics", "Typo Product"], journeyupgrades: ["Legacy Journey", "Nope"] },
      { id: "lyl", journey: "Legacy Journey" },
      { id: "bare", journey: "Bare" },
    ],
    products: [{ id: "ehc", product: "A&H Expanding Horizon Consultation" }, { id: "wish", name: "wish diagnostics" }],
  };
  // D2 (#12065): products in this fixture carry no delivery fields -> every fact null / empty
  const NO_FACTS = { mode: null, startsAtEvent: null, deliveryplanning: null, selfbooking: null, unlimited: null, deliverytypeIds: [] };
  const psps = [
    { id: "pp1", productref: ref("products/wish"), status: "completed" },
    { id: "pp2", productref: ref("products/wish"), status: "initiated" },
  ];
  test("configured add-ons matched by name to products and the participant's enrollments; upgrades matched to journeys", () => {
    const d = expectLocked(T("purchase").project({ pmd: { activejourney: "big" }, psps, catalog }, { now: NOW }));
    expect(d.summary.eligibleProducts).toEqual({
      source: "journey.addonproducts + journey.journeyupgrades",
      basisJourney: { journeyid: "big", name: "BiG", source: "activejourney" },
      configured: true,
      addons: [
        { name: "A&H Expanding Horizon Consultation", productid: "ehc", alreadyHeld: false, status: null, product: NO_FACTS },
        { name: "WiSH  Diagnostics", productid: "wish", alreadyHeld: true, status: "initiated", product: NO_FACTS }, // case / spacing ignored; best status wins
        { name: "Typo Product", productid: null, alreadyHeld: false, status: null, product: null },
      ],
      upgrades: [{ name: "Legacy Journey", journeyid: "lyl", isCurrentJourney: false }, { name: "Nope", journeyid: null, isCurrentJourney: false }],
      notYetHeld: ["A&H Expanding Horizon Consultation", "Typo Product"],
      unmatchedNames: ["Typo Product", "Nope"],
      goalAndDurationInData: false, // D2 (#12065)
    });
    expect(d.summary.headline).toMatch(/ · can add: A&H Expanding Horizon Consultation, Typo Product$/);
  });
  test("basis journey fallbacks, nothing configured, everything held, no journey", () => {
    const ep = T("purchase").eligibleProductsOf;
    expect(ep({}, "big", catalog, []).basisJourney).toEqual({ journeyid: "big", name: "BiG", source: "active purchase" });
    expect(ep({ lastcompletedjourney: "big" }, null, catalog, []).basisJourney.source).toBe("lastcompletedjourney");
    expect(ep({}, null, catalog, [])).toMatchObject({ basisJourney: null, configured: false, addons: [], upgrades: [], notYetHeld: [] });
    const bare = T("purchase").project({ pmd: { activejourney: "bare" }, psps, catalog }, { now: NOW }).data.summary;
    expect(bare.eligibleProducts).toMatchObject({ configured: false, addons: [], upgrades: [] });
    expect(bare.headline).toMatch(/ · no add-ons \/ upgrades configured for Bare$/);
    const allHeld = T("purchase").project({ pmd: { activejourney: "big" }, psps: [...psps, { id: "pp3", productref: ref("products/ehc"), status: "ongoing" }],
      catalog: { ...catalog, journeys: [{ id: "big", journey: "BiG", addonproducts: ["A&H Expanding Horizon Consultation", "WiSH Diagnostics"] }] } }, { now: NOW }).data.summary;
    expect(allHeld.headline).toMatch(/ · holds every configured add-on$/);
    expect(T("purchase").project({ pmd: {}, psps }, { now: NOW }).data.summary.eligibleProducts.basisJourney).toBeNull(); // no catalog, no journey -> still a valid shape
  });
});

describe("queue.project", () => {
  const raw = {
    tokens: [
      { id: "qt_1", queueref: ref("queue generation/qg_up"), variationid: "qv_1", tokenstatus: "active", currentstage: "Session 2", previousstage: "Session 1", liveassignmentid: "la_1", studioid: "st_4" },
      { id: "qt_0", queueref: ref("queue generation/qg_bt"), tokenstatus: "completed", currentstage: "Delivered" },
    ],
    stageLogs: [
      { logdocid: "qt_1", createdon: ts("2026-04-02T05:00:00Z"), currentstage: "Requested" }, { logdocid: "qt_1", createdon: ts("2026-06-20T08:45:00Z"), previousstage: "Session 1", currentstage: "Session 2", manuallymoved: true },
      { logdocid: "qt_0", createdon: ts("2025-06-30T10:00:00Z"), currentstage: "Delivered" },
    ],
    activities: [{ queueid: "qg_up", activitydate: ts("2026-04-15T09:10:00Z"), activity: "Session 1 attended", atcmodel: "triple" }],
    names: new Map([["queue generation/qg_up", { queuename: "uP! Queue" }], ["queue variation/qv_1", { variationname: "uP! × C3" }]]),
    liveAssignments: new Map([["la_1", { status: "waiting", stagename: "Session 2", stagetype: "activity", pairing: ["P1", "P2"], atcdata: "NO" }]]),
    planners: [{ queueid: "qg_up", selectedslots: ["2026-09-28T09:00"] }],
  };
  test("active token first, history ordered, studio projected without ATC", () => {
    const d = expectLocked(T("queue").project(raw, { now: NOW }));
    expect(d.items[0]).toMatchObject({ tokenid: "qt_1", status: "going", queuename: "uP! Queue", variationname: "uP! × C3", isActive: true, daysInCurrentStage: 89, studio: { status: "waiting", pairing: ["P1", "P2"] } });
    expect(d.items[0].stageHistory.map((h) => h.currentstage)).toEqual(["Requested", "Session 2"]);
    expect(d.items[0].plannerSlots).toEqual([{ queueid: "qg_up", slot: "2026-09-28T09:00" }]);
    expect(d.items[1].status).toBe("attended"); // completed token
    expect(JSON.stringify(d)).not.toMatch(/atcdata/);
    // completed = raw tokenstatus completed / delivered (qt_0); it was always 0 before
    expect(d.counts).toMatchObject({ total: 2, going: 1, attended: 1, completed: 1, stageMoves: 3, activities: 1, plannerSlots: 1 });
    expect(d.summary.nextPlannerSlot).toBe("2026-09-28T09:00");
  });
});

describe("events.project", () => {
  const names = new Map([
    ["event collection/ev_big", { name: "uP! Live Dec", venue: "Chennai Trade Centre", start_date: ts("2026-12-12T03:30:00Z"), end_date: ts("2026-12-14T12:30:00Z") }],
    ["event collection/ev_live", { name: "Readiness Call", venue: "Zoom", start_date: ts("2026-09-20T13:30:00Z"), end_date: ts("2026-09-20T15:00:00Z") }],
    ["event collection/ev_past", { name: "BT Live 2025", venue: "Bengaluru", start_date: ts("2025-03-21T03:30:00Z"), end_date: ts("2025-03-23T12:30:00Z") }],
  ]);
  const raw = {
    pmd: { productevent: { bt: ["ev_past"] } },
    requests: [
      { id: "r1", eventref: ref("event collection/ev_big"), status: "approved", doccreateddate: ts("2026-08-01T06:00:00Z") },
      { id: "r2", eventref: ref("event collection/ev_live"), status: "requested" },
      { id: "r3", eventref: ref("event collection/ev_past"), status: "attended" },
    ],
    names, eticket: [{ eventref: ref("event collection/ev_big"), eligible: true }], invitations: [{ eventref: ref("event collection/ev_big"), status: "accepted", expirydate: ts("2026-09-30T00:00:00Z") }], arenas: [], zones: [{ eventref: ref("event collection/ev_big"), zonename: "Zone B", cohorts: ["c17"] }],
    cohorts: [{ id: "c17", participantidlist: ["P"] }], // her B!G cohort -> Zone B (derived)
  };
  test("kind, normalised status, attendance, nested eticket/zone/invitation", () => {
    const d = expectLocked(T("events").project(raw, { now: NOW }));
    const big = d.items.find((i) => i.requestid === "r1");
    expect(big).toMatchObject({ eventKind: "big", status_norm: "approved", attendance: "pending", isGoing: true, eticket: { eligible: true, issued: false }, zone: { status: "derived", zonename: "Zone B" }, invitation: { status: "accepted" } });
    expect(d.items.find((i) => i.requestid === "r2")).toMatchObject({ eventKind: "live", status_norm: "requested", daysUntil: 4 });
    expect(d.items.find((i) => i.requestid === "r3")).toMatchObject({ attendance: "attended", daysUntil: null });
    expect(d.summary).toMatchObject({ nextEventName: "Readiness Call", nextBigEventName: "uP! Live Dec", nextBigEticketEligible: true, lastAttendedEventName: "BT Live 2025" });
    expect(d.counts).toMatchObject({ total: 3, live: 1, big: 2, requested: 1, approved: 2, going: 1, attended: 1, pending: 2, invitations: 1 });
    expect(T("events").project(raw, { now: NOW, kind: "big" }).data.counts.total).toBe(2);
  });
});

describe("communication.project", () => {
  const raw = {
    profileid: PID,
    wati: [{ id: "w1", templateName: "reminder", created: ts("2026-09-15T04:00:00Z"), status: "READ" }],
    email: [{ id: "e1", subject: "Welcome", date: ts("2026-03-02T10:35:00Z"), opened: true, attachments: ["a.pdf"] }],
    push: [{ id: "n1", title: "Hi", date: ts("2026-09-10T08:00:00Z"), success: true, FCMfailed: [PID] }, { id: "n2", title: "Yo", date: ts("2026-09-05T08:00:00Z"), success: true }],
    inApp: [{ id: "i1", title: "Draft waiting", date: ts("2026-09-14T18:30:00Z"), seen: false, sticky: true }],
    devices: [{ FCM_id: "fcm_abcdefgh123", device_os: "android", active: true, last_modified: ts("2026-09-15T20:11:00Z") }, { FCM_id: "x", active: false }],
  };
  test("all channels in one list with kind and status", () => {
    const d = expectLocked(T("communication").project(raw, { now: NOW }));
    expect(d.items.map((i) => [i.kind, i.status])).toEqual([["whatsapp", "read"], ["inApp", "unseen"], ["push", "failed"], ["push", "sent"], ["email", "opened"]]);
    expect(d.summary).toMatchObject({ lastChannel: "whatsapp", activeDevices: 1, lastFailedAt: "2026-09-10T08:00:00.000Z" });
    expect(d.summary.devices[0].FCM_id).toBe("fcm_abcd…");
    expect(d.counts).toMatchObject({ total: 5, whatsapp: 1, email: 1, push: 2, inApp: 1, read: 1, opened: 1, failed: 1, unseen: 1, sent: 4 });
    expect(T("communication").project(raw, { now: NOW, channel: "push" }).data.counts.total).toBe(2);
  });
});

describe("recommendation.project", () => {
  const raw = {
    playlists: [
      { id: "rmp_1", title: "Your Mix", type: "mix", personalised: true, date: ts("2026-09-08T00:00:00Z"), list: [{ id: "ep_301", title: "Owning" }, { id: "ep_318" }, "sv_44"] },
      { id: "rmp_m", title: "Mode 2", type: "mode", personalised: false, mode: "up_mode_2", date: ts("2026-06-20T00:00:00Z"), list: [{ id: "ep_210" }] },
    ],
    analytics: [{ videoid: "ep_301", totaltimespend: 612, logdate: ts("2026-09-14T17:02:00Z") }, { videoid: "ep_318", totaltimespend: 140, logdate: ts("2026-09-15T21:10:00Z") }, { videoid: "ep_210", totaltimespend: 900, logdate: ts("2026-06-18T10:00:00Z") }],
    episodes: new Map([["episodes/ep_301", { title: "Owning the Outcome", duration: 640 }], ["episodes/ep_318", { duration: 900 }], ["episodes/ep_210", { duration: 900 }]]),
    procedureRecs: [{ id: "pr1", procedureref: ref("procedures/proc_s2"), date: ts("2026-06-20T09:00:00Z") }],
    procedures: new Map([["procedures/proc_s2", { name: "Session 2 reflection" }]]),
  };
  test("personal vs mode-based with per-video progress", () => {
    const d = expectLocked(T("recommendation").project(raw, { now: NOW }));
    const personal = d.items.find((i) => i.kind === "personal");
    expect(personal.videos.map((v) => v.status)).toEqual(["completed", "inProgress", "notStarted"]);
    expect(personal.progressPct).toBe(33);
    expect(d.items.find((i) => i.kind === "modeBased")).toMatchObject({ mode: "up_mode_2", progressPct: 100 });
    expect(d.items.find((i) => i.kind === "procedure")).toMatchObject({ procedureid: "proc_s2", title: "Session 2 reflection" });
    expect(d.summary).toMatchObject({ latestPlaylistTitle: "Your Mix", overallProgressPct: 50, lastWatchedVideoid: "ep_318" });
    expect(d.counts).toMatchObject({ total: 3, personal: 1, modeBased: 1, procedures: 1, videos: 4, videosCompleted: 2, videosInProgress: 1, videosNotStarted: 1 });
  });
});

describe("content.project", () => {
  const raw = {
    analytics: [
      { videoid: "ep_318", videoname: "Energy Audit", type: "eiflixcontent", playlistid: "rmp_1", totaltimespend: 140, logdate: ts("2026-09-15T21:10:00Z") },
      { videoid: "sv_12", videoname: "Gratitude", type: "solarvoice", totaltimespend: 480, logdate: ts("2026-09-13T06:30:00Z") },
      { videoid: "ep_1", videoname: "Old", type: "eiflixcontent", totaltimespend: 100, logdate: ts("2026-01-01T06:30:00Z") },
    ],
    episodes: new Map([["episodes/ep_318", { duration: 900, series: ["EI"] }]]),
    workshops: [{ id: "ws1", name: "EI Masterclass", status: "enrolled", created: ts("2026-07-14T00:00:00Z") }],
  };
  test("currently consuming, 30-day window, workshops as kind", () => {
    const d = expectLocked(T("content").project(raw, { now: NOW }));
    expect(d.items[0]).toMatchObject({ kind: "activity", videoid: "ep_318", completionPct: 16, series: "EI" });
    expect(d.items.at(-1)).toMatchObject({ kind: "workshop", name: "EI Masterclass" });
    expect(d.summary).toMatchObject({ currentVideoname: "Energy Audit", totalPlays: 3, last30dPlays: 2, last30dSeconds: 620, last30dActiveDays: 2 });
    expect(d.counts).toMatchObject({ total: 4, eiflixcontent: 2, solarvoice: 1, other: 0, workshops: 1 });
    expect(T("content").project(raw, { now: NOW, type: "solarvoice" }).data.counts.total).toBe(1);
  });
});

describe("mode.project", () => {
  const WISH = ref("products/wish"), ATC = ref("products/up_triple_atc"), EIFLIX = ref("products/eiflix"), KICK = ref("products/up_kickoff");
  const raw = {
    // pmd.productmode is names only (what participantmode.js:218 writes) — must NOT drive the items
    pmd: { participantmode: "Preparation Mode", productmode: ["Preparation Mode", "Priority Mode"], updatedAt: ts("2026-09-15T21:11:04Z"), atcsummary: "NO" },
    profile: { participantmode: "Preparation Mode" },
    modes: new Map([["Preparation Mode", { label: "Preparing", sequence: 3 }]]),
    psps: [
      { id: "pp_w", productref: WISH, status: "initiated", mode: "Preparation Mode", previousmode: "Early Preparation Mode", nextmode: "Priority Mode", sequenceorder: 2 },
      { id: "pp_a", productref: ATC, status: "ongoing", mode: "Priority Mode", nextmode: "Integration Mode", sequenceorder: 1 },
      { id: "pp_e", productref: EIFLIX, status: null, mode: "Journey Planning Mode", sequenceorder: 3 },
      { id: "pp_k", productref: KICK, status: "completed", mode: "Integration Mode", sequenceorder: 4 },
      { id: "pp_none", productref: ref("products/nomode"), status: null }, // no mode -> not an item
    ],
    names: new Map([["products/wish", { product: "WiSH" }], ["products/up_triple_atc", { name: "Triple ATC" }]]),
    configs: [
      { id: "pmc_w", productref: WISH, mode: "Preparation Mode", modetips: ["Watch daily"], lastupdate: ts("2026-08-01T00:00:00Z"),
        widgets: [{ widgetid: "eiflix", title: "EiFlix Playlist", reference: [ref("recommended mix playlist/r1"), ref("recommended mix playlist/r2")], mandatory: true, dos: ["a"], donts: [] }, { widgetid: "dodont", title: "Dos & Don'ts" }] },
      { id: "pmc_w_other_mode", productref: WISH, mode: "Priority Mode", widgets: [{ widgetid: "form", reference: [] }] }, // other mode — must not match
      { id: "pmc_a", productref: ATC, mode: "Priority Mode", widgets: [{ widgetid: "solarvoice", title: "Solar Voice Playlist", reference: [] }] },
      { id: "pmc_e", productref: EIFLIX, mode: "Journey Planning Mode", widgets: [] },
    ],
    exceptions: [],
  };
  test("one item per product mode, read from participantsproduct, ordered by sequence", () => {
    const d = expectLocked(T("mode").project(raw, { now: NOW }));
    expect(d.summary).toMatchObject({ participantmode: "Preparation Mode", participantmodeLabel: "Preparing", modeSource: "participantsproduct", projectionHealthy: true, lastRebuilt: "2026-09-15T21:11:04.000Z" });
    expect(d.items.map((i) => [i.participantproductid, i.mode, i.config.status])).toEqual([
      ["pp_a", "Priority Mode", "content_missing"], ["pp_w", "Preparation Mode", "configured"], ["pp_e", "Journey Planning Mode", "no_widgets"], ["pp_k", "Integration Mode", "no_config"],
    ]);
    expect(d.counts).toMatchObject({ total: 4, returned: 4, configured: 1, contentMissing: 1, noWidgets: 1, noConfig: 1, widgets: 3 });
    expect(JSON.stringify(d)).not.toMatch(/atcsummary/);
  });
  test("WiSH: mode, previous/next mode and the product mode config widgets for THAT mode", () => {
    const w = expectLocked(T("mode").project(raw, { now: NOW })).items.find((i) => i.participantproductid === "pp_w");
    expect(w).toMatchObject({ productref: "products/wish", productname: "WiSH", productStatus: "initiated", mode: "Preparation Mode", modeLabel: "Preparing", modeSequence: 3,
      previousmode: "Early Preparation Mode", nextmode: "Priority Mode", isPrimary: true,
      config: { source: "product mode config", configid: "pmc_w", status: "configured", modetips: ["Watch daily"], lastupdate: "2026-08-01T00:00:00.000Z" },
      counts: { widgets: 2, mandatory: 1, contentWidgets: 1, withContent: 1 } });
    expect(w.widgets[0]).toMatchObject({ widgetid: "eiflix", name: "EiFlix Playlist", mandatory: true, isContentWidget: true, referenceCount: 2, hasContent: true, references: ["recommended mix playlist/r1", "recommended mix playlist/r2"], dos: 1, donts: 0 });
    expect(w.widgets[1]).toMatchObject({ widgetid: "dodont", isContentWidget: false, hasContent: null, referenceCount: 0 });
  });
  test("configFor matches product AND mode; configStatus covers every branch", () => {
    const m = T("mode");
    expect(m.configFor(raw.configs, WISH, "Priority Mode").id).toBe("pmc_w_other_mode");
    expect(m.configFor(raw.configs, WISH, "Integration Mode")).toBeNull();
    expect(m.configFor(raw.configs, null, "Preparation Mode")).toBeNull();
    expect(m.configStatus(null, [])).toBe("no_config");
    expect(m.configStatus({}, [])).toBe("no_widgets");
    expect(m.configStatus({}, [{ isContentWidget: true, hasContent: false }])).toBe("content_missing");
    expect(m.configStatus({}, [{ isContentWidget: false, hasContent: null }])).toBe("configured");
    expect(m.sources).not.toContain("eiflixhomewidgets");
  });
});

describe("roles.project", () => {
  const raw = {
    profile: { id: PID, profileid: PID, role_ref: ref("users_roles/ur_1"), user_ref: ref("user_data/uid1") },
    roles: { participant: true, big_participant: true, admin: false, id: "ur_1" },
    eisrole: null,
    dashboard: [
      { id: "big", route: "big-dashboard", roles: ["big_participant", "admin"], label: "BIG" },
      { id: "ops", children: [{ route: "/dynamicqueuemanager", roles: ["operator", "admin"], label: "Queue" }, { route: "/special", roles: [], profileid: [PID], label: "Special" }, { route: "/open", label: "Open" }] },
    ],
  };
  test("allowed screens from roles[] / profileid[] / unrestricted; denied only when asked", () => {
    const d = expectLocked(T("roles").project(raw, { now: NOW }));
    expect(d.items.map((i) => [i.path, i.grantedBy])).toEqual([["/big-dashboard", "roles[]"], ["/open", "unrestricted"], ["/special", "profileid[]"]]);
    expect(d.summary).toMatchObject({ uid: "uid1", primaryRole: "big_participant", screensAllowed: 3, screensTotal: 4, roles: { participant: true, big_participant: true, admin: false } });
    expect(d.counts).toMatchObject({ total: 3, allowed: 3, denied: 1, rolesGranted: 2, dashboardNodes: 2 });
    const all = T("roles").project(raw, { now: NOW, includeDenied: "true" }).data;
    expect(all.counts.total).toBe(4);
    expect(all.items.at(-1)).toMatchObject({ path: "/dynamicqueuemanager", allowed: false });
  });
});

describe("videoAsk.project", () => {
  const raw = {
    arena: [{ id: "av1", videoaskid: "va_day3", title: "Day 3", eventref: ref("event collection/ev"), submittedon: ts("2025-03-23T11:40:00Z"), transcript: "..." }],
    participant: [{ id: "pv1", videoaskid: "va_s1", videoask: "Session 1 reflection", productref: ref("products/p"), date: ts("2026-04-16T07:00:00Z"), videourl: "https://v/1" }],
    names: new Map([["event collection/ev", { name: "BT Live" }], ["products/p", { name: "Triple ATC" }]]),
  };
  test("event vs nonEvent", () => {
    const d = expectLocked(T("videoAsk").project(raw, { now: NOW }));
    expect(d.items.map((i) => i.kind)).toEqual(["nonEvent", "event"]);
    expect(d.items[0]).toMatchObject({ videoask: "Session 1 reflection", productname: "Triple ATC", videourl: "https://v/1" });
    expect(d.items[1]).toMatchObject({ eventname: "BT Live", transcript: "..." });
    expect(d.counts).toMatchObject({ total: 2, events: 1, nonEvents: 1, withTranscript: 1 });
    expect(d.summary.lastEventName).toBe("BT Live");
  });
});

describe("evolutionMapping.project", () => {
  const raw = {
    pmd: { currentael: 2, completedael: [1, 2], crossovermetric: 0.62, extendedlifeimpact: 3 },
    mappings: [{ id: "lem_4", title: "Map 2026", live: true, created: ts("2026-04-20T00:00:00Z"), videolist: ["emv_101", "emv_102"] }],
    videos: [{ id: "emv_101", title: "Start", videourl: "u1", created: ts("2026-04-20T00:00:00Z"), deleted: false }, { id: "emv_102", title: "Shift", videourl: "u2", created: ts("2026-04-30T00:00:00Z"), deleted: false }, { id: "emv_x", deleted: true }],
    levels: [{ id: "3", level: 3, name: "Accelerated" }, { id: "1", level: 1, name: "Aware" }, { id: "2", level: 2, name: "Aligned" }],
    ael: [{ level: 1, date: ts("2026-04-16T00:00:00Z"), source: "Session 1" }, { level: 2, date: ts("2026-06-21T00:00:00Z") }],
    wishlist: [{ id: "w1", question: "By December?", answer: "Lead", date: ts("2026-04-20T00:00:00Z") }],
  };
  test("mapping with nested videos, AEL ladder, wishlist", () => {
    const d = expectLocked(T("evolutionMapping").project(raw, { now: NOW }));
    expect(d.items[0]).toMatchObject({ kind: "mapping", title: "Map 2026", counts: { videos: 2 } });
    expect(d.items[0].videos.map((v) => v.title)).toEqual(["Start", "Shift"]);
    expect(d.items.filter((i) => i.kind === "ael").map((l) => [l.level, l.achieved, l.isCurrent])).toEqual([[1, true, false], [2, true, true], [3, false, false]]);
    expect(d.summary).toMatchObject({ currentael: 2, currentLevelName: "Aligned", crossovermetric: 0.62, liveMappingTitle: "Map 2026" });
    expect(d.counts).toMatchObject({ total: 5, mappings: 1, videos: 2, videosDeleted: 1, aelLevels: 3, aelAchieved: 2, wishlist: 1 });
  });
});

describe("finance: real Watson field names (as create-watson-profile writes them)", () => {
  const W = { id: "W1", pp_totalpurchasevalue: 560500, pp_totalpaid: 452600, pp_balance: 107900, pp_status: "ongoing", pp_frequency: "monthly", pp_installmentamount: 18300, pp_installmentspaid: 10, pp_installmentsdue: 6 };
  const UP = { id: "P_up", fee: 475000, gst: 85500, gross: 560500, originalfee: 500000, product: "CPM Continuity", purchasestatus: "active", purchasetype: "journey", status: "due",
    installmentamount: 18300, installmentstartmonth: "2026-06", paymentday: 5, installmentsData: [{}, {}, {}], purchasedate: "2026-05-10", purchasedate_ts: ts("2026-05-10T00:00:00Z"), salesperson: "Ravi" };
  const OLD = { id: "P_old", fee: 365000, gst: 65700, gross: 430700, product: "uP! Journey", cancelled: true, purchasestatus: "cancelled", purchasecancelamount: 365000, purchasedate: "2025-03-01" };
  const ADD = { id: "P_add", fee: 8475, gst: 1525, gross: 10000, product: "uP + CPM extension advance", purchasestatus: "addons", purchasetype: "addons", status: "due", purchasedate: "2026-10-20", purchasedate_ts: ts("2026-10-20T00:00:00Z") };
  const R0 = { id: "R0", receipt: 100000, fee: 84746, gst: 15254, date: "2026-05-10", paymentdate: ts("2026-05-10T00:00:00Z"), type: "tokenpayment", p_type: "newpayment", newpaymentamount: 100000 };
  const R1 = { id: "R1", receipt: 18300, fee: 15508, gst: 2792, date: "2026-10-05", paymentdate: ts("2026-10-05T00:00:00Z"), type: "emi", p_type: "schedule", scheduleamount: 18300 };
  const PMD = { financialstatus: "regular", paymentplan: "emi", currentemi: "18300", pp_totalpaid: "452600", pp_totalpurchasevalue: "560500", lastpaymentdate: ts("2026-10-05T00:00:00Z"),
    financedata: { date: ts("2026-11-05T00:00:00Z"), status: "schedule", computedamount: 18300, scheduleamount: 18300 } };

  test("purchase: fee + GST = gross, product label, purchasestatus, EMI start month; payment receipt with GST split", () => {
    const d = expectLocked(T("finance").project({ participant: W, purchases: [UP], payments: [R0, R1], schedule: [], pmd: PMD }, { now: NOW }));
    expect(d.items[0]).toMatchObject({
      id: "P_up", product: "CPM Continuity", purchasestatus: "active", purchasetype: "journey", status: "due", cancelled: false,
      role: "journey", program: { family: "CPM", matchedBy: "product label" },
      fee: 475000, gst: 85500, gross: 560500, gstRatePct: 18, originalfee: 500000, purchaseValue: 560500, salesperson: "Ravi",
      paid: 118300, paidFee: 100254, paidGst: 18046, balance: 442200, purchasedate: "2026-05-10T00:00:00.000Z",
      emi: { installmentAmount: 18300, installmentstartmonth: "2026-06", paymentday: 5, plannedInstallments: 3, installmentsPaid: 2 },
    }); // single live purchase -> the unlinked receipts are allocated to it
    expect(d.items[0].payments[0]).toMatchObject({ id: "R1", amount: 18300, fee: 15508, gst: 2792, type: "emi", ptype: "schedule", applied: { schedule: 18300 } });
    expect(d.summary).toMatchObject({ totalPurchaseValue: 560500, totalPaid: 452600, balance: 107900, totalFee: 475000, totalGst: 85500, paidFee: 100254, paidGst: 18046, installmentAmount: 18300,
      financialstatus: "regular", currentPurchase: { id: "P_up", product: "CPM Continuity", purchasestatus: "active", role: "journey", program: { family: "CPM" }, fee: 475000, gst: 85500, gross: 560500, installmentstartmonth: "2026-06" } });
    expect(d.summary.headline).toMatch(/^Purchase value ₹5,60,500 \(₹4,75,000 \+ ₹85,500 GST\), paid ₹4,52,600 \(₹1,00,254 \+ ₹18,046 GST\), balance ₹1,07,900 excl. GST · EMI ongoing/);
    expect(d.summary.headline).toMatch(/current purchase CPM Continuity \(active, CPM\) · finance status regular · branch regular$/);
  });
  test("several purchases: unlinked payments are NOT copied into each; cancelled / upgrade / addons counted; StarLabs finance block", () => {
    const d = expectLocked(T("finance").project({ participant: W, purchases: [UP, OLD, ADD], payments: [R0, R1], schedule: [], pmd: PMD }, { now: NOW }));
    expect(d.items.map((p) => [p.id, p.purchasestatus, p.payments.length])).toEqual([["P_add", "addons", 0], ["P_up", "active", 0], ["P_old", "cancelled", 0]]);
    expect(d.items.find((p) => p.id === "P_old")).toMatchObject({ status: "cancelled", cancel: { amount: 365000 } });
    expect(d.summary.unallocatedPayments.map((p) => p.id)).toEqual(["R0", "R1"]);
    expect(d.summary.purchaseStatuses).toEqual({ active: 1, cancelled: 1, addons: 1 });
    // cancelled purchase left out of the totals; a NEWER add-on is not the current purchase (the journey is)
    expect(d.summary).toMatchObject({ totalFee: 483475, totalGst: 87025, currentPurchase: { id: "P_up", purchasestatus: "active", role: "journey" } });
    expect(d.counts).toMatchObject({ total: 3, purchasesCancelled: 1, upgrades: 0, addonPurchases: 1, payments: 2, paymentsSuccess: 2, unallocatedPayments: 2 });
    expect(d.summary.starlabs).toMatchObject({ // block grew (balance, products, subscription, full financedata) — see finance-metadata.test.js
      source: "participant metadata", financialstatus: "regular", paymentplan: "emi", lastpaymentdate: "2026-10-05T00:00:00.000Z", totalpaid: 452600, totalpurchasevalue: 560500,
      currentemi: 18300, minimumpayment: null,
      nextEmi: { date: "2026-11-05T00:00:00.000Z", status: "schedule", computedamount: 18300, scheduleamount: 18300, receipt: null, newpaymentamount: null, additionalamount: null },
    });
  });
  test("systemBilling uses the shared ledger: every payment once, unallocated ones included", () => {
    const d = expectLocked(T("systemBilling").project({ participant: W, purchases: [UP, ADD], payments: [R0, R1], schedule: [] }, { now: NOW }));
    expect(d.items.map((i) => [i.id, i.amount, i.gst, i.purchaseid])).toEqual([["R1", 18300, 2792, null], ["R0", 100000, 15254, null]]);
    expect(d.counts).toMatchObject({ total: 2, paid: 2 });
  });
});

describe("systemBilling.project", () => {
  const raw = {
    participant: { id: "WPT-1", pp_totalpurchasevalue: 150000, pp_totalpaid: 37500, pp_balance: 112500, paymentcommitment: "NACH" },
    purchases: [{ id: "WP-1", purchasedate: ts("2026-03-02T00:00:00Z"), purchaselabel: "uP! Gold", totalPurchaseValue: 150000 }],
    payments: [{ id: "PAY-1", paymentdate: ts("2026-09-05T00:00:00Z"), amount: 12500, mode: "NACH", status: "success", installmentno: 6 }, { id: "PAY-0", paymentdate: ts("2026-03-02T00:00:00Z"), amount: 25000, mode: "UPI", status: "success" }],
    schedule: [{ date: ts("2026-10-05T00:00:00Z"), amount: 12500, installmentno: 7, status: "pending" }, { date: ts("2026-08-05T00:00:00Z"), amount: 12500, installmentno: 5, status: "pending" }],
  };
  test("one ledger: paid + upcoming + overdue, next due", () => {
    const d = expectLocked(T("systemBilling").project(raw, { now: NOW }));
    expect(d.items.map((i) => i.status)).toEqual(["upcoming", "paid", "overdue", "paid"]);
    expect(d.summary).toMatchObject({ totalPaid: 37500, balance: 112500, nextDueAmount: 12500, daysUntilNextDue: 18, overdueAmount: 12500, paymentMode: "NACH", variant: "a:participant-ledger" });
    expect(d.counts).toMatchObject({ total: 4, paid: 2, upcoming: 1, overdue: 1, failed: 0 });
    expect(d.summary.headline).toMatch(/OVERDUE/);
  });
});

describe("profileAuthentication.project", () => {
  const raw = {
    profile: { id: PID, profileid: PID, name: "Asha Menon", email: "asha@example.com", created: ts("2025-01-15T09:02:30Z"), user_ref: ref("user_data/uid1"), participantmode: "up_mode_2", testuser: false, currentjourney: "dead" },
    auth: { uid: "uid1", email: "asha@example.com", emailVerified: true, providerData: [{ providerId: "password" }, { providerId: "google.com" }], disabled: false, metadata: { creationTime: "Wed, 15 Jan 2025 09:02:11 GMT", lastSignInTime: "Tue, 15 Sep 2026 20:10:48 GMT" } },
    registration: { status: "completed", subscriber: true },
    otps: [{ created: ts("2026-09-15T20:09:50Z"), verified: true }],
    timeline: [{ date: ts("2026-06-21T00:00:10Z"), activityname: "participantmode", before: "up_mode_1", after: "up_mode_2", source: "cf" }],
    audit: [],
    devices: [{ FCM_id: "fcm_abcdefgh", device_os: "android", active: true, last_modified: ts("2026-09-15T20:11:00Z") }],
  };
  test("auth record + profile + mixed history items", () => {
    const d = expectLocked(T("profileAuthentication").project(raw, { now: NOW }));
    expect(d.summary).toMatchObject({ uid: "uid1", emailVerified: true, providers: ["password", "google.com"], lastSignInAt: "2026-09-15T20:10:48.000Z", registrationStatus: "completed", participantmode: "up_mode_2", activeDevices: 1 });
    expect(d.items.map((i) => i.kind)).toEqual(["device", "otp", "history", "history"]); // newest first
    expect(d.items.find((i) => i.field === "participantmode")).toMatchObject({ from: "up_mode_1", to: "up_mode_2" });
    expect(d.counts).toMatchObject({ total: 4, history: 2, otp: 1, otpVerified: 1, devices: 1, devicesActive: 1, providers: 2 });
    expect(JSON.stringify(d)).not.toMatch(/dead/);
  });
});

describe("finance: upgrade / downgrade as create-watson-profile writes them (#11988 CPM vs B!G)", () => {
  // upgrade: the NEW purchase is "active"; the OLD one is stamped purchasestatus "upgrade" (not cancelled)
  // downgrade: the OLD one is stamped purchasestatus "downgrade" + cancelled + purchasecancelamount
  const W = { id: "W1" };
  const BIG = { id: "P_big", fee: 500000, gst: 90000, gross: 590000, product: "B!G Accelerator 2025", purchasestatus: "upgrade", purchasetype: "journey", status: "due", purchasedate: "2025-04-01" };
  const CPM = { id: "P_cpm", fee: 300000, gst: 54000, gross: 354000, product: "CPM 2026", purchasestatus: "active", purchasetype: "journey", status: "due", carryover: 100000, purchasedate: "2026-02-01" };
  const ADD = { id: "P_add", fee: 10000, gst: 1800, gross: 11800, product: "Extra session", purchasestatus: "addons", purchasetype: "addons", purchasedate: "2026-09-01" };
  const DOWN = { id: "P_down", fee: 400000, gst: 72000, gross: 472000, product: "BiG 2024", purchasestatus: "downgrade", cancelled: true, purchasecancelamount: 50000, purchasedate: "2024-01-01" };

  test("current purchase = newest live journey purchase; roles and program from the label", () => {
    const d = expectLocked(T("finance").project({ participant: W, purchases: [BIG, CPM, ADD, DOWN], payments: [], schedule: [] }, { now: NOW }));
    const by = Object.fromEntries(d.items.map((p) => [p.id, [p.role, p.program.family, p.status]]));
    expect(by).toEqual({
      P_add: ["addon", "other", "active"],
      P_cpm: ["journey", "CPM", "due"],
      P_big: ["upgraded_from", "BiG", "due"],
      P_down: ["downgraded_from", "BiG", "cancelled"],
    });
    expect(d.summary.currentPurchase).toMatchObject({ id: "P_cpm", product: "CPM 2026", role: "journey", program: { family: "CPM", matchedBy: "product label" } });
    expect(d.summary.headline).toContain("current purchase CPM 2026 (active, CPM)");
    expect(d.counts).toMatchObject({ upgrades: 1, downgrades: 1, purchasesCancelled: 1 });
  });

  test("helpers: label without a known program -> other; no label -> null; role order", () => {
    const F = T("finance");
    expect(F.programOfLabel("Advanced CPM with AI")).toEqual({ family: "CPM", matchedBy: "product label" });
    expect(F.programOfLabel("Winning Hearts")).toEqual({ family: "other", matchedBy: null });
    expect(F.programOfLabel(null)).toEqual({ family: null, matchedBy: null });
    expect([[{ purchasestatus: "downgrade" }, true], [{ purchasestatus: "upgrade" }, false], [{ purchasestatus: "active" }, true], [{ purchasetype: "addons" }, false], [{}, false]]
      .map(([p, c]) => F.roleOf(p, c))).toEqual(["downgraded_from", "upgraded_from", "cancelled", "addon", "journey"]);
  });
});
