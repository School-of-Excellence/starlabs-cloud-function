/**
 * participant360/progress.js — ONE progress model for every tool that reports viewing progress
 * (recommendation, eiflixAccess, journeyPlanning, contentLookup).
 *
 * Source rows: `content analytics` (written by the app on every view), fields as the admin Content Analytics screen
 * reads them (starlabs-angular content-analytics-v2.component.ts):
 *   videoid · totaltimespend (seconds spent; can exceed the runtime on a rewatch) · lastwatchedtime (position reached:
 *   seconds, or a Dart Duration string "0:12:34.567000") · totalruntime (item length) · status ("complete" once the
 *   viewer is within ~20 s of the end) · logdate
 *
 * Per item:
 *   completed  = status === "complete", OR time watched / position reached >= 90% of totalruntime
 *                (fallback runtime: episodes.duration)
 *   inProgress = anything watched or any position reached, not completed
 *   progressPct = furthest of (position reached, time watched) / runtime, capped at 100
 *   lastPosition = position (seconds) on the most recent view
 * All-time completed series: `participant content analytics/{profileid}.eiflixseries[]` (refs to series), the same
 * rollup the admin screen uses — the per-view rows are capped per call, the rollup is not.
 *
 * Curated playlist entries are containers (series / solar voice playlist / content_urls); expandEntry() turns each
 * into the items inside it.
 */
const { C, docById, getAllByRef } = require("./collection");
const { toIso, refId } = require("./envelope");

const COMPLETE_RATIO = 0.9;
/**
 * The admin screen ignores status "complete" on items shorter than this (the app flags short clips complete as
 * soon as they open). 0 = trust the flag on every item (operator rule, 2026-11-17); set to 60 to match the screen.
 */
const SHORT_ITEM_S = 0;

const num = (v) => { const n = typeof v === "number" ? v : parseFloat(v); return Number.isFinite(n) ? n : 0; };

/** "0:12:34.567000" (Dart Duration.toString) or "754" / 754 (seconds) -> seconds. */
function parsePosition(v) {
  if (v == null || v === "") return 0;
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  const s = String(v).trim();
  if (!s.includes(":")) return num(s);
  let secs = 0;
  for (const p of s.split(":")) secs = secs * 60 + (parseFloat(p) || 0);
  return secs;
}

/** content analytics rows -> Map(videoid -> aggregate across every view of that item). */
function progressMap(rows) {
  const m = new Map();
  for (const r of rows || []) {
    const id = refId(r.videoid) || r.videoname;
    if (!id) continue;
    const cur = m.get(id) || { totaltimespend: 0, lastWatched: null, lastPosition: null, furthestPosition: 0, runtime: null, completeFlag: false, views: 0 };
    cur.views += 1;
    cur.totaltimespend += num(r.totaltimespend);
    const t = toIso(r.logdate), pos = parsePosition(r.lastwatchedtime);
    if (t && (!cur.lastWatched || t > cur.lastWatched)) { cur.lastWatched = t; cur.lastPosition = pos; } else if (cur.lastPosition == null) cur.lastPosition = pos;
    cur.furthestPosition = Math.max(cur.furthestPosition, pos);
    const rt = num(r.totalruntime);
    if (rt > 0) cur.runtime = Math.max(cur.runtime || 0, rt);
    if (r.status === "complete") cur.completeFlag = true;
    m.set(id, cur);
  }
  return m;
}

/** Progress of one item from its aggregate (or nothing) + fallback runtime (episodes.duration). */
function itemProgress(p, fallbackRuntime) {
  const runtime = p?.runtime || num(fallbackRuntime) || null;
  const spent = p?.totaltimespend || 0, furthest = p?.furthestPosition || 0;
  const flag = !!p?.completeFlag && (!SHORT_ITEM_S || !runtime || runtime >= SHORT_ITEM_S);
  const byTime = !!runtime && (spent >= runtime * COMPLETE_RATIO || furthest >= runtime * COMPLETE_RATIO);
  const completed = flag || byTime;
  const started = spent > 0 || furthest > 0 || !!p?.completeFlag;
  return {
    status: completed ? "completed" : started ? "inProgress" : "notStarted",
    completed,
    progressPct: completed ? 100 : runtime ? Math.min(100, Math.round((Math.max(furthest, spent) / runtime) * 100)) : null,
    runtime, totaltimespend: spent, lastPosition: p?.lastPosition ?? null, furthestPosition: p ? furthest : null,
    lastWatched: p?.lastWatched ?? null, views: p?.views ?? 0,
  };
}

/** Item object used in every tool: { videoid, title, type, ...itemProgress }. docs: Map(path -> doc | null). */
function itemFor(id, docPath, type, progress, docs, titleOverride) {
  const doc = docPath ? docs.get(docPath) || null : null;
  return { videoid: id, title: titleOverride ?? doc?.title ?? doc?.name ?? null, type, ...itemProgress(progress.get(id), doc?.duration) };
}

