/**
 * events — every live-event / big-event participation request with approval, attendance, the product delivery it
 * belongs to, e-ticket, zone, B!G invitation and arena participation.
 *
 * Reads: participant metadata (productevent) · event participation request (profileid) · event collection / arena
 * events / products (names, one getAll) · e-ticket eligibility · arena e-ticket log (venue QR scans, informational) ·
 * biginvitation · arena participant · event zones (eventref in) · participantsproduct + deliverables (delivery link).
 * eventKind: "big" when the event has a physical venue (live arena), "live" when virtual (readiness gate).
 *
 * Operator rules (#11929, 2026-11-18):
 *  1. ATTENDANCE is recorded only as request status "attended" (set by an admin on the approve screen or by deliverable
 *     completion); "unattended" likewise. Nothing is inferred. An APPROVED event that has ended without "attended" is
 *     `not_marked` ("approved, attendance not marked" — not marked yet, or did not come). Only say "you attended" when
 *     status is attended. participant metadata.productevent = { productid: [eventid …] } of attended events (CF
 *     eventparticipationdata_to_pmd) — a cross-check, not a second source.
 *  2. DELIVERY LINK: approving / attending updates the deliverable that references the request (deliverables.fileref
 *     contains the request); that deliverable goes ongoing on approval and completed on attendance. "Is she in an event
 *     delivery now?" = a deliverable linked to one of her requests with status ongoing.
 *  3. DELIVERY DATE: an event-based delivery is dated by its event (start / end in event collection / arena events), so
 *     the date of the next delivery = the date of the event linked to her next not-completed deliverable.
 *
 * #11710 / #11929 corrections (2026-12-02):
 *  - next delivery is an event that has NOT ended; a past event is never offered as "next" (no fallback). Linked
 *    deliverables still open after their event ended are listed in eventDelivery.overNotCompleted (attendance not marked).
 *  - in an event delivery NOW needs the deliverable ongoing AND the event not over; ongoing after the end is
 *    delivery.ongoingAfterEvent.
 *  - product-funnel writes status "revoked" (product cancelled) -> status_norm / attendance "revoked", never next or
 *    going; and attendance_state "no_show" with status still "approved" -> attendance "unattended".
 *  - attendedAt = the latest statuslog entry with status "attended" (updatedon, approve screen), else eventdate.attended.
 */
const { C, docsOf, docById, getAllByRef, stripHidden } = require("../collection");
const { evaluatePart } = require("../eventEligibility");
const { loadParticipant } = require("./calendar");
const {
  withFilter, envelope, emptyEnvelope, parseOptions,
  toIso, toMs, daysUntil, refId, refPath, normalizeStatus, plural, newestFirst, sinceFilter, tally, tallyText,
toDay,
} = require("../envelope");

// raw `status` also carries the attendance outcome (attended | unattended); both normalise to status_norm "approved".
/**
 * K1 (#12108): can the team approve a pending request right now? Mirrors the Angular Product Funnel
 * (Events/event-participation-confirmations/product-funnel.component.ts), the only approval screen:
 *   - lists requests by arenaeventid == the part's docid and status exactly "requested" (:527-528, :582) — a request
 *     without arenaeventid (or with another spelling of the status) is never shown to the team;
 *   - approvable only when isEligible (participantBucket === "eligibile" AND not active in the event's queue, :639)
 *     AND the participant holds the part's product not started (participantproductid from owners, :1004);
 *   - participantBucket (:719-760) = eventEligibility.evaluatePart. upgrade / addon / continuity / not_eligible
 *     requests cannot be approved there and stay "requested".
 * Tier and mode are NOT eligibility criteria in the event config (journey, cohort, customer status, consumption only).
 */
/**
 * K2: what the participant ASKED for and from where (Flutter writes):
 *   - Master Calendar (mastercalendar.dart :825-888) saves ctatype "confirmparticipation", or "addon" / "upgrade" /
 *     "continuity" from the locked-event sheet (:3214-3450), and initiatedfrom "app";
 *   - EventPlanning (eventPlanning.dart :1391-1447) saves neither ctatype nor initiatedfrom nor participantproductid.
 * Neither the Product Funnel nor any Cloud Function reads ctatype — the funnel re-derives the bucket from eligibility.
 */
