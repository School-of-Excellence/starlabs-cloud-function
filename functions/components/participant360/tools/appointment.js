/**
 * appointment — all appointment history with a derived status.
 *
 * Reads: appointments (bookedby == profileid, matched as string or DocumentReference) ·
 * appointmenttype / products / profile_data (names, one getAll) · openviduroom (video provider).
 * Derived status: cancelled -> "cancelled"; attended -> "attended"; starttime in future -> "upcoming";
 * otherwise "missed" (past, never marked attended or cancelled = "no status"). Raw `attended` /
 * `cancelled` booleans are kept alongside. Completion is `attended: true`, marked by the host.
 * Journey Coach calls: appointments carry `journeycoach: true`; among those `onboarding: true` is the
 * Journey Onboarding call, anything else a Journey Coaching call — the same split the Journey Coach
 * dashboard uses (journeycoach-dashboard.component.ts:716/730).
 */
const { C, col, docsOf, docById, getAllByRef, stripHidden } = require("../collection");
const {
  withFilter, envelope, emptyEnvelope, parseOptions,
  toIso, toMs, refId, refPath, plural, newestFirst, sinceFilter,
} = require("../envelope");

function deriveStatus(a, now) {
  if (a.cancelled === true) return "cancelled";
  if (a.attended === true) return "attended";
  const start = toMs(a.starttime);
  if (start != null && start > now.getTime()) return "upcoming";
  return "missed";
}

/** "onboarding" | "journey_coaching" for Journey Coach appointments, null for every other appointment. */
function callTypeOf(a) {
  if (a.journeycoach !== true) return null;
  return a.onboarding === true ? "onboarding" : "journey_coaching";
}

function callSummary(i) {
  return i ? { appointmentid: i.appointmentid, callType: i.callType, starttime: i.starttime, created: i.created, status: i.status, host: i.hosts[0]?.name ?? null } : null;
}

function projectAppointment(a, names, rooms, now) {
  const typeDoc = names.get(refPath(a.appointment)), prodDoc = names.get(refPath(a.productid));
  const hosts = (a.hosts || []).map((h) => {
    const id = refId(h), d = names.get(refPath(h)) || names.get(`profile_data/${id}`);
    return { profileid: id, name: d ? d.name || null : null };
  });
  const start = toIso(a.starttime), end = toIso(a.endtime);
  const room = rooms.get(a.id) || null;
  const video = a.zoomdata || a.zoomlink || a.zoomjoinurl
    ? { provider: "zoom", roomid: a.zoomdata?.id ?? a.zoomdata?.meetingid ?? null }
    : room ? { provider: room.livekit ? "livekit" : "openvidu", roomid: room.roomid ?? room.id } : null;
  return {
    appointmentid: a.id,
    appointment: refPath(a.appointment), appointmenttype: typeDoc ? typeDoc.name || typeDoc.title || null : null,
    productid: refPath(a.productid), productname: prodDoc ? prodDoc.product || prodDoc.name || null : null,
    participantproductid: refId(a.participantproductid),
    starttime: start, endtime: end,
    durationMin: start && end ? Math.round((new Date(end) - new Date(start)) / 60000) : null,
    created: toIso(a.created),
    hosts, bookedby: refId(a.bookedby),
    attended: a.attended === true, cancelled: a.cancelled === true,
    journeycoach: a.journeycoach === true, onboarding: a.onboarding === true, callType: callTypeOf(a),
    status: deriveStatus(a, now), video,
  };
}

/**
 * Call notes. Nothing is written ON the appointment (marking a Journey Coach call complete only sets attended: true).
 * Notes live in two places, both written by the Journey Onboarding screens (onboarding-remark dialog):
 *   participantjourneyproduct — onboardingreport (text), onboardingreportlog[{updated, report}], opportunities[]
 *     (Continuity | Upgrade | Referral | Add-on), onboardedby[], onboardedtime, appointmentid (= the onboarding call)
 *   participant metadata.generalnotes[{note, updatedby, updated}] — "Add notes" on the Journey Coach dashboard
 * journeyChange flags a note that mentions a journey change (an Upgrade opportunity, or upgrade / downgrade /
 * change of journey in the text) — for "was a change discussed in the call?" (#11988). It is a text match: read the note.
 */
const JOURNEY_CHANGE_TEXT = /upgrad|downgrad|(change|switch|move)\w*\s+(of\s+|the\s+|her\s+|his\s+|their\s+)?(journey|program)/i;
const personOf = (id, names) => {
  const pid = refId(id) ?? (id != null ? String(id) : null);
  if (!pid) return null;
  return { profileid: pid, name: names.get(`profile_data/${pid}`)?.name ?? null };
};

