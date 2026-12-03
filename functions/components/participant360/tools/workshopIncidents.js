/**
 * workshopIncidents — is a workshop problem this participant reports shared by others? (V3, #12081)
 *
 * For one workshop and one IST day (default today), compared with the day before:
 *   - support tickets (clientissue, reporteddate in the window) from OTHER participants whose text names the workshop
 *     (2+ significant title words) and / or describes a playback problem (video, buffering, streaming, loading …);
 *   - plays of the workshop's lesson videos (content analytics, videoid = lesson episode): distinct participants,
 *     plays and seconds watched. The app counts time only while the video plays and is NOT buffering
 *     (AppServices.dart :2675-2679), so a sharp drop against the day before can point to a shared playback problem.
 * COUNTS ONLY: never returns other participants' ids, names, ticket numbers or ticket text.
 *
 * Reads: workshopconfiguration (+ the participant's enrolments for the default workshop) · clientissue (date range)
 * · content analytics (lesson videoids). Never writes.
 */
const { C, docsOf } = require("../collection");
const { PARTICIPANT_INPUT_SCHEMA, envelope, emptyEnvelope, parseOptions, toMs, toDay, refId } = require("../envelope");
const { resolveWorkshops, videoItemsOf, titleOf } = require("./workshopVideos");

const DAY_MS = 86_400_000;
/** Rows read per query (cost cap); summary.*.capped says when a cap was hit. */
const TICKET_CAP = 1000;
const PLAY_CAP = 2000;
const STOP = new Set(["workshop", "with", "from", "your", "into", "that", "this", "for", "and", "the"]);
const PLAYBACK = /video|buffer|stream|loading|not play|won'?t play|playback|lag|stuck|freez/i;

/** "YYYY-MM-DD" (IST) → [startMs, endMs) of that IST day; anything else → the IST day of now. */
function istDayWindow(day, now) {
  const s = typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day.trim()) ? day.trim() : toDay(now);
  const start = Date.parse(`${s}T00:00:00.000+05:30`);
  return { day: s, start, end: start + DAY_MS };
}

