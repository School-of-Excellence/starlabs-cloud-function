/**
 * recommendation — personal and mode-based recommended playlists with what is inside each and the progress on
 * every item, plus recommended procedures.
 *
 * Reads: participant metadata · recommended mix playlist (profileid; list[], personalised, type, date, expiredate,
 * delete, bufferdocref) · buffermix archive (curated playlist master; profileid[] = who may access it) · content analytics + participant content analytics (progress, see ../progress.js) · series / solar voice
 * playlist / content_urls / episodes / solar voice audios (what list entries point to) · procedure_recommend / procedures.
 * Playlist validity: `expiredate` (Manage Recommended Playlist) -> isExpired / daysLeft; `delete: true` left out.
 * Progress per item (one shared model, ../progress.js): completed = status "complete" or >= 90% of totalruntime
 * (fallback episodes.duration) watched / reached; progressPct; lastPosition.
 * Access (summary.access + items[].access): both sides joined — participant doc (recommended mix playlist copies, what the
 * app shows) and playlist doc (buffermix archive.profileid[], who may access). Reports accessible now / expired,
 * assigned but not copied (kind assignedNotCopied), copies no longer assigned, expiry / delete out of sync. Never writes.
 */
const { C, docsOf, docById, getAllByRef, stripHidden } = require("../collection");
const {
  PARTICIPANT_INPUT_SCHEMA, envelope, emptyEnvelope, parseOptions,
  toIso, toMs, daysUntil, refId, refPath, plural, newestFirst, tally, tallyText, sinceFilter,
} = require("../envelope");
const P = require("../progress");
const { istDayOf } = require("../delivery");

/**
 * expiredate -> { expiredate (UTC ISO, as stored), expireDayIst, lastDayIst, isExpired, daysLeft }; no expiredate =
 * open-ended (isExpired false, the rest null).
 * The Manage Recommended Playlist date picker saves midnight IST: "5 Dec" is stored as 2026-12-04T18:30Z.
 *   expireDayIst = the day the admin picked ("2026-12-05") — use THIS in replies, never expiredate.slice(0, 10).
 *   lastDayIst   = the last IST day access still works: the day of the instant just before expiry ("2026-12-04"),
 *                  because access ends at that instant (00:00 IST on 5 Dec).
 */
function validityOf(pl, now) {
  const exp = toMs(pl?.expiredate);
  if (exp == null) return { expiredate: null, expireDayIst: null, lastDayIst: null, isExpired: false, daysLeft: null };
  const isExpired = exp < now.getTime();
  return {
    expiredate: toIso(pl.expiredate), expireDayIst: istDayOf(exp), lastDayIst: istDayOf(exp - 1),
    isExpired, daysLeft: isExpired ? 0 : daysUntil(new Date(exp), now),
  };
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
    expiredate: null, expireDayIst: null, lastDayIst: null, isExpired: false, daysLeft: null, bufferdocref: null, personalised: false,
    progressPct: pr.completed === true ? 100 : 0, startedPct: pr.completed === true ? 100 : 0, averageProgressPct: null, lastWatched: null,
    counts: { videos: 0, completed: 0, inProgress: 0, notStarted: 0 }, contentNames: [], contents: [], videos: [],
  };
}

/* ── access: participant doc (recommended mix playlist) vs playlist doc (buffermix archive.profileid[]) ── */
const CONTENT_TYPES = Object.freeze(["eiflix", "solarvoice", "generalcontent"]);
const masterPath = (m) => `${C.BUFFERMIX.name}/${m.id}`;
const nonEmptyTypes = (m) => CONTENT_TYPES.filter((t) => Array.isArray(m[t]) && m[t].length > 0);
const sameTime = (a, b) => (toMs(a) ?? null) === (toMs(b) ?? null);

/**
 * Join both sides. masters = buffermix archive docs whose profileid[] holds this participant (who MAY access);
 * copies = this participant's recommended mix playlist docs (what the app SHOWS — buffermixToRecommendedPlaylist
 * writes one per non-empty content type of a master). Returns access per copy + master types never copied.
 */
