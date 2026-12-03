/**
 * workshop — can this participant enrol in a workshop in the mobile app, and if not, what stops them? (W1, #12018)
 *
 * Mirrors the Flutter app exactly (read-only reference, the app is not changed):
 *   - page visibility — workshopenrollment.dart workshopConfig() :113-146: the page opens only when active ||
 *     testmode || workshopcompleted, and a testmode workshop only for profileids in testusers (even when active);
 *   - Enroll button — rendered only when detailpage.workshopoverview is non-empty (:1161-1166), no message;
 *   - enrollWorkshop() :261-339 gates, in this order, each with the dialog the app shows:
 *       1 newusersonly && !workshoponly          "You're not eligible"
 *       2 any of the 4 detailpage dates null && !evergreen   "Invalid Setup"
 *       3 now < registrationStartDate            "Workshop Not Started"
 *       4 now > registrationEndDate              "Registration Closed"
 *       5 challenges == null                     "Challenges Not Assigned"
 *       6 journeybased && selectedjourneys !contains participant metadata.activejourney   "Contact Admin"
 *       7 tierbased && no participant metadata.tier in selectedtiers   "Upgrade to Access!"
 *       8 activeparticipants && customerstatus != null && != "active"   "Subscription Expired"
 *     6-8 are skipped for profile_data.workshoponly == true. Gate 0: a missing participant metadata doc makes the app
 *     throw before gate 1 ("Enrollment Failed") for everyone else (participantData! at the top of enrollWorkshop). No capacity, product or subscription-date check exists in the app.
 * The web app (share / WhatsApp links) has its own rules — this verdict is for the mobile app only.
 *
 * Reads: workshopconfiguration · participant metadata · profile_data (workshoponly) · workshop participant enrolled +
 * participant workshop (this participant) · journey / tier (names, one getAll). Never writes; never enrols.
 */
const { C, docsOf, docById, getAllByRef } = require("../collection");
const { PARTICIPANT_INPUT_SCHEMA, envelope, emptyEnvelope, parseOptions, toIso, toMs, toDay, refId, refPath } = require("../envelope");

/** Configs read per call when no workshop id is given (cost cap). */
const CONFIG_CAP = 500;

const GATES = Object.freeze([
  { order: 0, gate: "participant_metadata", title: "Enrollment Failed", body: "An error occurred while enrolling. Please try again.", teamAction: "check_participant_metadata" },
  { order: 1, gate: "new_users_only", title: "You're not eligible", body: "Please contact admin.", teamAction: "check_new_users_only" },
  { order: 2, gate: "setup_dates", title: "Invalid Setup", body: "Registration date is not set.", teamAction: "fix_registration_dates" },
  { order: 3, gate: "registration_not_started", title: "Workshop Not Started", body: "Registration has not started yet. Please check back later.", teamAction: "fix_registration_dates" },
  { order: 4, gate: "registration_closed", title: "Registration Closed", body: "Sorry, the registration period for this workshop has ended.", teamAction: "fix_registration_dates" },
  { order: 5, gate: "challenges", title: "Challenges Not Assigned", body: "Challenges have not been assigned yet for this workshop.", teamAction: "assign_challenges" },
  { order: 6, gate: "journey", title: "Contact Admin", body: "Your journey is not allowed for this workshop", teamAction: "check_activejourney" },
  { order: 7, gate: "tier", title: "Upgrade to Access!", body: "This is an Exclusive Workshop. Please upgrade your journey to access.", teamAction: "check_tier" },
  { order: 8, gate: "active_participants", title: "Subscription Expired", body: "Your subscription is currently inactive. Please contact the administrator for assistance.", teamAction: "check_customerstatus" },
]);
const GATE = Object.fromEntries(GATES.map((g) => [g.gate, g]));

const arr = (v) => (Array.isArray(v) ? v : []);
const nonEmpty = (v) => (typeof v === "string" ? v.length > 0 : Array.isArray(v) ? v.length > 0 : v != null && typeof v === "object" ? Object.keys(v).length > 0 : false);
const titleOf = (w) => w.detailpage?.title ?? w.workshopname ?? w.name ?? null;
const idOf = (v) => (v == null ? null : typeof v === "object" ? refId(v) : String(v));