/** Significant lowercase title words, trailing "s" dropped ("hearts" → "heart"). */
function titleWordsOf(title) {
  return [...new Set(String(title || "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !STOP.has(w)).map((w) => w.replace(/s$/, "")))];
}

/** Does a ticket text name the workshop? 2+ title words (or the only one when the title has one). */
function namesWorkshop(text, words) {
  if (!words.length) return false;
  const t = String(text || "").toLowerCase();
  const hits = words.filter((w) => t.includes(w)).length;
  return hits >= Math.min(2, words.length);
}

const ownerIds = (t) => [t.clientid, t.reportedBy, t.issueReportedBy].map((v) => (v && typeof v === "object" ? refId(v) : v)).filter(Boolean);
const blank = () => ({ total: 0, namesWorkshop: 0, playback: 0, namesWorkshopAndPlayback: 0 });
const blankPlays = () => ({ participants: 0, plays: 0, secondsWatched: 0 });

/** Per-day ticket counts of OTHER participants for one workshop's title words. */
function ticketCounts(tickets, words, win, profileid) {
  const out = { day: blank(), previousDay: blank(), thisParticipant: 0 };
  for (const t of tickets) {
    const ms = toMs(t.reporteddate);
    if (ms == null || ms < win.start - DAY_MS || ms >= win.end) continue;
    if (ownerIds(t).includes(profileid)) { out.thisParticipant++; continue; }
    const b = ms >= win.start ? out.day : out.previousDay;
    const text = [t.issue, t.category, t.subcategory].filter(Boolean).join(" ");
    const n = namesWorkshop(text, words), p = PLAYBACK.test(text);
    b.total++; if (n) b.namesWorkshop++; if (p) b.playback++; if (n && p) b.namesWorkshopAndPlayback++;
  }
  return out;
}

/** Per-day play counts (all participants, this one included) for a set of lesson episode ids. */
function playCounts(plays, ids, win) {
  const day = { ...blankPlays(), who: new Set() }, prev = { ...blankPlays(), who: new Set() };
  for (const r of plays) {
    const id = refId(r.videoid) ?? (r.videoid != null ? String(r.videoid) : null);
    if (!id || !ids.has(id)) continue;
    const ms = toMs(r.logdate);
    if (ms == null || ms < win.start - DAY_MS || ms >= win.end) continue;
    const b = ms >= win.start ? day : prev;
    b.plays++; b.secondsWatched += Number(r.totaltimespend) || 0; if (r.profileid) b.who.add(String(r.profileid));
  }
  const strip = ({ who, ...rest }) => ({ ...rest, participants: who.size });
  return { day: strip(day), previousDay: strip(prev) };
}

function verdictOf(tk, pl) {
  const reasons = [];
  if (tk.day.namesWorkshop > 0) reasons.push(`${tk.day.namesWorkshop} other ticket(s) today name this workshop (${tk.day.namesWorkshopAndPlayback} about playback)`);
  else if (tk.previousDay.namesWorkshop > 0) reasons.push(`${tk.previousDay.namesWorkshop} other ticket(s) the day before name this workshop`);
  const dropped = pl.previousDay.participants >= 3 && pl.day.participants < pl.previousDay.participants / 2;
  if (dropped) reasons.push(`lesson viewers fell from ${pl.previousDay.participants} to ${pl.day.participants}`);
  if (tk.day.playback >= 3) reasons.push(`${tk.day.playback} other playback tickets today (any content)`);
  const verdict = tk.day.namesWorkshop > 0 || tk.previousDay.namesWorkshop > 0 ? "other_reports" : dropped ? "plays_dropped" : tk.day.playback >= 3 ? "playback_tickets_elsewhere" : "no_other_reports";
  const teamAction = verdict === "no_other_reports" ? "treat as individual — check workshopVideos for this workshop, then the participant's network / device"
    : "multiple participants may be affected — escalate to the Tech Team as a common issue and get an estimated resolution time";
  return { verdict, reasons, teamAction };
}

/** Pure projection. raw = { configs[], tickets[], plays[] }; opts.day = IST day, opts.profileid. */
function project(raw, opts = {}) {
  const { now } = parseOptions(opts);
  const configs = raw.configs || [];
  const win = istDayWindow(opts.day, now);
  if (!configs.length) return emptyEnvelope(opts.workshop ? `No workshop matches "${opts.workshop}".` : "No workshop given and the participant has no workshop enrolment.", now, { day: win.day, workshops: [] }, { workshops: 0 });
  const tickets = raw.tickets || [], plays = raw.plays || [];
  const workshops = configs.map((w) => {
    const ids = new Set(videoItemsOf(w).map((v) => v.episodeid).filter(Boolean));
    const tk = ticketCounts(tickets, titleWordsOf(titleOf(w)), win, opts.profileid);
    const pl = playCounts(plays, ids, win);
    return { workshopid: w.id, title: titleOf(w), lessonVideos: ids.size, tickets: tk, plays: pl, ...verdictOf(tk, pl) };
  });
  const head = workshops.map((s) => `"${s.title || s.workshopid}" on ${win.day} (IST): ${s.verdict.replace(/_/g, " ")} — other tickets naming it ${s.tickets.day.namesWorkshop} (day before ${s.tickets.previousDay.namesWorkshop}), lesson viewers ${s.plays.day.participants} (day before ${s.plays.previousDay.participants})`).join(" · ");
  return envelope({
    now,
    summary: {
      headline: head, day: win.day, window: { start: new Date(win.start - DAY_MS).toISOString(), end: new Date(win.end).toISOString() },
      workshops, ticketsCapped: tickets.length >= TICKET_CAP, playsCapped: !!raw.playsCapped,
      privacy: "counts only — no other participant's id, name, ticket number or text",
    },
    counts: { workshops: workshops.length, otherReports: workshops.filter((s) => s.verdict === "other_reports").length },
    items: [],
  });
}

async function load(profileid, opts = {}) {
  const { now } = parseOptions(opts);
  const configs = await resolveWorkshops(profileid, opts.workshop);
  if (!configs.length) return project({ configs }, { ...opts, profileid });
  const win = istDayWindow(opts.day, now);
  const from = new Date(win.start - DAY_MS), to = new Date(win.end);
  const ids = [...new Set(configs.flatMap((w) => videoItemsOf(w).map((v) => v.episodeid)).filter(Boolean))];
  const chunks = [];
  for (let i = 0; i < ids.length; i += 30) chunks.push(ids.slice(i, i + 30));
  let playsCapped = false;
  const [tickets, playSets] = await Promise.all([
    docsOf(C.CLIENT_ISSUE, (c) => c.where("reporteddate", ">=", from).where("reporteddate", "<", to).limit(TICKET_CAP)).catch(() => []),
    Promise.all(chunks.map((ch) =>
      // videoid IN + logdate range needs a composite index; without it read the lesson plays and filter by date here
      docsOf(C.CONTENT_ANALYTICS, (c) => c.where("videoid", "in", ch).where("logdate", ">=", from).where("logdate", "<", to).limit(PLAY_CAP))
        .catch(() => docsOf(C.CONTENT_ANALYTICS, (c) => c.where("videoid", "in", ch).limit(PLAY_CAP)))
        .then((rows) => { if (rows.length >= PLAY_CAP) playsCapped = true; return rows; })
        .catch(() => []))),
  ]);
  return project({ configs, tickets, plays: playSets.flat(), playsCapped }, { ...opts, profileid });
}

module.exports = Object.freeze({
  name: "workshopIncidents",
  description: "Is a workshop problem shared by other participants? For one workshop and one IST day (default today) against the day before: OTHER participants' support tickets that name the workshop and / or describe a playback problem (video, buffering, streaming, loading), and plays of the workshop's lesson videos (distinct participants, plays, seconds watched — the app does not count buffering time, so a sharp drop can mean a shared problem). verdict other_reports | plays_dropped | playback_tickets_elsewhere | no_other_reports with reasons and teamAction (escalate to the Tech Team as a common issue, or treat as individual). COUNTS ONLY — never returns other participants' details. Filter workshop = doc id or part of the title (default: the participant's enrolled workshops); day = YYYY-MM-DD (IST). Read-only.",
  input_schema: Object.freeze({
    ...PARTICIPANT_INPUT_SCHEMA,
    properties: {
      ...PARTICIPANT_INPUT_SCHEMA.properties,
      workshop: { type: "string", description: "workshopconfiguration doc id, or a case-insensitive part of the workshop title. Default: the participant's enrolled workshops." },
      day: { type: "string", description: "Day to check, YYYY-MM-DD in IST (the participant's day). Default: today in IST." },
    },
  }),
  sources: [C.WORKSHOP_CONFIG.name, C.WORKSHOP_ENROLLED.name, C.PARTICIPANT_WORKSHOP.name, C.CLIENT_ISSUE.name, C.CONTENT_ANALYTICS.name],
  handler: (input, ctx = {}) => load(input.profileid, { ...input, now: ctx.now }),
  load, project, istDayWindow, titleWordsOf, namesWorkshop, ticketCounts, playCounts, verdictOf,
});
