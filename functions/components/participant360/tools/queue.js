/**
 * queue — every queue token the participant holds/held, with stage history and activity.
 *
 * Reads: queue_token (profile_id) · queue stage log (profile_id; row.docid == token doc id, logdate = move time,
 *   movedby / movedthrough — confirmed on starlabs-test) · queue activity log
 * (profileid = whose activity; participantid fallback for older rows) · queue generation / queue variation (names) · live assignment (status, stagename,
 * stagetype, pairing ONLY — no ATC fields are projected) · cohorts queue planner.
 *
 * STRUCTURAL FENCE: this file never opens firestore-atc and never follows an atc ref. `atcmodel` on
 * the activity log is a label from reference config and is passed through as a string only.
 *
 * Derived `status` (raw tokenstatus/currentstage kept alongside) — mapping to be confirmed on data:
 *   tokenstatus cancelled|transferred|completed|delivered -> that word
 *   stage looks like "request*"                            -> requested
 *   token active with a live assignment / studio           -> going
 *   token active otherwise                                 -> attended (past stage completed, waiting for next)
 */
const { C, docsOf, getAllByRef } = require("../collection");
const {
  PARTICIPANT_INPUT_SCHEMA, envelope, emptyEnvelope, parseOptions,
  toIso, toMs, refId, refPath, normalizeStatus, plural, newestFirst, tally, tallyText, sinceFilter,
} = require("../envelope");

// Operator vocabulary: requested | going | attended | transferred | cancelled. A completed/delivered token = attended.
const TERMINAL = { cancelled: "cancelled", canceled: "cancelled", transferred: "transferred", transfer: "transferred", completed: "attended", delivered: "attended", complete: "attended", attended: "attended" };
const ACTIVE_STATUS = new Set(["active", "ongoing", "inprogress", "in_progress", "approved"]);

function deriveStatus(t, la) {
  const ts = normalizeStatus(t.tokenstatus);
  if (TERMINAL[ts]) return TERMINAL[ts];
  if (/request|yet to start|not started/i.test(String(t.currentstage || ""))) return "requested";
  if (t.liveassignmentid || t.studioid || (la && normalizeStatus(la.status) !== "completed")) return "going";
  if (ACTIVE_STATUS.has(ts) || ts === "not_started") return "going";
  return "attended";
}

const COMPLETED_RAW = new Set(["completed", "complete", "delivered"]);
const tokenIdOfLog = (l) => l.docid ?? l.logdocid ?? refId(l.tokenref) ?? null;
const enteredMs = (t) => toMs(t.createdon) ?? toMs(t.created);

/**
 * Activity rows -> the token they belong to. A row's `sourceref` is the `queue stage log` row it came from, whose
 * `docid` is the token id — exact. Without it: the only token in that queue, or (several tokens in one queue) the
 * latest token entered on/before the activity date. Before, every token of a queue got every row of that queue.
 * -> Map(tokenId -> rows) ; each row gets linkedBy: "stage log" | "only token in queue" | "token entered before" | "earliest token"
 */
function assignActivities(tokens, stageLogs, activities) {
  const tokenOfLog = new Map(stageLogs.map((l) => [l.id, tokenIdOfLog(l)]));
  const ids = new Set(tokens.map((t) => t.id));
  const byToken = new Map(tokens.map((t) => [t.id, []]));
  for (const a of activities) {
    const viaLog = tokenOfLog.get(refId(a.sourceref));
    if (viaLog && ids.has(viaLog)) { byToken.get(viaLog).push({ ...a, linkedBy: "stage log" }); continue; }
    const qId = refId(a.queueid) ?? refId(a.queueref);
    const same = tokens.filter((t) => refId(t.queueref) === qId);
    if (!same.length) continue;
    if (same.length === 1) { byToken.get(same[0].id).push({ ...a, linkedBy: "only token in queue" }); continue; }
    const at = toMs(a.activitydate);
    const before = same.filter((t) => enteredMs(t) != null && at != null && enteredMs(t) <= at).sort((x, y) => enteredMs(y) - enteredMs(x))[0];
    const pick = before || [...same].sort((x, y) => (enteredMs(x) ?? 0) - (enteredMs(y) ?? 0))[0];
    byToken.get(pick.id).push({ ...a, linkedBy: before ? "token entered before" : "earliest token" });
  }
  return byToken;
}

