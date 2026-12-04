/**
 * eiflixAccess — what EiFlix content the participant can watch and why: their tier, the tier the
 * rules say they should have, every tier rule evaluated for them, the series their tier unlocks with
 * progress per series, the raw viewing rows, and their recommended playlists with validity.
 *
 * Reads:
 *   participant metadata — tier[] (tier ids, WRITTEN by eiflix-tier.js updateParticipantMetadataTierAccess,
 *     re-run on profile / journey / product / big-level changes and for everyone when the tier config
 *     changes), activejourney, lastcompletedjourney, consumedproducts[] (product ids, one per completion).
 *   tier access config — rules { tierid, tieraccessby: "biglevel" | "product",
 *     biglevel[{ atcmodel, biglevelid[] }], productaccess{ journeyid: [{ productid, count }] } }.
 *   tier — { id, tier (name), tiereligibilitymessage, tierUpgrademessage, tierdowngrademessage }.
 *   big aggregate level — the participant's B!G levels { atcmodel, level -> biglevel }.
 *   series — { seriesName, type, tier[] -> tier, sequence[] -> episodes }: series whose tier[] holds one of the
 *     participant's current or expected tiers, PLUS every series with type "free" — the app opens free series to
 *     everyone, active or not (eiflixHome.dart:843-860; T5 #11716 / #11646, 2026-12-02).
 *   content analytics (profileid) · episodes (duration) · recommended mix playlist (profileid) ·
 *   journey / products / biglevel (names).
 *
 * expectedTiers re-runs the SAME rules as eiflix-tier.js (including its fallback tiers) so a tier the
 * Cloud Function would change shows as tierMismatch. This tool never writes the tier.
 * atcmodel is used only to match B!G-level rules (reference config); it is never returned.
 */
const { C, col, docsOf, docById, getAllByRef, stripHidden } = require("../collection");
const {
  PARTICIPANT_INPUT_SCHEMA, envelope, emptyEnvelope, parseOptions,
  toIso, refId, refPath, plural, sinceFilter,
} = require("../envelope");
const { projectPlaylist } = require("./recommendation");
const P = require("../progress");

/** Fallback tiers hard-coded in eiflix-tier.js (ids of `tier` docs). */
const DEFAULT_TIER_ACTIVE = "2yDtPQVMVqe80S8cB2DR";      // journey, but no product rule met / nothing consumed
const DEFAULT_TIER_NO_JOURNEY = "2UjrsgbxwY2nitzMSxRN";  // no active or last completed journey
const first = (...vals) => vals.find((v) => v != null && v !== "") ?? null;

/**
 * Where a wrong tier is fixed. No screen sets ONE participant's tier: Content > Participant Tier Access only displays it
 * (viewparticipant-tier-access writes nothing). participant metadata.tier[] is written only by eiflix-tier.js, which
 * participantmetadata.js re-runs on profile / journey / product / B!G-level changes and for everyone on a rule change.
 * The everyone-run (totalparticipant_tierupdate, on any `tier access config` write, eiflix-tier.js:166) reads the B!G
 * levels with the LITERAL key 'profileid' (eiflix-tier.js:222), so it finds no levels and drops every B!G-level tier
 * until each participant's own update runs again — the fix text warns about it.
 */
const TIER_FIX_WHERE = "Content > Tier Access Config (tier rules) / Content > Series (series tier) — the participant's tier itself is set by the eiflix-tier Cloud Function";
const TIER_FIX_HOW = "No screen sets one participant's tier. Check the tier rule (Tier Access Config) and the series' tier (Configure series) and correct whichever is wrong. CAUTION: saving a tier rule re-runs the tier for EVERY participant, and that bulk run ignores B!G levels (eiflix-tier.js:222 looks up the literal key 'profileid'), so B!G-level tiers are dropped for everyone until each participant's own update runs again — check with tech before editing a rule. If the rules are right, the tier update has not run since their journey / products changed: any change to their profile, journey or products re-runs it for that participant (with their B!G levels).";