const CTA = { confirmparticipation: "participation", addon: "addon", upgrade: "upgrade", continuity: "continuity" };
function requestOriginOf(r) {
  const cta = r.ctatype != null ? String(r.ctatype).trim().toLowerCase() : null;
  const requestedAs = cta ? CTA[cta] ?? cta : null;
  const missingFields = ["ctatype", "initiatedfrom", "participantproductid"].filter((k) => r[k] == null || r[k] === "");
  const screen = cta ? "Master Calendar" + (["addon", "upgrade", "continuity"].includes(requestedAs) ? " (locked event: " + requestedAs + ")" : "")
    : r.initiatedfrom ? null : "probably EventPlanning (no ctatype / initiatedfrom)";
  return { ctatype: r.ctatype ?? null, requestedAs, initiatedfrom: r.initiatedfrom ?? null, screen, missingFields,
    note: "ctatype is not read by the Product Funnel or any Cloud Function — the team sees the eligibility bucket, not what she asked for" };
}

const DAY_MS = 86_400_000;
const NO_TIER_MODE = "tier and mode are not eligibility criteria in the event config (journey, cohort, active / non active, product consumption only)";

function approvalOf(r, part, who, now) {
  const created = toMs(r.doccreateddate);
  const daysPending = created != null ? Math.max(0, Math.floor((now.getTime() - created) / DAY_MS)) : null;
  const requestedAs = requestOriginOf(r).requestedAs;
  const base = { daysPending, raisedAt: toIso(r.doccreateddate), arenaeventid: refId(r.arenaeventid) ?? null, partTitle: part?.title ?? null, criteriaNote: NO_TIER_MODE, requestedAs };
  if (r.status !== "requested") return { ...base, onApprovalScreen: false, approvable: false, eligibility: null, inActiveQueue: null, ownsProduct: null, blocker: "status_spelling", teamAction: `status is "${r.status}", not "requested" — the Product Funnel does not list it; the team must fix the request status` };
  if (!r.arenaeventid) return { ...base, onApprovalScreen: false, approvable: false, eligibility: null, inActiveQueue: null, ownsProduct: null, blocker: "no_arenaeventid", teamAction: "request has no event part (arenaeventid) — it never appears on the Product Funnel; the events team must link or approve it by hand" };
  if (!part) return { ...base, onApprovalScreen: false, approvable: false, eligibility: null, inActiveQueue: null, ownsProduct: null, blocker: "part_missing", teamAction: "the event part this request points to does not exist — the events team must check the event" };
  if (!who) return { ...base, onApprovalScreen: true, approvable: null, eligibility: null, inActiveQueue: null, ownsProduct: null, blocker: "unknown", teamAction: "eligibility could not be computed" };
  const inQueue = who.activeEventIds?.has(refId(part.eventref)) ?? false;
  const el = evaluatePart(part, { ...who, activeInQueue: inQueue });
  const owns = el.checks?.isOwner ?? false;
  const approvable = el.verdict === "eligible" && !inQueue && owns;
  const blocker = approvable ? null : inQueue ? "in_active_queue" : el.verdict !== "eligible" ? el.verdict : "no_product";
  const teamAction = approvable ? "eligible and approvable — approve on the Product Funnel (event participation confirmations → this part), then share the confirmation and event dates"
    : inQueue ? "already active in this event's queue — the Product Funnel leaves the request out of every bucket; check the queue token with the events team"
      : el.verdict === "eligible" ? "eligible but does not hold the part's product (not started) — cannot be approved until the product is assigned"
        : `${el.verdict.replace("_", " ")} — cannot be approved on the Product Funnel as configured (${el.reasons.join("; ")}); the team explains how to become eligible`;
  // K2: she asked as addon / upgrade / continuity — does the eligibility verdict agree?
  const askedMatchesVerdict = ["addon", "upgrade", "continuity"].includes(requestedAs) ? requestedAs === el.verdict : null;
  return { ...base, askedMatchesVerdict, onApprovalScreen: true, approvable, eligibility: { verdict: el.verdict, reasons: el.reasons, checks: el.checks, configured: el.config.configured }, inActiveQueue: inQueue, ownsProduct: owns, blocker, teamAction };
}

const NORM = { requested: "requested", request: "requested", pending: "requested", approved: "approved", approve: "approved", accepted: "approved", attended: "approved", unattended: "approved", rejected: "rejected", reject: "rejected", declined: "rejected", cancelled: "cancelled", canceled: "cancelled", revoked: "revoked" };
// not going and never "next": rejected / cancelled requests and revoked ones (product-funnel: product cancelled)
const CLOSED = new Set(["rejected", "cancelled", "revoked"]);
const isOver = (end, now) => end != null && toMs(end) != null && toMs(end) < now.getTime();

