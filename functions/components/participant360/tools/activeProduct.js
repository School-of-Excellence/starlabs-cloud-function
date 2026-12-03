/**
 * activeProduct — every product enrollment with its delivery position; the current one first.
 *
 * Reads: participant metadata (activeproduct/consumedproducts/unconsumedproducts ids) ·
 * participantsproduct · participantdeliverysequence (doc id == profileid, products[]) · deliverables
 * (by participantproductid) · products (names).
 * Product status as the Cloud Functions write it on participantsproduct: null (not started) ->
 * "initiated" (activated; participantproduct.js:19) -> "ongoing" (first deliverable started;
 * participantproduct.js:560) -> "completed" (last deliverable done; participantproduct.js:598).
 * "ready" is a DELIVERABLE status, never a product status. Every raw value found is listed in
 * summary.statusBreakdown and items[].rawStatus, so unknown values show up instead of being dropped.
 */
const { C, docsOf, docById, getAllByRef, stripHidden } = require("../collection");
const {
  PARTICIPANT_INPUT_SCHEMA, envelope, emptyEnvelope, parseOptions,
  toIso, toMs, refId, refPath, normalizeStatus, tally, tallyText, plural,
} = require("../envelope");
const { datesOf, eventLinkOf, istDayOf } = require("../delivery");

/**
 * Statuses that make a product "the active product", in priority order. Operator decision
 * (2026-11-06): ongoing, then initiated — the same definition the CF projection uses for
 * participant metadata.activeproduct (participantmetadata.js:576). Change it only here.
 */
const ACTIVE_STATUSES = Object.freeze(["ongoing", "initiated"]);
const ORDER = { ongoing: 0, initiated: 1, not_started: 2, completed: 3 };
const KNOWN_PRODUCT_STATUS = new Set(["not_started", "initiated", "ongoing", "completed", "cancelled"]);

/** statusdate is a {status: Timestamp} map on most docs -> every key as ISO; a bare Timestamp -> null here. */
/**
 * D3 (#12065, 2026-12-03): products whose mode starts delivery at an event (Product Designer mode names). In this
 * branch the process is event-led (the team connects at the event), not self-paced. Mirrors purchase.js EVENT_MODES.
 */
const EVENT_MODES = new Set(["Event Mode", "Installation Event Mode"]);

/**
 * D3: the latest completed product — same rule as journeyPlanning (latest statusdates.completed). A single-timestamp
 * statusdate is the date of the current status, so it counts as the completion date only when statusdates is absent.
 */
function lastCompletedOf(products) {
  const at = (p) => p.statusdates?.completed ?? (p.statusdates == null ? p.statusdate : null) ?? null;
  const done = products.filter((p) => p.status === "completed").sort((a, b) => (at(b) || "").localeCompare(at(a) || ""))[0];
  return done ? { participantproductid: done.participantproductid, productname: done.productname ?? null, deliverymode: done.deliverymode ?? null, completedAt: at(done) } : null;
}

function projectStatusDates(v) {
  if (v == null || typeof v !== "object" || typeof v.toDate === "function" || v instanceof Date || typeof v.seconds === "number") return null;
  const out = {};
  for (const [k, t] of Object.entries(v)) out[k] = toIso(t);
  return out;
}

/** Calendar day in IST (the participant's day), not the UTC date. */
const day = (iso) => istDayOf(iso) ?? "?";

/**
 * Delivery channel (T7, 2026-12-02). participantsproduct.deliverymode holds the product MODE name
 * ("Priority Mode", "Big Mode", … — participantmode.js:49), never a channel. The channel is the `type` the CF
 * writes on every delivery step and deliverable (participantproduct.js:80-100): appointment | form | report |
 * queue | event | fieldwork | unknown. Current step = the ready / ongoing one, else the first not completed.
 * A deliverymode that already is a channel word is kept as the last fallback.
 */
