/**
 * workshopVideos — how each lesson video of a workshop is hosted and what the app will actually play (V1, #12081).
 *
 * Mirrors the code (read-only reference, nothing is changed):
 *   - lesson videos = workshopconfiguration.challenges[] (sets) → .challenges[] (activities) with type "video" and
 *     contentref → episodes/{id} (Angular workshop-challengesv2.component.ts:314-336, 468-500);
 *   - the app's URL choice — Flutter AppServices.dart getContent :2622-2628: responsepublitio present → Publitio HLS
 *     https://media.publit.io/file/{responsepublitio.id}.m3u8, else episode `url` (episodes store `videoUrl`, so this
 *     fallback is normally empty → nothing plays);
 *   - HLS conversion — CF content.js ConvertUrltoHLS (on videoUrl change) and UnconvertedUrltoHLS (every 6 h) which
 *     only retries docs with convertedtohls == false AND no responsepublitio: a doc that never got convertedtohls is
 *     never retried (hlsRetry "skipped");
 *   - promo videos (detailpage.titleVideo / categoryVideo) play as plain MP4 from Firebase Storage, never HLS.
 * Also the participant's own last play of each lesson (content analytics: lastwatchedtime = resume position).
 *
 * Reads: workshopconfiguration · episodes · workshop participant enrolled + participant workshop (default workshop
 * list) · content analytics (this participant). Never writes. Storage download URLs are not returned (they carry a
 * token); only whether a source file is set.
 */
const { C, docsOf, docById, getAllByRef } = require("../collection");
const { PARTICIPANT_INPUT_SCHEMA, envelope, emptyEnvelope, parseOptions, toIso, toMs, toDay, refId, tally, tallyText, plural } = require("../envelope");

/** Configs read per call when the workshop is given by title (cost cap). */
const CONFIG_CAP = 500;
const PLAY_CAP = 1000;
const HLS_BASE = "https://media.publit.io/file/";

const arr = (v) => (Array.isArray(v) ? v : []);
const titleOf = (w) => w?.detailpage?.title ?? w?.workshopname ?? w?.name ?? null;
const idOf = (v) => (v == null || v === "" ? null : typeof v === "object" ? refId(v) : String(v).split("/").pop());
const nonEmpty = (v) => typeof v === "string" && v.trim() !== "";

/** Dart Duration.toString() ("0:12:34.567000") → seconds; plain numbers pass through; anything else → null. */
function positionSecOf(v) {
  if (typeof v === "number" && Number.isFinite(v)) return Math.round(v);
  const m = /^(\d+):(\d{1,2}):(\d{1,2})(?:\.\d+)?$/.exec(String(v ?? "").trim());
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
}

/** Lesson video items of a config, in curriculum order: [{set, setTitle, activity, name, challengeid, episodeid}]. */
function videoItemsOf(w) {
  const out = [];
  arr(w?.challenges).forEach((s, si) => {
    arr(s?.challenges).forEach((a, ai) => {
      if (String(a?.type || "").toLowerCase() !== "video") return;
      out.push({ set: si + 1, setTitle: s.heading || s.name || s.subheading || null, activity: ai + 1, name: a.name || null, challengeid: a.challengeid ?? null, episodeid: idOf(a.contentref) });
    });
  });
  return out;
}

/** What the app plays for one episode doc (null = episode missing). */
function playbackOf(ep) {
  if (!ep) return { playsAs: "none", playUrl: null, publitioId: null, convertedtohls: null, sourceFileSet: false, hlsRetry: null };
  const publitioId = ep.responsepublitio?.id ?? null;
  const sourceFileSet = nonEmpty(ep.videoUrl);
  const convertedtohls = typeof ep.convertedtohls === "boolean" ? ep.convertedtohls : null;
  const hlsRetry = publitioId ? null : convertedtohls === false && ep.responsepublitio === undefined ? "pending" : "skipped";
  if (publitioId) return { playsAs: "hls", playUrl: `${HLS_BASE}${publitioId}.m3u8`, publitioId, convertedtohls, sourceFileSet, hlsRetry };
  return { playsAs: nonEmpty(ep.url) ? "mp4_fallback" : "none", playUrl: null, publitioId: null, convertedtohls, sourceFileSet, hlsRetry };
}

/** Status priority: no_content_link, episode_missing, no_playable_url, not_converted, ok. */
function statusOf(item, ep, pb) {
  if (!item.episodeid) return "no_content_link";
  if (!ep) return "episode_missing";
  if (pb.playsAs === "none") return "no_playable_url";
  if (pb.playsAs !== "hls") return "not_converted";
  return "ok";
}

