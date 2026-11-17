/**
 * recommendation — personal and mode-based recommended playlists with per-video progress, plus
 * recommended procedures.
 *
 * Reads: participant metadata (playlist -> video-id map per type, written by RecommendedPlaylistTrigger_to_pmd)
 * · recommended mix playlist (profileid; list[], personalised, type, date) · content analytics (progress
 * per videoid) · episodes (titles) · procedure_recommend / procedures.
 * Playlist validity: `expiredate` (set on the Manage Recommended Playlist screen) -> isExpired /
 * daysLeft; playlists soft-deleted there (`delete: true`) are left out and only counted.
 */
const { C, docsOf, docById, getAllByRef, stripHidden } = require("../collection");
const {
  PARTICIPANT_INPUT_SCHEMA, envelope, emptyEnvelope, parseOptions,
  toIso, toMs, daysUntil, refId, refPath, plural, newestFirst, tally, tallyText,
} = require("../envelope");

const COMPLETE_RATIO = 0.9;

/** content analytics rows -> Map(videoid -> { totaltimespend, lastWatched }) */
function progressMap(rows) {
  const m = new Map();
  for (const r of rows || []) {
    const id = refId(r.videoid) || r.videoname;
    if (!id) continue;
    const cur = m.get(id) || { totaltimespend: 0, lastWatched: null };
    cur.totaltimespend += Number(r.totaltimespend) || 0;
    const t = toIso(r.logdate);
    if (t && (!cur.lastWatched || t > cur.lastWatched)) cur.lastWatched = t;
    m.set(id, cur);
  }
  return m;
}

function projectVideo(entry, progress, episodes) {
  const id = typeof entry === "string" ? entry : refId(entry?.id ?? entry?.videoid ?? entry?.ref);
  const ep = episodes.get(`episodes/${id}`) || null;
  const p = progress.get(id) || { totaltimespend: 0, lastWatched: null };
  const duration = Number(ep?.duration ?? entry?.duration) || null;
  const status = p.totaltimespend === 0 ? "notStarted" : duration && p.totaltimespend >= duration * COMPLETE_RATIO ? "completed" : "inProgress";
  return { videoid: id, title: entry?.title ?? ep?.title ?? null, type: entry?.type ?? (String(id).startsWith("sv_") ? "solarvoice" : "eiflixcontent"), totaltimespend: p.totaltimespend, lastWatched: p.lastWatched, status };
}

/** expiredate -> { expiredate, isExpired, daysLeft }; no expiredate = open-ended (isExpired false, daysLeft null). */
function validityOf(pl, now) {
  const exp = toMs(pl?.expiredate);
  if (exp == null) return { expiredate: null, isExpired: false, daysLeft: null };
  const isExpired = exp < now.getTime();
  return { expiredate: toIso(pl.expiredate), isExpired, daysLeft: isExpired ? 0 : daysUntil(new Date(exp), now) };
}

/**
 * What a playlist `list[]` entry points to. Curated playlists (Manage Recommended Playlist -> buffermix archive ->
 * fan-out) store CONTAINERS, not videos: eiflix -> series/{id}, solarvoice -> solar voice playlist/{id},
 * generalcontent -> content_urls/{id}. Older / mode playlists may hold episode ids directly ("video").
 */
const CONTAINER_PREFIX = Object.freeze([["series/", "series"], ["solar voice playlist/", "solarvoicePlaylist"], ["content_urls/", "content"]]);
const entryPath = (e) => (e && typeof e === "object" && typeof e.path === "string" ? e.path : null);
const containerKind = (path) => (path ? (CONTAINER_PREFIX.find(([p]) => path.startsWith(p)) || [])[1] ?? null : null);

function itemFrom(id, docPath, type, progress, docs) {
  const doc = docs.get(docPath) || null;
  const p = progress.get(id) || { totaltimespend: 0, lastWatched: null };
  const duration = Number(doc?.duration) || null;
  const status = p.totaltimespend === 0 ? "notStarted" : duration && p.totaltimespend >= duration * COMPLETE_RATIO ? "completed" : "inProgress";
  return { videoid: id, title: doc?.title ?? doc?.name ?? null, type, totaltimespend: p.totaltimespend, lastWatched: p.lastWatched, status };
}

