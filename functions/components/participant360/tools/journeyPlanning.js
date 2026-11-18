/**
 * journeyPlanning — the participant's journey plan, month by month: which products are planned to
 * start (participantsproduct.tentativestart) and which content is planned (participantplanning),
 * with who last edited the plan, delivery progress per product, the last completed product and the
 * next planned one.
 *
 * Reads:
 *   participantsproduct — tentativestart (the plan date; written by the Journey Plan screen,
 *     journeyplan.component.ts:516), sequenceorder, status, statusdate, packageref, deliverytype.
 *   participantplanning — one doc per month, id `{profileid}_{MM}_{YYYY}`: solarvoice[] / eiflix[] /
 *     generalcontent[] ({ playlist ref, preferredday, preferredtime, completedcontent[],
 *     completedplaylist[] }), workshop[] refs, products[] refs, lasteditedon, lasteditedby (profileid).
 *     A month saved with nothing planned is DELETED, so "no doc" = nothing planned that month.
 *   participantdeliverysequence (doc id == profileid) — delivery steps of activated products.
 *   productToDeliverySequence — step template for products not activated yet (option matching
 *     deliverytype, else the last option — same rule as participantproduct.js).
 *   products / package / profile_data / playlist + workshop docs — names, one getAll.
 *
 * Months are computed in IST (UTC+5:30) because the Journey Plan screen buckets by the browser's
 * local month: 1 Aug 00:00 IST is stored as 31 Jul 18:30 UTC and must land in August.
 * WHO set a product's tentativestart is not stored (operator 2026-11-18: no new function). Writers (audit 2026-11-18):
 * coaches / admins in Angular — Journey Plan (journeyplan:518), Initiate on the delivery dashboard
 * (delivery-dashboard-clone:4064), journey product purchase (:974), participant delivery sequence (:502) — and the
 * participant in the Flutter onboarding planner (journeyProductPlanning.dart:164); bulk product jobs create it as null.
 * planLastEditedBy is the CONTENT plan's editor only.
 * Delivery date: participantsproduct.eventref -> its event / queue dates (deliveryDate, summary.nextDelivery).
 * completedcontent / completedplaylist only change when a coach saves the plan (not live progress).
 */
const { C, docsOf, docById, getAllByRef } = require("../collection");
const {
  PARTICIPANT_INPUT_SCHEMA, envelope, emptyEnvelope, parseOptions,
  toIso, toMs, refId, refPath, plural, sinceFilter,
} = require("../envelope");
const { ACTIVE_STATUSES } = require("./activeProduct");
const P = require("../progress");

const IST_OFFSET_MS = 330 * 60 * 1000;
const CONTENT_KINDS = Object.freeze(["solarvoice", "eiflix", "generalcontent"]);
const first = (...vals) => vals.find((v) => v != null && v !== "") ?? null;

/** "YYYY-MM" of a Timestamp / Date / ISO in IST, or null. */
function monthKeyOf(v) {
  const ms = toMs(v);
  if (ms == null) return null;
  const d = new Date(ms + IST_OFFSET_MS);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** participantplanning month: from the doc id `{profileid}_{MM}_{YYYY}`, else monthstartdate. */
function planningMonthOf(p) {
  const m = /_(\d{2})_(\d{4})$/.exec(String(p?.id ?? p?.docid ?? ""));
  return m ? `${m[2]}-${m[1]}` : monthKeyOf(p?.monthstartdate);
}

/** ISO of the first instant of an IST month "YYYY-MM". */
function monthStartIso(key) {
  const [y, m] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1) - IST_OFFSET_MS).toISOString();
}

function statusDatesOf(v) {
  if (v == null || typeof v !== "object" || typeof v.toDate === "function" || v instanceof Date || typeof v.seconds === "number") return {};
  const out = {};
  for (const [k, t] of Object.entries(v)) out[k] = toIso(t);
  return out;
}

const nameOfDoc = (d) => (d ? first(d.product, d.package, d.name, d.title, d.playlistname, d.seriesname, d.series, d.workshopname) : null);