/** Page visibility in the app (workshopConfig() :113-146). */
function visibilityOf(w, profileid) {
  const active = w.active === true, testmode = w.testmode === true, workshopcompleted = w.workshopcompleted === true;
  const isTestUser = arr(w.testusers).includes(profileid);
  const opensInApp = (active || testmode || workshopcompleted) && (!testmode || isTestUser);
  const hiddenReason = opensInApp ? null : (!active && !testmode && !workshopcompleted) ? "not_active" : "testmode_not_test_user";
  return { active, webactive: w.webactive === true, eiflixmobileactive: w.eiflixmobileactive === true, testmode, isTestUser, workshopcompleted, opensInApp, hiddenReason };
}

/**
 * The enrolment gates for one workshop and one participant, in the app's order. Pure.
 * participant = { metadata (participant metadata doc | null), workshoponly (bool) }
 */
function gatesOf(w, participant, now) {
  const dp = w.detailpage || {};
  const evergreen = w.evergreenWorkshop === true;
  const regStart = toMs(dp.registrationStartDate), regEnd = toMs(dp.registrationEndDate);
  const wsStart = toMs(dp.workshopStartDate), wsEnd = toMs(dp.workshopEndDate);
  const nowMs = now.getTime();
  const wo = participant.workshoponly === true;
  const md = participant.metadata;
  const activejourney = md?.activejourney ?? null;
  const tiers = arr(md?.tier).map(idOf);
  const selJ = arr(w.selectedjourneys).map(idOf), selT = arr(w.selectedtiers).map(idOf);
  const cs = md?.customerstatus ?? null;
  const row = (gate, applies, pass, detail) => {
    const g = GATE[gate];
    return { order: g.order, gate, applies, pass: applies ? pass : null, appMessage: applies && !pass ? { title: g.title, body: g.body } : null, detail };
  };
  return [
    // enrollWorkshop() reads participantData![customerstatus] BEFORE gate 1 unless workshoponly -> throws without the doc
    row("participant_metadata", !wo, md != null, { metadataFound: md != null }),
    row("new_users_only", w.newusersonly === true, wo, { newusersonly: w.newusersonly === true, workshoponly: wo }),
    row("setup_dates", !evergreen, regStart != null && regEnd != null && wsStart != null && wsEnd != null, { evergreen, missing: [["registrationStartDate", regStart], ["registrationEndDate", regEnd], ["workshopStartDate", wsStart], ["workshopEndDate", wsEnd]].filter(([, v]) => v == null).map(([k]) => k) }),
    row("registration_not_started", regStart != null, nowMs >= regStart, { registrationStart: toIso(dp.registrationStartDate) }),
    row("registration_closed", regEnd != null, nowMs <= regEnd, { registrationEnd: toIso(dp.registrationEndDate) }),
    row("challenges", true, w.challenges != null, { challengesAssigned: w.challenges != null }),
    row("journey", !wo && w.journeybased === true && md != null, activejourney != null && selJ.includes(String(activejourney)), { activejourney, selectedjourneys: selJ }),
    row("tier", !wo && w.tierbased === true && md != null, tiers.some((t) => selT.includes(t)), { tier: tiers, selectedtiers: selT }),
    row("active_participants", !wo && w.activeparticipants === true && md != null, cs == null || cs === "active", { customerstatus: cs, note: cs == null ? "missing customerstatus passes in the app" : null }),
  ];
}

function enrolmentFor(workshopid, enrolled, pws) {
  const e = enrolled.find((x) => refId(x.workshopref) === workshopid) || null;
  const pw = pws.find((x) => refId(x.workshopref) === workshopid) || null;
  if (!e && !pw) return null;
  return {
    status: e?.status ?? pw?.status ?? null, enrolledAt: toIso(e?.enrollmentdate ?? pw?.created),
    enrollmentDocMissing: !e, participantWorkshopMissing: !pw,
  };
}