const CHANNELS = new Set(["appointment", "form", "report", "queue", "event", "fieldwork"]);
function channelOf(steps, dls, deliverymode) {
  const st = (x) => normalizeStatus(x?.status);
  const step = Array.isArray(steps) ? (steps.find((x) => ["ongoing", "ready"].includes(st(x))) || steps.find((x) => st(x) !== "completed")) : null;
  if (step?.type) return { channel: String(step.type).toLowerCase(), channelSource: "delivery step", currentStepLabel: step.label ?? null };
  const d = dls.find((x) => x.status === "ongoing") || dls.find((x) => x.status === "ready") || dls.find((x) => x.status !== "completed");
  if (d?.type) return { channel: String(d.type).toLowerCase(), channelSource: "deliverable", currentStepLabel: step?.label ?? null };
  const mode = String(deliverymode || "").toLowerCase();
  if (CHANNELS.has(mode)) return { channel: mode, channelSource: "deliverymode", currentStepLabel: null };
  return { channel: null, channelSource: null, currentStepLabel: step?.label ?? null };
}

/**
 * Next action. For event / queue-delivered products it follows the event state (gap fix 2026-11-18), using the linked
 * deliverable (fileref -> event participation request; ongoing on approval, completed on attendance) and the event
 * dates (eventref): approved -> attend on <date> / at the event now / attendance not marked; attended -> continue.
 * Without an approval (no eventref, no linked deliverable) it stays "awaiting event approval" / "in queue".
 * -> { action, detail: { eventname, start, end, attendance, source } | null }
 */
function nextActionFor(p, now) {
  if (p.status === "completed") return { action: null, detail: null };
  const mode = p.channel || "";
  const nowMs = now.getTime();
  const linked = p.deliverables.filter((d) => d.event);
  const open = linked.find((d) => d.status === "ongoing") || linked.find((d) => d.status !== "completed") || null;
  const ev = open?.event || null;
  const start = ev?.start ?? (p.effectiveDelivery.source === "event" ? p.effectiveDelivery.start : null);
  const end = ev?.end ?? (p.effectiveDelivery.source === "event" ? p.effectiveDelivery.end : null);
  const name = ev?.eventname ?? p.effectiveDelivery.eventname ?? null;
  const detail = (source) => ({ eventname: name, start, end, attendance: ev?.attendance ?? null, source });
  const eventBased = ["event", "queue", "fieldwork"].includes(mode) || !!p.deliveryDate || linked.length > 0;
  if (eventBased) {
    if (open && start) {
      if (toMs(start) > nowMs) return { action: `attend ${name || "the event"} on ${day(start)}`, detail: detail("linked deliverable") };
      if (!end || toMs(end) >= nowMs) return { action: `at ${name || "the event"} now`, detail: detail("linked deliverable") };
      return { action: ev?.attendance === "unattended" ? "did not attend — reschedule the event" : "event over — attendance not marked",
        detail: detail("linked deliverable") };
    }
    if (linked.length && !open) return { action: "event attended — continue product", detail: { ...detail("linked deliverable"), attendance: "attended" } };
    if (p.deliveryDate?.start) {
      // approved (eventref) but no linked deliverable found
      if (toMs(p.deliveryDate.end ?? p.deliveryDate.start) >= nowMs) return { action: `attend ${name || "the event"} on ${day(start)}`, detail: detail("eventref") };
      return { action: "event over — check attendance", detail: detail("eventref") };
    }
    if (mode === "queue") return { action: "in queue", detail: null };
    if (mode === "event" || mode === "fieldwork") return { action: "awaiting event approval", detail: null };
  }
  switch (mode) {
    case "appointment": return { action: "book appointment", detail: null };
    case "form": return { action: `fill form${p.currentStepLabel ? ` "${p.currentStepLabel}"` : ""}`, detail: null };
    case "report": return { action: "awaiting report", detail: null };
    case "content": return { action: "consume content", detail: null };
    default: return { action: p.status === "not_started" ? "start product" : "continue product", detail: null };
  }
}

