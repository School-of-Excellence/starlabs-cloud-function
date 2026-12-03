/**
 * evolutionMapping — the participant's Evolution Mapping videos: whether she can watch them NOW (the 48-hour window),
 * which videos she was given, where she is in the queue (Scope Enhancement done? in the Evolution Mapping stage?),
 * plus the accelerated-evolution (AEL) ladder and her evolution wishlist.
 *
 * How access works (read from the code, #12009):
 *   1. Her queue token's stage CHANGES to "In Evolution Mapping Activity", that stage is not excluded
 *      (excludequeuestage) and its actiontype in the queue's stageproperty is "link" -> queuesystem.js:766-805 sends
 *      WATI `em_now_available_48hrs` and stamps liveevolutionmapping/{profileid}.lastupdated with merge. It does NOT
 *      set live, and it does NOT write profileid on the doc.
 *   2. The team makes the videos live in Angular Evolution Mapping > Live Evolution Mapping. That screen saves
 *      videolist (video URLs), title, lastupdated = now and live = its Live toggle, and marks each evolutionmappingvideo
 *      urllive: true (live-evolution-mapping.component.ts:297-330). The toggle is HIDDEN in "Make" mode (.html:21) and
 *      starts from `live || null` (:136), so making a CF-stamped doc live in Make mode saves live: null — the videos
 *      are listed but not live. live: true is written only by that toggle. Who did it is not stored.
 *   3. appointment.js:1501 (scheduled): 24 h after lastupdated -> WATI `em_activity_24hrs_left`; 48 h -> WATI
 *      `em_activity_expired` + live: false — only while her token is Active in that stage in a live queue. The
 *      participant page also sets live: false when opened more than 48 h after lastupdated (or with no lastupdated).
 *   4. The videos are shown on the Angular participant web page (participant-evolution-mapping), NOT in the Flutter
 *      app. The page needs a queue_token with currentstage = the page's stage, stagestatus "Approved" and tokenstatus
 *      "Active" (participant-evolution-mapping.component.ts:136-141) -> summary.page.wouldShow.
 *   So the 48 hours is the VIEWING WINDOW from lastupdated; re-enabling = make live again (restarts it). No rule
 *   gates it by cohort or segment.
 *
 * access.state:
 *   available        live, less than 48 h since lastupdated
 *   window_expired   48 h passed (live may still read true until the scheduler / Angular turns it off)
 *   disabled         live false while the 48 h had not run out (turned off early)
 *   live_not_saved   videos are in videolist but live is null / missing — Make mode saved without the Live toggle
 *   not_made_live    her token is in "In Evolution Mapping Activity" but the videos were never made live (no `live`)
 *   never_enabled    no live record
 * Data checks: liveDocMissingProfileid (CF-created doc, profileid never written — screens that query by profileid miss
 * it), deletedVideosStillLive (a video in the live list is deleted in evolutionmappingvideo).
 *
 * Reads: participant metadata (currentael, completedael, crossovermetric, extendedlifeimpact) · liveevolutionmapping
 * (doc id = profileid) · evolutionmappingvideo (her uploaded videos) · accelerated evolution level · participant AEL ·
 * evolutionwishlistlog · queue_token + queue stage log (stage names and times only — token level, never ATC).
 */
