/**
 * calendar — upcoming entries from every StarLabs calendar EXCEPT the personal appointment calendar
 * (/mycalendar = appointments; use the appointment tool). The same for every participant: no
 * eligibility filtering yet (the business rules are not defined — operator, 2026-11-06).
 *
 * Reads (each: end date on/after the window start, i.e. upcoming or still running):
 *   event collection — events (name, start_date, end_date, venue, address, hosts[], description,
 *     lastregistrationdate, addtocalendar, image, arenaeventidlist[]) written by
 *     Events/event-list/update-event-detail. Hidden when addtocalendar === false.
 *   arena events — the parts of an event (title, productref, startdate, enddate, heroevent, delete),
 *     fetched by the event's arenaeventidlist; delete === true parts are dropped.
 *   workshopcampaigncalendar — /wccalendar entries (title, type, startdate, enddate, location, note,
 *     showinapp, deleted). Only showinapp === true and deleted !== true (what participants see).
 *   queue generation — queue-based events (queuename, queuestartdate, queueenddate, venue,
 *     lastregistrationdate, description, eventid = linked event collection id(s)).
 *   newusertags — names of the /wccalendar type and location ids; products / profile_data — names.
 */
const { C, docsOf, getAllByRef } = require("../collection");
const {
  withFilter, envelope, emptyEnvelope, parseOptions,
  toIso, toMs, daysUntil, refId, refPath,
} = require("../envelope");

const KINDS = Object.freeze(["event", "workshop", "queue"]);
const first = (...vals) => vals.find((v) => v != null && v !== "") ?? null;
const nameOf = (d) => (d ? first(d.name, d.title, d.product, d.queuename) : null);

function timing(start, end, nowMs, lastreg) {
  const s = toMs(start), e = toMs(end), lr = toMs(lastreg);
  return {
    start: toIso(start), end: toIso(end ?? start),
    isOngoing: s != null && s <= nowMs && (e == null || e >= nowMs),
    daysUntil: s != null && s > nowMs ? daysUntil(new Date(s), new Date(nowMs)) : 0,
    lastregistrationdate: toIso(lastreg), registrationOpen: lr == null ? null : lr >= nowMs,
  };
}

function projectEvent(ev, parts, names, nowMs) {
  const ids = Array.isArray(ev.arenaeventidlist) ? ev.arenaeventidlist : [];
  const list = ids.map((id) => parts.get(`arena events/${refId(id)}`)).filter((p) => p && p.delete !== true)
    .map((p) => ({
      arenaeventid: p.id ?? p.docid ?? null, title: first(p.title, p.eventname), productref: refPath(p.productref), productname: nameOf(names.get(refPath(p.productref))),
      startdate: toIso(p.startdate), enddate: toIso(p.enddate), heroevent: p.heroevent === true,
    }))
    .sort((a, b) => (a.startdate || "").localeCompare(b.startdate || ""));
  return {
    kind: "event", source: "event collection", id: ev.id, name: ev.name ?? null, event_id: ev.event_id ?? null,
    ...timing(ev.start_date, ev.end_date, nowMs, ev.lastregistrationdate),
    venue: ev.venue ?? null, address: ev.address ?? null, description: ev.description ?? null, image: ev.image ?? null,
    hosts: (Array.isArray(ev.hosts) ? ev.hosts : []).map((h) => ({ profileid: refId(h), name: nameOf(names.get(refPath(h)) || names.get(`profile_data/${refId(h)}`)) })),
    bigmarathonref: refPath(ev.bigmarathonref), parts: list,
  };
}

function projectWorkshop(w, names, nowMs) {
  const tag = (v) => (v ? nameOf(names.get(`newusertags/${v}`)) ?? String(v) : null);
  return {
    kind: "workshop", source: "workshopcampaigncalendar", id: w.id, name: w.title ?? null,
    ...timing(w.startdate, w.enddate, nowMs, null),
    type: tag(w.type), location: tag(w.location), note: w.note || null, allday: w.allday !== false,
  };
}

function projectQueue(q, nowMs) {
  const ids = q.eventid == null ? [] : (Array.isArray(q.eventid) ? q.eventid : [q.eventid]);
  return {
    kind: "queue", source: "queue generation", id: q.id, name: q.queuename ?? null,
    ...timing(q.queuestartdate, q.queueenddate, nowMs, q.lastregistrationdate),
    venue: q.venue ?? null, description: q.description ?? null, eventids: ids.map(refId).filter(Boolean),
  };
}