function projectToken(t, names, stageLogs, tokenActivities, las, planners, now) {
  // real rows: docid == the token document id (logdocid is the log row's own id); logdate = when the move happened
  const history = stageLogs.filter((l) => l.docid === t.id || l.logdocid === t.id || refId(l.tokenref) === t.id)
    .map((l) => ({ createdon: toIso(l.logdate ?? l.createdon), previousstage: l.previousstage ?? null, currentstage: l.currentstage ?? null, manuallymoved: l.manuallymoved === true, movedby: refId(l.movedby) ?? null, movedthrough: l.movedthrough ?? null, stagestatus: l.stagestatus ?? null }))
    .sort((a, b) => (a.createdon || "").localeCompare(b.createdon || ""));
  const qId = refId(t.queueref);
  const acts = (tokenActivities || [])
    .map((a) => ({ activitydate: toIso(a.activitydate), activity: a.activity ?? null, atcmodel: typeof a.atcmodel === "string" ? a.atcmodel : null, sourceref: refPath(a.sourceref), linkedBy: a.linkedBy ?? null }))
    .sort((a, b) => (b.activitydate || "").localeCompare(a.activitydate || ""));
  const la = t.liveassignmentid ? las.get(String(t.liveassignmentid)) || null : null;
  const slots = planners.filter((p) => refId(p.queueid) === qId).flatMap((p) => (p.selectedslots || []).map((s) => ({ queueid: qId, slot: typeof s === "string" ? s : toIso(s) })));
  const qDoc = names.get(refPath(t.queueref)), vDoc = t.variationid ? names.get(`queue variation/${refId(t.variationid)}`) : null;
  const lastChange = history.length ? history[history.length - 1].createdon : toIso(t.logdate || t.modified || t.createdon || t.created);
  const status = deriveStatus(t, la);
  return {
    tokenid: t.id, queueref: refPath(t.queueref), queuename: qDoc ? qDoc.queuename || qDoc.name || null : null,
    variationid: refId(t.variationid), variationname: vDoc ? vDoc.variationname || null : null,
    productref: refPath(t.productref), participantproductid: refId(t.participantproductid),
    tokenstatus: t.tokenstatus ?? null, stagestatus: t.stagestatus ?? null, tokennumber: t.tokennumber ?? null, queueposition: t.queueposition ?? null,
    productname: t.productname ?? null, currentstage: t.currentstage ?? null, previousstage: t.previousstage ?? null,
    status, isActive: !TERMINAL[normalizeStatus(t.tokenstatus)], isCompleted: COMPLETED_RAW.has(normalizeStatus(t.tokenstatus)),
    enteredAt: toIso(t.createdon) ?? history[0]?.createdon ?? toIso(t.created), lastStageChange: lastChange,
    daysInCurrentStage: !TERMINAL[normalizeStatus(t.tokenstatus)] && lastChange ? Math.floor((now.getTime() - toMs(lastChange)) / 86_400_000) : null,
    liveassignmentid: t.liveassignmentid ?? null, studioid: t.studioid ?? null,
    studio: la ? { status: la.status ?? null, stagename: la.stagename ?? null, stagetype: la.stagetype ?? null, pairing: Array.isArray(la.pairing) ? la.pairing.map(refId) : [] } : null,
    counts: { stageMoves: history.length, activities: acts.length, plannerSlots: slots.length },
    stageHistory: history, activityLog: acts, plannerSlots: slots,
  };
}