/** Latest statuslog "attended" mark (approve screen: { status, updatedby, updatedon }), else eventdate.attended. */
function attendedAtOf(r) {
  const marks = (Array.isArray(r?.statuslog) ? r.statuslog : [])
    .filter((e) => e && normalizeStatus(e.status) === "attended").map((e) => toIso(e.updatedon)).filter(Boolean).sort();
  return marks.length ? marks[marks.length - 1] : toIso(r?.eventdate?.attended);
}

function eventKind(ev) {
  const t = String(ev?.eventtype || ev?.type || "").toLowerCase();
  if (/big|arena|live ?event|in.?person/.test(t)) return "big";
  if (/virtual|online|readiness|zoom/.test(t)) return "live";
  const venue = String(ev?.venue || "").toLowerCase();
  if (!venue || /zoom|online|virtual|meet|webinar/.test(venue)) return "live";
  return "big";
}

/**
 * attended | unattended — from request status only (rule 1); attendance_state "no_show" (product-funnel, status stays
 *   "approved") is unattended too.
 * revoked — status "revoked" (product-funnel: product cancelled, event profile removed).
 * not_marked — approved, event over, no attended / unattended status yet.
 * pending — approved / requested and the event has not ended.
 * none — never approved (requested / rejected / cancelled / other) and the event is over.
 */
function attendanceOf(r, end, now) {
  const s = normalizeStatus(r.status);
  if (s === "attended") return "attended";
  if (s === "revoked") return "revoked";
  if (s === "unattended" || s === "noshow" || s === "no_show") return "unattended";
  if (normalizeStatus(r.attendance_state) === "no_show") return "unattended";
  if (!isOver(end, now)) return "pending";
  return NORM[s] === "approved" ? "not_marked" : "none";
}

function eventFacts(ev, ae, evPath) {
  // ev = the eventref target: an `event collection` doc (name, start_date, end_date, venue) or a `queue generation` doc
  // (queuename, queuestartdate, queueenddate, venue) — queue-based events are real on starlabs-test.
  // ae = the `arena events/{arenaeventid}` doc (eventname, startdate, enddate, venue, type, title).
  const isQueue = String(evPath || "").startsWith("queue generation/");
  return {
    name: ae?.eventname ?? ae?.title ?? ev?.name ?? ev?.eventname ?? ev?.queuename ?? null,
    start: toIso(ae?.startdate ?? ev?.start_date ?? ev?.startdate ?? ev?.queuestartdate),
    end: toIso(ae?.enddate ?? ev?.end_date ?? ev?.enddate ?? ev?.queueenddate),
    venue: ae?.venue ?? ev?.venue ?? null,
    source: ae ? "arena events" : isQueue ? "queue generation" : ev ? "event collection" : null,
    type: ae?.type ?? ev?.eventtype ?? ev?.type ?? null,
  };
}

/**
 * The deliverable that references this request (rule 2): deliverables.fileref contains the request ref
 * (participantproduct.js). Fallback: same participantproductid + an event / fieldwork deliverable.
 */
function deliveryOf(r, psps, deliverables, end = null, now = new Date()) {
  const reqPath = `${C.EVENT_REQUEST.name}/${r.id}`;
  const ppid = refId(r.participantproductid);
  let d = deliverables.find((x) => (Array.isArray(x.fileref) ? x.fileref : [x.fileref]).some((f) => refPath(f) === reqPath)) || null;
  let how = d ? "deliverable.fileref" : null;
  if (!d && ppid) {
    d = deliverables.find((x) => refId(x.participantproductid) === ppid && ["event", "fieldwork"].includes(String(x.type || "").toLowerCase())) || null;
    if (d) how = "participantproductid";
  }
  const pid = ppid ?? (d ? refId(d.participantproductid) : null);
  const p = pid ? psps.find((x) => x.id === pid || x.docid === pid) || null : null;
  const dStatus = d ? normalizeStatus(d.status ?? "") || "not_started" : null;
  const over = isOver(end, now);
  return {
    linked: !!d, how, participantproductid: pid ?? null,
    productStatus: p ? normalizeStatus(p.status ?? "not_started") : null,
    deliverable: d ? { deliverableid: d.id ?? null, type: d.type ?? null, status: dStatus } : null,
    // rule 2: she is in this event delivery NOW while the linked deliverable is ongoing AND the event has not ended
    inDeliveryNow: dStatus === "ongoing" && !over,
    // deliverable still ongoing although its event is over: attendance not marked / deliverable not closed
    ongoingAfterEvent: dStatus === "ongoing" && over,
  };
}

