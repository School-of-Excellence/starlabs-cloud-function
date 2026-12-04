/**
 * calendar — upcoming entries from every StarLabs calendar EXCEPT the personal appointment calendar
 * (/mycalendar = appointments; use the appointment tool). Entries are listed for everyone; each event PART
 * (arena events) also carries this participant's eligibility verdict from its `eligibility` config — see
 * ../eventEligibility.js (mirrors the Event Participation Confirmations screen). Workshop / queue entries
 * have no eligibility config.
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
 * Eligibility inputs: participant metadata, participantsproduct (status == null = owner), big cohorts
 *   (cohortid -> participantidlist), queue_token (tokenstatus active for the event = already in).
 */
const { C, docsOf, docById, getAllByRef } = require("../collection");
const { evaluatePart, VERDICTS } = require("../eventEligibility");
const {
  withFilter, envelope, emptyEnvelope, parseOptions,
  toIso, toMs, daysUntil, refId, refPath,
toDay,
} = require("../envelope");

const KINDS = Object.freeze(["event", "workshop", "queue"]);

/**
 * D1 (#12065): `until` = window end (a participant deadline). A plain date "YYYY-MM-DD" means the END of that day in
 * IST (23:59:59.999 IST); any other value is read as a timestamp. null when missing or unreadable.
 */
function untilMsOf(v) {
  if (v == null || v === "") return null;
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) { const ms = Date.parse(`${s}T23:59:59.999+05:30`); return Number.isFinite(ms) ? ms : null; }
  return toMs(v);
}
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