function onboardingReportOf(pjp, names, journeyNames) {
  const report = typeof pjp.onboardingreport === "string" && pjp.onboardingreport.trim() ? pjp.onboardingreport.trim() : null;
  const log = (Array.isArray(pjp.onboardingreportlog) ? pjp.onboardingreportlog : [])
    .map((l) => ({ updated: toIso(l?.updated), report: l?.report ?? null })).filter((l) => l.report)
    .sort((a, b) => (b.updated || "").localeCompare(a.updated || ""));
  const opportunities = Array.isArray(pjp.opportunities) ? pjp.opportunities.map(String) : [];
  if (!report && !log.length && !opportunities.length) return null;
  const by = (Array.isArray(pjp.onboardedby) ? pjp.onboardedby : pjp.onboardedby ? [pjp.onboardedby] : []).map((x) => personOf(x, names)).filter(Boolean);
  const journeyid = refId(pjp.journeyref);
  return {
    participantjourneyproductid: pjp.id, journeyid, journeyname: journeyNames.get(`journey/${journeyid}`)?.journey ?? null,
    appointmentid: pjp.appointmentid || null, onboardedtime: toIso(pjp.onboardedtime), onboardedby: by,
    report, reportLog: log, opportunities,
    mentionsJourneyChange: opportunities.includes("Upgrade") || JOURNEY_CHANGE_TEXT.test([report, ...log.map((l) => l.report)].join(" ")),
  };
}

function notesOf(raw, names) {
  const reports = (raw.pjps || []).map((p) => onboardingReportOf(p, names, names)).filter(Boolean)
    .sort((a, b) => (b.onboardedtime || "").localeCompare(a.onboardedtime || ""));
  const general = (Array.isArray(raw.pmd?.generalnotes) ? raw.pmd.generalnotes : [])
    .map((n) => ({ note: typeof n === "string" ? n : n?.note ?? null, updated: toIso(n?.updated), updatedby: personOf(n?.updatedby, names) }))
    .filter((n) => n.note)
    .map((n) => ({ ...n, mentionsJourneyChange: JOURNEY_CHANGE_TEXT.test(n.note) }))
    .sort((a, b) => (b.updated || "").localeCompare(a.updated || ""));
  const where = [
    ...reports.filter((r) => r.mentionsJourneyChange).map((r) => ({ source: "onboarding report", journeyname: r.journeyname, date: r.onboardedtime, opportunities: r.opportunities })),
    ...general.filter((n) => n.mentionsJourneyChange).map((n) => ({ source: "general note", date: n.updated, note: n.note })),
  ];
  return {
    onboardingReports: reports, generalNotes: general,
    journeyChange: { mentioned: where.length > 0, where },
    sources: "onboarding report: participantjourneyproduct.onboardingreport (+ log, opportunities); general notes: participant metadata.generalnotes. Journey Coaching calls store no notes on the appointment.",
  };
}

/**
 * Pure projection. raw = { appointments[], names: Map, rooms: Map(appointmentid -> room),
 *   pjps[] (participantjourneyproduct, for onboarding reports), pmd (participant metadata, for generalnotes) }
 */
function project(raw, opts = {}) {
  const { limit, since, now } = parseOptions(opts);
  const statusFilter = opts.status ? String(opts.status).toLowerCase() : null;
  const rooms = raw.rooms || new Map();
  const notes = notesOf(raw, raw.names || new Map());
  const reportByAppointment = new Map(notes.onboardingReports.filter((r) => r.appointmentid).map((r) => [r.appointmentid, r]));
  let all = (raw.appointments || []).map((a) => ({ ...projectAppointment(a, raw.names || new Map(), rooms, now), onboardingReport: reportByAppointment.get(a.id) ?? null }));
  all = newestFirst(all, "starttime");
  let items = statusFilter ? all.filter((i) => i.status === statusFilter) : all;
  const total = items.length;
  items = sinceFilter(items, "starttime", since).slice(0, limit);
  const by = (s) => all.filter((i) => i.status === s);
  const upcoming = [...by("upcoming")].sort((a, b) => (a.starttime || "").localeCompare(b.starttime || ""));
  const next = upcoming[0] || null, lastAttended = by("attended")[0] || null;
  const decided = by("attended").length + by("missed").length;
  // all is newest-first by starttime, so the first match is the most recent call (upcoming included)
  const jc = all.filter((i) => i.callType != null);
  const latestCall = jc[0] || null;
  const latestOnboarding = jc.find((i) => i.callType === "onboarding") || null;
  const latestCoaching = jc.find((i) => i.callType === "journey_coaching") || null;
  const nNotes = notes.onboardingReports.length + notes.generalNotes.length;
  const latestNote = [notes.onboardingReports[0]?.onboardedtime, notes.generalNotes[0]?.updated].filter(Boolean).sort().pop() ?? null;
  const notesText = nNotes
    ? ` · ${plural(nNotes, "call note")}${latestNote ? ` (latest ${latestNote.slice(0, 10)})` : ""}${notes.journeyChange.mentioned ? ", a journey change is mentioned" : ""}`
    : " · no call notes";
  return envelope({
    now,
    summary: {
      headline: (all.length
        ? `${plural(all.length, "appointment")}: ${by("attended").length} attended, ${by("cancelled").length} cancelled, ${by("missed").length} missed, ${upcoming.length} upcoming` +
          (next ? ` · next ${next.appointmenttype || "appointment"} on ${next.starttime?.slice(0, 10)}${next.hosts[0]?.name ? " with " + next.hosts[0].name : ""}` : "") +
          (latestCall ? ` · latest Journey Coach call: ${latestCall.callType} on ${latestCall.starttime?.slice(0, 10) ?? "?"} (${latestCall.status})${latestCall.hosts[0]?.name ? " with " + latestCall.hosts[0].name : ""}` : " · no Journey Coach call on record")
        : "No appointments on record for this profile.") + notesText,
      notes,
      latestJourneyCoachCall: callSummary(latestCall), latestOnboardingCall: callSummary(latestOnboarding), latestCoachingCall: callSummary(latestCoaching),
      nextAppointmentId: next?.appointmentid ?? null, nextStarttime: next?.starttime ?? null, nextType: next?.appointmenttype ?? null, nextHost: next?.hosts[0]?.name ?? null,
      lastAttendedAt: lastAttended?.starttime ?? null, lastAttendedType: lastAttended?.appointmenttype ?? null,
      attendanceRatePct: decided ? Math.round((by("attended").length / decided) * 100) : null,
    },
    counts: { total, attended: by("attended").length, cancelled: by("cancelled").length, upcoming: upcoming.length, missed: by("missed").length,
      journeyCoach: jc.length, onboarding: jc.filter((i) => i.callType === "onboarding").length, coaching: jc.filter((i) => i.callType === "journey_coaching").length,
      onboardingReports: notes.onboardingReports.length, generalNotes: notes.generalNotes.length },
    items,
  });
}

