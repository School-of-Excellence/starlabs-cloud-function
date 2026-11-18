/**
 * events — every live-event / big-event participation request with approval, attendance, e-ticket,
 * zone, B!G invitation and arena participation.
 *
 * Reads: participant metadata (productevent = latest only) · event participation request (profileid)
 * · event collection / arena events / products (names, one getAll) · e-ticket eligibility · biginvitation
 * · arena participant · event zones (eventref in).
 * eventKind: "big" when the event has a physical venue (live arena), "live" when virtual (readiness gate)
 * — derived from the event doc's venue / type; raw fields kept alongside.
 */
const { C, docsOf, docById, getAllByRef, stripHidden } = require("../collection");
const {
  withFilter, envelope, emptyEnvelope, parseOptions,
  toIso, toMs, daysUntil, refId, refPath, normalizeStatus, plural, newestFirst, sinceFilter, tally, tallyText,
} = require("../envelope");

// raw `status` on starlabs-test also carries the attendance outcome (approved | attended | unattended); those map to
// status_norm "approved" and set attendance directly.
const NORM = { requested: "requested", request: "requested", pending: "requested", approved: "approved", approve: "approved", accepted: "approved", attended: "approved", unattended: "approved", rejected: "rejected", reject: "rejected", declined: "rejected", cancelled: "cancelled", canceled: "cancelled" };

function eventKind(ev) {
  const t = String(ev?.eventtype || ev?.type || "").toLowerCase();
  if (/big|arena|live ?event|in.?person/.test(t)) return "big";
  if (/virtual|online|readiness|zoom/.test(t)) return "live";
  const venue = String(ev?.venue || "").toLowerCase();
  if (!venue || /zoom|online|virtual|meet|webinar/.test(venue)) return "live";
  return "big";
}

/**
 * Attendance + where it comes from. "attended" / "unattended" ONLY when something RECORDED it:
 *   status    — request status attended / unattended (written by the event flow)
 *   flag      — request.attended === true; or attended === false WITH a check-in record (false alone is the default
 *               on new requests, not a no-show)
 *   field     — request.attendance / attendancestatus saying attended / unattended / absent / no-show
 *               ("not_started" is a default, ignored)
 *   qr_scan   — a venue QR scan in `arena e-ticket log` for this participant + event (qr-scanner component)
 * A past event with none of these is "unconfirmed" (source "none") — never reported as attended (gap 1, #11929).
 * Future / running events stay "pending".
 */
function attendanceOf(r, ev, now, scanned = false) {
  const s = normalizeStatus(r.status);
  if (s === "attended") return { attendance: "attended", source: "status" };
  if (s === "unattended" || s === "noshow" || s === "no_show") return { attendance: "unattended", source: "status" };
  if (r.attended === true) return { attendance: "attended", source: "flag" };
  if (r.attended === false && r.checkedin != null) return { attendance: "unattended", source: "flag" };
  const a = normalizeStatus(r.attendance ?? r.attendancestatus ?? "");
  if (a === "attended" || a === "present") return { attendance: "attended", source: "field" };
  if (["unattended", "absent", "noshow", "no_show", "not_attended"].includes(a)) return { attendance: "unattended", source: "field" };
  if (scanned) return { attendance: "attended", source: "qr_scan" };
  const end = toMs(ev?.end_date ?? ev?.enddate);
  if (end != null && end < now.getTime()) return { attendance: "unconfirmed", source: "none" };
  return { attendance: "pending", source: null };
}

const OPEN_PRODUCT = new Set(["initiated", "ongoing"]);
const EVENT_DELIVERABLE = new Set(["event", "fieldwork"]);

/**
 * Is this request part of the participant's product DELIVERY SEQUENCE, and is that delivery still open?
 * participantproduct.js: when a product's deliverable is of type event / fieldwork, the deliverable's fileref holds the
 * `event participation request` ref (and the request carries participantproductid). Open = the product is still
 * initiated / ongoing. (gap 2, #11929)
 */