/**
 * Participant status for EiFlix access, shared with contentLookup. eiflix-tier.js keeps assigning tiers from
 * lastcompletedjourney when there is no active journey, so a non-active participant can still HOLD a tier.
 * Operator decision 2026-11-18: EiFlix is RESTRICTED for non-active participants (customerstatus !== "active").
 * No customerstatus at all = unknown (isActive null) = not restricted.
 */
function statusOf(pmd) {
  const s = pmd?.customerstatus ?? null;
  return {
    customerstatus: s, isActive: s == null ? null : s === "active",
    activejourney: refId(pmd?.activejourney ?? null), lastcompletedjourney: refId(pmd?.lastcompletedjourney ?? null),
    tierJourneySource: pmd?.activejourney ? "activejourney" : pmd?.lastcompletedjourney ? "lastcompletedjourney" : null,
  };
}
const nameOf = (d) => (d ? first(d.tier, d.seriesName, d.journey, d.product, d.name, d.title, d.level) : null);

/** Same algorithm as eiflix-tier.js updateParticipantMetadataTierAccess, as data. */
function evaluateTiers(pmd, rules, bigLevels) {
  const expected = [];
  const add = (tierid, reason, ruleid) => { if (tierid && !expected.some((e) => e.tierid === tierid)) expected.push({ tierid, reason, ruleid }); };
  const results = [];
  const levels = bigLevels || [];
  // 1. B!G level rules (only when the participant has any level)
  for (const r of (rules || []).filter((x) => x.tieraccessby === "biglevel")) {
    const reqs = (Array.isArray(r.biglevel) ? r.biglevel : []).map((b) => {
      const ids = Array.isArray(b?.biglevelid) ? b.biglevelid.map(refId) : [];
      const matched = levels.filter((e) => e.atcmodel === b?.atcmodel && ids.includes(refId(e.level))).map((e) => refId(e.level));
      return { biglevelids: ids, matchedLevels: matched, met: matched.length > 0 };
    });
    const met = levels.length > 0 && reqs.some((q) => q.met);
    results.push({ ruleid: r.id ?? null, tierid: r.tierid ?? null, by: "biglevel", evaluated: levels.length > 0, met, requirements: reqs });
    if (met) add(r.tierid, "big level rule", r.id ?? null);
  }
  const byLevel = expected.length > 0;
  // 2. product rules for the basis journey (only when no level rule gave a tier)
  const basis = pmd?.activejourney || pmd?.lastcompletedjourney || null;
  const consumed = Array.isArray(pmd?.consumedproducts) ? pmd.consumedproducts.map(String) : [];
  const productStage = !!basis && consumed.length > 0 && !byLevel;
  let productMet = false;
  for (const r of (rules || []).filter((x) => x.tieraccessby === "product")) {
    const list = basis && r.productaccess && Object.prototype.hasOwnProperty.call(r.productaccess, basis) ? r.productaccess[basis] : null;
    const reqs = (Array.isArray(list) ? list : []).map((q) => {
      const n = consumed.filter((p) => p === String(q?.productid)).length;
      return { productid: q?.productid ?? null, count: Number(q?.count) || 0, consumed: n, met: n >= (Number(q?.count) || 0) };
    });
    const met = productStage && reqs.some((q) => q.met);
    results.push({ ruleid: r.id ?? null, tierid: r.tierid ?? null, by: "product", appliesToJourney: list != null, evaluated: productStage && list != null, met, requirements: reqs });
    if (met) { add(r.tierid, "product rule", r.id ?? null); productMet = true; }
  }
  // 3. fallbacks — exactly as the Cloud Function (the else-branch also runs after a level match)
  if (productStage) { if (!productMet) add(DEFAULT_TIER_ACTIVE, "default: journey, no product rule met", null); }
  else if (!basis) add(DEFAULT_TIER_NO_JOURNEY, "default: no active or completed journey", null);
  else add(DEFAULT_TIER_ACTIVE, consumed.length ? "default: journey (big level matched)" : "default: journey, nothing consumed yet", null);
  return { expected, results, basis, consumedCount: consumed.length };
}

/**
 * Progress on one series (shared model, ../progress.js). completedAllTime comes from the
 * `participant content analytics.eiflixseries[]` rollup — it marks the series completed even when the recent
 * view rows (capped per call) don't show every episode.
 */