/** Totals over items: counts + completed / started / average progress %. */
function summarize(items) {
  const total = items.length;
  const completed = items.filter((i) => i.status === "completed").length, inProgress = items.filter((i) => i.status === "inProgress").length;
  const known = items.filter((i) => i.progressPct != null);
  return {
    totalItems: total, completed, inProgress, notStarted: total - completed - inProgress,
    completedPct: total ? Math.round((completed / total) * 100) : 0,
    startedPct: total ? Math.round(((completed + inProgress) / total) * 100) : 0,
    averageProgressPct: known.length ? Math.round(known.reduce((a, i) => a + i.progressPct, 0) / known.length) : null,
    // only items actually started — an item opened with nothing watched is not "last watched"
    lastWatched: items.filter((i) => i.status !== "notStarted").map((i) => i.lastWatched).filter(Boolean).sort().pop() ?? null,
  };
}

/* ── curated playlist containers ─────────────────────────────────────────────────────────────── */
const CONTAINER_PREFIX = Object.freeze([["series/", "series"], ["solar voice playlist/", "solarvoicePlaylist"], ["content_urls/", "content"]]);
const TYPE_COLLECTION = Object.freeze({ eiflix: "series", solarvoice: "solar voice playlist", generalcontent: "content_urls" });
const entryPath = (e) => (e && typeof e === "object" && typeof e.path === "string" ? e.path : null);
const containerKind = (path) => (path ? (CONTAINER_PREFIX.find(([p]) => path.startsWith(p)) || [])[1] ?? null : null);

/** Leaf paths inside a container doc (series -> episodes, solar voice playlist -> audios). */
function leafPathsOf(kind, doc) {
  return (Array.isArray(doc?.sequence) ? doc.sequence : []).map((r) => {
    const id = refId(r);
    return id ? { id, path: kind === "series" ? `episodes/${id}` : (entryPath(r) ?? `solar voice audios/${id}`) } : null;
  }).filter(Boolean);
}

/**
 * One list entry -> { kind, path, name, exists, items[], progress }. Plain episode ids / {id, title} (older and
 * mode playlists) are a single "video". completedSeries: Set of series ids finished all-time (rollup).
 */
function expandEntry(entry, progress, docs, completedSeries = new Set()) {
  const path = entryPath(entry), kind = containerKind(path);
  const doc = path ? docs.get(path) : undefined;
  const exists = doc === undefined ? null : doc !== null;
  let items, name = null;
  if (!kind) {
    const id = typeof entry === "string" ? entry : refId(entry?.id ?? entry?.videoid ?? entry?.ref ?? path);
    const v = itemFor(id, `episodes/${id}`, entry?.type ?? (String(id).startsWith("sv_") ? "solarvoice" : "eiflixcontent"), progress, docs, entry?.title);
    items = id ? [v] : [];
    return { kind: "video", path: path ?? (id ? `episodes/${id}` : null), name: v.title, exists, completedAllTime: null, items, progress: summarize(items) };
  }
  if (kind === "content") {
    const v = itemFor(refId(path), path, "generalcontent", progress, docs);
    items = [v]; name = v.title;
  } else {
    items = leafPathsOf(kind, doc).map(({ id, path: p }) => itemFor(id, p, kind === "series" ? "eiflixcontent" : "solarvoice", progress, docs));
    name = doc ? doc.seriesName ?? doc.name ?? doc.title ?? null : null;
  }
  return { kind, path, name, exists, completedAllTime: kind === "series" ? completedSeries.has(refId(path)) : null, items, progress: summarize(items) };
}

/** Fetch what playlist entries point to: containers, then the episodes / audios inside them. Map(path -> doc|null). */
async function loadPlaylistDocs(playlists) {
  const containers = new Set(), leaves = new Set();
  for (const pl of playlists || []) for (const e of pl.list || []) {
    const p = entryPath(e);
    if (containerKind(p)) containers.add(p);
    else {
      const id = typeof e === "string" ? e : refId(e?.id ?? e?.videoid ?? e?.ref);
      if (id) leaves.add(`episodes/${id}`);
    }
  }
  const first = await getAllByRef([...containers].slice(0, 300));
  for (const [p, d] of first) if (d) for (const l of leafPathsOf(containerKind(p), d)) leaves.add(l.path);
  const second = await getAllByRef([...leaves].slice(0, 800));
  return new Map([...first, ...second]);
}

/** All-time completed series ids from the rollup. hasRollup false = no rollup doc (not the same as zero done). */
async function loadAllTimeSeries(profileid) {
  const d = await docById(C.PARTICIPANT_CONTENT_ANALYTICS, profileid).catch(() => null);
  return { hasRollup: !!d, ids: d ? (Array.isArray(d.eiflixseries) ? d.eiflixseries : []).map(refId).filter(Boolean) : [] };
}

module.exports = {
  COMPLETE_RATIO, SHORT_ITEM_S, TYPE_COLLECTION,
  parsePosition, progressMap, itemProgress, itemFor, summarize,
  entryPath, containerKind, leafPathsOf, expandEntry, loadPlaylistDocs, loadAllTimeSeries,
};
