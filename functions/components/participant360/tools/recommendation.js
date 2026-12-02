/**
 * recommendation — personal and mode-based recommended playlists with what is inside each and the progress on
 * every item, plus recommended procedures.
 *
 * Reads: participant metadata · recommended mix playlist (profileid; list[], personalised, type, date, expiredate,
 * delete, bufferdocref) · buffermix archive (curated playlist master; profileid[] = who may access it) · content analytics + participant content analytics (progress, see ../progress.js) · series / solar voice
 * playlist / content_urls / episodes / solar voice audios (what list entries point to) · procedure_recommend / procedures.
 * Playlist validity: `expiredate` (Manage Recommended Playlist) -> isExpired / daysLeft by IST DAY (the app shows a copy
 * through its expiry day); app visibility (appViewOf): the app loads only copies dated in the last 2 months (#11716);
 * `delete: true` left out.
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
const { istDayOf, IST_OFFSET_MS } = require("../delivery");

const DAY_MS = 86400000;
/** Whole days from IST day b to IST day a ("YYYY-MM-DD"). */
const dayDiff = (a, b) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY_MS);
/** "YYYY-MM-DD" + n calendar months (Date.UTC rolls an overflowing day over, like Dart's DateTime). */
const addMonthsDay = (day, n) => { const [y, m, d] = day.split("-").map(Number); return new Date(Date.UTC(y, m - 1 + n, d)).toISOString().slice(0, 10); };

/**
 * expiredate -> { expiredate (UTC ISO, as stored), expireDayIst, lastDayIst, isExpired, daysLeft }; no expiredate =
 * open-ended (isExpired false, the rest null).
 * The Manage Recommended Playlist date picker saves midnight IST: "5 Dec" is stored as 2026-12-04T18:30Z.
 *   expireDayIst = the day the admin picked ("2026-12-05") — use THIS in replies, never expiredate.slice(0, 10).
 *   lastDayIst   = the last day the app still shows it = the picked day itself: the app compares DATES and hides a
 *                  copy only when the expiry date is BEFORE today (breakthroughs-flutter home.dart:561-566, #11716).
 *   isExpired    = expireDayIst < today (IST); daysLeft = days the app still shows it, today included
 *                  (1 = today is the last day, 0 = expired).
 */
function validityOf(pl, now) {
  const exp = toMs(pl?.expiredate);
  if (exp == null) return { expiredate: null, expireDayIst: null, lastDayIst: null, isExpired: false, daysLeft: null };
  const expireDayIst = istDayOf(exp), today = istDayOf(now.getTime());
  const isExpired = expireDayIst < today;
  return { expiredate: toIso(pl.expiredate), expireDayIst, lastDayIst: expireDayIst, isExpired, daysLeft: isExpired ? 0 : dayDiff(expireDayIst, today) + 1 };
}

const APP_WINDOW_MONTHS = 2;
/**
 * What the APP does with one participant copy (recommended mix playlist), breakthroughs-flutter home.dart:547-566:
 *   query  date > (today 00:00 local − 2 calendar months)   -> a copy with no date, or dated before that, is never loaded
 *   skip   delete == true;  expiredate DATE before today
 * The "expires" line in the app with no expiredate is date + 2 months (recommenedmixplaylist.dart _getExpiryDate).
 * -> { appVisible, appHiddenReason, appDateCutoffIst, appLastDayIst (last day the app shows it: earlier of the expiry
 *      day and the 2-month window), appShownExpiryIst (what the app displays as expiry) }
 */