const ACTION = Object.freeze({
  no_content_link: "fix_lesson_link — the lesson has no episode selected in the workshop curriculum",
  episode_missing: "fix_lesson_link — the episode this lesson points to does not exist",
  no_playable_url: "reconvert_to_hls — no Publitio HLS and no fallback url: the app has nothing to play",
  not_converted: "reconvert_to_hls — plays the plain fallback file instead of HLS",
});

/** Latest play per video id of this participant (content analytics rows). */
function lastPlaysOf(plays) {
  const by = new Map();
  for (const r of plays || []) {
    const id = idOf(r.videoid); if (!id) continue;
    const prev = by.get(id);
    if (!prev || (toMs(r.logdate) ?? -Infinity) > (toMs(prev.logdate) ?? -Infinity)) by.set(id, r);
  }
  return by;
}

function projectVideo(w, item, episodes, lastPlays) {
  const ep = item.episodeid ? episodes.get(`episodes/${item.episodeid}`) ?? null : null;
  const pb = playbackOf(ep);
  const status = statusOf(item, ep, pb);
  const p = item.episodeid ? lastPlays.get(item.episodeid) : null;
  const positionSec = p ? positionSecOf(p.lastwatchedtime) : null;
  const runtimeSec = p ? Number(p.totalruntime) || null : null;
  return {
    kind: "video", workshopid: w.id, workshopTitle: titleOf(w), ...item, episodeTitle: ep?.title ?? null,
    status, teamAction: ACTION[status] ?? null, ...pb,
    participantPlay: p ? {
      lastPlayedAt: toIso(p.logdate), lastPlayedDayIst: toDay(p.logdate), positionSec, runtimeSec,
      partiallyWatched: positionSec != null && runtimeSec != null ? positionSec < runtimeSec - 5 : null,
      secondsWatched: Number(p.totaltimespend) || 0,
    } : null,
  };
}

function promoOf(w) {
  return ["titleVideo", "categoryVideo"].filter((k) => nonEmpty(w?.detailpage?.[k]))
    .map((k) => ({ kind: "promo", workshopid: w.id, workshopTitle: titleOf(w), field: `detailpage.${k}`, playsAs: "mp4_storage" }));
}

/**
 * Pure projection. raw = { configs[], episodes: Map("episodes/{id}" → doc|null), plays[] (this participant) }.
 */
function project(raw, opts = {}) {
  const { limit, now } = parseOptions(opts);
  const configs = raw.configs || [];
  if (!configs.length) return emptyEnvelope(opts.workshop ? `No workshop matches "${opts.workshop}".` : "No workshop given and the participant has no workshop enrolment.", now, { workshops: [] }, { videos: 0 });
  const episodes = raw.episodes || new Map();
  const lastPlays = lastPlaysOf(raw.plays);
  const videos = configs.flatMap((w) => videoItemsOf(w).map((it) => projectVideo(w, it, episodes, lastPlays)));
  const promos = configs.flatMap(promoOf);
  const workshops = configs.map((w) => {
    const vs = videos.filter((v) => v.workshopid === w.id);
    const byStatus = tally(vs, "status");
    const problems = vs.filter((v) => v.status !== "ok");
    const scope = !vs.length ? "no_videos" : !problems.length ? "none" : problems.length === vs.length ? "all_videos" : "some_videos";
    return {
      workshopid: w.id, title: titleOf(w), videos: vs.length, byStatus, problemScope: scope,
      problems: problems.map((v) => ({ set: v.set, activity: v.activity, name: v.name, episodeid: v.episodeid, status: v.status })),
      promoVideos: promos.filter((p) => p.workshopid === w.id).length,
      watchedByParticipant: vs.filter((v) => v.participantPlay).length,
      partiallyWatched: vs.filter((v) => v.participantPlay?.partiallyWatched).map((v) => ({ set: v.set, activity: v.activity, name: v.name, positionSec: v.participantPlay.positionSec, runtimeSec: v.participantPlay.runtimeSec })),
      // every lesson on HLS: buffering on several devices points to the host, not to a lesson
      hostCheck: vs.length && !problems.length ? "all lessons stream from Publitio HLS — if they buffer on several devices, check the Publitio account (status, bandwidth) and open one .m3u8 directly" : null,
    };
  });
  const head = workshops.map((s) => `"${s.title || s.workshopid}": ${plural(s.videos, "lesson video")}${s.videos ? ` (${tallyText(s.byStatus)})` : ""}${s.problems.length ? ` — PROBLEM ${s.problemScope.replace("_", " ")}: ${s.problems.slice(0, 3).map((p) => `${p.set}.${p.activity} ${p.status}`).join(", ")}` : ""}`).join(" · ");
  return envelope({
    now,
    summary: { headline: head, workshops },
    counts: { workshops: workshops.length, videos: videos.length, ok: videos.filter((v) => v.status === "ok").length, problems: videos.filter((v) => v.status !== "ok").length, promos: promos.length, watchedByParticipant: videos.filter((v) => v.participantPlay).length },
    items: [...videos.slice(0, limit), ...promos],
  });
}