const { C, docsOf, docById, getAllByRef, stripHidden } = require("../collection");
const {
  PARTICIPANT_INPUT_SCHEMA, envelope, emptyEnvelope, parseOptions,
  toIso, toMs, refId, refPath, plural, newestFirst, normalizeStatus,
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
    // what the participant page checks on the token (participant-evolution-mapping.component.ts:136-141)
    emTokenStagestatus: emToken?.stagestatus ?? null, emTokenTokenstatus: emToken?.tokenstatus ?? null,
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
  // videos listed but live null / missing: Live Evolution Mapping in "Make" mode saved without its (hidden) toggle
  const listed = Array.isArray(live?.videolist) && live.videolist.length > 0;
  const liveUnset = live != null && live.live == null;
  let state;
  if (isLive && open) state = "available";
  else if ((isLive || wasLive) && endsMs != null && !open) state = "window_expired";
  else if (wasLive) state = "disabled";
  else if (liveUnset && listed) state = "live_not_saved";
  else if (stage.inEvolutionMappingStage) state = "not_made_live";
  else state = "never_enabled";
  const hoursLeft = state === "available" ? Math.max(0, Math.round(((endsMs - nowMs) / 3600_000) * 10) / 10) : null;
  return {
    state, live: live ? live.live === true : null, title: live?.title ?? null,
    enabledAt: enabledMs != null ? new Date(enabledMs).toISOString() : null, enabledAtIst: istText(enabledMs),
    windowEndsAt: endsMs != null ? new Date(endsMs).toISOString() : null, windowEndsAtIst: istText(endsMs),
    hoursLeft, windowHours: WINDOW_HOURS,
    rule: "videos are watchable on the participant web page for 48 h from liveevolutionmapping.lastupdated, only while live is true (set only by the Live toggle in Live Evolution Mapping; lastupdated is also stamped when her token moves to \"In Evolution Mapping Activity\" on a link-type stage); re-enabling = make live again with the toggle on, which restarts the 48 h",
  };
}

/**
 * Would the participant web page show the videos now? It loads her queue_token with currentstage = its stage,
 * stagestatus "Approved", tokenstatus "Active" (participant-evolution-mapping.component.ts:136-141), and the live doc.
 */
function pageOf(access, stage) {
  const blockers = [];
  if (!stage.inEvolutionMappingStage) blockers.push(`her token is not in "${EM_STAGE}"${stage.currentStage ? ` (current stage "${stage.currentStage}")` : ""}`);
  else {
    if (stage.emTokenStagestatus !== "Approved") blockers.push(`token stagestatus is ${stage.emTokenStagestatus ?? "empty"}, not "Approved"`);
    if (stage.emTokenTokenstatus !== "Active") blockers.push(`token tokenstatus is ${stage.emTokenTokenstatus ?? "empty"}, not "Active"`);
  }
  if (access.state !== "available") blockers.push(`videos not available (${access.state})`);
  return {
    wouldShow: blockers.length === 0, blockers,
    where: "Angular participant web page (participant-evolution-mapping) — not the Flutter app",
    rule: "token currentstage = the page's stage AND stagestatus \"Approved\" AND tokenstatus \"Active\", plus live true within 48 h of lastupdated",
  };
}