/** One list entry -> { kind, path, name, exists, items[] } with every episode / track / content item inside it. */
function expandEntry(entry, progress, docs) {
  const path = entryPath(entry), kind = containerKind(path);
  const doc = path ? docs.get(path) : undefined;
  const exists = doc === undefined ? null : doc !== null;
  if (!kind) {
    const v = projectVideo(entry, progress, docs);
    return { kind: "video", path: path ?? (v.videoid ? `episodes/${v.videoid}` : null), name: v.title, exists, items: [v] };
  }
  if (kind === "content") {
    const v = itemFrom(refId(path), path, "generalcontent", progress, docs);
    return { kind, path, name: v.title, exists, items: [v] };
  }
  const items = (Array.isArray(doc?.sequence) ? doc.sequence : []).map((r) => {
    const id = refId(r);
    const leaf = kind === "series" ? `episodes/${id}` : (entryPath(r) ?? `solar voice audios/${id}`);
    return itemFrom(id, leaf, kind === "series" ? "eiflixcontent" : "solarvoice", progress, docs);
  }).filter((v) => v.videoid);
  return { kind, path, name: doc ? doc.seriesName ?? doc.name ?? doc.title ?? null : null, exists, items };
}

function projectPlaylist(pl, progress, episodes, now = new Date()) {
  const contents = (pl.list || []).map((e) => {
    const c = expandEntry(e, progress, episodes);
    const ct = tally(c.items, "status");
    return { ...c, counts: { items: c.items.length, completed: ct.completed || 0, inProgress: ct.inProgress || 0, notStarted: ct.notStarted || 0 },
      progressPct: c.items.length ? Math.round(((ct.completed || 0) / c.items.length) * 100) : 0 };
  });
  const videos = contents.flatMap((c) => c.items);
  const t = tally(videos, "status");
  const done = t.completed || 0;
  return {
    kind: pl.personalised === true ? "personal" : "modeBased",
    playlistid: pl.id, procedureid: null, title: pl.title ?? null, type: pl.type ?? null, mode: pl.mode ?? pl.participantmode ?? null,
    date: toIso(pl.date), ...validityOf(pl, now), bufferdocref: refPath(pl.bufferdocref), personalised: pl.personalised === true,
    progressPct: videos.length ? Math.round((done / videos.length) * 100) : 0,
    counts: { videos: videos.length, completed: done, inProgress: t.inProgress || 0, notStarted: t.notStarted || 0, contents: contents.length },
    contentNames: contents.map((c) => c.name).filter(Boolean),
    contents,
    videos,
  };
}

/**
 * Fetch everything playlist entries point to, in two getAll rounds: the containers (series / solar voice playlist /
 * content_urls) and direct episode ids, then the episodes / audios inside the containers. Map(path -> doc | null).
 */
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
  for (const [p, d] of first) {
    if (!d) continue;
    const kind = containerKind(p);
    for (const r of d.sequence || []) {
      const id = refId(r);
      if (id) leaves.add(kind === "series" ? `episodes/${id}` : (entryPath(r) ?? `solar voice audios/${id}`));
    }
  }
  const second = await getAllByRef([...leaves].slice(0, 800));
  return new Map([...first, ...second]);
}

function projectProcedure(pr, procedures) {
  const d = procedures.get(refPath(pr.procedureref)) || null;
  return {
    kind: "procedure", playlistid: null, procedureid: refId(pr.procedureref) ?? pr.procedureid ?? pr.id,
    title: d?.name ?? d?.title ?? pr.name ?? null, type: "procedure", mode: pr.mode ?? null, date: toIso(pr.date ?? pr.created ?? pr.recommendedAt),
    expiredate: null, isExpired: false, daysLeft: null, bufferdocref: null, personalised: false, progressPct: pr.completed === true ? 100 : 0,
    counts: { videos: 0, completed: 0, inProgress: 0, notStarted: 0 }, videos: [],
  };
}