/**
 * The participant's zone at one event (Zone Management > event-zone-management):
 *   1. submitted — `event participant zones` doc `{profileid} - {eventid}`: selectedzone (zone doc id), addedflow
 *      automatic | manual (manual = a conflict the team resolved). This is what the team assigned.
 *   2. derived   — not submitted yet: the event's zones whose cohorts[] holds one of the participant's B!G cohorts
 *      (big cohorts.participantidlist) — the same rule the screen uses before submitting. One zone -> that zone;
 *      several -> "conflict" with the candidates (the screen asks the team to pick); none -> "not_in_any_zone".
 * -> { status: submitted | derived | conflict | not_in_any_zone | no_zones, zoneid, zonename, addedflow, candidates[], viaCohorts[] }
 */
function zoneOf(evId, zones, participantZones, myCohortIds) {
  const evZones = zones.filter((z) => refId(z.eventref) === evId);
  const zid = (z) => z.docid ?? z.id;
  const nameOfZone = (id) => evZones.find((z) => zid(z) === id)?.zonename ?? null;
  const pz = participantZones.find((p) => refId(p.eventref) === evId) || null;
  if (pz && pz.selectedzone) {
    return { status: "submitted", zoneid: pz.selectedzone, zonename: nameOfZone(pz.selectedzone), addedflow: pz.addedflow ?? null, candidates: [], viaCohorts: (pz.eligiliblecohorts || pz.eligiblecohorts || []).map(refId) };
  }
  if (!evZones.length) return { status: "no_zones", zoneid: null, zonename: null, addedflow: null, candidates: [], viaCohorts: [] };
  const hits = evZones.map((z) => ({ z, via: (Array.isArray(z.cohorts) ? z.cohorts : []).map(refId).filter((c) => myCohortIds.has(c)) })).filter((h) => h.via.length);
  const viaCohorts = [...new Set(hits.flatMap((h) => h.via))];
  if (hits.length === 1) return { status: "derived", zoneid: zid(hits[0].z), zonename: hits[0].z.zonename ?? null, addedflow: null, candidates: [], viaCohorts };
  if (hits.length > 1) return { status: "conflict", zoneid: null, zonename: null, addedflow: null, candidates: hits.map((h) => ({ zoneid: zid(h.z), zonename: h.z.zonename ?? null })), viaCohorts };
  return { status: "not_in_any_zone", zoneid: null, zonename: null, addedflow: null, candidates: [], viaCohorts: [] };
}

