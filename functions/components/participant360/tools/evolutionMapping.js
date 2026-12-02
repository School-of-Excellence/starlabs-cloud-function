/**
 * evolutionMapping — the participant's Evolution Mapping videos: whether she can watch them NOW (the 48-hour window),
 * which videos she was given, where she is in the queue (Scope Enhancement done? in the Evolution Mapping stage?),
 * plus the accelerated-evolution (AEL) ladder and her evolution wishlist.
 *
 * How access works (read from the code, #12009):
 *   1. Her queue token reaches stage "In Evolution Mapping Activity" -> queuesystem.js:766 sends WATI
 *      `em_now_available_48hrs` and stamps liveevolutionmapping/{profileid}.lastupdated (it does NOT set live).
 *   2. The team makes the videos live: Angular Evolution Mapping > Live Evolution Mapping > make live
 *      (live-evolution-mapping.component.ts:309) sets videolist (video URLs), title, live, lastupdated = now and
 *      marks each evolutionmappingvideo urllive: true. Who did it is not stored.
 *   3. appointment.js:1501 (scheduled): 24 h after lastupdated -> WATI `em_activity_24hrs_left`; 48 h -> WATI
 *      `em_activity_expired` + live: false — only while her token is Active in that stage in a live queue. The
 *      Angular participant screen also sets live: false when opened more than 48 h after lastupdated.
 *   So the 48 hours is the VIEWING WINDOW from lastupdated; re-enabling = make live again (restarts it). No rule
 *   gates it by cohort or segment.
 *
 * access.state:
 *   available        live, less than 48 h since lastupdated
 *   window_expired   48 h passed (live may still read true until the scheduler / Angular turns it off)
 *   not_made_live    her token is in "In Evolution Mapping Activity" but the videos were never made live (no `live`)
 *   disabled         live false while the 48 h had not run out (turned off early)
 *   never_enabled    no live record
 *
 * Reads: participant metadata (currentael, completedael, crossovermetric, extendedlifeimpact) · liveevolutionmapping
 * (doc id = profileid) · evolutionmappingvideo (her uploaded videos) · accelerated evolution level · participant AEL ·
 * evolutionwishlistlog · queue_token + queue stage log (stage names and times only — token level, never ATC).
 */
const { C, docsOf, docById, stripHidden } = require("../collection");
const {
  PARTICIPANT_INPUT_SCHEMA, envelope, emptyEnvelope, parseOptions,
  toIso, toMs, refId, plural, newestFirst, normalizeStatus,
} = require("../envelope");
const { IST_OFFSET_MS } = require("../delivery");

const first = (...vals) => vals.find((v) => v != null && v !== "") ?? null;
const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

const WINDOW_HOURS = 48;
const EM_STAGE = "In Evolution Mapping Activity";
const SE_STAGE = "Scope Enhancement";
const TERMINAL_TOKEN = new Set(["cancelled", "canceled", "transferred", "completed", "complete", "delivered"]);
const WHERE_MAKE_LIVE = "Evolution Mapping > Live Evolution Mapping (make live)";
/** "YYYY-MM-DD HH:mm IST" for replies (the window ends at an exact time, not a day). */
const istText = (ms) => (ms == null ? null : new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 16).replace("T", " ") + " IST");

/** Queue stage facts: Scope Enhancement completion and the Evolution Mapping stage. tokens / logs = this participant's. */
function stageFactsOf(tokens = [], logs = []) {
  const rows = logs.map((l) => ({ at: toMs(first(l.logdate, l.createdon)), prev: l.previousstage ?? null, cur: l.currentstage ?? null, token: l.docid ?? l.logdocid ?? null }))
    .filter((r) => r.at != null).sort((a, b) => a.at - b.at);
  const seEntered = rows.find((r) => r.cur === SE_STAGE) || null;
  const seLeft = rows.find((r) => r.prev === SE_STAGE && r.cur !== SE_STAGE) || null;
  const emEntered = [...rows].reverse().find((r) => r.cur === EM_STAGE) || null;
  const live = tokens.filter((t) => !TERMINAL_TOKEN.has(normalizeStatus(t.tokenstatus)));
  const emToken = live.find((t) => t.currentstage === EM_STAGE) || null;
  const current = emToken || live[0] || null;
  return {
    scopeEnhancementCompleted: !!seLeft,
    scopeEnhancementStartedAt: seEntered ? new Date(seEntered.at).toISOString() : null,
    scopeEnhancementCompletedAt: seLeft ? new Date(seLeft.at).toISOString() : null, nextStageAfterScopeEnhancement: seLeft?.cur ?? null,
    currentStage: current?.currentstage ?? null, currentTokenId: current?.id ?? null, currentQueueId: refId(current?.queueref) ?? null,
    inEvolutionMappingStage: !!emToken,
    evolutionMappingStageEnteredAt: emEntered ? new Date(emEntered.at).toISOString() : null,
    source: "queue_token + queue stage log (stage names and times only)",
  };
}