function reconcile(copies, masters, profileid, now) {
  const byPath = new Map(masters.map((m) => [masterPath(m), m]));
  const accessOf = new Map();
  for (const c of copies) {
    const mp = refPath(c.bufferdocref);
    const m = mp ? byPath.get(mp) : null;
    const issues = [];
    if (mp && !m) issues.push("participant is not in the curated playlist's profileid[] (removed, or the master is gone)");
    if (m && m.delete === true && c.delete !== true) issues.push("master playlist disabled but this copy is still live");
    if (m && m.delete !== true && c.delete === true) issues.push("copy disabled but the master playlist is live");
    if (m && !sameTime(m.expiredate, c.expiredate)) issues.push(`expiry out of sync (master ${toIso(m.expiredate) ?? "none"}, copy ${toIso(c.expiredate) ?? "none"})`);
    const v = validityOf(c, now);
    accessOf.set(c, {
      source: !mp ? "participantDocOnly" : m ? "both" : "participantDocOnly",
      fromCuratedPlaylist: !!mp, masterid: mp ? refId(c.bufferdocref) : null, assignedInPlaylistDoc: mp ? !!m : null,
      accessibleNow: c.delete !== true && !v.isExpired,
      reason: c.delete === true ? "disabled (delete: true)" : v.isExpired ? "expired" : "live",
      issues,
    });
  }
  const missing = [];
  for (const m of masters) {
    if (m.delete === true) continue; // disabled master: no copy expected
    for (const t of nonEmptyTypes(m)) {
      const has = copies.some((c) => refPath(c.bufferdocref) === masterPath(m) && c.type === t);
      if (!has) missing.push({ master: m, type: t });
    }
  }
  return { accessOf, missing, profileid };
}

/** A master content type with no copy for this participant -> playlist row built from the master (not visible in app). */
function projectMissing({ master: m, type }, progress, docs, now, completedSeries) {
  const pl = { id: null, list: m[type], title: m.title, type, date: m.date, expiredate: m.expiredate, personalised: m.personalised, bufferdocref: { path: masterPath(m) } };
  return {
    ...projectPlaylist(pl, progress, docs, now, completedSeries),
    kind: "assignedNotCopied",
    access: { source: "playlistDocOnly", fromCuratedPlaylist: true, masterid: m.id, assignedInPlaylistDoc: true, accessibleNow: false,
      reason: "assigned in the curated playlist but no copy in recommended mix playlist — the app will not show it", issues: ["copy missing"] },
  };
}