/** Pure projection. raw = { tokens[], stageLogs[], activities[], names: Map, liveAssignments: Map, planners[] } */
function project(raw, opts = {}) {
  const { limit, since, now } = parseOptions(opts);
  const byToken = assignActivities(raw.tokens || [], raw.stageLogs || [], raw.activities || []);
  let tokens = (raw.tokens || []).map((t) => projectToken(t, raw.names || new Map(), raw.stageLogs || [], byToken.get(t.id), raw.liveAssignments || new Map(), raw.planners || [], now));
  tokens.sort((a, b) => (a.isActive !== b.isActive ? (a.isActive ? -1 : 1) : (b.lastStageChange || "").localeCompare(a.lastStageChange || "")));
  const total = tokens.length;
  // since: tokens whose last stage change is on/after it (summary and counts still cover every token)
  const items = sinceFilter(tokens, "lastStageChange", since).slice(0, limit);
  const t = tally(tokens, "status");
  const active = tokens.find((x) => x.isActive) || null;
  const nextSlot = tokens.flatMap((x) => x.plannerSlots.map((s) => s.slot)).filter((s) => s && s >= now.toISOString().slice(0, 16)).sort()[0] ?? null;
  return envelope({
    now,
    summary: {
      headline: total
        ? (active ? `In queue ${active.queuename || active.queueref} at stage "${active.currentstage}" (${active.status}${active.daysInCurrentStage != null ? `, ${active.daysInCurrentStage} days in stage` : ""}${active.studio ? `, studio ${active.studio.status}` : ""})` : "No active queue token") + ` · ${plural(total, "token")}: ${tallyText(t)}`
        : "No queue tokens on record for this profile.",
      activeTokenId: active?.tokenid ?? null, activeQueueName: active?.queuename ?? null, activeVariationName: active?.variationname ?? null,
      activeStage: active?.currentstage ?? null, activeStatus: active?.status ?? null, activeSince: active?.enteredAt ?? null,
      lastStageChange: active?.lastStageChange ?? null, studioStatus: active?.studio?.status ?? null, nextPlannerSlot: nextSlot,
    },
    counts: {
      total, requested: t.requested || 0, going: t.going || 0, attended: t.attended || 0, transferred: t.transferred || 0, cancelled: t.cancelled || 0,
      // completed = raw tokenstatus completed / delivered (a subset of attended; before, always 0)
      completed: tokens.filter((x) => x.isCompleted).length,
      stageMoves: tokens.reduce((a, x) => a + x.counts.stageMoves, 0), activities: tokens.reduce((a, x) => a + x.counts.activities, 0), plannerSlots: tokens.reduce((a, x) => a + x.counts.plannerSlots, 0),
    },
    items,
  });
}

async function load(profileid, opts = {}) {
  const [tokens, stageLogs, activities, planners] = await Promise.all([
    docsOf(C.QUEUE_TOKEN, (c) => c.where("profile_id", "==", profileid)),
    docsOf(C.QUEUE_STAGE_LOG, (c) => c.where("profile_id", "==", profileid)),
    // profileid = the participant the activity is ABOUT; participantid = the token owner, which for a paired session
    // can be the partner (queuesystem.js writes one row per participantsactivity key). The B!G profile screen and
    // big-level-aggregate.js read by profileid too. Rows without profileid (older) fall back to participantid.
    Promise.all([
      docsOf(C.QUEUE_ACTIVITY_LOG, (c) => c.where("profileid", "==", profileid)),
      docsOf(C.QUEUE_ACTIVITY_LOG, (c) => c.where("participantid", "==", profileid)).catch(() => []),
    ]).then(([about, owned]) => { const s = new Set(); return [...about, ...owned.filter((a) => a.profileid == null)].filter((a) => (s.has(a.id) ? false : s.add(a.id))); }),
    docsOf(C.QUEUE_PLANNER, (c) => c.where("profileid", "==", profileid)),
  ]);
  if (!tokens.length) return emptyEnvelope("No queue tokens on record for this profile.", parseOptions(opts).now);
  const refs = [];
  for (const t of tokens) { refs.push(t.queueref); if (t.variationid) refs.push(`queue variation/${refId(t.variationid)}`); if (t.liveassignmentid) refs.push(`live assignment/${t.liveassignmentid}`); }
  const docs = await getAllByRef(refs);
  const liveAssignments = new Map();
  for (const [path, d] of docs) if (path.startsWith("live assignment/") && d) liveAssignments.set(d.id, d);
  return project({ tokens, stageLogs, activities, names: docs, liveAssignments, planners }, opts);
}

module.exports = Object.freeze({
  name: "queue",
  description: "Every queue token the participant requested, is going through, attended, was transferred from or cancelled — current stage, full stage history, activity log, studio status (token level only; never ATC content). NOT for 1:1 appointments (use appointment).",
  input_schema: PARTICIPANT_INPUT_SCHEMA,
  sources: [C.QUEUE_TOKEN.name, C.QUEUE_STAGE_LOG.name, C.QUEUE_ACTIVITY_LOG.name, C.QUEUE_GENERATION.name, C.QUEUE_VARIATION.name, C.LIVE_ASSIGNMENT.name, C.QUEUE_PLANNER.name],
  handler: (input, ctx = {}) => load(input.profileid, { ...input, now: ctx.now }),
  load, project, deriveStatus, assignActivities,
});