function seriesProgress(s, progress, episodes, completedSeries = new Set()) {
  const ids = (Array.isArray(s.sequence) ? s.sequence : []).map(refId).filter(Boolean);
  const items = ids.map((id) => P.itemFor(id, `episodes/${id}`, "eiflixcontent", progress, episodes));
  const sum = P.summarize(items);
  const watched = items.filter((i) => i.status !== "notStarted");
  const completedAllTime = completedSeries.has(s.id);
  const status = completedAllTime || (sum.totalItems && sum.completed === sum.totalItems) ? "completed" : watched.length ? "inProgress" : "notStarted";
  const next = items.find((i) => i.status !== "completed") || null;
  return {
    totalEpisodes: sum.totalItems, watchedEpisodes: watched.length, completedEpisodes: sum.completed, inProgressEpisodes: sum.inProgress, notStartedEpisodes: sum.notStarted,
    progressPct: sum.completedPct, startedPct: sum.startedPct, averageProgressPct: sum.averageProgressPct, completedAllTime, status,
    lastWatched: sum.lastWatched,
    nextEpisode: next ? { videoid: next.videoid, title: next.title, status: next.status, progressPct: next.progressPct, lastPosition: next.lastPosition } : null,
    watched: watched.sort((a, b) => (b.lastWatched || "").localeCompare(a.lastWatched || "")),
  };
}