/** Pure projection. raw = { pmd, playlists[], masters[], analytics[], episodes: Map(path -> doc), procedureRecs[], procedures: Map, allTime?, profileid? } */
function project(raw, opts = {}) {
  const { limit, since, now } = parseOptions(opts);
  const progress = P.progressMap(raw.analytics);
  const docs = raw.episodes || new Map();
  const completedSeries = new Set(raw.allTime?.ids || []);
  const masters = raw.masters || [];
  const rec = reconcile(raw.playlists || [], masters, raw.profileid ?? null, now);
  const live = (raw.playlists || []).filter((p) => p.delete !== true);
  const deleted = (raw.playlists || []).length - live.length;
  const playlistRows = [
    ...live.map((p) => ({ ...projectPlaylist(p, progress, docs, now, completedSeries), access: rec.accessOf.get(p) })),
    ...rec.missing.map((x) => projectMissing(x, progress, docs, now, completedSeries)),
  ];
  const all = newestFirst([
    ...playlistRows,
    ...(raw.procedureRecs || []).map((p) => projectProcedure(p, raw.procedures || new Map())),
  ], "date");
  const total = all.length;
  const items = sinceFilter(all, "date", since).slice(0, limit); // since: recommended on/after it (summary + counts cover all)
  const videos = all.flatMap((p) => p.videos);
  const sv = P.summarize(videos);
  const tv = tally(videos, "status"), tk = tally(all, "kind");
  const pls = all.filter((p) => p.kind === "personal" || p.kind === "modeBased"); // what the app shows (participant copies)
  const latest = pls[0] || null;
  const lastWatched = videos.filter((v) => v.lastWatched).sort((a, b) => b.lastWatched.localeCompare(a.lastWatched))[0] || null;
  const copyRows = playlistRows.filter((p) => p.kind !== "assignedNotCopied");
  const brief = (p) => ({ playlistid: p.playlistid, masterid: p.access?.masterid ?? null, title: p.title, type: p.type, expiredate: p.expiredate, expireDayIst: p.expireDayIst ?? null, lastDayIst: p.lastDayIst ?? null, reason: p.access?.reason ?? null, issues: p.access?.issues ?? [] });
  const access = {
    assignedInPlaylistDoc: masters.length,
    assignedLive: masters.filter((m) => m.delete !== true).length,
    copiesInParticipantDoc: (raw.playlists || []).length,
    accessibleNow: copyRows.filter((p) => p.access?.accessibleNow).map(brief),
    expired: copyRows.filter((p) => p.access && !p.access.accessibleNow).map(brief),
    assignedNotCopied: rec.missing.map(({ master: m, type }) => ({ masterid: m.id, title: m.title ?? null, type, expiredate: toIso(m.expiredate), expireDayIst: istDayOf(m.expiredate) })),
    copiesNotAssigned: copyRows.filter((p) => p.access?.fromCuratedPlaylist && p.access.assignedInPlaylistDoc === false).map(brief),
    outOfSync: copyRows.filter((p) => p.access?.issues.length).map(brief),
    disabledCopies: deleted,
  };
  const expired = pls.filter((p) => p.isExpired).length;
  const expiring = pls.filter((p) => !p.isExpired && p.daysLeft != null).sort((a, b) => a.daysLeft - b.daysLeft)[0] || null;
  return envelope({
    now,
    summary: {
      headline: total
        ? `${plural(total, "recommendation")} (${tallyText(tk)}); ${plural(videos.length, "video")}: ${tallyText(tv)}` +
          (latest ? ` · latest "${latest.title || latest.playlistid}" ${latest.progressPct}% done, ${latest.startedPct}% started${latest.averageProgressPct != null ? `, avg ${latest.averageProgressPct}% through` : ""}${latest.isExpired ? ", expired " + latest.expireDayIst + " IST" : latest.daysLeft != null ? `, ${latest.daysLeft} days left (expires ${latest.expireDayIst} IST, last day ${latest.lastDayIst})` : ""}` : "") +
          (expired ? ` · ${expired} expired` : "") +
          ` · access: ${access.accessibleNow.length} accessible now` +
          (access.assignedNotCopied.length ? `, ${access.assignedNotCopied.length} assigned but not copied` : "") +
          (access.outOfSync.length ? `, ${access.outOfSync.length} out of sync` : "")
        : "No recommendations on record for this profile.",
      access,
      latestPlaylistId: latest?.playlistid ?? null, latestPlaylistTitle: latest?.title ?? null, latestPlaylistDate: latest?.date ?? null,
      latestPlaylistExpiredate: latest?.expiredate ?? null, latestPlaylistIsExpired: latest ? latest.isExpired : null,
      nextExpiringPlaylist: expiring ? { playlistid: expiring.playlistid, title: expiring.title, expiredate: expiring.expiredate, expireDayIst: expiring.expireDayIst, lastDayIst: expiring.lastDayIst, daysLeft: expiring.daysLeft } : null,
      overallProgressPct: videos.length ? sv.completedPct : null, overallStartedPct: videos.length ? sv.startedPct : null, overallAverageProgressPct: sv.averageProgressPct,
      lastWatchedVideoid: lastWatched?.videoid ?? null, lastWatchedAt: lastWatched?.lastWatched ?? null, lastWatchedPosition: lastWatched?.lastPosition ?? null,
      allTimeCompletedSeries: raw.allTime ? raw.allTime.ids.length : null,
      // progress uses the latest 1,000 viewing rows (cost cap): true = older viewing may show as notStarted (allTime rollup is unaffected)
      viewingRowsCapped: (raw.analytics || []).length >= 1000,
    },
    counts: { total, personal: tk.personal || 0, modeBased: tk.modeBased || 0, procedures: tk.procedure || 0, assignedNotCopied: tk.assignedNotCopied || 0, expired, deleted, videos: videos.length, videosCompleted: sv.completed, videosInProgress: sv.inProgress, videosNotStarted: sv.notStarted },
    items,
  });
}