/** Delivery position: activated products from participantdeliverysequence, others from the template. */
function deliveryOf(psp, seqDoc, templates) {
  const entry = (Array.isArray(seqDoc?.products) ? seqDoc.products : []).find((s) => s.participantproductid === psp.id) || null;
  // same key fallbacks as activeProduct.js (delivery[] on starlabs-test; sequence[] / deliverysequence[] on older docs)
  const steps = [entry?.delivery, entry?.sequence, entry?.deliverysequence].find((a) => Array.isArray(a) && a.length) || [];
  if (steps.length) {
    const done = steps.filter((s) => String(s?.status ?? "").toLowerCase() === "completed").length;
    const cur = steps.find((s) => String(s?.status ?? "").toLowerCase() !== "completed") || null;
    return { source: "participantdeliverysequence", completedSteps: done, totalSteps: steps.length, currentStep: cur ? first(cur.label, cur.type) : null, currentStepStatus: cur ? cur.status ?? null : null };
  }
  const tpl = (templates || []).find((t) => refPath(t.product) === refPath(psp.productref)) || null;
  const options = Array.isArray(tpl?.deliveryoptions) ? tpl.deliveryoptions : [];
  const opt = (psp.deliverytype != null ? options.find((o) => o?.deliverytype === psp.deliverytype) : null) || options[options.length - 1] || null;
  const seq = Array.isArray(opt?.deliverysequence) ? opt.deliverysequence : [];
  return { source: seq.length ? "productToDeliverySequence" : null, completedSteps: 0, totalSteps: seq.length || null, currentStep: seq[0] ? first(seq[0].label, refPath(seq[0].activity)) : null, currentStepStatus: null };
}

/**
 * Exact delivery date of a product delivered through an event or a queue: participantsproduct.eventref points to its
 * `event collection` doc (start_date / end_date) or `queue generation` doc (queuestartdate / queueenddate) — the same
 * dates participantproduct.js uses for the event / fieldwork / queue deliverable. null = not event-based (plan month only).
 */