function projectDeliverable(d, requests, names, now) {
  return {
    deliverableid: d.id, type: d.type ?? null, status: normalizeStatus(d.status),
    deliveryref: refPath(d.deliveryref), fileref: Array.isArray(d.fileref) ? d.fileref.map(refPath) : [],
    // which event request this deliverable belongs to, its event + attendance, and whether she is in it now (ongoing)
    event: eventLinkOf(d, requests, names, now),
  };
}

/** participantdeliverysequence.products[] entry for this enrollment, matched by participantproductid or productref. */
function sequenceFor(seqDoc, psp) {
  const list = Array.isArray(seqDoc?.products) ? seqDoc.products : [];
  const pid = refId(psp.productref);
  return list.find((s) => s.participantproductid === psp.id || refId(s.productref) === pid || refId(s.sequenceref) === pid) || null;
}

function projectProduct(psp, names, seqDoc, deliverables, pmd, requests, now) {
  const dls = deliverables.filter((d) => refId(d.participantproductid) === psp.id).map((d) => projectDeliverable(d, requests, names, now));
  // dates: plan month (tentativestart), event dates (eventref), and THE one to use — shared rule (../delivery.js)
  const dates = datesOf(psp, names);
  const seq = sequenceFor(seqDoc, psp);
  // starlabs-test: products[] = [{ participantproductid, productref, delivery: [] }] — delivery[] holds the steps
  const steps = Array.isArray(seq?.delivery) ? seq.delivery : Array.isArray(seq?.sequence) ? seq.sequence : Array.isArray(seq?.deliverysequence) ? seq.deliverysequence : null;
  const totalSteps = steps ? steps.length : null;
  const currentStep = steps ? steps.filter((s) => normalizeStatus(s?.status) === "completed").length : (dls.length ? dls.filter((d) => d.status === "completed").length : null);
  const status = normalizeStatus(psp.status);
  const ch = channelOf(steps, dls, psp.deliverymode);
  // activated (initiated / ongoing) but the CF never built the delivery list: no steps and no deliverables
  const deliveryListMissing = ["initiated", "ongoing"].includes(status) && !(steps && steps.length) && dls.length === 0;
  const nameDoc = names.get(refPath(psp.productref));
  return {
    participantproductid: psp.id, productref: refPath(psp.productref), productname: nameDoc ? nameDoc.product || nameDoc.name || nameDoc.title || null : null,
    deliverymode: psp.deliverymode ?? null, channel: ch.channel, channelSource: ch.channelSource, currentStepLabel: ch.currentStepLabel,
    deliveryListMissing, deliverytype: psp.deliverytype ?? null, sequenceorder: psp.sequenceorder ?? null,
    status, rawStatus: psp.status ?? null, statusdates: projectStatusDates(psp.statusdate), statusdate: typeof psp.statusdate?.toDate === "function" ? toIso(psp.statusdate) : (psp.statusdate && typeof psp.statusdate === "object" ? toIso(psp.statusdate[psp.status]) : toIso(psp.statusdate)),
    tentativestart: dates.tentativestart, planMonth: dates.planMonth,
    deliveryDate: dates.deliveryDate, eventMonth: dates.eventMonth, planMatchesEvent: dates.planMatchesEvent,
    effectiveDelivery: dates.effectiveDelivery,
    inEventDeliveryNow: dls.some((d) => d.event?.inDeliveryNow),
    isCurrent: false,
    isUnconsumed: Array.isArray(pmd?.unconsumedproducts) ? pmd.unconsumedproducts.includes(refId(psp.productref)) || pmd.unconsumedproducts.includes(psp.id) : false,
    delivery: {
      sequenceref: refPath(seq?.sequenceref), deliverypath: seq?.deliverypath ?? psp.deliverymode ?? null,
      currentStep, totalSteps, progressPct: totalSteps ? Math.round((currentStep / totalSteps) * 100) : (status === "completed" ? 100 : null),
    },
    counts: { deliverables: dls.length, completed: dls.filter((d) => d.status === "completed").length },
    deliverables: dls,
  };
}