function appViewOf(pl, now) {
  const v = validityOf(pl, now);
  const today = istDayOf(now.getTime());
  const cutoffDay = addMonthsDay(today, -APP_WINDOW_MONTHS);
  const cutoffMs = Date.parse(`${cutoffDay}T00:00:00Z`) - IST_OFFSET_MS;
  const dateMs = toMs(pl?.date);
  // last day the query still returns it: the IST day of (date − 1 ms) + 2 months (a midnight date drops a day earlier)
  const windowLastDay = dateMs == null ? null : addMonthsDay(istDayOf(dateMs - 1), APP_WINDOW_MONTHS);
  const lastDays = [v.lastDayIst, windowLastDay].filter(Boolean).sort();
  let reason = null;
  if (pl?.delete === true) reason = "disabled (delete: true)";
  else if (dateMs == null) reason = "no date — the app loads only copies dated within the last 2 months";
  else if (dateMs <= cutoffMs) reason = `dated ${istDayOf(dateMs)} — the app loads only copies dated after ${cutoffDay} (last 2 months), so it is hidden although ${v.isExpired ? "expired" : v.expireDayIst ? `the expiry is ${v.expireDayIst}` : "it has no expiry"}`;
  else if (v.isExpired) reason = `expired (last day ${v.lastDayIst} IST)`;
  return {
    appVisible: reason == null, appHiddenReason: reason, appDateCutoffIst: cutoffDay,
    appLastDayIst: dateMs == null ? null : lastDays[0] ?? null,
    appShownExpiryIst: v.expireDayIst ?? (dateMs == null ? null : addMonthsDay(istDayOf(dateMs), APP_WINDOW_MONTHS)),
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
    date: toIso(pl.date), ...validityOf(pl, now), ...appViewOf(pl, now), bufferdocref: refPath(pl.bufferdocref), personalised: pl.personalised === true,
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
    // accessible = what the app shows: not deleted, dated within its 2-month query window, not past the expiry day
    const app = appViewOf(c, now);
    accessOf.set(c, {
      source: !mp ? "participantDocOnly" : m ? "both" : "participantDocOnly",
      fromCuratedPlaylist: !!mp, masterid: mp ? refId(c.bufferdocref) : null, assignedInPlaylistDoc: mp ? !!m : null,
      accessibleNow: app.appVisible,
      reason: app.appVisible ? "live" : c.delete === true ? "disabled (delete: true)" : validityOf(c, now).isExpired ? "expired" : app.appHiddenReason,
      appLastDayIst: app.appLastDayIst,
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
    appVisible: false, appHiddenReason: "no copy in recommended mix playlist", appLastDayIst: null,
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
  const brief = (p) => ({ playlistid: p.playlistid, masterid: p.access?.masterid ?? null, title: p.title, type: p.type, date: p.date ?? null, expiredate: p.expiredate, expireDayIst: p.expireDayIst ?? null, lastDayIst: p.lastDayIst ?? null, appLastDayIst: p.appLastDayIst ?? null, reason: p.access?.reason ?? null, issues: p.access?.issues ?? [] });
  const access = {
    assignedInPlaylistDoc: masters.length,
    assignedLive: masters.filter((m) => m.delete !== true).length,
    copiesInParticipantDoc: (raw.playlists || []).length,
    accessibleNow: copyRows.filter((p) => p.access?.accessibleNow).map(brief),
    // not shown by the app: expired, or outside its 2-month date window (reason says which)
    expired: copyRows.filter((p) => p.access && !p.access.accessibleNow && p.isExpired).map(brief),
    hiddenByAppDateWindow: copyRows.filter((p) => p.access && !p.access.accessibleNow && !p.isExpired).map(brief),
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
          (latest ? ` · latest "${latest.title || latest.playlistid}" ${latest.progressPct}% done, ${latest.startedPct}% started${latest.averageProgressPct != null ? `, avg ${latest.averageProgressPct}% through` : ""}${latest.isExpired ? ", expired " + latest.expireDayIst + " IST" : latest.daysLeft != null ? `, ${latest.daysLeft} ${latest.daysLeft === 1 ? "day" : "days"} left (last day ${latest.lastDayIst} IST)` : ""}${!latest.isExpired && latest.appVisible === false ? ` — NOT shown in the app: ${latest.appHiddenReason}` : ""}` : "") +
          (expired ? ` · ${expired} expired` : "") +
          ` · access: ${access.accessibleNow.length} accessible now` +
          (access.hiddenByAppDateWindow.length ? `, ${access.hiddenByAppDateWindow.length} hidden by the app's 2-month date window` : "") +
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
  description: "All recommended content — personal and mode-based playlists — with what is inside each (series and their episodes, Solar Voice playlists and tracks, content items) and progress on every item (notStarted | inProgress | completed, progress %, last position), playlist totals (completed / started / average progress %) and validity (expiredate; expireDayIst = the day the admin picked, which is also lastDayIst — the app shows a playlist THROUGH that day; isExpired / daysLeft by IST day, today included; deleted playlists left out) and app visibility (appVisible / appHiddenReason / appLastDayIst: the app loads only copies dated within the last 2 months, so an old-dated copy is hidden even before its expiry — summary.access.hiddenByAppDateWindow), plus who may access each curated playlist: participant copies (recommended mix playlist) joined with the curated playlist's profileid[] (buffermix archive) -> summary.access (accessibleNow, expired, assignedNotCopied, copiesNotAssigned, outOfSync). NOT for what they watched outside recommendations (use content).",
  input_schema: PARTICIPANT_INPUT_SCHEMA,
  sources: [C.PMD.name, C.RECOMMENDED_PLAYLIST.name, C.BUFFERMIX.name, C.CONTENT_ANALYTICS.name, C.PARTICIPANT_CONTENT_ANALYTICS.name, C.EPISODES.name, C.SERIES.name, C.SOLAR_VOICE_PLAYLIST.name, C.SOLAR_VOICE_AUDIOS.name, C.CONTENT_URLS.name, C.PROCEDURE_RECOMMEND.name, C.PROCEDURES.name],
  handler: (input, ctx = {}) => load(input.profileid, { ...input, now: ctx.now }),
  // re-exported for older callers
  load, project, projectPlaylist, validityOf, appViewOf, reconcile, APP_WINDOW_MONTHS,
  progressMap: P.progressMap, COMPLETE_RATIO: P.COMPLETE_RATIO, loadPlaylistDocs: P.loadPlaylistDocs, expandEntry: P.expandEntry,
});