function projectWorkshop(w, ctx) {
  const { profileid, participant, enrolled, pws, names, now, metadataError } = ctx;
  const id = w.id;
  const dp = w.detailpage || {};
  const visibility = visibilityOf(w, profileid);
  const enrollButtonShown = nonEmpty(dp.workshopoverview);
  const gates = gatesOf(w, participant, now);
  const failing = gates.find((g) => g.applies && g.pass === false) || null;
  const enrolment = enrolmentFor(id, enrolled, pws);
  const regStart = toMs(dp.registrationStartDate), regEnd = toMs(dp.registrationEndDate);
  const nowMs = now.getTime();
  let verdict, teamAction, firstFailingGate = null, appMessage = null;
  if (enrolment) { verdict = "already_enrolled"; teamAction = null; }
  else if (metadataError) { verdict = "unknown"; teamAction = null; }
  else if (!visibility.opensInApp) { verdict = "not_visible"; firstFailingGate = visibility.hiddenReason; teamAction = "check_visibility"; }
  else if (!enrollButtonShown) { verdict = "blocked"; firstFailingGate = "enroll_button_hidden"; teamAction = "add_workshop_overview"; }
  else if (failing) { verdict = "blocked"; firstFailingGate = failing.gate; appMessage = failing.appMessage; teamAction = GATE[failing.gate].teamAction; }
  else { verdict = "eligible"; teamAction = "manual_enroll"; }
  const named = (ids, kind, field) => ids.map((x) => ({ id: x, name: names.get(`${kind}/${x}`)?.[field] ?? null }));
  return {
    kind: "workshop", workshopid: id, title: titleOf(w),
    visibility,
    dates: {
      registrationStart: toIso(dp.registrationStartDate), registrationEnd: toIso(dp.registrationEndDate), workshopStart: toIso(dp.workshopStartDate), workshopEnd: toIso(dp.workshopEndDate),
      registrationStartIst: toDay(dp.registrationStartDate), registrationEndIst: toDay(dp.registrationEndDate), workshopStartIst: toDay(dp.workshopStartDate), workshopEndIst: toDay(dp.workshopEndDate),
      evergreen: w.evergreenWorkshop === true,
      registrationOpen: w.evergreenWorkshop === true && regStart == null && regEnd == null ? true : regStart != null && regEnd != null ? nowMs >= regStart && nowMs <= regEnd : null,
    },
    rules: {
      newusersonly: w.newusersonly === true, journeybased: w.journeybased === true, selectedjourneys: named(arr(w.selectedjourneys).map(idOf), "journey", "journey"),
      tierbased: w.tierbased === true, selectedtiers: named(arr(w.selectedtiers).map(idOf), "tier", "tier"),
      activeparticipants: w.activeparticipants === true, categorybased: w.categorybased === true, payment: w.payment ?? null,
    },
    enrollButtonShown, challengesAssigned: w.challenges != null,
    gates, verdict, firstFailingGate, appMessage, enrolment,
    links: { share: `https://eiflix.com/workshop/${id}`, whatsapp: `https://eiflix.com/web/workshop/${id}`, webRulesDiffer: true },
    teamAction,
  };
}

const VERDICT_TEXT = { already_enrolled: "ALREADY ENROLLED", eligible: "ELIGIBLE in the app", blocked: "BLOCKED", not_visible: "NOT VISIBLE in the app", unknown: "UNKNOWN (participant metadata could not be read)" };