function projectRequest(r, ctx, now) {
  const { names, eticket, invitations, arenas, scans, psps, deliverables, productevent } = ctx;
  const ev = names.get(refPath(r.eventref)) || null, prod = names.get(refPath(r.productref)) || null;
  const ae = r.arenaeventid ? names.get(`arena events/${refId(r.arenaeventid)}`) || null : null;
  const evId = refId(r.eventref);
  const facts = eventFacts(ev, ae, refPath(r.eventref));
  const start = facts.start, end = facts.end;
  const norm = NORM[normalizeStatus(r.status)] || normalizeStatus(r.status);
  const et = eticket.find((e) => refId(e.eventref) === evId) || null;
  const inv = invitations.find((i) => refId(i.eventref) === evId) || null;
  const ar = arenas.find((a) => refId(a.eventref) === evId || refId(a.queueid) === evId) || null;
  const zone = zoneOf(evId, ctx.zones, ctx.participantZones, ctx.myCohortIds);
  const attendance = attendanceOf(r, end, now);
  const productid = refId(r.productref);
  const scanTimes = scans.filter((s) => refId(s.eventref) === evId).map((s) => toIso(s.logdate)).filter(Boolean).sort();
  const delivery = deliveryOf(r, psps, deliverables, end, now);
  return {
    requestid: r.id, eventref: refPath(r.eventref), arenaeventid: refId(r.arenaeventid), eventname: facts.name, eventSource: facts.source,
    eventKind: eventKind({ venue: facts.venue, type: facts.type, eventtype: ev?.eventtype }),
    venue: facts.venue, start_date: start, end_date: end, daysUntil: start && toMs(start) > now.getTime() ? daysUntil(start, now) : null,
    productref: refPath(r.productref), productname: prod ? prod.product || prod.name || null : null, participantproductid: refId(r.participantproductid),
    status: r.status ?? null, status_norm: norm,
    attendance,
    attendanceLabel: attendance === "not_marked" ? "approved, attendance not marked" : attendance === "revoked" ? "revoked (product cancelled)" : attendance,
    attendance_state: r.attendance_state ?? null,
    attendedAt: attendance === "attended" ? attendedAtOf(r) : null,
    eventOver: isOver(end, now),
    attendedPerMetadata: productid && evId ? Array.isArray(productevent?.[productid]) && productevent[productid].map(refId).includes(evId) : null,
    qrScannedAt: scanTimes[0] ?? null, // informational — attendance is the status (rule 1)
    isGoing: norm === "approved" && attendance === "pending",
    statusDates: r.eventdate && typeof r.eventdate === "object" ? Object.fromEntries(Object.entries(r.eventdate).map(([k, v]) => [k, toIso(v)])) : null,
    delivery: { ...delivery, deliveryDate: delivery.linked ? { start, end } : null },
    doccreateddate: toIso(r.doccreateddate), initiatedfrom: r.initiatedfrom ?? null,
    requestOrigin: requestOriginOf(r), // K2: what she asked for (ctatype) and from which screen
    deliveryref: refPath(r.deliveryRef ?? r.deliveryref),
    eticket: { eligible: et ? et.eligible !== false : false, issued: et ? et.issued === true || !!et.qr || !!et.ticketid : false, qr: et ? et.qr ?? et.ticketid ?? null : null },
    zone, // her zone at this event: submitted by the team, else derived from her cohorts (see zoneOf)
    invitation: inv ? { status: inv.status ?? null, expirydate: toIso(inv.expirydate), created: toIso(inv.created) } : null,
    // K1: pending requests — can the team approve it now (Product Funnel rules)?
    approval: norm === "requested" ? approvalOf(r, ae, ctx.who, now) : null,
    arena: ar ? { queueid: refId(ar.queueid), pairingmode: ar.pairingmode ?? null, stagerole: Array.isArray(ar.stagerole) ? ar.stagerole : [], status: ar.status ?? null, liveassignmentstatus: ar.liveassignmentstatus ?? null } : null,
  };
}

/** productevent { productid: [eventid] } -> [{ productid, productname, eventids }] */
function productEventsOf(pe, names) {
  if (!pe || typeof pe !== "object" || Array.isArray(pe)) return [];
  return Object.entries(pe).filter(([, v]) => Array.isArray(v)).map(([productid, ids]) => {
    const p = names.get(`products/${productid}`) || null;
    return { productid, productname: p ? p.product || p.name || null : null, eventids: ids.map(refId).filter(Boolean) };
  });
}

/**
 * E2 (#12030): her B!G cohorts (big cohorts whose participantidlist holds her), named, with the cohort event.
 * Reported only: event zones use them (zoneOf); no rule gates Evolution Mapping videos by cohort or segment.
 */
function cohortsOf(cohorts, names = new Map()) {
  return (cohorts || []).map((c) => ({ id: c.docid ?? c.id ?? null, name: c.name ?? null, eventid: refId(c.eventref), eventname: names.get(refPath(c.eventref))?.name ?? names.get(refPath(c.eventref))?.eventname ?? null }));
}

/**
 * Pure projection. raw = { pmd, requests[], names: Map, eticket[], invitations[], arenas[], zones[], scans[], psps[], deliverables[],
 *   participantZones[] (event participant zones), cohorts[] (big cohorts holding this participant) }
 */