/** The 48-hour viewing window from liveevolutionmapping/{profileid}. live = that doc | null. */
function accessOf(live, stage, now) {
  const enabledMs = toMs(live?.lastupdated);
  const endsMs = enabledMs != null ? enabledMs + WINDOW_HOURS * 3600_000 : null;
  const nowMs = now.getTime();
  const isLive = live?.live === true;
  const open = endsMs != null && nowMs < endsMs;
  // live === false is written only when a window ends (scheduler / Angular) or someone turns it off, so it means
  // "was live"; a missing `live` means the videos were never made live (the stage move stamps lastupdated only).
  const wasLive = live?.live === false;
  let state;
  if (isLive && open) state = "available";
  else if ((isLive || wasLive) && endsMs != null && !open) state = "window_expired";
  else if (wasLive) state = "disabled";
  else if (stage.inEvolutionMappingStage) state = "not_made_live";
  else state = "never_enabled";
  const hoursLeft = state === "available" ? Math.max(0, Math.round(((endsMs - nowMs) / 3600_000) * 10) / 10) : null;
  return {
    state, live: live ? live.live === true : null, title: live?.title ?? null,
    enabledAt: enabledMs != null ? new Date(enabledMs).toISOString() : null, enabledAtIst: istText(enabledMs),
    windowEndsAt: endsMs != null ? new Date(endsMs).toISOString() : null, windowEndsAtIst: istText(endsMs),
    hoursLeft, windowHours: WINDOW_HOURS,
    rule: "videos are watchable for 48 h from liveevolutionmapping.lastupdated (set by make live, and stamped when her token reaches \"In Evolution Mapping Activity\"); re-enabling = make live again, which restarts the 48 h",
  };
}

function teamActionsOf(access, stage, liveVideos, uploaded) {
  const acts = [];
  if (access.state === "window_expired") {
    acts.push({ action: "re_enable", who: "team", where: WHERE_MAKE_LIVE, detail: `Her 48-hour window ended ${access.windowEndsAtIst}. Make the videos live again if she still needs them — that restarts 48 hours.` });
  } else if (access.state === "not_made_live" || access.state === "disabled") {
    acts.push({ action: "make_live", who: "team", where: WHERE_MAKE_LIVE, detail: access.state === "not_made_live"
      ? `She is in "${EM_STAGE}" but her videos were not made live. Make them live (48-hour window from then).`
      : "Her videos were turned off before the 48 hours ran out. Make them live again if that was not intended." });
  } else if (access.state === "never_enabled" && stage.inEvolutionMappingStage) {
    acts.push({ action: "make_live", who: "team", where: WHERE_MAKE_LIVE, detail: `She is in "${EM_STAGE}" but has no live record. Make her videos live.` });
  }
  if ((access.state !== "available") && !uploaded.length && (stage.inEvolutionMappingStage || stage.scopeEnhancementCompleted)) {
    acts.push({ action: "upload_videos", who: "team", where: "Evolution Mapping > add", detail: "No Evolution Mapping video has been uploaded for her yet (evolutionmappingvideo)." });
  }
  if (access.state === "available" && !liveVideos.length) {
    acts.push({ action: "check_video_list", who: "team", where: WHERE_MAKE_LIVE, detail: "She is live, but no video is in her live list." });
  }
  return acts;
}

/**
 * Pure projection. raw = { pmd, live (liveevolutionmapping/{profileid} | null), mappings[] (older shape, by profileid),
 *   videos[] (evolutionmappingvideo), levels[], ael[], wishlist[], tokens[], stageLogs[] }
 */