function deliveryOf(r, psps, deliverables) {
  const reqPath = `${C.EVENT_REQUEST.name}/${r.id}`;
  const ppid = refId(r.participantproductid);
  let d = deliverables.find((x) => (Array.isArray(x.fileref) ? x.fileref : [x.fileref]).some((f) => refPath(f) === reqPath));
  let how = d ? "deliverable.fileref" : null;
  if (!d && ppid) {
    d = deliverables.find((x) => refId(x.participantproductid) === ppid && EVENT_DELIVERABLE.has(String(x.type || "").toLowerCase())) || null;
    if (d) how = "participantproductid";
  }
  const p = ppid ? psps.find((x) => x.id === ppid || x.docid === ppid) || null : d ? psps.find((x) => x.id === refId(d.participantproductid)) || null : null;
  if (!d && !p) return { inDeliverySequence: false, how: null, participantproductid: ppid ?? null, productStatus: null, deliveryOpen: false, deliverable: null };
  const productStatus = p ? normalizeStatus(p.status ?? "not_started") : null;
  return {
    inDeliverySequence: true, how: how ?? "participantproductid",
    participantproductid: ppid ?? (p ? p.id : null), productStatus,
    deliveryOpen: productStatus != null && OPEN_PRODUCT.has(productStatus),
    deliverable: d ? { deliverableid: d.id ?? null, type: d.type ?? null, status: normalizeStatus(d.status ?? "") || null } : null,
  };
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

function projectRequest(r, names, eticket, invitations, arenas, zones, now, scans = [], psps = [], deliverables = []) {
  const ev = names.get(refPath(r.eventref)) || null, prod = names.get(refPath(r.productref)) || null;
  const ae = r.arenaeventid ? names.get(`arena events/${refId(r.arenaeventid)}`) || null : null;
  const evId = refId(r.eventref);
  const facts = eventFacts(ev, ae, refPath(r.eventref));
  const start = facts.start, end = facts.end;
  const norm = NORM[normalizeStatus(r.status)] || normalizeStatus(r.status);
  const et = eticket.find((e) => refId(e.eventref) === evId) || null;
  const inv = invitations.find((i) => refId(i.eventref) === evId) || null;
  const ar = arenas.find((a) => refId(a.eventref) === evId || refId(a.queueid) === evId) || null;
  const zone = zones.find((z) => refId(z.eventref) === evId) || null;
  const evScans = scans.filter((s) => refId(s.eventref) === evId);
  const scan = evScans.map((s) => toIso(s.logdate)).filter(Boolean).sort()[0] ?? null;
  const { attendance, source: attendanceSource } = attendanceOf(r, { end_date: end }, now, evScans.length > 0);
  return {
    requestid: r.id, eventref: refPath(r.eventref), arenaeventid: refId(r.arenaeventid), eventname: facts.name, eventSource: facts.source,
    eventKind: eventKind({ venue: facts.venue, type: facts.type, eventtype: ev?.eventtype }),
    venue: facts.venue, start_date: start, end_date: end, daysUntil: start && toMs(start) > now.getTime() ? daysUntil(start, now) : null,
    productref: refPath(r.productref), productname: prod ? prod.product || prod.name || null : null, participantproductid: refId(r.participantproductid),
    status: r.status ?? null, status_norm: norm, attendance, attendanceSource, attendanceRecorded: attendance === "attended" || attendance === "unattended",
    qrScannedAt: scan, isGoing: norm === "approved" && attendance === "pending",
    delivery: deliveryOf(r, psps, deliverables),
    doccreateddate: toIso(r.doccreateddate), initiatedfrom: r.initiatedfrom ?? null, deliveryref: refPath(r.deliveryRef ?? r.deliveryref),
    eticket: { eligible: et ? et.eligible !== false : false, issued: et ? et.issued === true || !!et.qr || !!et.ticketid : false, qr: et ? et.qr ?? et.ticketid ?? null : null },
    zone: zone ? { zonename: zone.zonename ?? null, cohorts: Array.isArray(zone.cohorts) ? zone.cohorts.map(refId) : [] } : null,
    invitation: inv ? { status: inv.status ?? null, expirydate: toIso(inv.expirydate), created: toIso(inv.created) } : null,
    arena: ar ? { queueid: refId(ar.queueid), pairingmode: ar.pairingmode ?? null, stagerole: Array.isArray(ar.stagerole) ? ar.stagerole : [], status: ar.status ?? null, liveassignmentstatus: ar.liveassignmentstatus ?? null } : null,
  };
}

/** Pure projection. raw = { pmd, requests[], names: Map, eticket[], invitations[], arenas[], zones[], scans[], psps[], deliverables[] } */
function project(raw, opts = {}) {
  const { limit, since, now } = parseOptions(opts);
  const kindFilter = opts.kind ? String(opts.kind).toLowerCase() : null;
  const all = newestFirst((raw.requests || []).map((r) => projectRequest(r, raw.names || new Map(), raw.eticket || [], raw.invitations || [], raw.arenas || [], raw.zones || [], now,
    raw.scans || [], raw.psps || [], raw.deliverables || [])), "start_date");
  let items = kindFilter ? all.filter((i) => i.eventKind === kindFilter) : all;
  const total = items.length;
  items = sinceFilter(items, "start_date", since).slice(0, limit);
  const future = all.filter((i) => i.daysUntil != null && i.status_norm !== "rejected" && i.status_norm !== "cancelled").sort((a, b) => a.daysUntil - b.daysUntil);
  const next = future[0] || null, nextBig = future.find((i) => i.eventKind === "big") || null;
  const attended = all.filter((i) => i.attendance === "attended"); // recorded only (gap 1)
  const ts = tally(all, "status_norm"), ta = tally(all, "attendance");
  // gap 2: requests that belong to an OPEN product delivery (product initiated / ongoing), newest first
  const openDelivery = all.filter((i) => i.delivery.inDeliverySequence && i.delivery.deliveryOpen && i.status_norm !== "rejected" && i.status_norm !== "cancelled");
  const eventDelivery = {
    currentlyInEventDelivery: openDelivery.length > 0,
    events: openDelivery.map((i) => ({
      eventname: i.eventname, start_date: i.start_date, end_date: i.end_date, attendance: i.attendance, attendanceSource: i.attendanceSource,
      productname: i.productname, participantproductid: i.delivery.participantproductid, productStatus: i.delivery.productStatus,
      deliverableType: i.delivery.deliverable?.type ?? null, deliverableStatus: i.delivery.deliverable?.status ?? null, linkedBy: i.delivery.how,
    })),
    rule: "request linked to a product deliverable (deliverable.fileref or participantproductid) whose product is still initiated / ongoing",
  };
  const unconfirmed = all.filter((i) => i.attendance === "unconfirmed");
  return envelope({
    now,
    summary: {
      headline: all.length
        ? `${plural(all.length, "event request")}: ${tallyText(ts)}; attendance: ${tallyText(ta)}` + (next ? ` · next ${next.eventname || next.eventref} on ${next.start_date?.slice(0, 10)} (${next.status_norm})` : "") +
          (openDelivery.length ? ` · IN EVENT DELIVERY: ${openDelivery.map((i) => i.eventname || i.eventref).join(", ")}` : "") +
          (unconfirmed.length ? ` · ${unconfirmed.length} past event(s) with no attendance record — do not say "attended"` : "")
        : "No event participation on record for this profile.",
      eventDelivery,
      nextEventId: next ? refId(next.eventref) : null, nextEventName: next?.eventname ?? null, nextEventKind: next?.eventKind ?? null, nextEventStart: next?.start_date ?? null, nextEventStatus: next?.status_norm ?? null,
      nextBigEventName: nextBig?.eventname ?? null, nextBigEventStart: nextBig?.start_date ?? null, nextBigEticketEligible: nextBig?.eticket.eligible ?? null,
      lastAttendedEventName: attended[0]?.eventname ?? null, lastAttendedAt: attended[0]?.start_date ?? null,
      latestProductEvent: raw.pmd?.productevent ? { eventid: refId(raw.pmd.productevent.eventid), activityname: raw.pmd.productevent.activityname ?? null, activitydate: toIso(raw.pmd.productevent.activitydate) } : null,
    },
    counts: {
      total, live: all.filter((i) => i.eventKind === "live").length, big: all.filter((i) => i.eventKind === "big").length,
      requested: ts.requested || 0, approved: ts.approved || 0, rejected: ts.rejected || 0, cancelled: ts.cancelled || 0,
      going: all.filter((i) => i.isGoing).length, attended: ta.attended || 0, unattended: ta.unattended || 0, pending: ta.pending || 0,
      unconfirmed: ta.unconfirmed || 0, inEventDelivery: openDelivery.length,
      invitations: (raw.invitations || []).length,
    },
    items,
  });
}

async function load(profileid, opts = {}) {
  const [pmd, requests, eticket, invitations, arenas, scans, psps, deliverables] = await Promise.all([
    docById(C.PMD, profileid).then(stripHidden),
    docsOf(C.EVENT_REQUEST, (c) => c.where("profileid", "==", profileid)),
    docsOf(C.ETICKET, (c) => c.where("profileid", "==", profileid)).catch(() => []),
    docsOf(C.BIG_INVITATION, (c) => c.where("profileid", "==", profileid)),
    docsOf(C.ARENA_PARTICIPANT, (c) => c.where("profileid", "==", profileid)),
    // recorded attendance (venue QR scans) + the delivery sequence link
    docsOf(C.ETICKET_LOG, (c) => c.where("profileid", "==", profileid)).catch(() => []),
    docsOf(C.PSP, (c) => c.where("profileid", "==", profileid)).catch(() => []),
    docsOf(C.DELIVERABLES, (c) => c.where("profileid", "==", profileid)).catch(() => []),
  ]);
  if (!requests.length && !invitations.length) return emptyEnvelope("No event participation on record for this profile.", parseOptions(opts).now);
  const eventRefs = requests.map((r) => r.eventref).filter(Boolean);
  const arenaPaths = requests.map((r) => (r.arenaeventid ? `arena events/${refId(r.arenaeventid)}` : null)).filter(Boolean);
  const [names, zones] = await Promise.all([
    getAllByRef([...eventRefs, ...requests.map((r) => r.productref), ...arenaPaths]),
    eventRefs.length ? docsOf(C.EVENT_ZONES, (c) => c.where("eventref", "in", eventRefs.slice(0, 30))).catch(() => []) : [],
  ]);
  // event zones carry cohorts[]/coordinators[]/mentors[], not participants — the zone a participant
  // sits in is the zone whose cohorts[] contains one of their B!G cohorts; until that join is wired
  // the first zone of the event is reported (zonename only). TODO(confirm on data).
  return project({ pmd, requests, names, eticket, invitations, arenas, zones, scans, psps, deliverables }, opts);
}

module.exports = Object.freeze({
  name: "events",
  description: "All live-event and big-event participation: requested / approved / rejected / cancelled, going, attendance ONLY when recorded (status, check-in or venue QR scan — a past event with no record is \"unconfirmed\", with attendanceSource), whether each request is part of the participant's product delivery sequence and if that delivery is still open (summary.eventDelivery.currentlyInEventDelivery), e-ticket, zone, B!G invitation and arena participation. Filter kind=live|big.",
  input_schema: withFilter("kind", { type: "string", enum: ["live", "big"] }),
  sources: [C.PMD.name, C.EVENT_REQUEST.name, C.EVENT_COLLECTION.name, C.ARENA_EVENTS.name, C.EVENT_ZONES.name, C.ETICKET.name, C.ETICKET_LOG.name, C.BIG_INVITATION.name, C.ARENA_PARTICIPANT.name, C.PSP.name, C.DELIVERABLES.name],
  handler: (input, ctx = {}) => load(input.profileid, { ...input, now: ctx.now }),
  load, project, eventKind,
});
