/**
 * recommendation — personal and mode-based recommended playlists with what is inside each and the progress on
 * every item, plus recommended procedures.
 *
 * Reads: participant metadata · recommended mix playlist (profileid; list[], personalised, type, date, expiredate,
 * delete) · content analytics + participant content analytics (progress, see ../progress.js) · series / solar voice
 * playlist / content_urls / episodes / solar voice audios (what list entries point to) · procedure_recommend / procedures.
 * Playlist validity: `expiredate` (Manage Recommended Playlist) -> isExpired / daysLeft; `delete: true` left out.
 * Progress per item (one shared model, ../progress.js): completed = status "complete" or >= 90% of totalruntime
 * (fallback episodes.duration) watched / reached; progressPct; lastPosition.
 */
const { C, docsOf, docById, getAllByRef, stripHidden } = require("../collection");
const {
  PARTICIPANT_INPUT_SCHEMA, envelope, emptyEnvelope, parseOptions,
  toIso, toMs, daysUntil, refId, refPath, plural, newestFirst, tally, tallyText,
} = require("../envelope");
const P = require("../progress");

/** expiredate -> { expiredate, isExpired, daysLeft }; no expiredate = open-ended (isExpired false, daysLeft null). */
function validityOf(pl, now) {
  const exp = toMs(pl?.expiredate);
  if (exp == null) return { expiredate: null, isExpired: false, daysLeft: null };
  const isExpired = exp < now.getTime();
  return { expiredate: toIso(pl.expiredate), isExpired, daysLeft: isExpired ? 0 : daysUntil(new Date(exp), now) };
}

/** Playlist -> contents[] (one per list entry, with items inside) + totals. completedSeries: all-time rollup ids. */
function projectPlaylist(pl, progress, docs, now = new Date(), completedSeries = new Set()) {
  const contents = (pl.list || []).map((e) => {
    const c = P.expandEntry(e, progress, docs, completedSeries);
    const s = c.progress;
    return { ...c, counts: { items: s.totalItems, completed: s.completed, inProgress: s.inProgress, notStarted: s.notStarted }, progressPct: s.completedPct, averageProgressPct: s.averageProgressPct };
  });
  const videos = contents.flatMap((c) => c.items);
  const s = P.summarize(videos);
  return {
    kind: pl.personalised === true ? "personal" : "modeBased",
    playlistid: pl.id, procedureid: null, title: pl.title ?? null, type: pl.type ?? null, mode: pl.mode ?? pl.participantmode ?? null,
    date: toIso(pl.date), ...validityOf(pl, now), bufferdocref: refPath(pl.bufferdocref), personalised: pl.personalised === true,
    progressPct: s.completedPct, startedPct: s.startedPct, averageProgressPct: s.averageProgressPct, lastWatched: s.lastWatched,
    counts: { videos: s.totalItems, completed: s.completed, inProgress: s.inProgress, notStarted: s.notStarted, contents: contents.length },
    contentNames: contents.map((c) => c.name).filter(Boolean),
    contents,
    videos,
  };
}

function projectProcedure(pr, procedures) {
  const d = procedures.get(refPath(pr.procedureref)) || null;
  return {
    kind: "procedure", playlistid: null, procedureid: refId(pr.procedureref) ?? pr.procedureid ?? pr.id,
    title: d?.name ?? d?.title ?? pr.name ?? null, type: "procedure", mode: pr.mode ?? null, date: toIso(pr.date ?? pr.created ?? pr.recommendedAt),
    expiredate: null, isExpired: false, daysLeft: null, bufferdocref: null, personalised: false,
    progressPct: pr.completed === true ? 100 : 0, startedPct: pr.completed === true ? 100 : 0, averageProgressPct: null, lastWatched: null,
    counts: { videos: 0, completed: 0, inProgress: 0, notStarted: 0 }, contentNames: [], contents: [], videos: [],
  };
}

