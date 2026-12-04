/**
 * contentLookup — find a piece of EiFlix content BY NAME for one participant and say whether they can watch it,
 * why not, what unlocks it, and whether the content itself is set up correctly (support Query #11646).
 *
 * Searches (Firestore has no text search, so these small admin-maintained lists are loaded and matched in memory;
 * case, punctuation and word order are ignored):
 *   series                    — the whole catalogue, ANY tier (eiflixAccess only loads series the participant's
 *                               tiers unlock, so locked content was invisible there). { seriesName, tier[] -> tier,
 *                               sequence[] -> episodes }
 *   buffermix archive         — MASTER curated playlists (App Engagement > Manage Recommended Playlist):
 *                               { title, expiredate, eiflix[] -> series, solarvoice[] -> solar voice playlist,
 *                               generalcontent[] -> content_urls, profileid[] (assigned participants), delete }.
 *                               Matched by title OR because it contains a matched series.
 *   recommended mix playlist  — the participant's own copies (fan-out of a master, one per type: bufferdocref,
 *                               title, expiredate, list, delete)
 * For access it re-uses eiflixAccess.evaluateTiers (same rules as eiflix-tier.js), tier records (names,
 * eligibility messages), content analytics (progress) and episodes / solar voice playlists / content_urls (existence).
 *
 * Setup checks are REPORTED (configIssues + teamActions); this tool never writes.
 *
 * App rules mirrored (#11716 / #11646, 2026-12-02):
 *   - a participant copy is accessible when the APP shows it (recommendation.appViewOf): not deleted, dated within the
 *     app's 2-month query window, expiry DAY not before today. A copy hidden only by its old date is
 *     via_playlist_hidden_old_date (extending the expiry does not help: the copy keeps the curated playlist's date).
 *   - series.type "free" is open to everyone, active or not (eiflixHome.dart:843-860) -> free_series; free and
 *     "exclusive" series need no tier, so series_no_tier is not raised for them.
 *   - restricted_inactive applies to tier access only: the app keeps a live recommended playlist and free series open
 *     for a non-active participant.
 *
 * P1 (#11975, 2026-12-04): episode hosting, the way the EiFlix player picks the URL (episodePlayer.dart:505-512 — same
 * rule as workshop lessons, workshopVideos.playbackOf): responsepublitio -> Publitio HLS (.m3u8), else the episode
 * `url` (plain file), else nothing. series.playback counts them; configIssues episode_no_playable_url (nothing to play)
 * and episode_not_hls (plain-file fallback, can buffer). `videoUrl` is the upload source, not what the app plays.
 */
const { C, docsOf, docById, getAllByRef, stripHidden } = require("../collection");
const {
  withFilter, envelope, emptyEnvelope, parseOptions,
  refId, refPath, daysUntil,
} = require("../envelope");

// statusOf (participant status + the inactive restriction rule) is shared with eiflixAccess
const { validityOf, appViewOf } = require("./recommendation");
const P = require("../progress");
const { playbackOf } = require("./workshopVideos");
// replies use the IST day the admin picked, never the UTC ISO slice (validityOf / istDayOf)
const { istDayOf } = require("../delivery");
const { evaluateTiers, statusOf, TIER_FIX_WHERE, TIER_FIX_HOW } = require("./eiflixAccess");

const CONTENT_TYPES = Object.freeze({ eiflix: "series", solarvoice: "solar voice playlist", generalcontent: "content_urls" });
const MAX_MATCHES = 10;

