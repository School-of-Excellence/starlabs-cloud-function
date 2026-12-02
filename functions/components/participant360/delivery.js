/**
 * participant360/delivery.js — ONE place for "when is this product delivered" and "which event does a deliverable
 * belong to", shared by journeyPlanning and activeProduct (and the rule the events tool applies).
 *
 * Dates (operator rule 2026-11-18):
 *   approved for an event / queue -> participantsproduct.eventref -> the event's start / end (event collection
 *                                    start_date / end_date, queue generation queuestartdate / queueenddate);
 *   not tied to an event          -> the plan month (tentativestart; month only, stored as the 1st);
 *   plan month differs from event -> trust the event, the plan month is outdated (approving never updates tentativestart).
 * Months are IST (the Journey Plan screen buckets by the browser's local month).
 *
 * Event link of a deliverable: when a product's deliverable is an event / fieldwork / queue step, its fileref holds the
 * `event participation request` (participantproduct.js). The deliverable goes ongoing on approval and completed on
 * attendance, so "in that event delivery now" = linked deliverable with status ongoing.
 */
const { C } = require("./collection");
const { toIso, toMs, refId, refPath, normalizeStatus } = require("./envelope");

const IST_OFFSET_MS = 330 * 60 * 1000;
const first = (...vals) => vals.find((v) => v != null && v !== "") ?? null;

/** "YYYY-MM" of a Timestamp / Date / ISO in IST, or null. */
function monthKeyOf(v) {
  const ms = toMs(v);
  if (ms == null) return null;
  const d = new Date(ms + IST_OFFSET_MS);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * "YYYY-MM-DD" of a Timestamp / Date / ISO in IST, or null. Admin date pickers save midnight IST, so "5 Dec" is
 * stored as 2026-12-04T18:30Z — slicing the UTC ISO gives the day before; this gives the day the admin picked.
 */
function istDayOf(v) {
  const ms = typeof v === "number" ? (Number.isFinite(v) ? v : null) : toMs(v); // toMs ignores plain numbers
  return ms == null ? null : new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** ISO of the first instant of an IST month "YYYY-MM". */
function monthStartIso(key) {
  const [y, m] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1) - IST_OFFSET_MS).toISOString();
}

/** Event / queue dates of a product from participantsproduct.eventref. null = not event-based. names: Map(path -> doc). */
function deliveryDateOf(psp, names) {
  const path = refPath(psp?.eventref);
  if (!path) return null;
  const ev = names.get(path);
  if (!ev) return { eventref: path, eventname: null, start: null, end: null, source: null };
  const queue = path.startsWith("queue generation/");
  return {
    eventref: path, eventname: first(ev.name, ev.eventname, ev.queuename),
    start: toIso(queue ? ev.queuestartdate : ev.start_date ?? ev.startdate), end: toIso(queue ? ev.queueenddate : ev.end_date ?? ev.enddate),
    source: queue ? "queue generation" : "event collection",
  };
}

/**
 * Every date fact of one product + THE date to use (effectiveDelivery).
 * -> { tentativestart, planMonth, deliveryDate, eventMonth, planMatchesEvent, effectiveDelivery }
 */
function datesOf(psp, names) {
  const tentativestart = toIso(psp?.tentativestart);
  const planMonth = monthKeyOf(psp?.tentativestart);
  const deliveryDate = deliveryDateOf(psp, names);
  const eventMonth = deliveryDate?.start ? monthKeyOf(deliveryDate.start) : null;
  // true = event starts in the planned month · false = it does not · null = nothing to compare
  const planMatchesEvent = planMonth && eventMonth ? planMonth === eventMonth : null;
  const effectiveDelivery = eventMonth
    ? { source: "event", month: eventMonth, start: deliveryDate.start, end: deliveryDate.end, eventname: deliveryDate.eventname,
      planOutdated: planMatchesEvent === false,
      note: planMatchesEvent === false ? `planned ${planMonth}, but the event is ${eventMonth} — use the event dates` : null }
    : planMonth
      ? { source: "planMonth", month: planMonth, start: null, end: null, eventname: null, planOutdated: false, note: "not tied to an event yet — month only" }
      : { source: null, month: null, start: null, end: null, eventname: null, planOutdated: false, note: "not planned" };
  return { tentativestart, planMonth, deliveryDate, eventMonth, planMatchesEvent, effectiveDelivery };
}

const REQUEST_PREFIX = `${C.EVENT_REQUEST.name}/`;

/** id of the event participation request a deliverable's fileref holds, or null. */
function requestIdOf(deliverable) {
  const refs = Array.isArray(deliverable?.fileref) ? deliverable.fileref : deliverable?.fileref ? [deliverable.fileref] : [];
  const p = refs.map(refPath).find((x) => x && x.startsWith(REQUEST_PREFIX));
  return p ? refId(p) : null;
}

/**
 * Event link of one deliverable. requests: Map(requestid -> request doc); names: Map(path -> event / queue doc).
 * -> null when the deliverable does not reference an event request.
 */
function eventLinkOf(deliverable, requests, names, now = new Date()) {
  const rid = requestIdOf(deliverable);
  if (!rid) return null;
  const r = requests.get(rid) || null;
  const evPath = refPath(r?.eventref);
  const ev = evPath ? names.get(evPath) || null : null;
  const queue = !!evPath && evPath.startsWith("queue generation/");
  const start = toIso(ev ? (queue ? ev.queuestartdate : ev.start_date ?? ev.startdate) : null);
  const end = toIso(ev ? (queue ? ev.queueenddate : ev.end_date ?? ev.enddate) : null);
  const s = normalizeStatus(r?.status ?? "");
  const dStatus = normalizeStatus(deliverable.status ?? "") || "not_started";
  const eventOver = !!end && toMs(end) < now.getTime();
  const noShow = normalizeStatus(r?.attendance_state ?? "") === "no_show"; // product-funnel; status stays "approved"
  return {
    requestid: rid, eventref: evPath, eventname: ev ? first(ev.name, ev.eventname, ev.queuename) : null, start, end,
    requestStatus: r?.status ?? null,
    // attendance = the request status only (operator rule): attended / unattended (or attendance_state no_show);
    // revoked = product cancelled (product-funnel); approved + over without a mark = not_marked
    attendance: s === "attended" ? "attended" : s === "revoked" ? "revoked" : s === "unattended" || noShow ? "unattended"
      : s === "approved" && eventOver ? "not_marked" : r ? "pending" : null,
    eventOver,
    // in the delivery NOW only while the deliverable is ongoing AND its event has not ended (#11710)
    inDeliveryNow: dStatus === "ongoing" && !eventOver,
    ongoingAfterEvent: dStatus === "ongoing" && eventOver,
  };
}

module.exports = { IST_OFFSET_MS, istDayOf, monthKeyOf, monthStartIso, deliveryDateOf, datesOf, requestIdOf, eventLinkOf };