/** Pure projection. raw = { pmd, psps[], names: Map, sequence, deliverables[], requests[] } */
function project(raw, opts = {}) {
  const { limit, since, now } = parseOptions(opts);
  const pmd = stripHidden(raw.pmd);
  const requests = new Map((raw.requests || []).map((r) => [r.id ?? r.docid, r]));
  let products = (raw.psps || []).map((p) => projectProduct(p, raw.names || new Map(), raw.sequence, raw.deliverables || [], pmd, requests, now));
  for (const p of products) { const n = nextActionFor(p, now); p.nextAction = n.action; p.nextActionDetail = n.detail; }
  products.sort((a, b) => (a.sequenceorder ?? 99) - (b.sequenceorder ?? 99));
  let current = null;
  for (const st of ACTIVE_STATUSES) { current = products.find((p) => p.status === st) || null; if (current) break; }
  if (current) current.isCurrent = true;
  const total = products.length;
  const statusBreakdown = tally(products.map((p) => ({ s: p.rawStatus == null ? "null" : String(p.rawStatus) })), "s");
  // since: products whose latest status change (else plan date) is on/after it; the current product always stays.
  // Summary and counts still cover every enrollment.
  const sinceMs = toMs(since);
  const changedSince = (p) => sinceMs == null || p.isCurrent || (toMs(p.statusdate ?? p.tentativestart) ?? -Infinity) >= sinceMs;
  const items = [...products].filter(changedSince)
    .sort((a, b) => (a.isCurrent ? -1 : b.isCurrent ? 1 : (ORDER[a.status] ?? 9) - (ORDER[b.status] ?? 9) || (a.sequenceorder ?? 99) - (b.sequenceorder ?? 99))).slice(0, limit);
  const t = tally(products, "status");
  const dls = products.flatMap((p) => p.deliverables);
  const nextAction = current ? current.nextAction : null;
  const inNow = products.filter((p) => p.inEventDeliveryNow);
  const listMissing = products.filter((p) => p.deliveryListMissing);
  const lastCompletedProduct = lastCompletedOf(products);
  const eventModeBranch = current ? EVENT_MODES.has(String(current.deliverymode ?? "")) : false;
  return envelope({
    now,
    summary: {
      headline: total
        ? (current ? `Active product ${current.productname || current.participantproductid} (${current.channel || current.deliverymode || "?"}, ${current.status}${current.delivery.totalSteps ? `, step ${current.delivery.currentStep}/${current.delivery.totalSteps}` : ""}) — ${nextAction}` : (t.completed === total ? "All products completed" : `No active product (none with status ${ACTIVE_STATUSES.join(" | ")})`)
          + (lastCompletedProduct ? ` · last completed ${lastCompletedProduct.productname || lastCompletedProduct.participantproductid}${lastCompletedProduct.completedAt ? ` on ${day(lastCompletedProduct.completedAt)}` : ""}` : "")) + ` · ${plural(total, "product")} by status: ${tallyText(statusBreakdown)}`
        + (listMissing.length ? ` · delivery list MISSING for ${listMissing.map((p) => p.productname || p.participantproductid).join(", ")} (no delivery steps or deliverables)` : "")
        : "No product enrollment on record for this profile.",
      statusBreakdown, activeStatuses: [...ACTIVE_STATUSES],
      currentParticipantproductid: current?.participantproductid ?? null, currentProductName: current?.productname ?? null,
      currentDeliverymode: current?.deliverymode ?? null,
      // D3: current product's mode starts delivery at an event (Event Mode / Installation Event Mode)
      eventModeBranch,
      // D3: latest completed product (name + completion date) — the no-active-product branch needs it
      lastCompletedProduct,
      currentChannel: current?.channel ?? null, currentChannelSource: current?.channelSource ?? null,
      currentDeliveryListMissing: current ? current.deliveryListMissing : null, currentStatus: current?.status ?? null,
      currentStep: current?.delivery.currentStep ?? null, totalSteps: current?.delivery.totalSteps ?? null,
      nextAction, nextActionDetail: current?.nextActionDetail ?? null,
      lastStatusChange: products.map((p) => p.statusdate).filter(Boolean).sort().pop() ?? null,
      // when the current product is delivered: event dates if approved for an event, else the plan month
      currentEffectiveDelivery: current?.effectiveDelivery ?? null,
      // in an event delivery now = a deliverable linked to an event request is ongoing (any product)
      inEventDeliveryNow: inNow.length > 0,
      eventDeliveriesNow: inNow.flatMap((p) => p.deliverables.filter((d) => d.event?.inDeliveryNow).map((d) => ({
        participantproductid: p.participantproductid, productname: p.productname, deliverableid: d.deliverableid,
        eventname: d.event.eventname, start: d.event.start, end: d.event.end, attendance: d.event.attendance }))),
    },
    counts: {
      // no `ready`: it is a DELIVERABLE status, never a product status (it was always 0). Any value outside the known
      // product statuses is counted in `other` (statusBreakdown lists the raw values).
      total, completed: t.completed || 0, ongoing: t.ongoing || 0, initiated: t.initiated || 0, not_started: t.not_started || 0, cancelled: t.cancelled || 0,
      other: products.filter((p) => !KNOWN_PRODUCT_STATUS.has(p.status)).length,
      unconsumed: products.filter((p) => p.isUnconsumed).length, deliveryListMissing: listMissing.length,
      deliverables: dls.length, deliverablesCompleted: dls.filter((d) => d.status === "completed").length,
    },
    items,
  });
}