function teamActionsOf(access, stage, liveVideos, uploaded, page = null) {
  const acts = [];
  if (access.state === "window_expired") {
    acts.push({ action: "re_enable", who: "team", where: WHERE_MAKE_LIVE, detail: `Her 48-hour window ended ${access.windowEndsAtIst}. Make the videos live again if she still needs them — that restarts 48 hours.` });
  } else if (access.state === "live_not_saved") {
    acts.push({ action: "switch_live_on", who: "team", where: WHERE_MAKE_LIVE, detail: "Her videos are listed but live was saved empty — the Live toggle is hidden in Make mode. Open her record in Live Evolution Mapping (edit, not Make), switch Live on and save; that starts the 48 hours." });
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
  const deletedLive = liveVideos.filter((v) => v.deleted);
  if (deletedLive.length) {
    acts.push({ action: "check_video_list", who: "team", where: WHERE_MAKE_LIVE, detail: `${plural(deletedLive.length, "video")} in her live list ${deletedLive.length === 1 ? "is" : "are"} deleted (${deletedLive.map((v) => v.title || v.id).join(", ")}) — remove ${deletedLive.length === 1 ? "it" : "them"} or upload a replacement.` });
  }
  if (access.state === "available" && page && !page.wouldShow) {
    acts.push({ action: "check_queue_token", who: "team", where: "Queue system (her token)", detail: `Her videos are live but the participant page will not show them: ${page.blockers.join("; ")}.` });
  }
  return acts;
}

/**
 * E1 (#12030): the live list exactly as the participant page shows it. The page numbers videolist by position
 * (i + 1) and labels #1 "POST VIDEO", every other "PRE VIDEO" (participant-evolution-mapping.component.html:68-73),
 * with no title. Each entry is checked against where it came from:
 *   - evolutionmappingvideo stores the DIRECT Dropbox link (evolutiom-mapping-add convertDropboxUrl :146-153) and
 *     make live pushes that url; participant videos (the source recording, eventref / type / uploadedby) stores the
 *     link as typed — matched through directUrl().
 *   - an empty url comes from a remarks-only save (evolution-mapping-new :548-565, videourl '') or a bulk row with no
 *     url (evolutiom-mapping-add :331-343); a url of another profile from a wrong link / bulk row.
 * A wrong link stored ONLY under her profile cannot be detected from data (someone has to watch it), nor a dead link.
 */
const URL_RE = /^https?:\/\//i;
function directUrl(url) {
  if (typeof url !== "string" || !url.includes("dropbox.com")) return url;
  return url.replace("www.dropbox.com", "dl.dropboxusercontent.com").replace(/[?&]dl=\d/, "").replace(/[?&]raw=\d/, "") + (url.includes("?") ? "&" : "?") + "raw=1";
}
const keyOf = (u) => (typeof u === "string" && u.trim() ? directUrl(u.trim()) : null);
const STATUS_ORDER = ["empty_url", "not_a_url", "belongs_to_other_profile", "duplicate_in_list", "deleted", "not_her_upload"];
const HOW_TO_PLACE = "In Live Evolution Mapping (edit her record): delete the wrong entry, add her correct video (Evolution Mapping > add, from her participant videos), make it live with the Live toggle ON — it is added at the END of the list — then drag it to this position (saves the order). Making live restarts the 48 hours.";

/**
 * raw: list (videolist, page order), profileid, videos[] (her evolutionmappingvideo), participantVideos[] (hers),
 * emOwners[] / pvOwners[] (evolutionmappingvideo / participant videos rows with a url in her list, any profile),
 * names: Map("profile_data/<id>" | "event collection/<id>" -> doc)
 */
function serialsOf(raw) {
  const list = Array.isArray(raw.list) ? raw.list : [];
  const me = raw.profileid ?? null;
  const names = raw.names || new Map();
  const mine = new Map(); for (const v of raw.videos || []) { const k = keyOf(v.videourl); if (k && !mine.has(k)) mine.set(k, v); }
  const myPv = new Map(); for (const p of raw.participantVideos || []) { const k = keyOf(p.videourl); if (k && !myPv.has(k)) myPv.set(k, p); }
  const owners = [...(raw.emOwners || []).map((d) => ({ ...d, source: C.EVOLUTION_VIDEO.name, gone: d.deleted === true })),
    ...(raw.pvOwners || []).map((d) => ({ ...d, source: C.PARTICIPANT_VIDEOS.name, gone: d.delete === true }))];
  const byId = new Map((raw.videos || []).filter((v) => v.id).map((v) => [v.id, v]));
  const seen = new Set();
  return list.map((entry, i) => {
    // older docs hold evolutionmappingvideo ids / refs instead of urls: resolve them to her video's url
    const idHit = typeof entry === "string" ? byId.get(entry) : entry && typeof entry === "object" ? byId.get(refId(entry)) : null;
    const url = idHit ? idHit.videourl ?? null : typeof entry === "string" ? entry : entry == null ? null : String(refPath(entry) ?? entry);
    const k = keyOf(url);
    const em = k ? mine.get(k) || null : null;
    const pv = k ? myPv.get(k) || null : null;
    const others = k ? owners.filter((o) => !o.gone && o.profileid && o.profileid !== me && keyOf(o.videourl) === k) : [];
    const otherIds = [...new Set(others.map((o) => o.profileid))];
    const issues = [];
    if (!k) issues.push("empty_url");
    else if (!URL_RE.test(url.trim())) issues.push("not_a_url");
    if (otherIds.length) issues.push("belongs_to_other_profile");
    if (k && seen.has(k)) issues.push("duplicate_in_list");
    if (em?.deleted === true) issues.push("deleted");
    if (k && !em && !pv) issues.push("not_her_upload");
    if (k) seen.add(k);
    const status = STATUS_ORDER.find((s) => issues.includes(s)) || "ok";
    const evPath = refPath(pv?.eventref);
    return {
      serial: i + 1, label: i === 0 ? "POST VIDEO" : "PRE VIDEO", videourl: url ?? null, status, issues,
      title: em?.title ?? pv?.title ?? null,
      owners: otherIds.map((id) => ({ profileid: id, name: names.get(`profile_data/${id}`)?.name ?? null, sources: [...new Set(others.filter((o) => o.profileid === id).map((o) => o.source))] })),
      source: pv ? { participantVideoId: pv.id ?? null, eventid: refId(pv.eventref), eventname: evPath ? names.get(evPath)?.name ?? null : null, type: pv.type ?? null,
        recordeddate: toIso(pv.recordeddate), uploadedon: toIso(pv.uploadedon), uploadedby: pv.uploadedby ?? null } : null,
      evolutionVideoId: em?.id ?? null,
    };
  });
}

const PROBLEM_TEXT = {
  empty_url: "empty (no link) — shows as a blank player",
  not_a_url: "not a link",
  belongs_to_other_profile: "another participant's video",
  duplicate_in_list: "same video as an earlier serial",
  deleted: "deleted video",
  not_her_upload: "not among her uploaded videos — check it",
};

/** Team actions for serial problems (reported only). */
function serialActionsOf(serials) {
  const acts = [];
  for (const s of serials.filter((x) => x.status !== "ok")) {
    const who = s.owners.map((o) => o.name || o.profileid).join(", ");
    const ev = s.source?.eventname ? ` (event ${s.source.eventname})` : "";
    if (s.status === "empty_url") {
      acts.push({ action: "remove_empty_entry", who: "team", where: WHERE_MAKE_LIVE, serial: s.serial, detail: `Serial ${s.serial} has no link. Delete the entry.` });
      acts.push({ action: "add_video_link", who: "team", where: "Evolution Mapping > add", serial: s.serial, detail: `Add her ${s.label} video for serial ${s.serial}. ${HOW_TO_PLACE}` });
    } else if (s.status === "not_a_url") {
      acts.push({ action: "add_video_link", who: "team", where: "Evolution Mapping > add", serial: s.serial, detail: `Serial ${s.serial} is not a link ("${String(s.videourl).slice(0, 40)}"). Replace it with her video link. ${HOW_TO_PLACE}` });
    } else if (s.status === "belongs_to_other_profile" || s.status === "not_her_upload") {
      acts.push({ action: "replace_video", who: "team", where: WHERE_MAKE_LIVE, serial: s.serial, detail: s.status === "belongs_to_other_profile"
        ? `Serial ${s.serial} (${s.label})${ev} is ${who}'s video. Replace it with hers. ${HOW_TO_PLACE}`
        : `Serial ${s.serial} (${s.label}) is not among her uploaded videos — watch it; if it is not hers, replace it. ${HOW_TO_PLACE}` });
    } else if (s.status === "duplicate_in_list") {
      acts.push({ action: "check_video_list", who: "team", where: WHERE_MAKE_LIVE, serial: s.serial, detail: `Serial ${s.serial} repeats an earlier video. Delete it, or replace it with the missing one. ${HOW_TO_PLACE}` });
    }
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
  const page = pageOf(access, stage);
  const teamActions = teamActionsOf(access, stage, liveVideos, uploaded, page);
  // E1 (#12030): serial-by-serial checks of the list the page shows
  const serials = serialsOf({ list: liveRecord?.videolist, profileid: raw.profileid ?? raw.live?.profileid ?? pmd.profileid ?? null,
    videos: raw.videos, participantVideos: raw.participantVideos, emOwners: raw.emOwners, pvOwners: raw.pvOwners, names: raw.names });
  const listProblems = serials.filter((x) => x.status !== "ok").map((x) => ({ serial: x.serial, label: x.label, status: x.status, issues: x.issues, owners: x.owners, eventname: x.source?.eventname ?? null }));
  teamActions.push(...serialActionsOf(serials));
  // data checks (#12009): CF-stamped docs never get profileid; deleted videos left in the live list
  const deletedVideosStillLive = liveVideos.filter((v) => v.deleted).map((v) => ({ id: v.id, title: v.title }));
  const liveDocMissingProfileid = !!raw.live && (raw.live.profileid == null || raw.live.profileid === "");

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
    live_not_saved: `Evolution Mapping videos LISTED (${plural(liveVideos.length, "video")}) but NOT live — live was saved empty (Make mode hides the Live toggle)`,
    never_enabled: "Evolution Mapping videos never made live",
  }[access.state];
  const stageText = stage.scopeEnhancementCompleted
    ? `Scope Enhancement completed ${istText(toMs(stage.scopeEnhancementCompletedAt))}`
    : stage.scopeEnhancementStartedAt ? "Scope Enhancement not completed" : "no Scope Enhancement on record";
  const headline = `${accessText} · ${stageText}${stage.currentStage ? ` · current stage "${stage.currentStage}"` : ""}` +
    (uploaded.length ? ` · ${plural(uploaded.length, "video")} uploaded${notInLiveList.length && liveVideos.length ? `, ${notInLiveList.length} not in the live list` : ""}` : " · no videos uploaded") +
    (access.state === "available" && !page.wouldShow ? ` · the participant page will NOT show them: ${page.blockers.join("; ")}` : "") +
    (listProblems.length ? ` · list problems: ${listProblems.map((x) => `#${x.serial} ${PROBLEM_TEXT[x.status]}${x.owners.length ? ` (${x.owners.map((o) => o.name || o.profileid).join(", ")})` : ""}`).join("; ")}` : "") +
    (deletedVideosStillLive.length ? ` · ${deletedVideosStillLive.length} deleted video${deletedVideosStillLive.length === 1 ? "" : "s"} still in the live list` : "") +
    ` · AEL level ${currentael ?? "?"}${curName ? ` (${curName})` : ""}` +
    (teamActions.length ? ` · team actions: ${teamActions.map((a) => a.action).join(", ")}` : "");

  // nothing of HERS (the AEL level ladder is global config and does not count)
  const hasOwn = liveRecord || mappings.length || uploaded.length || (raw.ael || []).length || wishlist.length || currentael != null || stage.scopeEnhancementStartedAt || stage.currentStage;
  if (!hasOwn) {
    return emptyEnvelope("No evolution mapping on record for this profile.", now, { access, scopeEnhancement: stage, page, teamActions: [] });
  }
  return envelope({
    now,
    summary: {
      headline,
      access, // { state, live, title, enabledAt(+Ist), windowEndsAt(+Ist), hoursLeft, windowHours, rule }
      scopeEnhancement: stage, // { scopeEnhancementCompleted, …CompletedAt, currentStage, inEvolutionMappingStage, evolutionMappingStageEnteredAt }
      page, // { wouldShow, blockers[], where, rule } — the Angular participant web page, not the Flutter app
      dataChecks: { liveDocMissingProfileid, deletedVideosStillLive },
      serials, // the live list as the page numbers it: serial, label, videourl, status, issues, owners, source (event, type, uploader)
      listProblems,
      liveVideos: liveVideos.map((v) => ({ id: v.id, title: v.title, videourl: v.videourl, deleted: v.deleted === true })),
      videosNotInLiveList: notInLiveList.map((v) => ({ id: v.id, title: v.title })),
      teamActions,
      currentael, currentLevelName: curName, completedael: completed, crossovermetric: num(pmd.crossovermetric), extendedlifeimpact: num(pmd.extendedlifeimpact),
      liveMappingId: liveRecord?.id ?? null, liveMappingTitle: liveRecord?.title ?? null,
      lastVideoAt: newestFirst(videos, "created")[0]?.created ?? null, lastWishlistAt: wishlist[0]?.date ?? null,
    },
    counts: { total, serials: serials.length, listProblems: listProblems.length, mappings: mappings.length, videos: uploaded.length, videosDeleted: videos.filter((v) => v.deleted).length, liveVideos: liveVideos.length, videosNotInLiveList: notInLiveList.length,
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
  // E1: her source recordings + every evolutionmappingvideo / participant videos row that uses a url in her live list
  const liveRec = live || mappings[0] || null;
  const urls = [...new Set((Array.isArray(liveRec?.videolist) ? liveRec.videolist : []).filter((u) => typeof u === "string" && u.trim()))].slice(0, 60);
  const participantVideos = await docsOf(C.PARTICIPANT_VIDEOS, (c) => c.where("profileid", "==", profileid)).catch(() => []);
  const keys = new Set(urls.map(keyOf));
  const pvUrls = participantVideos.filter((p) => keys.has(keyOf(p.videourl))).map((p) => p.videourl);
  const chunks = (a) => { const out = []; for (let i = 0; i < a.length; i += 30) out.push(a.slice(i, i + 30)); return out; };
  const byUrl = (entry, list) => Promise.all(chunks(list).map((ch) => docsOf(entry, (c) => c.where("videourl", "in", ch)).catch(() => []))).then((r) => r.flat());
  const [emOwners, pvOwners] = await Promise.all([byUrl(C.EVOLUTION_VIDEO, urls), byUrl(C.PARTICIPANT_VIDEOS, [...new Set([...urls, ...pvUrls])])]);
  const otherIds = [...new Set([...emOwners, ...pvOwners].map((d) => d.profileid).filter((p) => p && p !== profileid))].slice(0, 50);
  const evRefs = [...new Set(participantVideos.map((p) => refPath(p.eventref)).filter(Boolean))].slice(0, 50);
  const names = otherIds.length || evRefs.length ? await getAllByRef([...otherIds.map((id) => `profile_data/${id}`), ...evRefs]).catch(() => new Map()) : new Map();
  return project({ pmd, live, mappings, videos, levels, ael, wishlist, tokens, stageLogs, profileid, participantVideos, emOwners, pvOwners, names }, opts);
}

module.exports = Object.freeze({
  name: "evolutionMapping",
  description: "Evolution Mapping videos for the participant: summary.access — can she watch them NOW: state available | window_expired | disabled | live_not_saved (videos listed but live saved empty: Make mode hides the Live toggle — switch Live on in edit) | not_made_live | never_enabled, enabledAt and windowEndsAt (48 hours from liveevolutionmapping.lastupdated, also in IST), hoursLeft; the videos in her live list with titles and uploaded videos missing from it; summary.scopeEnhancement — Scope Enhancement completed and when, current queue stage, whether she is in \"In Evolution Mapping Activity\"; summary.page — would the Angular participant web page show them (the videos are a web page, not the Flutter app: token stagestatus Approved + tokenstatus Active in the stage, blockers listed); summary.dataChecks — liveDocMissingProfileid, deletedVideosStillLive; team actions (re_enable / make_live / switch_live_on in Live Evolution Mapping — making live with the toggle on restarts the 48 hours; upload_videos; check_video_list; check_queue_token). lastupdated is stamped by the queue only when her token moves to \"In Evolution Mapping Activity\" on a link-type stage; live true comes only from the Live toggle. Videos are NOT enabled 48 hours after Scope Enhancement: the 48 hours is the viewing window. summary.serials — her live list exactly as the participant page numbers it (serial, POST/PRE label, url, status ok | empty_url | not_a_url | belongs_to_other_profile (owner name) | duplicate_in_list | deleted | not_her_upload, source recording: event, type, uploader) and summary.listProblems, with team actions replace_video / add_video_link / remove_empty_entry per serial (a new live video is added at the END: drag it into place). A wrong link stored only under her profile, or a dead link, cannot be detected from data. Also the AEL ladder and evolution wishlist. WhatsApp em_* messages: use communication.",
  input_schema: PARTICIPANT_INPUT_SCHEMA,
  sources: [C.PMD.name, C.LIVE_EVOLUTION.name, C.EVOLUTION_VIDEO.name, C.AEL_LEVELS.name, C.PARTICIPANT_AEL.name, C.WISHLIST_LOG.name, C.QUEUE_TOKEN.name, C.QUEUE_STAGE_LOG.name, C.PARTICIPANT_VIDEOS.name, C.PROFILE.name, C.EVENT_COLLECTION.name],
  handler: (input, ctx = {}) => load(input.profileid, { ...input, now: ctx.now }),
  load, project, accessOf, stageFactsOf, serialsOf, directUrl, WINDOW_HOURS, EM_STAGE,
});