function project(raw, opts = {}) {
  const { limit, now } = parseOptions(opts);
  const pmd = stripHidden(raw.pmd) || {};
  const videos = (raw.videos || []).map((v, i) => ({ id: v.id, title: v.title ?? null, videourl: v.videourl ?? null, created: toIso(v.created), deleted: v.deleted === true, urllive: v.urllive === true, order: i + 1 }));
  const byId = new Map(videos.map((v) => [v.id, v]));
  // videolist holds video URLs (make live pushes item.videourl); older docs may hold ids
  const byUrl = new Map(videos.filter((v) => v.videourl).map((v) => [v.videourl, v]));
  const videoOf = (x) => (typeof x === "string" ? byUrl.get(x) || byId.get(x) || byId.get(refId(x)) : byId.get(refId(x))) || null;
  const liveDocs = [...new Map([...(raw.live ? [raw.live] : []), ...(raw.mappings || [])].map((m) => [m.id ?? m.profileid, m])).values()];
  const mappings = liveDocs.map((m) => {
    const isUrl = (x) => typeof x === "string" && /^https?:/.test(x);
    const list = (m.videolist || []).map((x) => videoOf(x) || { id: isUrl(x) ? null : refId(x), title: null, videourl: isUrl(x) ? x : null, created: null, deleted: false, urllive: null, order: null });
    return { kind: "mapping", id: m.id ?? null, title: m.title ?? null, live: m.live === true, created: toIso(m.created), lastupdated: toIso(m.lastupdated),
      counts: { videos: list.length, unmatched: list.filter((v) => v.title == null && v.created == null).length }, videos: list.map((v, i) => ({ ...v, order: i + 1 })) };
  });
  const liveRecord = raw.live || (raw.mappings || [])[0] || null;
  const stage = stageFactsOf(raw.tokens, raw.stageLogs);
  const access = accessOf(liveRecord, stage, now);
  const liveVideos = mappings.find((m) => m.id === (liveRecord?.id ?? null))?.videos || mappings[0]?.videos || [];
  const uploaded = videos.filter((v) => !v.deleted);
  const notInLiveList = uploaded.filter((v) => !liveVideos.some((l) => l.id === v.id));
  const teamActions = teamActionsOf(access, stage, liveVideos, uploaded);

  const achieved = new Map();
  for (const a of raw.ael || []) { const lvl = num(first(a.level, a.ael, a.currentael)); if (lvl != null && !achieved.has(lvl)) achieved.set(lvl, a); }
  const currentael = num(first(pmd.currentael, [...achieved.keys()].sort((a, b) => b - a)[0]));
  const completed = Array.isArray(pmd.completedael) ? pmd.completedael.map(num).filter((x) => x != null) : [...achieved.keys()];
  const levels = (raw.levels || []).map((l) => ({ level: num(first(l.level, l.order, l.id)), name: first(l.name, l.title, l.label) })).filter((l) => l.level != null).sort((a, b) => a.level - b.level)
    .map((l) => { const a = achieved.get(l.level); const done = completed.includes(l.level) || !!a || (currentael != null && l.level <= currentael); return { kind: "ael", level: l.level, name: l.name, achieved: done, achievedAt: a ? toIso(first(a.achievedon, a.date, a.created)) : null, source: a ? first(a.source, a.stagename, a.queuename) : null, isCurrent: l.level === currentael }; });
  const wishlist = newestFirst((raw.wishlist || []).map((w) => ({ kind: "wishlist", id: w.id, questionid: refId(first(w.questionref, w.questionid)), question: first(w.question, w.questiontext), answer: first(w.answer, w.wish, w.text), date: toIso(first(w.date, w.created)) })), "date");
  const all = [...mappings, ...levels, ...wishlist];
  const total = all.length;
  const items = all.slice(0, limit);
  const curName = levels.find((l) => l.isCurrent)?.name ?? null;

  const accessText = {
    available: `Evolution Mapping videos AVAILABLE until ${access.windowEndsAtIst} (${access.hoursLeft} h left, ${plural(liveVideos.length, "video")})`,
    window_expired: `Evolution Mapping window ENDED ${access.windowEndsAtIst} (opened ${access.enabledAtIst})`,
    not_made_live: `In "${EM_STAGE}" but the videos are NOT live`,
    disabled: "Evolution Mapping videos turned off before the 48 hours ended",
    never_enabled: "Evolution Mapping videos never made live",
  }[access.state];
  const stageText = stage.scopeEnhancementCompleted
    ? `Scope Enhancement completed ${istText(toMs(stage.scopeEnhancementCompletedAt))}`
    : stage.scopeEnhancementStartedAt ? "Scope Enhancement not completed" : "no Scope Enhancement on record";
  const headline = `${accessText} · ${stageText}${stage.currentStage ? ` · current stage "${stage.currentStage}"` : ""}` +
    (uploaded.length ? ` · ${plural(uploaded.length, "video")} uploaded${notInLiveList.length && liveVideos.length ? `, ${notInLiveList.length} not in the live list` : ""}` : " · no videos uploaded") +
    ` · AEL level ${currentael ?? "?"}${curName ? ` (${curName})` : ""}` +
    (teamActions.length ? ` · team actions: ${teamActions.map((a) => a.action).join(", ")}` : "");

  // nothing of HERS (the AEL level ladder is global config and does not count)
  const hasOwn = liveRecord || mappings.length || uploaded.length || (raw.ael || []).length || wishlist.length || currentael != null || stage.scopeEnhancementStartedAt || stage.currentStage;
  if (!hasOwn) {
    return emptyEnvelope("No evolution mapping on record for this profile.", now, { access, scopeEnhancement: stage, teamActions: [] });
  }
  return envelope({
    now,
    summary: {
      headline,
      access, // { state, live, title, enabledAt(+Ist), windowEndsAt(+Ist), hoursLeft, windowHours, rule }
      scopeEnhancement: stage, // { scopeEnhancementCompleted, …CompletedAt, currentStage, inEvolutionMappingStage, evolutionMappingStageEnteredAt }
      liveVideos: liveVideos.map((v) => ({ id: v.id, title: v.title, videourl: v.videourl })),
      videosNotInLiveList: notInLiveList.map((v) => ({ id: v.id, title: v.title })),
      teamActions,
      currentael, currentLevelName: curName, completedael: completed, crossovermetric: num(pmd.crossovermetric), extendedlifeimpact: num(pmd.extendedlifeimpact),
      liveMappingId: liveRecord?.id ?? null, liveMappingTitle: liveRecord?.title ?? null,
      lastVideoAt: newestFirst(videos, "created")[0]?.created ?? null, lastWishlistAt: wishlist[0]?.date ?? null,
    },
    counts: { total, mappings: mappings.length, videos: uploaded.length, videosDeleted: videos.filter((v) => v.deleted).length, liveVideos: liveVideos.length, videosNotInLiveList: notInLiveList.length,
      aelLevels: levels.length, aelAchieved: levels.filter((l) => l.achieved).length, wishlist: wishlist.length },
    items,
  });
}