async function load(profileid, opts = {}) {
  const profileRef = col(C.PROFILE).doc(profileid);
  const [asString, asRef, pjps, pmd] = await Promise.all([
    docsOf(C.APPOINTMENTS, (c) => c.where("bookedby", "==", profileid)),
    docsOf(C.APPOINTMENTS, (c) => c.where("bookedby", "==", profileRef)),
    // call notes (see notesOf): onboarding reports on the journey purchase, general notes on participant metadata
    docsOf(C.PJP, (c) => c.where("profileid", "==", profileid)).catch(() => []),
    docById(C.PMD, profileid).then(stripHidden).catch(() => null),
  ]);
  const seen = new Set();
  const appointments = [...asString, ...asRef].filter((a) => (seen.has(a.id) ? false : seen.add(a.id)));
  const hasNotes = (Array.isArray(pmd?.generalnotes) && pmd.generalnotes.length) || pjps.some((p) => p.onboardingreport || (p.onboardingreportlog || []).length);
  if (!appointments.length && !hasNotes) return emptyEnvelope("No appointments on record for this profile.", parseOptions(opts).now);
  const refs = [];
  for (const a of appointments) { refs.push(a.appointment, a.productid); for (const h of a.hosts || []) refs.push(typeof h === "string" ? `profile_data/${h}` : h); }
  // names of note writers and of the onboarded journeys
  for (const p of pjps) { if (p.journeyref) refs.push(p.journeyref); for (const x of [].concat(p.onboardedby || [])) if (refId(x)) refs.push(`profile_data/${refId(x)}`); }
  for (const n of Array.isArray(pmd?.generalnotes) ? pmd.generalnotes : []) if (refId(n?.updatedby)) refs.push(`profile_data/${refId(n.updatedby)}`);
  // video rooms for EVERY appointment: Firestore `in` takes 30 values, so query in chunks of 30
  // (before: only the first 30 appointments were looked up, older ones showed video null)
  const chunks = [];
  for (let i = 0; i < appointments.length; i += 30) chunks.push(appointments.slice(i, i + 30).map((a) => a.id));
  const [names, roomDocs] = await Promise.all([
    getAllByRef(refs),
    Promise.all(chunks.map((ids) => docsOf(C.OPENVIDU_ROOM, (c) => c.where("appointmentid", "in", ids)).catch(() => []))).then((r) => r.flat()),
  ]);
  const rooms = new Map(roomDocs.map((r) => [r.appointmentid, r]));
  return project({ appointments, names, rooms, pjps, pmd }, opts);
}

module.exports = Object.freeze({
  name: "appointment",
  description: "All appointment history for the participant with status upcoming | attended | cancelled | missed (past, never marked = no status), hosts, type, product and video provider. Journey Coach calls are tagged callType onboarding | journey_coaching, with the latest of each in the summary. Call notes: summary.notes.onboardingReports (the onboarding report, its edit log and opportunities Continuity / Upgrade / Referral / Add-on, from the journey purchase; also on the onboarding appointment as items[].onboardingReport) and summary.notes.generalNotes (Journey Coach dashboard notes), with journeyChange.mentioned when a note mentions an upgrade / downgrade / journey change. Coaching calls store no notes of their own. Filter status=…",
  input_schema: withFilter("status", { type: "string", enum: ["upcoming", "attended", "cancelled", "missed"] }),
  sources: [C.APPOINTMENTS.name, C.APPOINTMENT_TYPE.name, C.PRODUCTS.name, C.PROFILE.name, C.OPENVIDU_ROOM.name, C.PJP.name, C.PMD.name, C.JOURNEY.name],
  handler: (input, ctx = {}) => load(input.profileid, { ...input, now: ctx.now }),
  load, project, deriveStatus, callTypeOf, notesOf,
});