function headlineOf(it, participant, names) {
  const base = `"${it.title || it.workshopid}" — ${VERDICT_TEXT[it.verdict]}`;
  if (it.verdict === "already_enrolled") return `${base} (status ${it.enrolment.status ?? "?"}, since ${toDay(it.enrolment.enrolledAt) ?? "?"})`;
  if (it.verdict === "not_visible") return `${base}: ${it.firstFailingGate === "testmode_not_test_user" ? "workshop is in test mode and this profile is not a test user" : "workshop is not active"}`;
  if (it.firstFailingGate === "enroll_button_hidden") return `${base}: no Enroll button (detailpage.workshopoverview is empty)`;
  if (it.verdict !== "blocked") return `${base}${it.dates.registrationEndIst ? ` · registration until ${it.dates.registrationEndIst}` : ""}`;
  const g = it.gates.find((x) => x.gate === it.firstFailingGate);
  let why = "";
  if (g.gate === "journey") {
    const aj = g.detail.activejourney;
    why = ` (activejourney ${aj ? names.get(`journey/${aj}`)?.journey ?? aj : "not set"}; workshop accepts ${it.rules.selectedjourneys.map((j) => j.name ?? j.id).join(", ") || "none"})`;
  } else if (g.gate === "tier") why = ` (participant tiers ${g.detail.tier.map((t) => names.get(`tier/${t}`)?.tier ?? t).join(", ") || "none"}; workshop accepts ${it.rules.selectedtiers.map((t) => t.name ?? t.id).join(", ") || "none"})`;
  else if (g.gate === "active_participants") why = ` (customerstatus "${g.detail.customerstatus}")`;
  else if (g.gate === "registration_closed") why = ` (closed ${toDay(g.detail.registrationEnd)})`;
  else if (g.gate === "registration_not_started") why = ` (opens ${toDay(g.detail.registrationStart)})`;
  else if (g.gate === "setup_dates") why = ` (missing ${g.detail.missing.join(", ")})`;
  return `${base} at ${g.gate}: app shows "${g.appMessage.title}: ${g.appMessage.body}"${why}`;
}

const matchesName = (w, q) => {
  const t = (titleOf(w) || "").toLowerCase();
  return t.includes(q);
};

/**
 * Pure projection. raw = { configs[], metadata (doc | null), metadataError (bool), profile, enrolled[], pws[], names: Map }
 * opts.workshop = doc id or a part of the title (case-insensitive); opts.includeInactive.
 */
function project(raw, opts = {}) {
  const { limit, since, now } = parseOptions(opts);
  const profileid = opts.profileid ?? raw.profile?.profileid ?? null;
  const names = raw.names || new Map();
  const enrolled = raw.enrolled || [], pws = raw.pws || [];
  const participant = { metadata: raw.metadata ?? null, workshoponly: raw.profile?.workshoponly === true };
  const q = opts.workshop != null && String(opts.workshop).trim() ? String(opts.workshop).trim().toLowerCase() : null;
  const enrolledIds = new Set([...enrolled, ...pws].map((x) => refId(x.workshopref)).filter(Boolean));
  let configs = (raw.configs || []).filter((w) => w && w.id && w.deleted !== true);
  if (q) configs = configs.filter((w) => w.id.toLowerCase() === q || matchesName(w, q));
  else if (opts.includeInactive !== true) configs = configs.filter((w) => w.active === true || w.testmode === true || enrolledIds.has(w.id));
  const sinceMs = toMs(since);
  if (sinceMs != null) configs = configs.filter((w) => { const t = toMs(w.detailpage?.workshopEndDate); return t == null || t >= sinceMs; });
  const ctx = { profileid, participant, enrolled, pws, names, now, metadataError: raw.metadataError === true };
  const all = configs.map((w) => projectWorkshop(w, ctx))
    .sort((a, b) => (toMs(b.dates.workshopStart) ?? -Infinity) - (toMs(a.dates.workshopStart) ?? -Infinity));
  const p = {
    activejourney: participant.metadata?.activejourney ?? null,
    activejourneyName: participant.metadata?.activejourney ? names.get(`journey/${participant.metadata.activejourney}`)?.journey ?? null : null,
    tier: arr(participant.metadata?.tier).map(idOf).map((t) => ({ id: t, name: names.get(`tier/${t}`)?.tier ?? null })),
    customerstatus: participant.metadata?.customerstatus ?? null, workshoponly: participant.workshoponly,
    metadataFound: participant.metadata != null, metadataError: raw.metadataError === true,
  };
  if (!all.length) {
    return emptyEnvelope(q ? `No workshop matches "${opts.workshop}".` : "No active workshops (pass includeInactive=true to list all).", now, { matched: 0, participant: p });
  }
  const by = (v) => all.filter((i) => i.verdict === v).length;
  const one = all.length === 1 ? all[0] : null;
  return envelope({
    now,
    summary: {
      headline: one ? headlineOf(one, participant, names) : `${all.length} workshops: ${by("eligible")} eligible, ${by("blocked")} blocked, ${by("already_enrolled")} enrolled, ${by("not_visible")} not visible in the app${q ? ` (matching "${opts.workshop}")` : ""}`,
      matched: all.length, verdict: one?.verdict ?? null, firstFailingGate: one?.firstFailingGate ?? null, appMessage: one?.appMessage ?? null, teamAction: one?.teamAction ?? null,
      participant: p,
      scope: "mobile app rules only; the share / WhatsApp links open the web app, which has its own rules",
    },
    counts: { total: all.length, returned: Math.min(all.length, limit), eligible: by("eligible"), blocked: by("blocked"), enrolled: by("already_enrolled"), notVisible: by("not_visible"), unknown: by("unknown") },
    items: all.slice(0, limit),
  });
}