/** Pure projection. raw = { pmd, playlists[], analytics[], episodes: Map(path -> doc), procedureRecs[], procedures: Map, allTime? } */
function project(raw, opts = {}) {
  const { limit, now } = parseOptions(opts);
  const progress = P.progressMap(raw.analytics);
  const docs = raw.episodes || new Map();
  const completedSeries = new Set(raw.allTime?.ids || []);
  const live = (raw.playlists || []).filter((p) => p.delete !== true);
  const deleted = (raw.playlists || []).length - live.length;
  const all = newestFirst([
    ...live.map((p) => projectPlaylist(p, progress, docs, now, completedSeries)),
    ...(raw.procedureRecs || []).map((p) => projectProcedure(p, raw.procedures || new Map())),
  ], "date");
  const total = all.length;
  const items = all.slice(0, limit);
  const videos = all.flatMap((p) => p.videos);
  const sv = P.summarize(videos);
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
        ? `${plural(total, "recommendation")} (${tallyText(tk)}); ${plural(videos.length, "video")}: ${tallyText(tv)}` +
          (latest ? ` · latest "${latest.title || latest.playlistid}" ${latest.progressPct}% done, ${latest.startedPct}% started${latest.averageProgressPct != null ? `, avg ${latest.averageProgressPct}% through` : ""}${latest.isExpired ? ", expired " + latest.expiredate.slice(0, 10) : latest.daysLeft != null ? `, ${latest.daysLeft} days left` : ""}` : "") +
          (expired ? ` · ${expired} expired` : "")
        : "No recommendations on record for this profile.",
      latestPlaylistId: latest?.playlistid ?? null, latestPlaylistTitle: latest?.title ?? null, latestPlaylistDate: latest?.date ?? null,
      latestPlaylistExpiredate: latest?.expiredate ?? null, latestPlaylistIsExpired: latest ? latest.isExpired : null,
      nextExpiringPlaylist: expiring ? { playlistid: expiring.playlistid, title: expiring.title, expiredate: expiring.expiredate, daysLeft: expiring.daysLeft } : null,
      overallProgressPct: videos.length ? sv.completedPct : null, overallStartedPct: videos.length ? sv.startedPct : null, overallAverageProgressPct: sv.averageProgressPct,
      lastWatchedVideoid: lastWatched?.videoid ?? null, lastWatchedAt: lastWatched?.lastWatched ?? null, lastWatchedPosition: lastWatched?.lastPosition ?? null,
      allTimeCompletedSeries: raw.allTime ? raw.allTime.ids.length : null,
    },
    counts: { total, personal: tk.personal || 0, modeBased: tk.modeBased || 0, procedures: tk.procedure || 0, expired, deleted, videos: videos.length, videosCompleted: sv.completed, videosInProgress: sv.inProgress, videosNotStarted: sv.notStarted },
    items,
  });
}

async function load(profileid, opts = {}) {
  const [pmd, playlists, analytics, procedureRecs, allTime] = await Promise.all([
    docById(C.PMD, profileid).then(stripHidden),
    docsOf(C.RECOMMENDED_PLAYLIST, (c) => c.where("profileid", "==", profileid)),
    docsOf(C.CONTENT_ANALYTICS, (c) => c.where("profileid", "==", profileid).orderBy("logdate", "desc").limit(1000)).catch(() => docsOf(C.CONTENT_ANALYTICS, (c) => c.where("profileid", "==", profileid).limit(1000))),
    docsOf(C.PROCEDURE_RECOMMEND, (c) => c.where("profileid", "==", profileid)).catch(() => []),
    P.loadAllTimeSeries(profileid),
  ]);
  if (!playlists.length && !procedureRecs.length) return emptyEnvelope("No recommendations on record for this profile.", parseOptions(opts).now);
  const [episodes, procedures] = await Promise.all([
    P.loadPlaylistDocs(playlists.filter((p) => p.delete !== true)),
    getAllByRef(procedureRecs.map((p) => p.procedureref).filter(Boolean)),
  ]);
  return project({ pmd, playlists, analytics, episodes, procedureRecs, procedures, allTime }, opts);
}

module.exports = Object.freeze({
  name: "recommendation",
  description: "All recommended content — personal and mode-based playlists — with what is inside each (series and their episodes, Solar Voice playlists and tracks, content items) and progress on every item (notStarted | inProgress | completed, progress %, last position), playlist totals (completed / started / average progress %) and validity (expiredate, isExpired, daysLeft; deleted playlists left out), plus recommended procedures. NOT for what they watched outside recommendations (use content).",
  input_schema: PARTICIPANT_INPUT_SCHEMA,
  sources: [C.PMD.name, C.RECOMMENDED_PLAYLIST.name, C.CONTENT_ANALYTICS.name, C.PARTICIPANT_CONTENT_ANALYTICS.name, C.EPISODES.name, C.SERIES.name, C.SOLAR_VOICE_PLAYLIST.name, C.SOLAR_VOICE_AUDIOS.name, C.CONTENT_URLS.name, C.PROCEDURE_RECOMMEND.name, C.PROCEDURES.name],
  handler: (input, ctx = {}) => load(input.profileid, { ...input, now: ctx.now }),
  // re-exported for older callers
  load, project, projectPlaylist, validityOf,
  progressMap: P.progressMap, COMPLETE_RATIO: P.COMPLETE_RATIO, loadPlaylistDocs: P.loadPlaylistDocs, expandEntry: P.expandEntry,
});