const norm = (s) => String(s ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim();

/** 3 exact · 2 name contains the query · 1 every query word in the name (any order) or every name word in the query. */
function matchScore(query, name) {
  const q = norm(query), n = norm(name);
  if (!q || !n) return 0;
  if (n === q) return 3;
  if (n.includes(q)) return 2;
  const qt = q.split(" "), nt = n.split(" "), nset = new Set(nt), qset = new Set(qt);
  if (qt.every((t) => nset.has(t))) return 1;
  if (nt.length >= 2 && nt.every((t) => qset.has(t))) return 1;
  return 0;
}

const pathOf = (r, coll) => refPath(r) ?? (r ? `${coll}/${refId(r)}` : null);
const nameOfDoc = (d) => (d ? d.seriesName ?? d.title ?? d.name ?? d.tier ?? null : null);

/** Leaf items behind one content reference (series -> episodes, solar voice playlist -> audios, content_urls -> itself). */
function leavesOf(type, path, docs) {
  if (!path) return [];
  if (type === "generalcontent") return [{ id: refId(path), path, type: "generalcontent" }];
  return P.leafPathsOf(type === "eiflix" ? "series" : "solarvoicePlaylist", docs.get(path)).map((l) => ({ ...l, type: type === "eiflix" ? "eiflixcontent" : "solarvoice" }));
}

/** Shared progress model (../progress.js) over leaf items: totals, % completed / started / average, every item. */
function progressOf(leaves, ctx) {
  const items = leaves.map((l) => P.itemFor(l.id, l.path, l.type, ctx.progress, ctx.docs));
  const s = P.summarize(items);
  return {
    totalItems: s.totalItems, watched: s.completed + s.inProgress, completed: s.completed, inProgress: s.inProgress, notStarted: s.notStarted,
    pct: s.startedPct, completedPct: s.completedPct, averageProgressPct: s.averageProgressPct, lastWatched: s.lastWatched, items,
  };
}

/** Series setup problems. docs: Map(path -> doc | null); null = fetched and missing, undefined = not fetched. */
function seriesIssues(s, docs, tiers) {
  const issues = [];
  const tierIds = (Array.isArray(s.tier) ? s.tier : []).map(refId).filter(Boolean);
  // free series are open to all and exclusive ones are given through playlists — neither needs a tier
  const tierless = ["free", "exclusive"].includes(String(s.type ?? "").toLowerCase());
  if (!tierIds.length && !tierless) issues.push({ code: "series_no_tier", detail: "Series has no tier — no participant gets it through their tier." });
  for (const t of tierIds) if (!tiers.has(t)) issues.push({ code: "series_unknown_tier", detail: `Series points to tier ${t}, which does not exist.` });
  const seq = (Array.isArray(s.sequence) ? s.sequence : []).map(refId).filter(Boolean);
  if (!seq.length) issues.push({ code: "series_no_episodes", detail: "Series has no episodes." });
  for (const id of seq) {
    const e = docs.get(`episodes/${id}`);
    if (e === null) { issues.push({ code: "episode_missing", detail: `Episode ${id} in the series does not exist.` }); continue; }
    if (!e) continue;
    // P1: what the app plays (not videoUrl, which is only the upload source)
    const pb = playbackOf(e);
    if (pb.playsAs === "none") issues.push({ code: "episode_no_playable_url", episodeid: id, detail: `Episode ${e.title || id} has no Publitio HLS and no url — the app has nothing to play${pb.sourceFileSet ? " (source file uploaded: re-convert to HLS)" : " (no source file either)"}.` });
    else if (pb.playsAs === "mp4_fallback") issues.push({ code: "episode_not_hls", episodeid: id, detail: `Episode ${e.title || id} is not converted to HLS — the app plays the plain file, which can buffer${pb.hlsRetry === "skipped" ? " (the HLS retry job skips it: convertedtohls is not false)" : ""}.` });
  }
  return issues;
}

/** P1: per-series hosting counts over its episodes (fetched docs only). */
function playbackSummaryOf(s, docs) {
  const out = { episodes: 0, hls: 0, mp4Fallback: 0, none: 0, missing: 0, notFetched: 0 };
  for (const id of (Array.isArray(s.sequence) ? s.sequence : []).map(refId).filter(Boolean)) {
    out.episodes++;
    const e = docs.get(`episodes/${id}`);
    if (e === null) { out.missing++; continue; }
    if (e === undefined) { out.notFetched++; continue; }
    const k = playbackOf(e).playsAs;
    if (k === "hls") out.hls++; else if (k === "mp4_fallback") out.mp4Fallback++; else out.none++;
  }
  out.verdict = !out.episodes ? "no_episodes" : out.none + out.missing === out.episodes ? "nothing_plays" : out.none + out.missing > 0 ? "some_episodes_broken" : out.mp4Fallback > 0 ? "some_not_hls" : out.notFetched ? "unknown" : "all_hls";
  return out;
}

/**
 * Content types of a master with no copy for this participant — same rule as recommendation.reconcile():
 * buffermixToRecommendedPlaylist writes one copy per NON-EMPTY type (eiflix / solarvoice / generalcontent).
 * Only for an assigned, not-deleted master.
 */
function missingCopyTypes(m, copies, assigned) {
  if (!assigned || m.delete === true) return [];
  return Object.keys(CONTENT_TYPES).filter((t) => Array.isArray(m[t]) && m[t].length > 0 && !copies.some((c) => c.type === t));
}

/** Master playlist setup problems + this participant's assignment. */
function masterIssues(m, copies, assigned, now, docs) {
  const issues = [];
  const v = validityOf(m, now);
  if (m.delete === true) issues.push({ code: "playlist_deleted", detail: "Master playlist is deleted." });
  if (v.isExpired) issues.push({ code: "playlist_expired", detail: `Master playlist expired on ${v.expireDayIst} (IST).` });
  const refs = Object.keys(CONTENT_TYPES).flatMap((t) => (Array.isArray(m[t]) ? m[t] : []).map((r) => ({ t, path: pathOf(r, CONTENT_TYPES[t]) })));
  if (!refs.length) issues.push({ code: "playlist_empty", detail: "Master playlist has no content." });
  for (const { path } of refs) if (docs.get(path) === null) issues.push({ code: "playlist_content_missing", detail: `Playlist points to ${path}, which does not exist.` });
  const missing = missingCopyTypes(m, copies, assigned);
  if (missing.length) {
    issues.push({ code: "assignment_not_fanned_out", types: missing, detail: copies.length
      ? `Participant is on the master playlist but has no copy of its ${missing.join(" / ")} content — that part is not visible in the app.`
      : "Participant is on the master playlist but has no copy of it — they cannot see it in the app." });
  }
  if (!assigned && copies.length) issues.push({ code: "copy_without_assignment", detail: "Participant has a copy of this playlist but is not on the master playlist." });
  const masterExp = v.expiredate;
  if (copies.some((c) => validityOf(c, now).expiredate !== masterExp)) issues.push({ code: "expiry_out_of_sync", detail: "Expiry date on the participant's copy differs from the master playlist." });
  if (copies.some((c) => (c.delete === true) !== (m.delete === true))) issues.push({ code: "delete_out_of_sync", detail: "Deleted flag on the participant's copy differs from the master playlist." });
  return issues;
}

/** Pure projection. raw = { profileid, query, pmd, rules[], tiers: Map, bigLevels[], series[], masters[], myPlaylists[], analytics[], docs: Map(path -> doc|null) } */
function project(raw, opts = {}) {
  const { limit, now } = parseOptions(opts);
  const query = String(opts.contentName ?? raw.query ?? "").trim();
  const pmd = stripHidden(raw.pmd) || {};
  const tiers = raw.tiers || new Map(), docs = raw.docs || new Map();
  const tierName = (id) => nameOfDoc(tiers.get(String(id))) ?? String(id);
  // biglevel docs carry `level` / `name` — resolved like eiflixAccess does; falls back to the id
  const levelName = (id) => { const d = docs.get(`${C.BIG_LEVEL.name}/${id}`); return (d ? d.name ?? d.level ?? d.title : null) ?? String(id); };
  const current = (Array.isArray(pmd.tier) ? pmd.tier : []).map(refId).filter(Boolean);
  const ev = evaluateTiers(pmd, raw.rules || [], raw.bigLevels || []);
  const expected = ev.expected.map((e) => e.tierid);
  const completedSeries = new Set(raw.allTime?.ids || []);
  const ctx = { progress: P.progressMap(raw.analytics), docs };
  const pid = raw.profileid;
  const status = statusOf(pmd);

  const seriesHits = (raw.series || []).map((s) => ({ s, score: matchScore(query, s.seriesName ?? s.name) })).filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score).slice(0, MAX_MATCHES);
  const seriesPaths = new Set(seriesHits.map((x) => x.s._path ?? `series/${x.s.id}`));
  const masterHits = (raw.masters || []).map((m) => {
    const byTitle = matchScore(query, m.title);
    const contains = (Array.isArray(m.eiflix) ? m.eiflix : []).some((r) => seriesPaths.has(pathOf(r, "series")));
    return { m, score: byTitle || (contains ? 1 : 0), via: byTitle ? "title" : "contains series" };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, MAX_MATCHES);
  const myCopiesOf = (m) => (raw.myPlaylists || []).filter((c) => refPath(c.bufferdocref) === (m._path ?? `buffermix archive/${m.id}`));
  const masterPathsHit = new Set(masterHits.map((x) => x.m._path ?? `buffermix archive/${x.m.id}`));
  const ownHits = (raw.myPlaylists || []).filter((c) => !masterPathsHit.has(refPath(c.bufferdocref)) && matchScore(query, c.title) > 0);

  const playlistsContaining = (sPath) => masterHits.filter(({ m }) => (Array.isArray(m.eiflix) ? m.eiflix : []).some((r) => pathOf(r, "series") === sPath)).map(({ m }) => {
    const copies = myCopiesOf(m), v = validityOf(m, now);
    // the series sits in the master's eiflix list, so only an EiFlix copy makes it visible
    const ec = copies.filter((c) => c.type === "eiflix" && c.delete !== true);
    return { masterid: m.id, title: m.title ?? null, assigned: (m.profileid || []).includes(pid), hasCopy: ec.length > 0,
      copyLive: ec.some((c) => appViewOf(c, now).appVisible), deleted: m.delete === true, ...v };
  });

  const seriesItems = seriesHits.map(({ s, score }) => {
    const sPath = s._path ?? `series/${s.id}`;
    const tierIds = (Array.isArray(s.tier) ? s.tier : []).map(refId).filter(Boolean);
    const unlockedBy = tierIds.map((t) => ({ tierid: t, name: tierName(t), eligibilitymessage: tiers.get(t)?.tiereligibilitymessage || null, held: current.includes(t), expected: expected.includes(t) }));
    const howToUnlock = ev.results.filter((r) => tierIds.includes(r.tierid)).map((r) => ({
      ruleid: r.ruleid, tierid: r.tierid, tiername: tierName(r.tierid), by: r.by, appliesToJourney: r.appliesToJourney ?? null, met: r.met,
      requirements: r.requirements.map((q) => (r.by === "product"
        ? { productid: q.productid, productname: nameOfDoc(docs.get(`products/${q.productid}`)), count: q.count, consumed: q.consumed, met: q.met }
        : { biglevelids: q.biglevelids, biglevels: q.biglevelids.map((id) => levelName(id)), matchedLevels: (q.matchedLevels || []).map((id) => levelName(id)), met: q.met })),
    }));
    const free = String(s.type ?? "").toLowerCase() === "free";
    const byTierNow = unlockedBy.some((u) => u.held);
    return {
      kind: "series", id: s.id, name: s.seriesName ?? s.name ?? null, score, matchedVia: "name",
      seriesType: s.type ?? null, free,
      // free = open to everyone in the app, whatever the tier or customer status
      eligibleNow: free || byTierNow, accessBy: free ? "free" : byTierNow ? "tier" : null,
      eligibleWithExpectedTier: unlockedBy.some((u) => u.expected),
      unlockedBy, howToUnlock, inPlaylists: playlistsContaining(sPath),
      progress: progressOf(leavesOf("eiflix", sPath, docs), ctx), completedAllTime: completedSeries.has(s.id),
      playback: playbackSummaryOf(s, docs), // P1: how its episodes are hosted (what the app plays)
      configIssues: seriesIssues(s, docs, tiers),
    };
  });

  const contentsOf = (m) => Object.fromEntries(Object.keys(CONTENT_TYPES).map((t) => [t, (Array.isArray(m[t]) ? m[t] : []).map((r) => {
    const p = pathOf(r, CONTENT_TYPES[t]);
    return { path: p, name: nameOfDoc(docs.get(p)), exists: docs.get(p) === undefined ? null : docs.get(p) !== null };
  })]));
  const idsOfPlaylist = (m) => Object.keys(CONTENT_TYPES).flatMap((t) => (Array.isArray(m[t]) ? m[t] : []).flatMap((r) => leavesOf(t, pathOf(r, CONTENT_TYPES[t]), docs)));

  const masterItems = masterHits.map(({ m, score, via }) => {
    const copies = myCopiesOf(m), assigned = (m.profileid || []).includes(pid);
    // what the APP shows is the participant's copy (recommended mix playlist) — same rule as recommendation.reconcile()
    const kept = copies.filter((c) => c.delete !== true);
    // live = shown by the app (appViewOf: not deleted, inside the 2-month date window, expiry day not passed)
    const live = kept.filter((c) => appViewOf(c, now).appVisible);
    const untilList = live.map((c) => validityOf(c, now).expiredate);
    const accessUntil = live.length && untilList.every(Boolean) ? untilList.sort()[0] : null; // earliest live copy expiry; null = no expiry
    const lastDays = live.map((c) => appViewOf(c, now).appLastDayIst).filter(Boolean).sort();
    // copies the app hides only because of their old date (not deleted, not expired)
    const hiddenOldDate = kept.filter((c) => !appViewOf(c, now).appVisible && !validityOf(c, now).isExpired);
    return {
      kind: "masterPlaylist", id: m.id, title: m.title ?? null, score, matchedVia: via,
      ...validityOf(m, now), deleted: m.delete === true, assigned, participantCopies: copies.length,
      assignedCount: Array.isArray(m.profileid) ? m.profileid.length : 0,
      copies: copies.map((c) => ({ playlistid: c.id ?? null, type: c.type ?? null, deleted: c.delete === true, date: c.date != null ? istDayOf(c.date) : null, ...validityOf(c, now), ...appViewOf(c, now) })),
      missingCopyTypes: missingCopyTypes(m, copies, assigned),
      accessibleNow: live.length > 0, accessUntil, accessLastDayIst: lastDays[0] ?? null,
      hiddenOldDate: hiddenOldDate.length > 0, hiddenOldDateReason: hiddenOldDate.length ? appViewOf(hiddenOldDate[0], now).appHiddenReason : null,
      copyExpiredate: kept.length ? kept.map((c) => validityOf(c, now).expiredate).filter(Boolean).sort().pop() ?? null : null,
      contents: contentsOf(m), progress: progressOf(idsOfPlaylist(m), ctx),
      configIssues: masterIssues(m, copies, assigned, now, docs),
    };
  });

  const ownItems = ownHits.map((c) => {
    const ids = (Array.isArray(c.list) ? c.list : []).flatMap((r) => leavesOf(c.type, pathOf(r, CONTENT_TYPES[c.type] || "series"), docs));
    const v = validityOf(c, now), app = appViewOf(c, now);
    return { kind: "participantPlaylist", id: c.id, title: c.title ?? null, type: c.type ?? null, score: matchScore(query, c.title), matchedVia: "title",
      ...v, ...app, deleted: c.delete === true, accessibleNow: app.appVisible, accessUntil: app.appVisible ? v.expiredate : null,
      accessLastDayIst: app.appVisible ? app.appLastDayIst : null,
      hiddenOldDate: c.delete !== true && !app.appVisible && !v.isExpired, hiddenOldDateReason: c.delete !== true && !app.appVisible && !v.isExpired ? app.appHiddenReason : null,
      bufferdocref: refPath(c.bufferdocref), progress: progressOf(ids, ctx), configIssues: [] };
  });

  const all = [...seriesItems, ...masterItems, ...ownItems].sort((a, b) => b.score - a.score);
  // access verdict across everything that matched — from the participant's COPIES (what the app shows), not the master
  const liveVia = [...masterItems, ...ownItems].filter((x) => x.accessibleNow);
  const notCopied = masterItems.filter((x) => !x.accessibleNow && x.assigned && !x.deleted && !x.isExpired && !x.copies.some((c) => !c.deleted));
  // copies the app hides only because of their old date (2-month query window) — extending the expiry does not help
  const hiddenVia = [...masterItems, ...ownItems].filter((x) => !x.accessibleNow && !x.deleted && x.hiddenOldDate);
  const expiredVia = [
    ...masterItems.filter((x) => !x.accessibleNow && !x.deleted && !x.hiddenOldDate && (x.copies.some((c) => !c.deleted) || (x.assigned && x.isExpired))),
    ...ownItems.filter((x) => !x.deleted && x.isExpired),
  ];
  const byFree = seriesItems.filter((x) => x.free);
  const byTier = seriesItems.filter((x) => x.accessBy === "tier");
  const accessIfActive = !all.length ? "not_found" : liveVia.length ? "via_playlist_active" : byFree.length ? "free_series" : byTier.length ? "eligible_by_tier"
    : notCopied.length ? "assigned_not_copied" : hiddenVia.length ? "via_playlist_hidden_old_date" : expiredVia.length ? "via_playlist_expired" : "locked";
  // operator decision 2026-11-18: EiFlix is restricted for non-active participants, whatever tier they still hold
  // (eiflix-tier.js keeps tiers from lastcompletedjourney). Unknown status (no customerstatus) is not restricted.
  // T4 (2026-12-02): the app keeps a live recommended playlist and free series open whatever the status
  // (eiflixHome.dart:843-860), so those are never overridden.
  const OPEN_WHEN_INACTIVE = new Set(["not_found", "via_playlist_active", "free_series"]);
  const restricted = status.isActive === false && !OPEN_WHEN_INACTIVE.has(accessIfActive);
  const access = restricted ? "restricted_inactive" : accessIfActive;
  const soonest = liveVia.filter((x) => x.accessLastDayIst).sort((a, b) => a.accessLastDayIst.localeCompare(b.accessLastDayIst))[0] || null;
  const todayIst = istDayOf(now.getTime());
  const lastDay = soonest?.accessLastDayIst ?? null;
  const expiryDay = soonest?.accessUntil ? istDayOf(soonest.accessUntil) : null;

  // team actions — REPORTED only. Restricted: no access actions (the reply is "restart your journey"); setup fixes still listed.
  const teamActions = [];
  // grant: an existing curated playlist cannot take a new participant — buffermixToRecommendedPlaylist copies a playlist
  // only when it is CREATED, and the edit screen changes title / expiry / content only. Granting = a new playlist.
  const where = { playlist: "App Engagement > Manage Recommended Playlist", grant: "Participants Analytics > map recommended playlist to participant", series: "Content > Series", tier: TIER_FIX_WHERE };
  if (!restricted && access === "assigned_not_copied") {
    for (const x of notCopied) teamActions.push({ action: "create_missing_copy", where: where.playlist, id: x.id, title: x.title, types: x.missingCopyTypes, detail: `Participant is on "${x.title}" but has no copy (${x.missingCopyTypes.join(" / ")}) — re-share it to them so it appears in the app.` });
  }
  if (!restricted && access === "via_playlist_hidden_old_date") {
    for (const x of hiddenVia) {
      teamActions.push({ action: "recreate_playlist", where: where.grant, id: x.id, title: x.title,
        detail: `"${x.title}" is not expired but the app does not load it: ${x.hiddenOldDateReason}. Extending the expiry does not help — the participant's copy keeps the curated playlist's date (content.js buffermixToRecommendedPlaylist). Create a new curated playlist for this participant with the same content and an expiry date (${where.grant}).` });
    }
  }
  if (access === "locked" || access === "via_playlist_expired") {
    const target = masterItems.find((x) => !x.deleted && !x.assigned) || null;
    if (access === "via_playlist_expired") {
      for (const x of expiredVia) {
        const exp = x.copyExpiredate ?? x.expiredate;
        teamActions.push({ action: "extend_playlist", where: where.playlist, id: x.id, title: x.title, expiredate: exp, expireDayIst: istDayOf(exp), detail: `Extend "${x.title}"${exp ? ` (expired ${istDayOf(exp)} IST)` : ""} if access should continue.` });
      }
    } else if (target) {
      teamActions.push({ action: "grant_playlist", where: where.grant, id: target.id, title: target.title, detail: `Create a new curated playlist for this participant with the content of "${target.title}" and an expiry date (${where.grant}). Adding them to the existing playlist does not work: a participant's copy is made only when a playlist is created.` });
    } else if (seriesItems.length) {
      teamActions.push({ action: "grant_playlist", where: where.grant, id: null, title: null, detail: `No curated playlist holds "${seriesItems[0].name}" — create a new curated playlist for this participant with it and an expiry date (${where.grant}), or explain how to reach the tier.` });
    }
  }
  if (!restricted && seriesItems.some((x) => !x.eligibleNow && x.eligibleWithExpectedTier)) {
    teamActions.push({ action: "correct_tier", where: where.tier, detail: `Participant's tier is wrong: the rules give ${expected.map(tierName).join(", ")}, which unlocks this content. ${TIER_FIX_HOW}` });
  }
  for (const x of all) for (const i of x.configIssues) {
    teamActions.push({ action: "fix_content_config", where: x.kind === "series" ? where.series : where.playlist, id: x.id, name: x.name ?? x.title, code: i.code, detail: i.detail });
  }

  const best = all[0] || null;
  const headline = !query ? "No content name given (contentName)."
    : !all.length ? `No series or playlist matches "${query}".`
      : `"${query}": ${all.length} ${all.length === 1 ? "match" : "matches"} — best ${best.kind} "${best.name ?? best.title}" · access ${access}` +
        (lastDay ? ` · last day in the app ${lastDay} IST` + (expiryDay && expiryDay !== lastDay ? ` (expiry ${expiryDay}, but the app's 2-month date window ends first)` : "") : "") +
        (access === "free_series" ? ` · free series "${byFree[0].name}" — open to everyone in the app` : "") +
        (restricted ? ` (would be ${accessIfActive} if active) · participant ${status.customerstatus ?? "not active"}, last journey ${status.lastcompletedjourney ?? "none"} — restart the journey to regain access` : "") +
        (access === "locked" && seriesItems[0] ? ` · unlocked by ${seriesItems[0].unlockedBy.map((u) => u.name).join(", ") || "no tier"}` : "") +
        (best.kind === "series" && best.playback && !["all_hls", "unknown"].includes(best.playback.verdict)
          ? ` · hosting: ${best.playback.verdict.replace(/_/g, " ")} (${best.playback.none + best.playback.missing} of ${best.playback.episodes} episodes cannot play, ${best.playback.mp4Fallback} not HLS)` : "") +
        (teamActions.length ? ` · team actions: ${[...new Set(teamActions.map((a) => a.action))].join(", ")}` : "");

  const items = all.slice(0, limit);
  return envelope({
    now,
    summary: {
      headline, query, access, accessIfActive, restricted, participant: status,
      bestMatch: best ? { kind: best.kind, id: best.id, name: best.name ?? best.title } : null,
      // expiresOn = stored instant (UTC); expiresOnIst = the day the admin picked (the app shows it THROUGH that day);
      // lastDayIst = last day the app shows it (the earlier of the expiry day and the 2-month date window);
      // daysLeft = days the app still shows it, today included (1 = today is the last day)
      expiresOn: soonest ? soonest.accessUntil : null,
      expiresOnIst: expiryDay,
      lastDayIst: lastDay,
      daysLeft: lastDay ? Math.round((Date.parse(`${lastDay}T00:00:00Z`) - Date.parse(`${todayIst}T00:00:00Z`)) / 86400000) + 1 : null,
      currentTiers: current.map((t) => ({ tierid: t, name: tierName(t) })),
      unlockTiers: [...new Map(seriesItems.flatMap((x) => x.unlockedBy).map((u) => [u.tierid, u])).values()],
      configIssues: all.reduce((a, x) => a + x.configIssues.length, 0),
      teamActions,
    },
    counts: { total: all.length, returned: items.length, series: seriesItems.length, masterPlaylists: masterItems.length, participantPlaylists: ownItems.length, configIssues: all.reduce((a, x) => a + x.configIssues.length, 0) },
    items,
  });
}

async function load(profileid, opts = {}) {
  const { now } = parseOptions(opts);
  const query = String(opts.contentName ?? "").trim();
  if (!query) return emptyEnvelope("No content name given (contentName).", now);
  const [pmd, rules, tierDocs, bigLevels, series, masters, myPlaylists, analytics] = await Promise.all([
    docById(C.PMD, profileid),
    docsOf(C.TIER_ACCESS).catch(() => []),
    docsOf(C.TIER).catch(() => []),
    docsOf(C.BIG_AGGREGATE_LEVEL, (c) => c.where("profileid", "==", profileid)).catch(() => []),
    docsOf(C.SERIES).catch(() => []),
    docsOf(C.BUFFERMIX).catch(() => []),
    docsOf(C.RECOMMENDED_PLAYLIST, (c) => c.where("profileid", "==", profileid)).catch(() => []),
    docsOf(C.CONTENT_ANALYTICS, (c) => c.where("profileid", "==", profileid).orderBy("logdate", "desc").limit(1000))
      .catch(() => docsOf(C.CONTENT_ANALYTICS, (c) => c.where("profileid", "==", profileid).limit(1000))).catch(() => []),
  ]);
  const tiers = new Map();
  for (const t of tierDocs) { tiers.set(String(t.id), t); if (t._path) tiers.set(t._path.split("/").pop(), t); }
  // existence / names for what the matches point to: episodes of matched series + content of matched playlists
  const pre = project({ profileid, query, pmd, rules, tiers, bigLevels, series, masters, myPlaylists, analytics, docs: new Map() }, { ...opts, limit: 100 });
  const refs = new Set();
  const seriesByPath = new Map(series.map((s) => [s._path ?? `series/${s.id}`, s]));
  const addSeries = (p) => { refs.add(p); for (const e of seriesByPath.get(p)?.sequence || []) refs.add(`episodes/${refId(e)}`); };
  for (const it of pre.data.items) {
    if (it.kind === "series") addSeries(`series/${it.id}`);
    if (it.kind === "masterPlaylist") for (const m of masters.filter((x) => x.id === it.id)) for (const t of Object.keys(CONTENT_TYPES)) for (const r of m[t] || []) { const p = pathOf(r, CONTENT_TYPES[t]); if (t === "eiflix") addSeries(p); else refs.add(p); }
    if (it.kind === "participantPlaylist") for (const c of myPlaylists.filter((x) => x.id === it.id)) for (const r of c.list || []) { const p = pathOf(r, CONTENT_TYPES[c.type] || "series"); if (c.type === "eiflix") addSeries(p); else refs.add(p); }
  }
  for (const r of rules) for (const list of Object.values(r.productaccess || {})) for (const q of list || []) if (q?.productid) refs.add(`products/${q.productid}`);
  // names of the big levels in "how to unlock" (biglevel rules)
  for (const r of evaluateTiers(pmd || {}, rules, bigLevels).results) if (r.by === "biglevel") for (const q of r.requirements) for (const id of q.biglevelids || []) refs.add(`${C.BIG_LEVEL.name}/${id}`);
  const [fetched, allTime] = await Promise.all([getAllByRef([...refs].slice(0, 600)), P.loadAllTimeSeries(profileid)]);
  // second round: tracks inside matched Solar Voice playlists (titles / runtime)
  const tracks = [];
  for (const [p, d] of fetched) if (d && P.containerKind(p) === "solarvoicePlaylist") for (const l of P.leafPathsOf("solarvoicePlaylist", d)) tracks.push(l.path);
  const fetched2 = tracks.length ? await getAllByRef(tracks.slice(0, 400)) : new Map();
  const docs = new Map([...series.map((s) => [s._path ?? `series/${s.id}`, s]), ...fetched, ...fetched2]);
  return project({ profileid, query, pmd, rules, tiers, bigLevels, series, masters, myPlaylists, analytics, docs, allTime }, opts);
}

module.exports = Object.freeze({
  name: "contentLookup",
  description: "Find EiFlix content BY NAME for a participant (contentName=…): every matching series (any tier) and curated playlist (master playlists by title or containing the series, and the participant's own copies). Says whether they can watch it IN THE APP (via_playlist_active = a copy the app shows: not deleted, dated within the last 2 months, expiry day not passed | free_series = series.type free, open to everyone | eligible_by_tier | assigned_not_copied | via_playlist_hidden_old_date = not expired but dated over 2 months ago so the app does not load it (recreate, extending does not help) | via_playlist_expired | locked | not_found; restricted_inactive when the participant is not active and access would come from a tier or an expired / missing playlist — a live playlist and free series stay open — with accessIfActive), expiresOnIst / lastDayIst (the app shows it through the picked day; the 2-month window can end first), which tier unlocks it and the rules to reach it, progress, expiry, and content setup problems (series without tier — not raised for free / exclusive series — or episodes, missing episodes, deleted or expired playlists, assignment not copied to the participant). P1: each series has playback {episodes, hls, mp4Fallback, none, missing, verdict all_hls | some_not_hls | some_episodes_broken | nothing_plays} — what the EiFlix player can actually play (Publitio HLS, else the plain url); configIssues episode_no_playable_url / episode_not_hls. Use it to tell one broken video from an access block. Team actions are reported, never performed.",
  input_schema: withFilter("contentName", { type: "string", description: "Name (or part of it) of the series or playlist the participant asked for" }),
  sources: [C.SERIES.name, C.BUFFERMIX.name, C.RECOMMENDED_PLAYLIST.name, C.PMD.name, C.TIER_ACCESS.name, C.TIER.name, C.BIG_AGGREGATE_LEVEL.name, C.CONTENT_ANALYTICS.name, C.PARTICIPANT_CONTENT_ANALYTICS.name, C.SOLAR_VOICE_AUDIOS.name, C.EPISODES.name, C.SOLAR_VOICE_PLAYLIST.name, C.CONTENT_URLS.name, C.PRODUCTS.name],
  handler: (input, ctx = {}) => load(input.profileid, { ...input, now: ctx.now }),
  load, project, matchScore, seriesIssues, playbackSummaryOf, masterIssues, missingCopyTypes, statusOf,
});