/** Pure projection. raw = { pmd, rules[], tiers: Map(id -> tier doc), bigLevels[], series[], analytics[], episodes: Map, playlists[], names: Map } */
function project(raw, opts = {}) {
  const { limit, since, now } = parseOptions(opts);
  const pmd = stripHidden(raw.pmd) || {};
  const tiers = raw.tiers || new Map(), names = raw.names || new Map(), episodes = raw.episodes || new Map();
  const tierName = (id) => nameOf(tiers.get(String(id))) ?? null;
  const current = (Array.isArray(pmd.tier) ? pmd.tier : []).map(refId).filter(Boolean);
  const ev = evaluateTiers(pmd, raw.rules || [], raw.bigLevels || []);
  const expectedIds = ev.expected.map((e) => e.tierid);
  const missing = expectedIds.filter((t) => !current.includes(t)), extra = current.filter((t) => !expectedIds.includes(t));
  const mismatch = missing.length > 0 || extra.length > 0;

  const tierItems = [...tiers.values()].map((t) => {
    const id = String(t.id);
    const held = current.includes(id), exp = ev.expected.find((e) => e.tierid === id) || null;
    return { kind: "tier", tierid: id, name: nameOf(t), status: held ? "held" : exp ? "expected_not_held" : "locked", expectedReason: exp?.reason ?? null,
      eligibilitymessage: t.tiereligibilitymessage || null, upgrademessage: t.tierUpgrademessage || null,
      customersupport: (Array.isArray(t.customersupport) ? t.customersupport : []).map((s) => String(s).trim()).filter(Boolean) };
  }).sort((a, b) => ["held", "expected_not_held", "locked"].indexOf(a.status) - ["held", "expected_not_held", "locked"].indexOf(b.status));

  const ruleItems = ev.results.map((r) => ({
    kind: "rule", ...r, tiername: tierName(r.tierid),
    requirements: r.requirements.map((q) => (r.by === "product"
      ? { ...q, productname: nameOf(names.get(`products/${q.productid}`)) }
      : { ...q, biglevels: q.biglevelids.map((id) => nameOf(names.get(`biglevel/${id}`)) ?? id), matchedLevels: q.matchedLevels.map((id) => nameOf(names.get(`biglevel/${id}`)) ?? id) })),
  }));

  const progress = P.progressMap(raw.analytics);
  const completedSeries = new Set(raw.allTime?.ids || []);
  const seriesIdsByVideo = new Map();
  const seriesItems = (raw.series || []).map((s) => {
    const tierIds = (Array.isArray(s.tier) ? s.tier : []).map(refId);
    for (const v of (s.sequence || []).map(refId)) seriesIdsByVideo.set(v, [...(seriesIdsByVideo.get(v) || []), s.id]);
    const free = String(s.type ?? "").toLowerCase() === "free";
    const byTier = tierIds.some((t) => current.includes(t));
    return {
      kind: "series", seriesid: s.id, name: s.seriesName ?? s.name ?? null, seriesType: s.type ?? null, free,
      // free = open to everyone in the app, active or not; otherwise a held tier
      eligibleNow: free || byTier, accessBy: free ? "free" : byTier ? "tier" : null,
      eligibleWithExpectedTier: free || tierIds.some((t) => expectedIds.includes(t)),
      viaTiers: tierIds.filter((t) => current.includes(t) || expectedIds.includes(t)).map((t) => ({ tierid: t, name: tierName(t) })),
      ...seriesProgress(s, progress, episodes, completedSeries),
    };
  });
  const ORDER = { inProgress: 0, completed: 1, notStarted: 2 };
  seriesItems.sort((a, b) => (ORDER[a.status] - ORDER[b.status]) || (b.lastWatched || "").localeCompare(a.lastWatched || "") || String(a.name).localeCompare(String(b.name)));
  const eligible = seriesItems.filter((s) => s.eligibleNow);

  const livePlaylists = (raw.playlists || []).filter((p) => p.delete !== true);
  const playlistItems = livePlaylists.map((p) => { const pl = projectPlaylist(p, progress, episodes, now, completedSeries); return { ...pl, kind: "playlist", playlistKind: pl.kind }; })
    .sort((a, b) => (b.date || "").localeCompare(a.date || ""));

  const viewRows = (raw.analytics || []).filter((r) => /eiflix/i.test(String(r.type ?? "")) || seriesIdsByVideo.has(refId(r.videoid)))
    .map((r) => ({ kind: "view", logdate: toIso(r.logdate), videoid: refId(r.videoid), videoname: r.videoname ?? null, type: r.type ?? null,
      totaltimespend: Number(r.totaltimespend) || 0, position: P.parsePosition(r.lastwatchedtime), totalruntime: Number(r.totalruntime) || null,
      statusflag: r.status ?? null, seriesids: seriesIdsByVideo.get(refId(r.videoid)) || [] }))
    .sort((a, b) => (b.logdate || "").localeCompare(a.logdate || ""));

  const fixed = [...tierItems, ...ruleItems, ...seriesItems, ...playlistItems];
  // since + limit apply to the view rows only; tiers, rules, series and playlists are always all returned
  const viewsShown = sinceFilter(viewRows, "logdate", since).slice(0, limit);
  const items = [...fixed, ...viewsShown];
  const basisName = ev.basis ? nameOf(names.get(`journey/${ev.basis}`)) : null;
  const tn = (ids) => ids.map((t) => tierName(t) || t);
  const inProg = eligible.filter((s) => s.status === "inProgress"), done = eligible.filter((s) => s.status === "completed"), notStarted = eligible.filter((s) => s.status === "notStarted");
  const expiredPl = playlistItems.filter((p) => p.isExpired).length;
  const locked = tierItems.filter((t) => t.status === "locked");
  // Support guidance stored on the tier records (tier.customersupport[], Add Tier screen) for the tiers they hold
  const supportGuidance = current.flatMap((t) => {
    const d = tiers.get(String(t));
    return (Array.isArray(d?.customersupport) ? d.customersupport : []).map((s) => String(s).trim()).filter(Boolean).map((text) => ({ tierid: t, tier: tierName(t), text }));
  });
  // Non-active participants: EiFlix is restricted (operator decision 2026-11-18) even though eiflix-tier.js keeps
  // their tier from lastcompletedjourney. Eligible series stay listed (what they would get back on restart).
  const status = statusOf(pmd);
  const restricted = status.isActive === false;
  // ONE definition of "active subscriber", the same as the restriction: customerstatus; only when it is missing
  // does an active journey decide (before: activejourney only, so the headline could say "active" AND "RESTRICTED")
  const activeSubscriber = status.isActive ?? !!pmd.activejourney;
  // Team actions: REPORTED only — this tool never changes a tier or a playlist. None while restricted.
  const teamActions = [];
  if (mismatch && !restricted) {
    teamActions.push({
      action: "correct_tier", who: "team", where: TIER_FIX_WHERE,
      detail: `Tier is ${current.length ? tn(current).join(", ") : "none"}; the rules give ${tn(expectedIds).join(", ")}. ${TIER_FIX_HOW}`,
      current: tn(current), expected: tn(expectedIds),
    });
  }
  for (const p of restricted ? [] : playlistItems.filter((x) => x.isExpired)) {
    teamActions.push({
      action: "extend_playlist", who: "team", where: "App Engagement > Manage Recommended Playlist",
      detail: `Playlist "${p.title || p.playlistid}" expired on ${p.expireDayIst ? `${p.expireDayIst} (IST)` : "?"} — extend its expiry date if the participant still needs it.`,
      playlistid: p.playlistid, title: p.title, expiredate: p.expiredate, expireDayIst: p.expireDayIst ?? null,
    });
  }
  const head = [
    `Tier ${current.length ? tn(current).join(", ") : "none"}${mismatch ? ` — MISMATCH: rules give ${tn(expectedIds).join(", ")}` : " (matches the rules)"}`,
    `${activeSubscriber ? "active" : "NOT active"} subscriber (customerstatus ${status.customerstatus ?? "unknown"}${pmd.activejourney ? "" : ", no active journey"})${basisName || ev.basis ? `, basis journey ${basisName || ev.basis}` : ""}`,
    `${eligible.length} eligible series: ${inProg.length} in progress, ${done.length} completed, ${notStarted.length} not started` +
      (inProg[0] ? ` (latest: ${inProg[0].name} ${inProg[0].watchedEpisodes}/${inProg[0].totalEpisodes})` : ""),
  ];
  if (playlistItems.length) head.push(`${plural(playlistItems.length, "playlist")}${expiredPl ? ` (${expiredPl} expired)` : ""}`);
  if (locked.length) head.push(`locked tiers: ${locked.map((t) => t.name || t.tierid).join(", ")}`);
  if (teamActions.length) head.push(`team actions: ${teamActions.map((a) => a.action).join(", ")}`);
  // what the app still opens for a non-active participant: free series and live (app-visible) recommended playlists
  const freeSeries = seriesItems.filter((s) => s.free);
  const visiblePlaylists = playlistItems.filter((p) => p.appVisible);
  // N2 (#11956): what she can open NOW, as the app decides (episode.dart:101-108): a series in a recommended playlist
  // the app shows, or a free series, opens for anyone; a tier series opens ONLY when customerstatus is "active".
  const visibleIds = new Set(visiblePlaylists.map((p) => p.playlistid).filter(Boolean));
  const recommendedSeries = new Set(livePlaylists.filter((p) => visibleIds.has(p.id)).flatMap((p) => (Array.isArray(p.list) ? p.list : []).map(refId)).filter(Boolean));
  for (const s of seriesItems) {
    s.inLivePlaylist = recommendedSeries.has(s.seriesid);
    s.watchableNow = s.free || s.inLivePlaylist || (!restricted && s.accessBy === "tier");
    s.lockedWhileRestricted = restricted && s.accessBy === "tier" && !s.free && !s.inLivePlaylist;
  }
  const watchable = seriesItems.filter((s) => s.watchableNow), lockedNow = seriesItems.filter((s) => s.lockedWhileRestricted);
  if (restricted) head[2] = `${lockedNow.length} tier series LOCKED while not active (never list them as available) · watchable now: ${watchable.length} (free or in a live recommended playlist)`;
  const stillOpen = [freeSeries.length ? `${freeSeries.length} free series` : null, visiblePlaylists.length ? plural(visiblePlaylists.length, "live recommended playlist") : null].filter(Boolean);
  if (restricted) head.unshift(`EiFlix RESTRICTED — participant ${status.customerstatus}, last journey ${basisName || status.lastcompletedjourney || "none"}; restart the journey to regain access` +
    (stillOpen.length ? ` (still open in the app: ${stillOpen.join(", ")})` : ""));

  return envelope({
    now,
    summary: {
      headline: head.join(" · "),
      eiflixRestricted: restricted, participant: status,
      isActiveSubscriber: activeSubscriber, hasActiveJourney: !!pmd.activejourney,
      basisJourney: ev.basis ? { journeyid: ev.basis, name: basisName, source: pmd.activejourney ? "activejourney" : "lastcompletedjourney" } : null,
      consumedProductCount: ev.consumedCount,
      currentTiers: current.map((t) => ({ tierid: t, name: tierName(t) })),
      expectedTiers: ev.expected.map((e) => ({ tierid: e.tierid, name: tierName(e.tierid), reason: e.reason, ruleid: e.ruleid })),
      tierMismatch: mismatch, missingTiers: tn(missing), extraTiers: tn(extra),
      lockedTiers: locked.map((t) => ({ tierid: t.tierid, name: t.name, eligibilitymessage: t.eligibilitymessage })),
      eligibleSeriesNames: eligible.map((s) => s.name),
      freeSeriesNames: freeSeries.map((s) => s.name), // open to everyone, also while restricted
      // N2: list only these to the participant; lockedWhileRestricted = her tier series she cannot open until active again
      watchableNowNames: watchable.map((s) => s.name), lockedWhileRestrictedNames: lockedNow.map((s) => s.name),
      openWhileRestricted: restricted ? { freeSeries: freeSeries.map((s) => s.name), livePlaylists: visiblePlaylists.map((p) => p.title || p.playlistid) } : null,
      seriesInProgress: inProg.map((s) => ({ name: s.name, watched: s.watchedEpisodes, completed: s.completedEpisodes, total: s.totalEpisodes, averageProgressPct: s.averageProgressPct, nextEpisode: s.nextEpisode })),
      allTimeCompletedSeries: raw.allTime ? {
        hasRollup: raw.allTime.hasRollup, count: raw.allTime.ids.length,
        series: raw.allTime.ids.map((id) => ({ seriesid: id, name: nameOf(names.get(`series/${id}`)) ?? (raw.series || []).find((s) => s.id === id)?.seriesName ?? null })),
      } : null,
      playlistsActive: playlistItems.filter((p) => !p.isExpired).length, playlistsExpired: expiredPl,
      // what the app actually shows (recommendation.appViewOf: dated within 2 months, expiry day not passed)
      playlistsShownInApp: visiblePlaylists.length,
      playlistsHiddenByAppDateWindow: playlistItems.filter((p) => !p.isExpired && !p.appVisible).length,
      // progress uses the latest 1,000 viewing rows (cost cap): true = older viewing may show as notStarted (completedAllTime is unaffected)
      viewingRowsCapped: (raw.analytics || []).length >= 1000,
      supportGuidance, teamActions,
    },
    counts: {
      total: fixed.length + viewRows.length, returned: items.length,
      tiers: tierItems.length, rules: ruleItems.length, series: seriesItems.length, eligibleSeries: eligible.length,
      seriesInProgress: inProg.length, seriesCompleted: done.length, seriesNotStarted: notStarted.length,
      playlists: playlistItems.length, playlistsExpired: expiredPl, playlistsDeleted: (raw.playlists || []).length - livePlaylists.length,
      views: viewRows.length, viewsReturned: viewsShown.length,
    },
    items,
  });
}