function project(raw, opts = {}) {
  const { limit, since, now } = parseOptions(opts);
  const kindFilter = opts.kind ? String(opts.kind).toLowerCase() : null;
  const names = raw.names || new Map();
  const myCohortIds = new Set((raw.cohorts || []).flatMap((c) => [c.docid, c.id]).filter(Boolean).map(String));
  const ctx = { names, eticket: raw.eticket || [], invitations: raw.invitations || [], arenas: raw.arenas || [], zones: raw.zones || [],
    scans: raw.scans || [], psps: raw.psps || [], deliverables: raw.deliverables || [], productevent: raw.pmd?.productevent,
    participantZones: raw.participantZones || [], myCohortIds, who: raw.participant || null };
  const all = newestFirst((raw.requests || []).map((r) => projectRequest(r, ctx, now)), "start_date");
  let items = kindFilter ? all.filter((i) => i.eventKind === kindFilter) : all;
  const total = items.length;
  items = sinceFilter(items, "start_date", since).slice(0, limit);
  const future = all.filter((i) => i.daysUntil != null && !CLOSED.has(i.status_norm)).sort((a, b) => a.daysUntil - b.daysUntil);
  const next = future[0] || null, nextBig = future.find((i) => i.eventKind === "big") || null;
  const attended = all.filter((i) => i.attendance === "attended");
  const notMarked = all.filter((i) => i.attendance === "not_marked");
  const ts = tally(all, "status_norm"), ta = tally(all, "attendance");

  // rule 2: in an event delivery now = a linked deliverable with status ongoing
  const inNow = all.filter((i) => i.delivery.inDeliveryNow);
  // rule 3: next event-based delivery = earliest event linked to a deliverable that is not completed yet
  const openLinked = all.filter((i) => i.delivery.linked && i.delivery.deliverable?.status !== "completed" && !CLOSED.has(i.status_norm))
    .sort((a, b) => (a.start_date || "9999").localeCompare(b.start_date || "9999"));
  // #11710: only an event that has not ended is "next"; an ended one is reported, never offered as the next delivery
  const nextDelivery = openLinked.find((i) => !i.eventOver) || null;
  const overNotCompleted = openLinked.filter((i) => i.eventOver);
  const brief = (i) => ({
    requestid: i.requestid, eventname: i.eventname, start_date: i.start_date, end_date: i.end_date, status_norm: i.status_norm,
    attendance: i.attendance, attendanceLabel: i.attendanceLabel, productname: i.productname, participantproductid: i.delivery.participantproductid,
    productStatus: i.delivery.productStatus, deliverableType: i.delivery.deliverable?.type ?? null, deliverableStatus: i.delivery.deliverable?.status ?? null, linkedBy: i.delivery.how,
  });
  const productEvents = productEventsOf(raw.pmd?.productevent, names);
  const mismatch = all.filter((i) => (i.attendance === "attended") !== (i.attendedPerMetadata === true) && i.attendedPerMetadata != null);

  const day = (iso) => toDay(iso) ?? "?"; // IST day
  const pending = all.filter((i) => i.approval).map((i) => ({ requestid: i.requestid, eventname: i.eventname, partTitle: i.approval.partTitle, start_date: i.start_date,
    raisedAt: i.approval.raisedAt, daysPending: i.approval.daysPending, onApprovalScreen: i.approval.onApprovalScreen, verdict: i.approval.eligibility?.verdict ?? null,
    requestedAs: i.approval.requestedAs, askedMatchesVerdict: i.approval.askedMatchesVerdict ?? null, screen: i.requestOrigin.screen, missingFields: i.requestOrigin.missingFields,
    approvable: i.approval.approvable, blocker: i.approval.blocker, teamAction: i.approval.teamAction }));
  return envelope({
    now,
    summary: {
      headline: all.length
        ? `${plural(all.length, "event request")}: ${tallyText(ts)}; attendance: ${tallyText(ta)}` + (next ? ` · next ${next.eventname || next.eventref} on ${day(next.start_date)} (${next.status_norm})` : "") +
          (inNow.length ? ` · IN EVENT DELIVERY NOW: ${inNow.map((i) => i.eventname || i.eventref).join(", ")}` : "") +
          (nextDelivery ? ` · next event delivery: ${nextDelivery.eventname || nextDelivery.eventref} ${day(nextDelivery.start_date)}–${day(nextDelivery.end_date)}` : openLinked.length ? " · no upcoming event delivery" : "") +
          (overNotCompleted.length ? ` · ${overNotCompleted.length} event ${overNotCompleted.length === 1 ? "delivery" : "deliveries"} over, deliverable not completed: ${overNotCompleted.map((i) => `${i.eventname || i.eventref} ended ${day(i.end_date)} (${i.attendanceLabel})`).join(", ")}` : "") +
          (notMarked.length ? ` · ${notMarked.length} approved, attendance not marked — do not say "attended"` : "") +
          (pending.length ? ` · PENDING: ${pending.map((p) => `${p.eventname || p.requestid}${p.partTitle && p.partTitle !== p.eventname ? ` / ${p.partTitle}` : ""} ${p.daysPending ?? "?"}d${p.requestedAs && p.requestedAs !== "participation" ? ` (asked as ${p.requestedAs})` : ""} — ${p.approvable ? "eligible, approvable" : `NOT approvable (${p.blocker})`}`).join(", ")}` : "")
        : "No event participation on record for this profile.",
      nextEventId: next ? refId(next.eventref) : null, nextEventName: next?.eventname ?? null, nextEventKind: next?.eventKind ?? null, nextEventStart: next?.start_date ?? null, nextEventStatus: next?.status_norm ?? null,
      nextEventZone: next?.zone ?? null, // { status: submitted | derived | conflict | not_in_any_zone | no_zones, zonename, … }
      nextBigEventName: nextBig?.eventname ?? null, nextBigEventStart: nextBig?.start_date ?? null, nextBigEticketEligible: nextBig?.eticket.eligible ?? null,
      lastAttendedEventName: attended[0]?.eventname ?? null, lastAttendedAt: attended[0]?.attendedAt ?? attended[0]?.start_date ?? null,
      attendanceRule: "attended only when request status is 'attended'; approved + ended without it = 'approved, attendance not marked'",
      eventDelivery: {
        inEventDeliveryNow: inNow.length > 0,
        current: inNow.map(brief),
        nextDelivery: nextDelivery ? { ...brief(nextDelivery), deliveryDate: { start: nextDelivery.start_date, end: nextDelivery.end_date } } : null,
        // linked deliverables not completed although the event is over (attendance not marked / deliverable not closed)
        overNotCompleted: overNotCompleted.map((i) => ({ ...brief(i), ongoingAfterEvent: i.delivery.ongoingAfterEvent })),
        rule: "in now = deliverable linked to the request (deliverables.fileref) ongoing AND the event not ended; next = earliest linked, not completed, not ended event (never a past one); delivery date = the linked event's start / end",
      },
      cohorts: cohortsOf(raw.cohorts, names), // E2: B!G cohorts holding her (big cohorts.participantidlist)
      productEvents, // participant metadata.productevent: events attended per product
      metadataMismatch: mismatch.map((i) => ({ requestid: i.requestid, eventname: i.eventname, status: i.status, attendedPerMetadata: i.attendedPerMetadata })),
      // K1: pending requests and whether the team can approve them now; tier / mode are not criteria
      pendingRequests: pending, eligibilityCriteriaNote: NO_TIER_MODE,
    },
    counts: {
      total, live: all.filter((i) => i.eventKind === "live").length, big: all.filter((i) => i.eventKind === "big").length,
      requested: ts.requested || 0, approved: ts.approved || 0, rejected: ts.rejected || 0, cancelled: ts.cancelled || 0, revoked: ts.revoked || 0,
      going: all.filter((i) => i.isGoing).length, attended: ta.attended || 0, unattended: ta.unattended || 0, pending: ta.pending || 0,
      notMarked: ta.not_marked || 0, inEventDeliveryNow: inNow.length, eventDeliveriesOverNotCompleted: overNotCompleted.length,
      invitations: (raw.invitations || []).length, cohorts: (raw.cohorts || []).length,
      pendingRequests: pending.length, pendingApprovable: pending.filter((p) => p.approvable).length,
    },
    items,
  });
}