async function load(profileid, opts = {}) {
  const [pmd, live, mappings, videos, levels, ael, wishlist, tokens, stageLogs] = await Promise.all([
    docById(C.PMD, profileid),
    docById(C.LIVE_EVOLUTION, profileid).catch(() => null), // doc id = profileid (Angular make live, queuesystem.js)
    docsOf(C.LIVE_EVOLUTION, (c) => c.where("profileid", "==", profileid)).catch(() => []),
    docsOf(C.EVOLUTION_VIDEO, (c) => c.where("profileid", "==", profileid)),
    docsOf(C.AEL_LEVELS),
    docsOf(C.PARTICIPANT_AEL, (c) => c.where("profileid", "==", profileid)).catch(() => []),
    docsOf(C.WISHLIST_LOG, (c) => c.where("profileid", "==", profileid)).catch(() => []),
    docsOf(C.QUEUE_TOKEN, (c) => c.where("profile_id", "==", profileid)).catch(() => []),
    docsOf(C.QUEUE_STAGE_LOG, (c) => c.where("profile_id", "==", profileid)).catch(() => []),
  ]);
  return project({ pmd, live, mappings, videos, levels, ael, wishlist, tokens, stageLogs }, opts);
}

module.exports = Object.freeze({
  name: "evolutionMapping",
  description: "Evolution Mapping videos for the participant: summary.access — can she watch them NOW: state available | window_expired | not_made_live | disabled | never_enabled, enabledAt and windowEndsAt (48 hours from liveevolutionmapping.lastupdated, also in IST), hoursLeft; the videos in her live list with titles and uploaded videos missing from it; summary.scopeEnhancement — Scope Enhancement completed and when, current queue stage, whether she is in \"In Evolution Mapping Activity\"; team actions (re_enable / make_live in Live Evolution Mapping — making live restarts the 48 hours; upload_videos). Videos are NOT enabled 48 hours after Scope Enhancement: the 48 hours is the viewing window. Also the AEL ladder and evolution wishlist. WhatsApp em_* messages: use communication.",
  input_schema: PARTICIPANT_INPUT_SCHEMA,
  sources: [C.PMD.name, C.LIVE_EVOLUTION.name, C.EVOLUTION_VIDEO.name, C.AEL_LEVELS.name, C.PARTICIPANT_AEL.name, C.WISHLIST_LOG.name, C.QUEUE_TOKEN.name, C.QUEUE_STAGE_LOG.name],
  handler: (input, ctx = {}) => load(input.profileid, { ...input, now: ctx.now }),
  load, project, accessOf, stageFactsOf, WINDOW_HOURS, EM_STAGE,
});