async function load(profileid, opts = {}) {
  const [pmd, psps, sequence, deliverables, requests] = await Promise.all([
    docById(C.PMD, profileid),
    docsOf(C.PSP, (c) => c.where("profileid", "==", profileid)),
    docById(C.DELIVERY_SEQUENCE, profileid),
    docsOf(C.DELIVERABLES, (c) => c.where("profileid", "==", profileid)),
    // event requests: which event a deliverable belongs to (fileref) and its attendance (status)
    docsOf(C.EVENT_REQUEST, (c) => c.where("profileid", "==", profileid)).catch(() => []),
  ]);
  if (!psps.length) return emptyEnvelope("No product enrollment on record for this profile.", parseOptions(opts).now, { eventModeBranch: false, lastCompletedProduct: null });
  // product names + event / queue docs of eventref (delivery dates) and of the linked requests
  const names = await getAllByRef([...psps.map((p) => p.productref), ...psps.map((p) => p.eventref), ...requests.map((r) => r.eventref)].filter(Boolean));
  return project({ pmd, psps, names, sequence, deliverables, requests }, opts);
}

module.exports = Object.freeze({
  name: "activeProduct",
  description: "The product the participant is on right now (status ongoing, else initiated) and every other enrollment: product mode (deliverymode holds the mode name, e.g. Priority Mode), delivery channel of the current step (the type on the delivery step / deliverable: appointment, form, report, queue, event, fieldwork), deliveryListMissing when an activated product has no delivery steps or deliverables, raw status with every status date, a count of each status value found, step position in the delivery sequence, deliverables with the event request each belongs to (attendance from the request status; in that event delivery now = deliverable ongoing), dates (plan month, event dates from eventref, and effectiveDelivery = the one to use: event dates when approved for an event, else the plan month), and the next action — for event / queue products it follows the event (attend on <date> / at the event now / attendance not marked / attended — continue). eventModeBranch = the current product's mode is Event Mode or Installation Event Mode (delivery starts at an event); lastCompletedProduct = the latest completed product with its completion date (use it when there is no active product). NOT for journey/subscription (use purchase).",
  input_schema: PARTICIPANT_INPUT_SCHEMA,
  sources: [C.PMD.name, C.PSP.name, C.DELIVERY_SEQUENCE.name, C.DELIVERABLES.name, C.PRODUCTS.name, C.EVENT_REQUEST.name, C.EVENT_COLLECTION.name, C.QUEUE_GENERATION.name],
  handler: (input, ctx = {}) => load(input.profileid, { ...input, now: ctx.now }),
  load, project, channelOf, lastCompletedOf, ACTIVE_STATUSES, EVENT_MODES,
});