async function load(profileid, opts = {}) {
  const [pmd, requests, eticket, invitations, arenas, scans, psps, deliverables, participantZones, cohorts] = await Promise.all([
    docById(C.PMD, profileid).then(stripHidden),
    docsOf(C.EVENT_REQUEST, (c) => c.where("profileid", "==", profileid)),
    docsOf(C.ETICKET, (c) => c.where("profileid", "==", profileid)).catch(() => []),
    docsOf(C.BIG_INVITATION, (c) => c.where("profileid", "==", profileid)),
    docsOf(C.ARENA_PARTICIPANT, (c) => c.where("profileid", "==", profileid)),
    docsOf(C.ETICKET_LOG, (c) => c.where("profileid", "==", profileid)).catch(() => []),
    docsOf(C.PSP, (c) => c.where("profileid", "==", profileid)).catch(() => []),
    docsOf(C.DELIVERABLES, (c) => c.where("profileid", "==", profileid)).catch(() => []),
    // zones: what the team submitted for her, and her B!G cohorts for the cohort -> zone fallback
    docsOf(C.EVENT_PARTICIPANT_ZONES, (c) => c.where("profileid", "==", profileid)).catch(() => []),
    docsOf(C.BIG_COHORTS, (c) => c.where("participantidlist", "array-contains", profileid)).catch(() => []),
  ]);
  if (!requests.length && !invitations.length) {
    const cNames = cohorts.length ? await getAllByRef(cohorts.map((c) => c.eventref).filter(Boolean)).catch(() => new Map()) : new Map();
    return emptyEnvelope("No event participation on record for this profile.", parseOptions(opts).now, { cohorts: cohortsOf(cohorts, cNames) }, { cohorts: cohorts.length });
  }
  const eventRefs = requests.map((r) => r.eventref).filter(Boolean);
  const arenaPaths = requests.map((r) => (r.arenaeventid ? `arena events/${refId(r.arenaeventid)}` : null)).filter(Boolean);
  const peProducts = pmd?.productevent && typeof pmd.productevent === "object" ? Object.keys(pmd.productevent).map((id) => `products/${id}`) : [];
  // zones of every event she has a request for (`in` takes 30 values -> chunks of 30)
  const uniqRefs = [...new Map(eventRefs.map((r) => [refPath(r) ?? String(r), r])).values()];
  const refChunks = [];
  for (let i = 0; i < uniqRefs.length; i += 30) refChunks.push(uniqRefs.slice(i, i + 30));
  const partDocsNeeded = requests.some((r) => NORM[normalizeStatus(r.status)] === "requested");
  const [names, zones] = await Promise.all([
    getAllByRef([...eventRefs, ...requests.map((r) => r.productref), ...arenaPaths, ...peProducts, ...cohorts.map((c) => c.eventref).filter(Boolean)]),
    Promise.all(refChunks.map((ch) => docsOf(C.EVENT_ZONES, (c) => c.where("eventref", "in", ch)).catch(() => []))).then((r) => r.flat()),
  ]);
  // event zones carry cohorts[] (not participants): her zone is the submitted one (event participant zones), else the
  // zone whose cohorts[] holds one of her B!G cohorts — zoneOf()
  // K1: the eligibility rule needs metadata, products, queue tokens and the configured cohorts' members (calendar's loader)
  const participant = partDocsNeeded
    ? await loadParticipant(profileid, arenaPaths.map((p) => names.get(p)).filter(Boolean)).catch(() => null) : null;
  return project({ pmd, requests, names, eticket, invitations, arenas, zones, scans, psps, deliverables, participantZones, cohorts, participant }, opts);
}