/** Pure projection. raw = { pmd, playlists[], analytics[], episodes: Map, procedureRecs[], procedures: Map } */
function project(raw, opts = {}) {
  const { limit, now } = parseOptions(opts);
  const progress = progressMap(raw.analytics);
  const episodes = raw.episodes || new Map();
  const live = (raw.playlists || []).filter((p) => p.delete !== true);
  const deleted = (raw.playlists || []).length - live.length;
  const all = newestFirst([
    ...live.map((p) => projectPlaylist(p, progress, episodes, now)),
    ...(raw.procedureRecs || []).map((p) => projectProcedure(p, raw.procedures || new Map())),
  ], "date");
  const total = all.length;
  const items = all.slice(0, limit);
  const videos = all.flatMap((p) => p.videos);
  const tv = tally(videos, "status"), tk = tally(all, "kind");
  const latest = all.find((p) => p.kind !== "procedure") || null;
  const lastWatched = videos.filter((v) => v.lastWatched).sort((a, b) => b.lastWatched.localeCompare(a.lastWatched))[0] || null;
  const pls = all.filter((p) => p.kind !== "procedure");
  const expired = pls.filter((p) => p.isExpired).length;
  const expiring = pls.filter((p) => !p.isExpired && p.daysLeft != null).sort((a, b) => a.daysLeft - b.daysLeft)[0] || null;
  return envelope({
    now,
    summary: {
      headline: total
        ? `${plural(total, "recommendation")} (${tallyText(tk)}); ${plural(videos.length, "video")}: ${tallyText(tv)}` + (latest ? ` · latest "${latest.title || latest.playlistid}" ${latest.progressPct}% done${latest.isExpired ? ", expired " + latest.expiredate.slice(0, 10) : latest.daysLeft != null ? `, ${latest.daysLeft} days left` : ""}` : "") +
          (expired ? ` · ${expired} expired` : "")
        : "No recommendations on record for this profile.",
      latestPlaylistId: latest?.playlistid ?? null, latestPlaylistTitle: latest?.title ?? null, latestPlaylistDate: latest?.date ?? null,
      latestPlaylistExpiredate: latest?.expiredate ?? null, latestPlaylistIsExpired: latest ? latest.isExpired : null,
      nextExpiringPlaylist: expiring ? { playlistid: expiring.playlistid, title: expiring.title, expiredate: expiring.expiredate, daysLeft: expiring.daysLeft } : null,
      overallProgressPct: videos.length ? Math.round(((tv.completed || 0) / videos.length) * 100) : null,
      lastWatchedVideoid: lastWatched?.videoid ?? null, lastWatchedAt: lastWatched?.lastWatched ?? null,
    },
    counts: { total, personal: tk.personal || 0, modeBased: tk.modeBased || 0, procedures: tk.procedure || 0, expired, deleted, videos: videos.length, videosCompleted: tv.completed || 0, videosInProgress: tv.inProgress || 0, videosNotStarted: tv.notStarted || 0 },
    items,
  });
}

async function load(profileid, opts = {}) {
  const [pmd, playlists, analytics, procedureRecs] = await Promise.all([
    docById(C.PMD, profileid).then(stripHidden),
    docsOf(C.RECOMMENDED_PLAYLIST, (c) => c.where("profileid", "==", profileid)),
    docsOf(C.CONTENT_ANALYTICS, (c) => c.where("profileid", "==", profileid).orderBy("logdate", "desc").limit(1000)).catch(() => docsOf(C.CONTENT_ANALYTICS, (c) => c.where("profileid", "==", profileid).limit(1000))),
    docsOf(C.PROCEDURE_RECOMMEND, (c) => c.where("profileid", "==", profileid)).catch(() => []),
  ]);
  if (!playlists.length && !procedureRecs.length) return emptyEnvelope("No recommendations on record for this profile.", parseOptions(opts).now);
  const [episodes, procedures] = await Promise.all([
    loadPlaylistDocs(playlists.filter((p) => p.delete !== true)),
    getAllByRef(procedureRecs.map((p) => p.procedureref).filter(Boolean)),
  ]);
  return project({ pmd, playlists, analytics, episodes, procedureRecs, procedures }, opts);
}

module.exports = Object.freeze({
  name: "recommendation",
  description: "All recommended content — personal playlists and mode-based playlists — with per-video progress (notStarted | inProgress | completed) and validity (expiredate, isExpired, daysLeft; deleted playlists left out), plus recommended procedures. NOT for what they watched outside recommendations (use content).",
  input_schema: PARTICIPANT_INPUT_SCHEMA,
  sources: [C.PMD.name, C.RECOMMENDED_PLAYLIST.name, C.CONTENT_ANALYTICS.name, C.EPISODES.name, C.SERIES.name, C.SOLAR_VOICE_PLAYLIST.name, C.SOLAR_VOICE_AUDIOS.name, C.CONTENT_URLS.name, C.PROCEDURE_RECOMMEND.name, C.PROCEDURES.name],
  handler: (input, ctx = {}) => load(input.profileid, { ...input, now: ctx.now }),
  load, project, progressMap, projectPlaylist, validityOf, COMPLETE_RATIO, loadPlaylistDocs, expandEntry,
});