async function load(profileid, opts = {}) {
  const [pmd, rules, tierDocs, bigLevels, analytics, playlists] = await Promise.all([
    docById(C.PMD, profileid),
    docsOf(C.TIER_ACCESS).catch(() => []),
    docsOf(C.TIER).catch(() => []),
    docsOf(C.BIG_AGGREGATE_LEVEL, (c) => c.where("profileid", "==", profileid)).catch(() => []),
    docsOf(C.CONTENT_ANALYTICS, (c) => c.where("profileid", "==", profileid).orderBy("logdate", "desc").limit(1000))
      .catch(() => docsOf(C.CONTENT_ANALYTICS, (c) => c.where("profileid", "==", profileid).limit(1000))).catch(() => []),
    docsOf(C.RECOMMENDED_PLAYLIST, (c) => c.where("profileid", "==", profileid)).catch(() => []),
  ]);
  if (!pmd) return emptyEnvelope("No participant metadata for this profile — EiFlix tier unknown.", parseOptions(opts).now);
  const allTime = await P.loadAllTimeSeries(profileid);
  // tier docs keyed by doc id AND their `id` field (eiflix-tier.js maps by the field)
  const tiers = new Map();
  for (const t of tierDocs) { tiers.set(String(t.id), t); if (t._path) tiers.set(t._path.split("/").pop(), t); }
  const ev = evaluateTiers(pmd, rules, bigLevels);
  const tierIds = [...new Set([...(Array.isArray(pmd.tier) ? pmd.tier : []).map(refId), ...ev.expected.map((e) => e.tierid)].filter(Boolean))];
  const chunks = [];
  for (let i = 0; i < tierIds.length; i += 30) chunks.push(tierIds.slice(i, i + 30).map((id) => col(C.TIER).doc(id)));
  const seriesLists = await Promise.all([
    ...chunks.map((refs) => docsOf(C.SERIES, (c) => c.where("tier", "array-contains-any", refs)).catch(() => [])),
    // free series: open to everyone in the app whatever the tier (T5)
    docsOf(C.SERIES, (c) => c.where("type", "==", "free")).catch(() => []),
  ]);
  const seen = new Set();
  const series = seriesLists.flat().filter((s) => (seen.has(s.id) ? false : seen.add(s.id)));
  const watchedIds = new Set(analytics.map((r) => refId(r.videoid)).filter(Boolean));
  const nameRefs = allTime.ids.slice(0, 200).map((id) => `series/${id}`); // names of all-time completed series
  if (ev.basis) nameRefs.push(`journey/${ev.basis}`);
  for (const r of ev.results) for (const q of r.requirements) {
    if (r.by === "product" && q.productid) nameRefs.push(`products/${q.productid}`);
    if (r.by === "biglevel") for (const id of q.biglevelids) nameRefs.push(`biglevel/${id}`);
  }
  // playlist contents (series / solar voice playlists / content_urls and what is inside them) + watched episodes
  const [watchedDocs, playlistDocs, names] = await Promise.all([
    getAllByRef([...watchedIds].slice(0, 500).map((id) => `episodes/${id}`)),
    P.loadPlaylistDocs(playlists.filter((p) => p.delete !== true)),
    getAllByRef(nameRefs),
  ]);
  const episodes = new Map([...watchedDocs, ...playlistDocs]);
  return project({ pmd, rules, tiers, bigLevels, series, analytics, episodes, playlists, names, allTime }, opts);
}