module.exports = Object.freeze({
  name: "events",
  description: "All live-event and big-event participation: requested / approved / rejected / cancelled / revoked (product cancelled — never going or next), going, attendance from the request status only (attended | unattended, also attendance_state no_show; an approved event that has ended without it is 'approved, attendance not marked' — never say 'attended' then; attendedAt from the statuslog 'attended' mark), the product delivery each request belongs to (the deliverable whose fileref holds the request; in an event delivery NOW = that deliverable is ongoing AND the event has not ended) and the next event-based delivery with its date (the linked event's start / end; only an event that has not ended — summary.eventDelivery.overNotCompleted lists linked deliveries whose event is over but not completed), events attended per product (participant metadata.productevent), e-ticket, her zone at each event (zone.status submitted = assigned by the team in Zone Management; derived = from her B!G cohort, not submitted yet; conflict = her cohorts sit in several zones, the team must pick; not_in_any_zone; no_zones), B!G invitation and arena participation; for every pending (requested) request `approval` + summary.pendingRequests: daysPending, whether the team sees it on the Product Funnel (needs arenaeventid and status exactly 'requested'), the part's eligibility verdict (eligible / upgrade / addon / continuity / not_eligible + reasons), inActiveQueue, ownsProduct, approvable (eligible, holds the product, not in the queue — only these can be approved), blocker and teamAction; tier and mode are not eligibility criteria; summary.cohorts = her B!G cohorts (name, cohort event) — no rule gates Evolution Mapping videos by cohort or segment. K2: each request has requestOrigin {ctatype, requestedAs participation | addon | upgrade | continuity (what she asked for on the Master Calendar), initiatedfrom, screen, missingFields} — the Product Funnel never reads ctatype; pending requests carry requestedAs and askedMatchesVerdict. Filter kind=live|big.",
  input_schema: withFilter("kind", { type: "string", enum: ["live", "big"] }),
  sources: [C.PMD.name, C.EVENT_REQUEST.name, C.EVENT_COLLECTION.name, C.ARENA_EVENTS.name, C.EVENT_ZONES.name, C.EVENT_PARTICIPANT_ZONES.name, C.BIG_COHORTS.name, C.ETICKET.name, C.ETICKET_LOG.name, C.BIG_INVITATION.name, C.ARENA_PARTICIPANT.name, C.PSP.name, C.DELIVERABLES.name, C.QUEUE_TOKEN.name],
  handler: (input, ctx = {}) => load(input.profileid, { ...input, now: ctx.now }),
  load, project, eventKind, attendanceOf, deliveryOf, zoneOf, cohortsOf,
});