/** workshopconfiguration docs: by id, else by part of the title, else the participant's enrolled workshops. */
async function resolveWorkshops(profileid, workshop) {
  const q = workshop != null ? String(workshop).trim() : "";
  if (q) {
    const byId = !/\s/.test(q) ? await docById(C.WORKSHOP_CONFIG, q).catch(() => null) : null;
    if (byId) return [{ ...byId, id: byId.id ?? q }];
    const all = await docsOf(C.WORKSHOP_CONFIG, (c) => c.limit(CONFIG_CAP)).catch(() => []);
    return all.filter((w) => (titleOf(w) || "").toLowerCase().includes(q.toLowerCase()));
  }
  const [enrolled, pws] = await Promise.all([
    docsOf(C.WORKSHOP_ENROLLED, (c) => c.where("profileid", "==", profileid)).catch(() => []),
    docsOf(C.PARTICIPANT_WORKSHOP, (c) => c.where("profileid", "==", profileid)).catch(() => []),
  ]);
  const ids = [...new Set([...enrolled, ...pws].map((d) => idOf(d.workshopref)).filter(Boolean))];
  if (!ids.length) return [];
  const docs = await getAllByRef(ids.map((id) => `${C.WORKSHOP_CONFIG.name}/${id}`)).catch(() => new Map());
  return ids.map((id) => docs.get(`${C.WORKSHOP_CONFIG.name}/${id}`)).filter(Boolean);
}

async function load(profileid, opts = {}) {
  const configs = await resolveWorkshops(profileid, opts.workshop);
  if (!configs.length) return project({ configs }, opts);
  const epIds = [...new Set(configs.flatMap((w) => videoItemsOf(w).map((v) => v.episodeid)).filter(Boolean))];
  const [episodes, plays] = await Promise.all([
    getAllByRef(epIds.map((id) => `${C.EPISODES.name}/${id}`)).catch(() => new Map()),
    docsOf(C.CONTENT_ANALYTICS, (c) => c.where("profileid", "==", profileid).orderBy("logdate", "desc").limit(PLAY_CAP))
      .catch(() => docsOf(C.CONTENT_ANALYTICS, (c) => c.where("profileid", "==", profileid).limit(PLAY_CAP))).catch(() => []),
  ]);
  return project({ configs, episodes, plays }, opts);
}

module.exports = Object.freeze({
  name: "workshopVideos",
  description: "Workshop lesson videos and how each is hosted: every video activity of the workshop curriculum (workshopconfiguration sets → activities type video → episodes), what the mobile app will actually play (Publitio HLS .m3u8 when the episode has responsepublitio, else the plain fallback url, else nothing), convertedtohls, whether the source file is set, hlsRetry (pending = the 6-hourly job will retry; skipped = it never will), status ok | not_converted | no_playable_url | episode_missing | no_content_link with teamAction, problemScope per workshop (none / some_videos / all_videos — one lesson or the whole workshop), promo videos (plain MP4 from Storage), and this participant's last play of each lesson (resume position, partially watched). Use for buffering / video not playing in a workshop. Filter workshop = doc id or part of the title; default = the participant's enrolled workshops. Read-only.",
  input_schema: Object.freeze({
    ...PARTICIPANT_INPUT_SCHEMA,
    properties: {
      ...PARTICIPANT_INPUT_SCHEMA.properties,
      workshop: { type: "string", description: "workshopconfiguration doc id, or a case-insensitive part of the workshop title. Default: the participant's enrolled workshops." },
    },
  }),
  sources: [C.WORKSHOP_CONFIG.name, C.EPISODES.name, C.WORKSHOP_ENROLLED.name, C.PARTICIPANT_WORKSHOP.name, C.CONTENT_ANALYTICS.name],
  handler: (input, ctx = {}) => load(input.profileid, { ...input, now: ctx.now }),
  load, project, resolveWorkshops, videoItemsOf, playbackOf, positionSecOf, titleOf, idOf,
});