async function load(profileid, opts = {}) {
  const [pmd, playlists, masters, analytics, procedureRecs, allTime] = await Promise.all([
    docById(C.PMD, profileid).then(stripHidden),
    docsOf(C.RECOMMENDED_PLAYLIST, (c) => c.where("profileid", "==", profileid)),
    // playlist doc side: curated playlists this participant is listed in
    docsOf(C.BUFFERMIX, (c) => c.where("profileid", "array-contains", profileid)).catch(() => []),
    docsOf(C.CONTENT_ANALYTICS, (c) => c.where("profileid", "==", profileid).orderBy("logdate", "desc").limit(1000)).catch(() => docsOf(C.CONTENT_ANALYTICS, (c) => c.where("profileid", "==", profileid).limit(1000))),
    docsOf(C.PROCEDURE_RECOMMEND, (c) => c.where("profileid", "==", profileid)).catch(() => []),
    P.loadAllTimeSeries(profileid),
  ]);
  if (!playlists.length && !procedureRecs.length && !masters.length) return emptyEnvelope("No recommendations on record for this profile.", parseOptions(opts).now);
  const masterLists = masters.filter((m) => m.delete !== true).flatMap((m) => CONTENT_TYPES.map((t) => ({ list: Array.isArray(m[t]) ? m[t] : [] })));
  const [episodes, procedures] = await Promise.all([
    P.loadPlaylistDocs([...playlists.filter((p) => p.delete !== true), ...masterLists]),
    getAllByRef(procedureRecs.map((p) => p.procedureref).filter(Boolean)),
  ]);
  return project({ pmd, playlists, masters, analytics, episodes, procedureRecs, procedures, allTime, profileid }, opts);
}

module.exports = Object.freeze({
  name: "recommendation",
  description: "All recommended content — personal and mode-based playlists — with what is inside each (series and their episodes, Solar Voice playlists and tracks, content items) and progress on every item (notStarted | inProgress | completed, progress %, last position), playlist totals (completed / started / average progress %) and validity (expiredate, isExpired, daysLeft; deleted playlists left out), plus who may access each curated playlist: participant copies (recommended mix playlist) joined with the curated playlist's profileid[] (buffermix archive) -> summary.access (accessibleNow, expired, assignedNotCopied, copiesNotAssigned, outOfSync). NOT for what they watched outside recommendations (use content).",
  input_schema: PARTICIPANT_INPUT_SCHEMA,
  sources: [C.PMD.name, C.RECOMMENDED_PLAYLIST.name, C.BUFFERMIX.name, C.CONTENT_ANALYTICS.name, C.PARTICIPANT_CONTENT_ANALYTICS.name, C.EPISODES.name, C.SERIES.name, C.SOLAR_VOICE_PLAYLIST.name, C.SOLAR_VOICE_AUDIOS.name, C.CONTENT_URLS.name, C.PROCEDURE_RECOMMEND.name, C.PROCEDURES.name],
  handler: (input, ctx = {}) => load(input.profileid, { ...input, now: ctx.now }),
  // re-exported for older callers
  load, project, projectPlaylist, validityOf, reconcile,
  progressMap: P.progressMap, COMPLETE_RATIO: P.COMPLETE_RATIO, loadPlaylistDocs: P.loadPlaylistDocs, expandEntry: P.expandEntry,
});