function projectEvent(ev, parts, names, nowMs, who) {
  const ids = Array.isArray(ev.arenaeventidlist) ? ev.arenaeventidlist : [];
  const list = ids.map((id) => parts.get(`arena events/${refId(id)}`)).filter((p) => p && p.delete !== true)
    .map((p) => {
      // a part already over (end, else start, before now) inside a still-running event: listed, but no verdict
      const pEnd = toMs(p.enddate ?? p.startdate);
      const isPast = pEnd != null && pEnd < nowMs;
      return {
        arenaeventid: p.id ?? p.docid ?? null, title: first(p.title, p.eventname), productref: refPath(p.productref), productname: nameOf(names.get(refPath(p.productref))),
        startdate: toIso(p.startdate), enddate: toIso(p.enddate), heroevent: p.heroevent === true, isPast,
        eligibility: who && !isPast ? evaluatePart(p, { ...who, activeInQueue: who.activeEventIds?.has(ev.id) ?? false }) : null,
      };
    })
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

/**
 * Pure projection. raw = { events[], parts: Map(path -> arena event), workshops[], queues[], names: Map,
 *   participant?: { profileid, pmd, ownedProductIds: Set, cohortMembers: Map(id -> Set), activeEventIds: Set } }
 * Without raw.participant no verdicts are computed (eligibilityApplied false).
 */
function project(raw, opts = {}) {
  const { limit, since, now } = parseOptions(opts);
  const nowMs = now.getTime();
  const fromMs = toMs(since) ?? nowMs;
  // filter is "calendarKind", not "kind": the router merges every tool's filters by name and events already owns kind (live|big)
  const kindFilter = opts.calendarKind ? String(opts.calendarKind).toLowerCase() : null;
  const names = raw.names || new Map(), parts = raw.parts || new Map();
  const all = [
    ...(raw.events || []).filter((e) => e.addtocalendar !== false).map((e) => projectEvent(e, parts, names, nowMs, raw.participant || null)),
    ...(raw.workshops || []).filter((w) => w.deleted !== true && w.showinapp === true).map((w) => projectWorkshop(w, names, nowMs)),
    ...(raw.queues || []).map((q) => projectQueue(q, nowMs)),
  ].filter((i) => { const e = toMs(i.end); return e == null || e >= fromMs; })
    .sort((a, b) => (a.start || "").localeCompare(b.start || ""));
  // D1: with `until`, keep what STARTS by then (undated kept); event parts starting after it are dropped;
  // endsByUntil says whether the entry is also over by then (can be finished before the deadline)
  const untilMs = untilMsOf(opts.until);
  if (untilMs != null) {
    const startsBy = (v) => { const s = toMs(v); return s == null || s <= untilMs; };
    for (let n = all.length - 1; n >= 0; n--) {
      const i = all[n];
      if (!startsBy(i.start)) { all.splice(n, 1); continue; }
      if (i.kind === "event") i.parts = i.parts.filter((p) => startsBy(p.startdate));
      const e = toMs(i.end);
      i.endsByUntil = e != null ? e <= untilMs : null;
    }
  }
  const rows = kindFilter ? all.filter((i) => i.kind === kindFilter) : all;
  const items = rows.slice(0, limit);
  const byKind = Object.fromEntries(KINDS.map((k) => [k, all.filter((i) => i.kind === k).length]));
  const next = rows.find((i) => !i.isOngoing) || null;
  const ongoing = rows.filter((i) => i.isOngoing);
  const day = (iso) => toDay(iso) ?? "?"; // IST day
  const who = raw.participant || null;
  const allParts = rows.filter((i) => i.kind === "event").flatMap((e) => e.parts.map((p) => ({ e, p })));
  const partRows = allParts.filter(({ p }) => !p.isPast); // eligibility only for parts still to come / running
  const byVerdict = who ? Object.fromEntries(VERDICTS.map((v) => [v, partRows.filter(({ p }) => p.eligibility?.verdict === v).length])) : null;
  const eligibleParts = who ? partRows.filter(({ p }) => p.eligibility?.verdict === "eligible")
    .map(({ e, p }) => ({ eventid: e.id, eventname: e.name, arenaeventid: p.arenaeventid, title: p.title, productname: p.productname, startdate: p.startdate, alreadyActiveInQueue: p.eligibility.alreadyActiveInQueue })) : [];
  const notConfigured = who ? partRows.filter(({ p }) => !p.eligibility?.config.configured).length : 0;
  return envelope({
    now,
    summary: {
      headline: rows.length
        ? `${rows.length} upcoming calendar ${rows.length === 1 ? "entry" : "entries"}${untilMs != null ? ` starting by ${toDay(new Date(untilMs))}` : ""} (${KINDS.map((k) => `${byKind[k]} ${k}`).join(", ")})` +
          (ongoing.length ? ` · ${ongoing.length} running now` : "") +
          (next ? ` · next: ${next.name || next.id} on ${day(next.start)}${next.venue || next.location ? ` (${next.venue || next.location})` : ""}` : "") +
          (who && partRows.length ? ` · eligible for ${eligibleParts.length} of ${partRows.length} event part${partRows.length === 1 ? "" : "s"}` : "")
        : untilMs != null ? `No calendar entries starting by ${toDay(new Date(untilMs))}.` : "No upcoming calendar entries.",
      nextEntry: next ? { kind: next.kind, id: next.id, name: next.name, start: next.start, venue: next.venue ?? next.location ?? null, daysUntil: next.daysUntil } : null,
      window: { from: new Date(fromMs).toISOString(), until: untilMs != null ? new Date(untilMs).toISOString() : null, untilIst: untilMs != null ? toDay(new Date(untilMs)) : null,
        rule: untilMs != null ? "entries (and event parts) that START by `until`; endsByUntil = also over by then" : null },
      eligibilityApplied: !!who,
      eligibility: who ? {
        participantFound: !!who.pmd, customerstatus: who.pmd?.customerstatus ?? null,
        journey: refId(who.pmd?.activejourney ?? who.pmd?.lastcompletedjourney ?? null),
        byVerdict, eligibleParts, partsWithoutConfig: notConfigured, pastPartsSkipped: allParts.length - partRows.length,
        rule: "mirrors Event Participation Confirmations participantBucket() — see eventEligibility.js",
      } : null,
    },
    counts: { total: rows.length, returned: items.length, ongoing: ongoing.length, ...(untilMs != null ? { endsByUntil: rows.filter((i) => i.endsByUntil === true).length } : {}), event: byKind.event, workshop: byKind.workshop, queue: byKind.queue },
    items,
  });
}

async function load(profileid, opts = {}) {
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
  const [names, participant] = await Promise.all([getAllByRef(refs), profileid ? loadParticipant(profileid, [...parts.values()]) : null]);
  return project({ events, parts, workshops, queues, names, participant }, opts);
}

/** What the eligibility rule needs about this participant. Only the cohorts the parts reference are read. */
async function loadParticipant(profileid, partDocs) {
  const cohortIds = [...new Set(partDocs.filter(Boolean).flatMap((p) => (Array.isArray(p.eligibility?.cohortid) ? p.eligibility.cohortid : []).map(refId)).filter(Boolean))];
  const chunks = [];
  for (let i = 0; i < cohortIds.length; i += 30) chunks.push(cohortIds.slice(i, i + 30));
  const [pmd, psp, tokens, cohorts] = await Promise.all([
    docById(C.PMD, profileid).catch(() => null),
    docsOf(C.PSP, (c) => c.where("profileid", "==", profileid)).catch(() => []),
    docsOf(C.QUEUE_TOKEN, (c) => c.where("profile_id", "==", profileid)).catch(() => []),
    Promise.all(chunks.map((ch) => docsOf(C.BIG_COHORTS, (c) => c.where("docid", "in", ch)).catch(() => []))).then((r) => r.flat()),
  ]);
  return {
    profileid, pmd: pmd || null,
    ownedProductIds: new Set(psp.filter((p) => p.status == null).map((p) => refId(p.productref)).filter(Boolean)),
    cohortMembers: new Map(cohorts.map((c) => [c.docid ?? c.id, new Set(Array.isArray(c.participantidlist) ? c.participantidlist.map(refId) : [])])),
    activeEventIds: new Set(tokens.filter((t) => String(t.tokenstatus ?? "").toLowerCase() === "active").map((t) => refId(t.queueref)).filter(Boolean)),
  };
}

module.exports = Object.freeze({
  name: "calendar",
  description: "Upcoming entries from the StarLabs calendars (not the personal appointment calendar): events with their parts and products (event collection + arena events), workshop / campaign calendar entries shown in the app (workshopcampaigncalendar), and queue-based events (queue generation). Entries are listed for everyone; every event part also carries THIS participant's eligibility verdict (eligible / upgrade / addon / continuity / not_eligible) from the part's eligibility config (journeys, cohorts, customer status, product consumption), with summary.eligibility.eligibleParts. Filter calendarKind=event|workshop|queue; since = window start (default now); until = window end (YYYY-MM-DD = end of that IST day): only entries / event parts starting by then, endsByUntil per entry.",
  input_schema: Object.freeze({
    ...withFilter("calendarKind", { type: "string", enum: [...KINDS] }),
    properties: {
      ...withFilter("calendarKind", { type: "string", enum: [...KINDS] }).properties,
      until: { type: "string", description: "Window end, e.g. a participant deadline. YYYY-MM-DD = end of that day in IST; keeps entries and event parts that START by then (endsByUntil = also over by then)." },
    },
  }),
  sources: [C.EVENT_COLLECTION.name, C.ARENA_EVENTS.name, C.WORKSHOP_CALENDAR.name, C.QUEUE_GENERATION.name, C.NEW_USER_TAGS.name, C.PRODUCTS.name, C.PROFILE.name, C.PMD.name, C.PSP.name, C.BIG_COHORTS.name, C.QUEUE_TOKEN.name],
  handler: (input, ctx = {}) => load(input.profileid, { ...input, now: ctx.now }),
  load, project, KINDS, untilMsOf, loadParticipant,
});