function deliveryDateOf(psp, names) {
  const path = refPath(psp.eventref);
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

function projectProduct(psp, names, seqDoc, templates, nowMs) {
  const statusdates = statusDatesOf(psp.statusdate);
  const raw = psp.status ?? null;
  const tentative = toIso(psp.tentativestart);
  const planMonth = monthKeyOf(psp.tentativestart);
  const startedAt = statusdates.initiated ?? statusdates.ongoing ?? null;
  const deliveryDate = deliveryDateOf(psp, names);
  // Approving an event / queue sets eventref but never updates tentativestart, so the plan month can go stale.
  // true = event starts in the planned month · false = it does not · null = no plan month or no event date to compare
  const eventMonth = deliveryDate?.start ? monthKeyOf(deliveryDate.start) : null;
  const planMatchesEvent = planMonth && eventMonth ? planMonth === eventMonth : null;
  // THE date to use for this product (operator rule 2026-11-18):
  //   approved for an event / queue (eventref with dates) -> the event's start / end;
  //   not tied to an event                                -> the plan month (tentativestart);
  //   plan month differs from the event                   -> trust the event, the plan month is outdated.
  const effectiveDelivery = eventMonth
    ? { source: "event", month: eventMonth, start: deliveryDate.start, end: deliveryDate.end, eventname: deliveryDate.eventname,
      planOutdated: planMatchesEvent === false,
      note: planMatchesEvent === false ? `planned ${planMonth}, but the event is ${eventMonth} — use the event dates` : null }
    : planMonth
      ? { source: "planMonth", month: planMonth, start: null, end: null, eventname: null, planOutdated: false,
        note: "not tied to an event yet — month only" }
      : { source: null, month: null, start: null, end: null, eventname: null, planOutdated: false, note: "not planned" };
  // overdue = not started and its effective date has passed (an event still to come is not overdue)
  const overdueRef = effectiveDelivery.source === "event" ? effectiveDelivery.end ?? effectiveDelivery.start : tentative;
  return {
    participantproductid: psp.id, productref: refPath(psp.productref), productname: nameOfDoc(names.get(refPath(psp.productref))),
    packageref: refPath(psp.packageref), packagename: nameOfDoc(names.get(refPath(psp.packageref))),
    sequenceorder: psp.sequenceorder ?? null, tentativestart: tentative, planMonth,
    // the participant's own preferred date, picked in the app (breakthroughs-flutter Main Screen/homeContent.dart);
    // the mode engine (participantmode.js) turns it into Early Preparation / Preparation / Priority — see the mode tool
    participanttentativedate: toIso(psp.participanttentativedate),
    deliveryDate, eventMonth, planMatchesEvent, effectiveDelivery,
    status: raw, statusdates,
    startedOnPlan: startedAt && planMonth ? monthKeyOf(startedAt) === planMonth : null,
    isOverdue: raw == null && overdueRef != null && toMs(overdueRef) < nowMs,
    delivery: deliveryOf(psp, seqDoc, templates),
  };
}

/**
 * Item ids of one planned content entry:
 *   solarvoice     -> `solar voice playlist` doc .sequence[] (refs to the audio items)
 *   eiflix         -> `series` doc .sequence[] (refs to episodes)
 *   generalcontent -> the `content_urls` doc itself (one item)
 */
function itemIdsOf(kind, path, names) {
  if (!path) return [];
  if (kind === "generalcontent") return [refId(path)];
  const seq = names.get(path)?.sequence;
  return Array.isArray(seq) ? seq.map(refId).filter(Boolean) : [];
}

/** Leaf items of a planned entry: series -> episodes, solar voice playlist -> audios, content_urls -> itself. */
function leavesOf(kind, path, docs) {
  if (!path) return [];
  if (kind === "generalcontent") return [{ id: refId(path), path }];
  return P.leafPathsOf(kind === "eiflix" ? "series" : "solarvoicePlaylist", docs.get(path));
}

/**
 * LIVE progress from `content analytics` (shared model, ../progress.js), so it no longer depends on a coach
 * re-saving the plan: per item completed / inProgress / notStarted, progress %, last position; per entry the totals,
 * how many were watched in the planned month, and (EiFlix) whether the series is complete all-time (rollup).
 */
function liveProgressOf(kind, path, ctx, monthKey) {
  const type = kind === "eiflix" ? "eiflixcontent" : kind === "solarvoice" ? "solarvoice" : "generalcontent";
  const items = leavesOf(kind, path, ctx.docs).map((l) => P.itemFor(l.id, l.path, type, ctx.progress, ctx.docs));
  const s = P.summarize(items);
  return {
    totalItems: s.totalItems, watched: s.completed + s.inProgress, completed: s.completed, inProgress: s.inProgress, notStarted: s.notStarted,
    pct: s.startedPct, completedPct: s.completedPct, averageProgressPct: s.averageProgressPct, lastWatched: s.lastWatched,
    watchedInPlannedMonth: items.filter((i) => i.status !== "notStarted" && (ctx.viewMonths.get(i.videoid) || new Set()).has(monthKey)).length,
    completedAllTime: kind === "eiflix" ? ctx.completedSeries.has(refId(path)) : null,
    items,
  };
}

function projectContent(entry, names, kind, ctx, monthKey) {
  const path = refPath(entry?.playlist);
  return {
    playlist: path, name: nameOfDoc(names.get(path)),
    preferredday: entry?.preferredday ?? null, preferredtime: entry?.preferredtime ?? null,
    // as of the last time a coach saved the plan (NOT live) — kept for comparison
    completedcontent: Array.isArray(entry?.completedcontent) ? entry.completedcontent.length : 0,
    completedplaylist: Array.isArray(entry?.completedplaylist) ? entry.completedplaylist.length : 0,
    liveProgress: liveProgressOf(kind, path, ctx, monthKey),
  };
}

function editorOf(id, names) {
  if (!id) return null;
  const pid = refId(id) ?? String(id);
  const d = names.get(`profile_data/${pid}`);
  return { profileid: pid, name: d ? d.name ?? null : null };
}

/** Pure projection. raw = { psps[], plans[], sequence, templates[], names: Map(path -> doc) } */
function project(raw, opts = {}) {
  const { limit, since, now } = parseOptions(opts);
  const names = raw.names || new Map();
  const nowMs = now.getTime();
  // live viewing data for plan progress: videoid -> total time / last watched, and the IST months it was viewed in
  const viewMonths = new Map();
  for (const r of raw.analytics || []) {
    const id = refId(r.videoid), mk = monthKeyOf(r.logdate);
    if (!id || !mk || !(Number(r.totaltimespend) > 0)) continue;
    viewMonths.set(id, (viewMonths.get(id) || new Set()).add(mk));
  }
  const ctx = { progress: P.progressMap(raw.analytics), viewMonths, docs: new Map([...names, ...(raw.episodes || new Map())]), completedSeries: new Set(raw.allTime?.ids || []) };
  const thisMonth = monthKeyOf(now);
  const products = (raw.psps || []).map((p) => projectProduct(p, names, raw.sequence, raw.templates, nowMs))
    .sort((a, b) => (a.sequenceorder ?? 99) - (b.sequenceorder ?? 99));

  const months = new Map();
  const monthFor = (key) => {
    if (!months.has(key)) {
      months.set(key, { kind: "month", month: key, monthstart: monthStartIso(key), planningid: null, lasteditedon: null, lasteditedby: null,
        isPast: key < thisMonth, isCurrent: key === thisMonth, products: [], content: null, counts: null });
    }
    return months.get(key);
  };
  // a product sits in the month of its EFFECTIVE date: the event month when approved for an event, else the plan month
  for (const p of products) if (p.effectiveDelivery.month) monthFor(p.effectiveDelivery.month).products.push(p);
  for (const plan of raw.plans || []) {
    const key = planningMonthOf(plan);
    if (!key) continue;
    const m = monthFor(key);
    m.planningid = plan.id ?? null;
    m.lasteditedon = toIso(plan.lasteditedon);
    m.lasteditedby = editorOf(plan.lasteditedby, names);
    m.content = Object.fromEntries(CONTENT_KINDS.map((k) => [k, (Array.isArray(plan[k]) ? plan[k] : []).map((e) => projectContent(e, names, k, ctx, key))]));
    m.content.workshop = (Array.isArray(plan.workshop) ? plan.workshop : []).map((w) => ({ ref: refPath(w), name: nameOfDoc(names.get(refPath(w))) }));
  }
  for (const m of months.values()) {
    m.counts = { products: m.products.length, ...Object.fromEntries([...CONTENT_KINDS, "workshop"].map((k) => [k, m.content ? m.content[k].length : 0])) };
    const entries = m.content ? CONTENT_KINDS.flatMap((k) => m.content[k]) : [];
    const total = entries.reduce((a, e) => a + e.liveProgress.totalItems, 0), watched = entries.reduce((a, e) => a + e.liveProgress.watched, 0);
    const allItems = entries.flatMap((e) => e.liveProgress.items);
    const s = P.summarize(allItems);
    m.contentProgress = entries.length ? {
      totalItems: total, watched, pct: total ? Math.round((watched / total) * 100) : 0, watchedInPlannedMonth: entries.reduce((a, e) => a + e.liveProgress.watchedInPlannedMonth, 0),
      completed: s.completed, inProgress: s.inProgress, notStarted: s.notStarted, completedPct: s.completedPct, averageProgressPct: s.averageProgressPct,
    } : null;
  }

  const allMonths = [...months.values()].sort((a, b) => b.month.localeCompare(a.month));
  const keys = allMonths.map((m) => m.month);
  const planStatus = !keys.length ? "none" : keys.some((k) => k >= thisMonth) ? "current" : "expired";
  const edited = allMonths.filter((m) => m.lasteditedon).sort((a, b) => b.lasteditedon.localeCompare(a.lasteditedon))[0] || null;
  const completed = products.filter((p) => p.status === "completed")
    .sort((a, b) => (b.statusdates.completed || "").localeCompare(a.statusdates.completed || ""))[0] || null;
  // effective date still to come: an event not yet over, or (no event) a planned date not yet passed
  const upcoming = (p) => (p.effectiveDelivery.source === "event"
    ? toMs(p.effectiveDelivery.end ?? p.effectiveDelivery.start) >= nowMs
    : p.effectiveDelivery.source === "planMonth" && toMs(p.tentativestart) >= nowMs); // same edge as isOverdue
  const sortKey = (p) => (p.effectiveDelivery.source === "event" ? p.effectiveDelivery.start : monthStartIso(p.effectiveDelivery.month));
  const byDate = (a, b) => sortKey(a).localeCompare(sortKey(b));
  const next = products.filter((p) => p.status == null && upcoming(p)).sort(byDate)[0] || null;
  let active = null;
  for (const st of ACTIVE_STATUSES) { active = products.find((p) => p.status === st) || null; if (active) break; }
  const unplanned = products.filter((p) => p.status == null && !p.effectiveDelivery.source).length;
  const cur = months.get(thisMonth) || null;
  // next delivery: the earliest not-completed product by its EFFECTIVE date — event dates when approved for an event
  // (exact days, plan month ignored if it disagrees), else the plan month
  const nd = products.filter((p) => p.status !== "completed" && upcoming(p)).sort(byDate)[0] || null;
  const nextDelivery = nd ? {
    participantproductid: nd.participantproductid, productname: nd.productname, status: nd.status,
    dateSource: nd.effectiveDelivery.source, deliveryDate: nd.effectiveDelivery.source === "event" ? nd.deliveryDate : null,
    month: nd.effectiveDelivery.month, planMonth: nd.planMonth, planOutdated: nd.effectiveDelivery.planOutdated, note: nd.effectiveDelivery.note,
  } : null;

  const label = (m) => {
    const parts = [];
    if (m.products.length) parts.push(m.products.map((p) => p.productname || p.productref).join(", "));
    for (const k of CONTENT_KINDS) if (m.counts[k]) parts.push(k);
    if (m.counts.workshop) parts.push("workshop");
    return parts.join(", ") || "nothing";
  };
  const day = (iso) => (iso ? iso.slice(0, 10) : "?");
  const head = [];
  if (planStatus === "none") head.push("No journey plan on record");
  else {
    if (edited) head.push(`Plan last updated ${day(edited.lasteditedon)}${edited.lasteditedby?.name ? ` by ${edited.lasteditedby.name}` : ""}`);
    const asc = [...allMonths].reverse();
    head.push(`${asc[0].month}${asc.length > 1 ? ` – ${asc[asc.length - 1].month}` : ""}: ${asc.map((m) => `${m.month} ${label(m)}`).join("; ")}`);
    if (planStatus === "expired") head.push(`no plan from ${thisMonth}`);
  }
  if (active) head.push(`active: ${active.productname || active.productref} (${active.status})`);
  if (completed) head.push(`last completed: ${completed.productname || completed.productref} (${day(completed.statusdates.completed)})`);
  if (next) head.push(`next planned: ${next.productname || next.productref} (${next.effectiveDelivery.source === "event" ? `event ${day(next.effectiveDelivery.start)}` : next.effectiveDelivery.month})`);
  if (nextDelivery?.dateSource === "event") head.push(`next delivery: ${nextDelivery.productname || nextDelivery.participantproductid} at ${nextDelivery.deliveryDate.eventname || "event"} ${day(nextDelivery.deliveryDate.start)}–${day(nextDelivery.deliveryDate.end)}`);
  if (unplanned) head.push(`${plural(unplanned, "product")} not planned`);
  const planEventMismatch = products.filter((p) => p.planMatchesEvent === false && p.status !== "completed");
  if (planEventMismatch.length) head.push(`plan ≠ event: ${planEventMismatch.map((p) => `${p.productname || p.participantproductid} planned ${p.planMonth}, event ${p.eventMonth}`).join("; ")}`);

  const total = allMonths.length;
  const items = sinceFilter(allMonths, "monthstart", since).slice(0, limit);
  const brief = (p) => (p ? { participantproductid: p.participantproductid, productname: p.productname, status: p.status, tentativestart: p.tentativestart, effectiveDelivery: p.effectiveDelivery } : null);
  return envelope({
    now,
    summary: {
      headline: head.join(" · "),
      planStatus,
      planLastEditedOn: edited?.lasteditedon ?? null, planLastEditedBy: edited?.lasteditedby ?? null,
      firstPlannedMonth: keys.length ? keys[keys.length - 1] : null, lastPlannedMonth: keys.length ? keys[0] : null,
      currentMonth: cur ? { month: cur.month, products: cur.products.map((p) => p.productname || p.productref), counts: cur.counts, contentProgress: cur.contentProgress } : null,
      nextPlannedProduct: brief(next),
      nextDelivery, // exact day when the product is delivered through an event / queue (eventref), else the plan month
      // not-completed products whose event (eventref) is in a different month than their plan (tentativestart)
      planEventMismatch: planEventMismatch.map((p) => ({ participantproductid: p.participantproductid, productname: p.productname, status: p.status,
        planMonth: p.planMonth, eventMonth: p.eventMonth, eventname: p.deliveryDate?.eventname ?? null, eventStart: p.deliveryDate?.start ?? null })),
      lastCompletedProduct: completed ? { participantproductid: completed.participantproductid, productname: completed.productname, completedAt: completed.statusdates.completed ?? null } : null,
      activeProduct: active ? { participantproductid: active.participantproductid, productname: active.productname, status: active.status } : null,
      unplannedProducts: unplanned,
      participantTentativeDates: products.filter((p) => p.participanttentativedate).length,
    },
    counts: {
      total, returned: items.length,
      pastMonths: allMonths.filter((m) => m.isPast).length, currentAndFutureMonths: allMonths.filter((m) => !m.isPast).length,
      plannedProducts: products.filter((p) => p.tentativestart).length,
      productsCompleted: products.filter((p) => p.status === "completed").length,
      productsActive: products.filter((p) => ACTIVE_STATUSES.includes(p.status)).length,
      productsNotStarted: products.filter((p) => p.status == null).length,
      overdueProducts: products.filter((p) => p.isOverdue).length,
      planEventMismatch: planEventMismatch.length,
      unplannedProducts: unplanned,
    },
    items,
  });
}

async function load(profileid, opts = {}) {
  const [psps, sequence, plans, analytics] = await Promise.all([
    docsOf(C.PSP, (c) => c.where("profileid", "==", profileid)),
    docById(C.DELIVERY_SEQUENCE, profileid),
    docsOf(C.PARTICIPANT_PLANNING, (c) => c.where("profileid", "==", profileid)).catch(() => []),
    docsOf(C.CONTENT_ANALYTICS, (c) => c.where("profileid", "==", profileid).orderBy("logdate", "desc").limit(1000))
      .catch(() => docsOf(C.CONTENT_ANALYTICS, (c) => c.where("profileid", "==", profileid).limit(1000))).catch(() => []),
  ]);
  if (!psps.length && !plans.length) return emptyEnvelope("No journey plan or products on record for this profile.", parseOptions(opts).now);
  // templates only for products whose steps are not in participantdeliverysequence yet
  const activated = new Set((Array.isArray(sequence?.products) ? sequence.products : [])
    .filter((s) => [s.delivery, s.sequence, s.deliverysequence].some((a) => Array.isArray(a) && a.length)).map((s) => s.participantproductid));
  const tplRefs = [...new Map(psps.filter((p) => !activated.has(p.id) && p.productref).map((p) => [refPath(p.productref), p.productref])).values()];
  const refs = [];
  for (const p of psps) refs.push(p.productref, p.packageref, p.eventref); // eventref -> exact delivery date
  for (const plan of plans) {
    for (const k of CONTENT_KINDS) for (const e of plan[k] || []) refs.push(e?.playlist);
    for (const w of plan.workshop || []) refs.push(w);
    if (plan.lasteditedby) refs.push(`profile_data/${refId(plan.lasteditedby) ?? plan.lasteditedby}`);
  }
  const [templateLists, names] = await Promise.all([
    Promise.all(tplRefs.map((ref) => docsOf(C.PRODUCT_TO_SEQUENCE, (c) => c.where("product", "==", ref)).catch(() => []))),
    getAllByRef(refs),
  ]);
  // every planned episode / Solar Voice track (titles + runtime fallback for "completed") and the all-time rollup
  const leafPaths = new Set();
  for (const plan of plans) for (const k of ["eiflix", "solarvoice"]) for (const e of plan[k] || []) for (const l of leavesOf(k, refPath(e?.playlist), names)) leafPaths.add(l.path);
  const [episodes, allTime] = await Promise.all([getAllByRef([...leafPaths].slice(0, 800)), P.loadAllTimeSeries(profileid)]);
  return project({ psps, plans, sequence, templates: templateLists.flat(), names, analytics, episodes, allTime }, opts);
}

module.exports = Object.freeze({
  name: "journeyPlanning",
  description: "The participant's journey plan month by month: products planned to start (tentativestart) with status, delivery progress and whether they started on plan, plus the content planned per month (Solar Voice, EiFlix, general content, workshops) with who last edited the plan and when. Summary: planStatus current | expired | none, last completed product, next planned product, active product.",
  input_schema: PARTICIPANT_INPUT_SCHEMA,
  sources: [C.PSP.name, C.PARTICIPANT_PLANNING.name, C.CONTENT_ANALYTICS.name, C.PARTICIPANT_CONTENT_ANALYTICS.name, C.EPISODES.name, C.SOLAR_VOICE_AUDIOS.name, C.DELIVERY_SEQUENCE.name, C.PRODUCT_TO_SEQUENCE.name, C.PRODUCTS.name, C.PACKAGE.name, C.PROFILE.name],
  handler: (input, ctx = {}) => load(input.profileid, { ...input, now: ctx.now }),
  load, project, monthKeyOf, planningMonthOf, deliveryOf,
});