module.exports = Object.freeze({
  name: "eiflixAccess",
  description: "What EiFlix content the participant can watch and why: current tier vs the tier the rules give (mismatch flag), every tier rule evaluated for them (big level / consumed products), locked tiers with their eligibility message, every eligible series with episodes watched / completed / not started (accessBy tier, or free = series.type free, open to everyone in the app also while restricted — summary.freeSeriesNames / openWhileRestricted), raw viewing rows, and recommended playlists with expiry (isExpired, daysLeft by IST day) and whether the app shows them (playlistsShownInApp / playlistsHiddenByAppDateWindow). A correct_tier action warns that saving a tier rule re-runs everyone without B!G levels. N2: each series has watchableNow (free, or in a recommended playlist the app shows, or a held tier while customerstatus is active) and lockedWhileRestricted; summary.watchableNowNames is the ONLY list to give a non-active participant — never list lockedWhileRestrictedNames as available. Read-only — never changes the tier.",
  input_schema: PARTICIPANT_INPUT_SCHEMA,
  sources: [C.PMD.name, C.TIER_ACCESS.name, C.TIER.name, C.BIG_AGGREGATE_LEVEL.name, C.SERIES.name, C.CONTENT_ANALYTICS.name, C.PARTICIPANT_CONTENT_ANALYTICS.name, C.EPISODES.name, C.RECOMMENDED_PLAYLIST.name, C.JOURNEY.name, C.PRODUCTS.name, C.BIG_LEVEL.name],
  handler: (input, ctx = {}) => load(input.profileid, { ...input, now: ctx.now }),
  load, project, evaluateTiers, seriesProgress, statusOf, DEFAULT_TIER_ACTIVE, DEFAULT_TIER_NO_JOURNEY, TIER_FIX_WHERE, TIER_FIX_HOW,
});