async function load(profileid, opts = {}) {
  const q = opts.workshop != null ? String(opts.workshop).trim() : "";
  const [byId, profile, mdRes, enrolled, pws] = await Promise.all([
    q && !/\s/.test(q) ? docById(C.WORKSHOP_CONFIG, q).catch(() => null) : null,
    docById(C.PROFILE, profileid).catch(() => null),
    docById(C.PMD, profileid).then((d) => ({ d, err: false }), () => ({ d: null, err: true })),
    docsOf(C.WORKSHOP_ENROLLED, (c) => c.where("profileid", "==", profileid)).catch(() => []),
    docsOf(C.PARTICIPANT_WORKSHOP, (c) => c.where("profileid", "==", profileid)).catch(() => []),
  ]);
  const configs = byId ? [{ ...byId, id: byId.id ?? q }] : await docsOf(C.WORKSHOP_CONFIG, (c) => c.limit(CONFIG_CAP)).catch(() => []);
  if (!configs.length) return emptyEnvelope("No workshop configuration could be read.", parseOptions(opts).now);
  const refs = new Set();
  for (const w of configs) { for (const j of arr(w.selectedjourneys)) refs.add(`journey/${idOf(j)}`); for (const t of arr(w.selectedtiers)) refs.add(`tier/${idOf(t)}`); }
  if (mdRes.d?.activejourney) refs.add(`journey/${mdRes.d.activejourney}`);
  for (const t of arr(mdRes.d?.tier)) refs.add(`tier/${idOf(t)}`);
  const names = await getAllByRef([...refs].filter((r) => !r.endsWith("/null"))).catch(() => new Map());
  return project({ configs, profile, metadata: mdRes.d, metadataError: mdRes.err, enrolled, pws, names }, { ...opts, workshop: byId ? byId.id ?? q : opts.workshop, profileid });
}

module.exports = Object.freeze({
  name: "workshop",
  description: "Workshop enrolment check for the MOBILE APP: reads workshopconfiguration and runs this participant through the app's own rules in the app's order — page visibility (active / testmode + testusers / workshopcompleted), Enroll button (detailpage.workshopoverview), then newusersonly, registration dates, challenges, participant metadata, journey (activejourney in selectedjourneys), tier, active participants (customerstatus). Per workshop: verdict already_enrolled | eligible | blocked | not_visible | unknown, firstFailingGate, the exact dialog the app shows (appMessage), teamAction, enrolment status, dates (IST days), rules with journey / tier names, share and WhatsApp links (they open the WEB app, which has different rules). Filter workshop = doc id or part of the title (e.g. \"winning heart\"); includeInactive lists inactive workshops too. Read-only: never enrols.",
  input_schema: Object.freeze({
    ...PARTICIPANT_INPUT_SCHEMA,
    properties: {
      ...PARTICIPANT_INPUT_SCHEMA.properties,
      workshop: { type: "string", description: "workshopconfiguration doc id, or a case-insensitive part of the workshop title." },
      includeInactive: { type: "boolean", description: "Also list workshops that are not active / test mode (default false)." },
    },
  }),
  sources: [C.WORKSHOP_CONFIG.name, C.PMD.name, C.PROFILE.name, C.WORKSHOP_ENROLLED.name, C.PARTICIPANT_WORKSHOP.name, C.JOURNEY.name, C.TIER.name],
  handler: (input, ctx = {}) => load(input.profileid, { ...input, now: ctx.now }),
  load, project, gatesOf, visibilityOf, GATES,
});