/** Pure projection. raw = { events[], parts: Map(path -> arena event), workshops[], queues[], names: Map } */
function project(raw, opts = {}) {
  const { limit, since, now } = parseOptions(opts);
  const nowMs = now.getTime();
  const fromMs = toMs(since) ?? nowMs;
  // filter is "calendarKind", not "kind": the router merges every tool's filters by name and events already owns kind (live|big)
  const kindFilter = opts.calendarKind ? String(opts.calendarKind).toLowerCase() : null;
  const names = raw.names || new Map(), parts = raw.parts || new Map();
  const all = [
    ...(raw.events || []).filter((e) => e.addtocalendar !== false).map((e) => projectEvent(e, parts, names, nowMs)),
    ...(raw.workshops || []).filter((w) => w.deleted !== true && w.showinapp === true).map((w) => projectWorkshop(w, names, nowMs)),
    ...(raw.queues || []).map((q) => projectQueue(q, nowMs)),
  ].filter((i) => { const e = toMs(i.end); return e == null || e >= fromMs; })
    .sort((a, b) => (a.start || "").localeCompare(b.start || ""));
  const rows = kindFilter ? all.filter((i) => i.kind === kindFilter) : all;
  const items = rows.slice(0, limit);
  const byKind = Object.fromEntries(KINDS.map((k) => [k, all.filter((i) => i.kind === k).length]));
  const next = rows.find((i) => !i.isOngoing) || null;
  const ongoing = rows.filter((i) => i.isOngoing);
  const day = (iso) => (iso ? iso.slice(0, 10) : "?");
  return envelope({
    now,
    summary: {
      headline: rows.length
        ? `${rows.length} upcoming calendar ${rows.length === 1 ? "entry" : "entries"} (${KINDS.map((k) => `${byKind[k]} ${k}`).join(", ")})` +
          (ongoing.length ? ` · ${ongoing.length} running now` : "") +
          (next ? ` · next: ${next.name || next.id} on ${day(next.start)}${next.venue || next.location ? ` (${next.venue || next.location})` : ""}` : "")
        : "No upcoming calendar entries.",
      nextEntry: next ? { kind: next.kind, id: next.id, name: next.name, start: next.start, venue: next.venue ?? next.location ?? null, daysUntil: next.daysUntil } : null,
      window: { from: new Date(fromMs).toISOString() },
      eligibilityApplied: false,
    },
    counts: { total: rows.length, returned: items.length, ongoing: ongoing.length, event: byKind.event, workshop: byKind.workshop, queue: byKind.queue },
    items,
  });
}

async function load(_profileid, opts = {}) {
  const { since, now } = parseOptions(opts);
  const from = since ? new Date(since) : now;
  const [events, workshops, queues] = await Promise.all([
    docsOf(C.EVENT_COLLECTION, (c) => c.where("end_date", ">=", from)).catch(() => []),
    docsOf(C.WORKSHOP_CALENDAR, (c) => c.where("enddate", ">=", from)).catch(() => []),
    docsOf(C.QUEUE_GENERATION, (c) => c.where("queueenddate", ">=", from)).catch(() => []),
  ]);
  if (!events.length && !workshops.length && !queues.length) return emptyEnvelope("No upcoming calendar entries.", now);
  const partPaths = events.flatMap((e) => (Array.isArray(e.arenaeventidlist) ? e.arenaeventidlist : []).map((id) => `arena events/${refId(id)}`));
  const parts = await getAllByRef(partPaths);
  const refs = [];
  for (const p of parts.values()) if (p) refs.push(p.productref);
  for (const e of events) for (const h of e.hosts || []) refs.push(typeof h === "string" ? `profile_data/${h}` : h);
  for (const w of workshops) { if (w.type) refs.push(`newusertags/${w.type}`); if (w.location) refs.push(`newusertags/${w.location}`); }
  const names = await getAllByRef(refs);
  return project({ events, parts, workshops, queues, names }, opts);
}

module.exports = Object.freeze({
  name: "calendar",
  description: "Upcoming entries from the StarLabs calendars (not the personal appointment calendar): events with their parts and products (event collection + arena events), workshop / campaign calendar entries shown in the app (workshopcampaigncalendar), and queue-based events (queue generation). Same for every participant — no eligibility filtering. Filter calendarKind=event|workshop|queue; since = window start (default now).",
  input_schema: withFilter("calendarKind", { type: "string", enum: [...KINDS] }),
  sources: [C.EVENT_COLLECTION.name, C.ARENA_EVENTS.name, C.WORKSHOP_CALENDAR.name, C.QUEUE_GENERATION.name, C.NEW_USER_TAGS.name, C.PRODUCTS.name, C.PROFILE.name],
  handler: (input, ctx = {}) => load(input.profileid, { ...input, now: ctx.now }),
  load, project, KINDS,
});
