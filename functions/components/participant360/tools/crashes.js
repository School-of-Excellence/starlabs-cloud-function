/**
 * crashes — this participant's app crashes / errors, their devices, and (optionally) whether they explain a
 * support complaint.
 *
 * Sources (what the Flutter app actually records — checked in breakthroughs-flutter, 2026-11-18):
 *   1. Crashlytics → BigQuery export (../bigquery.js, CRASHLYTICS_TABLES): NATIVE crashes only (the app never calls
 *      the Crashlytics API from Dart). The app does NOT and will not set a Crashlytics user id / email (operator
 *      decision 2026-11-18), so crashes are attributed to the participant by DEVICE FINGERPRINT instead:
 *        the participant's registered devices (FCM_token.deviceinfo + current_version)
 *        ↔ Crashlytics device.manufacturer / device.model / operating_system.display_version / application.build_version
 *      Crashes are grouped by Crashlytics installation_uuid (one app install). How sure we are depends on how many
 *      crashing installs share that fingerprint in the window (sharedBy) — a common phone model is ambiguous:
 *        high   = model + manufacturer + OS version + app build all match, and only this install has that fingerprint
 *        medium = exact match shared by ≤ 3 installs, or model + manufacturer + (OS or build) unique
 *        low    = model match only, or shared widely
 *      A crash near the complaint time raises the confidence one step. This is an inference, never proof.
 *   2. `app exception log` (Firestore): DART errors — AppServices.logException stores profileid, so these ARE the
 *      participant's ({ exception, stack, date, profileid, device_os, version (OS) }). setState / storage errors are
 *      ignored by the app.
 *   3. `FCM_token` (Firestore): the participant's devices — deviceinfo (device_info_plus: manufacturer / brand / model,
 *      version.release; iOS utsname.machine / systemVersion), current_version ("1.0.111.122" = version.build).
 *
 * Complaint match (optional): reportedAt + issueText, or ticketNo = `clientissue.issueno` of a ticket raised by THIS
 * participant (reads only issueno / reporteddate / issue / category / subcategory / status) → summary.match with a
 * HEURISTIC verdict (likely_related | possibly_related | unlikely_related | no_errors_found) and reasons.
 *
 * Privacy: no Crashlytics user fields, logs or breadcrumb params are read; installation ids are shortened; the
 * ticket's email / mobile / name and device names are never returned; personal-looking custom keys are dropped.
 *
 * P2 (#11975, 2026-12-04): the ticket's attachments. The app uploads screenshots / recordings to Storage and adds
 * them to `files[]` { filename, filetype, fileurl, mediatype, filethumbnail } on the ticket doc and its first message
 * (AppServices.uploadMedia :2007-2135, chatWidget.storeMediaToDatabase). The upload runs later from the phone, so a
 * missing entry can also mean it never finished. Only counts and types are returned — never the file URL or name.
 */
const B = require("../bigquery");
const { C, col, docsOf } = require("../collection");
const { envelope, parseOptions, toIso, toMs, refId, PARTICIPANT_INPUT_SCHEMA, toDay,
} = require("../envelope");

const DEFAULT_DAYS = 30;
const REPORT_LOOKBACK_DAYS = 14;  // window when only reportedAt is given
const NEAR_BEFORE_H = 48;         // an error this long before the report counts as "near"
const NEAR_AFTER_H = 2;           // … or shortly after (the report time is when they wrote, not when it broke)
const ROW_CAP = 300;              // per table — device-model matches include other people's crashes
const MAX_CANDIDATES = 5;
const REPEAT_ESCALATE = 3;
const PERSONAL_KEY = /mail|name|phone|mobile/i;
const DAY_MS = 86400000, HOUR_MS = 3600000;
const CONF = Object.freeze(["low", "medium", "high"]);

const ts = (v) => toIso(v && typeof v === "object" && "value" in v ? v.value : v);
const buildNo = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : null; };
const clip = (s, n) => (s == null ? null : String(s).length > n ? String(s).slice(0, n) + "…" : String(s));
const firstLine = (s) => (s == null ? null : String(s).split("\n").map((l) => l.trim()).find(Boolean) ?? null);
const low = (s) => (s == null || s === "" ? null : String(s).trim().toLowerCase());
const shortId = (s) => (s ? String(s).slice(0, 8) : null);

/* ── symptom ↔ error-type hints (heuristic; the agent makes the final call) ─────────────────────────── */
const SYMPTOMS = Object.freeze({
  crash: /crash|clos(e|es|ed|ing)\b|shut|stop(s|ped)? working|kick(ed)? out|exit|force ?clos|app (is )?not opening|won'?t open|keeps? closing/i,
  freeze: /hang|stuck|freez|not respond|loading|blank|white screen|black screen|slow/i,
  notification: /notif|alert|reminder/i,
  playback: /video|audio|play(ing|back)?\b|sound|buffer|eiflix|solar ?voice|episode|stream/i,
  boot: /restart|reboot|switch(ed)? on|turn(ed)? on (my|the) phone|after (phone )?restart/i,
  login: /log ?in|sign ?in|otp|password|logged out/i,
  network: /internet|network|connection|offline|server/i,
  call: /call|meeting|session join|openvidu|livekit|zoom|video call/i,
});
const ERROR_TYPES = Object.freeze({
  notification: /BackgroundService|ForegroundService|notification|FlutterBackgroundService|firebase_messaging|FCM/i,
  boot: /BootReceiver|BOOT_COMPLETED|DeferredServiceStart/i,
  playback: /ExoPlayer|VideoPlayer|video_player|AudioPlayer|just_audio|MediaCodec|chewie|better_player/i,
  login: /FirebaseAuth|firebase_auth|otp|signIn|credential/i,
  network: /SocketException|TimeoutException|HttpException|ClientException|Failed host lookup|Connection (closed|refused|reset)|unavailable/i,
  call: /callkit|CallKit|openvidu|livekit|WebRTC|flutter_webrtc|zoom/i,
  freeze: /ANR|Application Not Responding|deadlock/i,
});
const symptomsOf = (text) => Object.keys(SYMPTOMS).filter((k) => SYMPTOMS[k].test(text || ""));
const errorTypesOf = (e) => {
  const text = [e.issueTitle, e.issueSubtitle, e.exception, e.errorType, e.blameFrame?.file, e.blameFrame?.symbol, e.blameFrame?.library, e.topFrame].filter(Boolean).join(" ");
  return Object.keys(ERROR_TYPES).filter((k) => ERROR_TYPES[k].test(text));
};

/* ── devices (FCM_token) → fingerprints ─────────────────────────────────────────────────────────── */
function projectDevice(t) {
  const di = t.deviceinfo && typeof t.deviceinfo === "object" ? t.deviceinfo : {};
  const ios = String(t.device_os ?? "").toLowerCase() === "ios";
  const p = String(t.current_version ?? "").split(".");
  const [appVersion, build] = p.length >= 4 ? [p.slice(0, 3).join("."), p[3]] : [t.current_version ?? null, null];
  return {
    os: t.device_os ?? null,
    manufacturer: ios ? "Apple" : di.manufacturer ?? null, brand: ios ? "Apple" : di.brand ?? di.manufacturer ?? null,
    // iOS: Crashlytics records the machine id (iPhone15,2), not the generic "iPhone"
    model: ios ? di.utsname?.machine ?? di.model ?? null : di.model ?? null, // deviceinfo.name is personal — never returned
    osVersion: ios ? di.systemVersion ?? null : di.version?.release ?? null, sdkInt: di.version?.sdkInt ?? null,
    appVersion, build, active: t.active === true, lastSeen: toIso(t.last_modified),
  };
}

/* ── Crashlytics (BigQuery) ─────────────────────────────────────────────────────────────────────── */
/** Crashes on the participant's device models. `table` was validated against TABLE_RE in ../bigquery.js. */
function crashSql(table) {
  return `SELECT event_id, event_timestamp, installation_uuid, is_fatal, issue_id, issue_title, issue_subtitle, error_type, platform,
  application.display_version AS display_version, application.build_version AS build_version,
  device.manufacturer AS device_manufacturer, device.model AS device_model,
  operating_system.name AS os_name, operating_system.display_version AS os_version,
  blame_frame.file AS blame_file, blame_frame.line AS blame_line, blame_frame.symbol AS blame_symbol, blame_frame.library AS blame_library,
  process_state,
  ARRAY(SELECT AS STRUCT k.key, k.value FROM UNNEST(custom_keys) k) AS custom_keys,
  ARRAY(SELECT AS STRUCT b.timestamp, b.name FROM UNNEST(breadcrumbs) b ORDER BY b.timestamp DESC LIMIT 5) AS breadcrumbs
FROM \`${table}\`
WHERE event_timestamp >= @since AND LOWER(device.model) IN UNNEST(@models)
ORDER BY event_timestamp DESC
LIMIT ${ROW_CAP}`;
}

/** How many distinct crashing installs share each (model, OS, build) in the window — the ambiguity measure. */
function shareSql(table) {
  return `SELECT LOWER(device.model) AS model, operating_system.display_version AS os_version, application.build_version AS build_version,
  COUNT(DISTINCT installation_uuid) AS installs
FROM \`${table}\`
WHERE event_timestamp >= @since AND LOWER(device.model) IN UNNEST(@models)
GROUP BY 1, 2, 3`;
}

/** Newest build anyone crashed on recently — tells whether the participant is on an old build. */
function newestBuildSql(table) {
  return `SELECT MAX(SAFE_CAST(application.build_version AS INT64)) AS newest FROM \`${table}\` WHERE event_timestamp >= @recent`;
}

function projectCrash(r) {
  return {
    source: "crashlytics", eventid: r.event_id ?? null, time: ts(r.event_timestamp), fatal: r.is_fatal === true, kind: r.is_fatal === true ? "crash" : "nonFatal",
    issueid: r.issue_id ?? null, issueTitle: r.issue_title ?? null, issueSubtitle: r.issue_subtitle ?? null, errorType: r.error_type ?? null,
    platform: r.platform ?? null, appVersion: r.display_version ?? null, build: r.build_version ?? null,
    device: [r.device_manufacturer, r.device_model].filter(Boolean).join(" ") || null, deviceModel: r.device_model ?? null,
    manufacturer: r.device_manufacturer ?? null, osVersion: r.os_version ?? null,
    os: [r.os_name, r.os_version].filter(Boolean).join(" ") || null,
    blameFrame: r.blame_file || r.blame_symbol ? { file: r.blame_file ?? null, line: r.blame_line ?? null, symbol: r.blame_symbol ?? null, library: r.blame_library ?? null } : null,
    processState: r.process_state ?? null,
    customKeys: Object.fromEntries((Array.isArray(r.custom_keys) ? r.custom_keys : []).filter((k) => k && k.key && !PERSONAL_KEY.test(k.key)).map((k) => [k.key, k.value ?? null])),
    lastBreadcrumbs: (Array.isArray(r.breadcrumbs) ? r.breadcrumbs : []).map((b) => ({ time: ts(b.timestamp), name: b.name ?? null })),
    installKey: r.installation_uuid ? String(r.installation_uuid) : `${low(r.device_model)}|${r.os_version ?? ""}`,
  };
}

/** How well one crash matches one registered device. null = different model. */
function fingerprintMatch(e, d) {
  if (!low(e.deviceModel) || low(e.deviceModel) !== low(d.model)) return null;
  const manufacturer = !d.manufacturer || !e.manufacturer || low(d.manufacturer) === low(e.manufacturer);
  if (!manufacturer) return null;
  const os = !!d.osVersion && !!e.osVersion && String(d.osVersion) === String(e.osVersion);
  const build = !!d.build && !!e.build && String(d.build) === String(e.build);
  const level = os && build ? "exact" : os || build ? "strong" : "model";
  return { level, os, build, device: { model: d.model, osVersion: d.osVersion, build: d.build } };
}
const LEVEL_RANK = { model: 0, strong: 1, exact: 2 };

/**
 * Group crash events by install, score each install against the participant's devices.
 * shared: Map("model|os|build" -> distinct installs) or null when the count query failed.
 */
function attribute(crashes, devices, shared, reportedMs) {
  const byInstall = new Map();
  for (const e of crashes) {
    const best = devices.map((d) => fingerprintMatch(e, d)).filter(Boolean).sort((a, b) => LEVEL_RANK[b.level] - LEVEL_RANK[a.level])[0];
    if (!best) continue;
    const cur = byInstall.get(e.installKey) || { installKey: e.installKey, events: [], best: null };
    cur.events.push({ e, m: best });
    if (!cur.best || LEVEL_RANK[best.level] > LEVEL_RANK[cur.best.m.level]) cur.best = { e, m: best };
    byInstall.set(e.installKey, cur);
  }
  const candidates = [...byInstall.values()].map((c) => {
    const k = `${low(c.best.e.deviceModel)}|${c.best.e.osVersion ?? ""}|${c.best.e.build ?? ""}`;
    const sharedBy = shared ? shared.get(k) ?? 1 : null;
    const lvl = c.best.m.level;
    let conf = lvl === "exact" && sharedBy === 1 ? "high"
      : (lvl === "exact" && sharedBy != null && sharedBy <= 3) || (lvl === "strong" && sharedBy === 1) ? "medium" : "low";
    const nearReport = reportedMs != null && c.events.some(({ e }) => { const t = toMs(e.time); return t != null && t >= reportedMs - NEAR_BEFORE_H * HOUR_MS && t <= reportedMs + NEAR_AFTER_H * HOUR_MS; });
    if (nearReport && lvl !== "model") conf = CONF[Math.min(CONF.length - 1, CONF.indexOf(conf) + 1)];
    const times = c.events.map(({ e }) => e.time).filter(Boolean).sort();
    return {
      install: shortId(c.installKey), installKey: c.installKey, confidence: conf, matchLevel: lvl, sharedBy, nearReport,
      matchedDevice: c.best.m.device, osMatches: c.best.m.os, buildMatches: c.best.m.build,
      crashDevice: { model: c.best.e.deviceModel, manufacturer: c.best.e.manufacturer, osVersion: c.best.e.osVersion, appVersion: c.best.e.appVersion, build: c.best.e.build },
      events: c.events.length, firstSeen: times[0] ?? null, lastSeen: times[times.length - 1] ?? null,
      _events: c.events.map(({ e }) => e),
    };
  }).sort((a, b) => CONF.indexOf(b.confidence) - CONF.indexOf(a.confidence) || Number(b.nearReport) - Number(a.nearReport) || LEVEL_RANK[b.matchLevel] - LEVEL_RANK[a.matchLevel] || b.events - a.events);
  // attributed = high / medium installs; if none, the single best low candidate is shown, flagged
  const strong = candidates.filter((c) => c.confidence !== "low");
  const shown = strong.length ? strong : candidates.slice(0, 1);
  return { candidates, shown };
}

/* ── app exception log (Firestore, Dart errors — tagged with profileid by the app) ───────────────── */
function projectAppError(d) {
  const ex = d.exception ?? null;
  const stack = String(d.stack ?? "");
  const topFrame = stack.split("\n").map((l) => l.trim()).find((l) => /package:|\.dart/.test(l)) ?? null;
  return {
    source: "app exception log", eventid: d.id ?? null, time: toIso(d.date), fatal: false, kind: "appError",
    issueid: null, issueTitle: clip(firstLine(ex), 160), exception: clip(ex, 500), topFrame: clip(topFrame, 200),
    platform: d.device_os ? String(d.device_os).toUpperCase() : null, appVersion: null, build: null,
    device: null, deviceModel: null, os: [d.device_os, d.version].filter(Boolean).join(" ") || null,
    attribution: { by: "profileid", confidence: "certain" },
  };
}

/* ── the complaint match ────────────────────────────────────────────────────────────────────────── */
function matchComplaint(events, devices, complaint, onOldBuild) {
  const reportedMs = toMs(complaint.reportedAt);
  const text = complaint.issueText || "";
  const symptoms = symptomsOf(text);
  const mentionsIos = /iphone|ipad|\bios\b/i.test(text), mentionsAndroid = /android|samsung|pixel|redmi|xiaomi|oppo|vivo|oneplus|realme|motorola|nokia/i.test(text);
  const withTypes = events.map((e) => ({ e, types: errorTypesOf(e) }));
  const near = reportedMs == null ? [] : withTypes.filter(({ e }) => {
    const t = toMs(e.time);
    return t != null && t >= reportedMs - NEAR_BEFORE_H * HOUR_MS && t <= reportedMs + NEAR_AFTER_H * HOUR_MS;
  });
  const symptomHit = ({ e, types }) => types.some((t) => symptoms.includes(t)) || (symptoms.includes("crash") && e.fatal);
  const nearMatching = near.filter(symptomHit);
  const anyMatching = withTypes.filter(symptomHit);
  const before = reportedMs == null ? [] : events.filter((e) => toMs(e.time) != null && toMs(e.time) <= reportedMs);
  const lastBefore = before.sort((a, b) => (b.time || "").localeCompare(a.time || ""))[0] || null;

  const errorPlatforms = [...new Set(events.map((e) => (e.platform || "").toLowerCase()).filter(Boolean))];
  const platformMismatch = (mentionsIos && errorPlatforms.length && !errorPlatforms.includes("ios")) || (mentionsAndroid && errorPlatforms.length && !errorPlatforms.includes("android"));

  const reasons = [];
  let verdict;
  if (!events.length) {
    verdict = "no_errors_found";
    reasons.push("no crash or app error found for this participant / their devices in the window");
  } else if (platformMismatch) {
    verdict = "unlikely_related";
    reasons.push(`complaint mentions ${mentionsIos ? "iPhone / iOS" : "Android"} but the errors found are on ${errorPlatforms.join(" / ")}`);
  } else if (nearMatching.length) {
    verdict = "likely_related";
    reasons.push(`${nearMatching.length} error(s) matching the complaint (${[...new Set(nearMatching.flatMap((x) => x.types.filter((t) => symptoms.includes(t))))].join(", ") || "crash"}) within ${NEAR_BEFORE_H} h of the report`);
  } else if (near.length) {
    verdict = "possibly_related";
    reasons.push(`${near.length} error(s) within ${NEAR_BEFORE_H} h of the report, but their type does not match the complaint wording`);
  } else if (anyMatching.length) {
    verdict = "possibly_related";
    reasons.push(reportedMs == null ? "errors of the type the complaint describes exist (no report time given to check timing)" : "errors of the type the complaint describes exist, but not near the report time");
  } else {
    verdict = "unlikely_related";
    reasons.push("errors exist but neither their timing nor their type fits the complaint");
  }
  const lowOnly = events.filter((e) => e.source === "crashlytics").length && events.filter((e) => e.source === "crashlytics").every((e) => e.attribution?.confidence === "low");
  if (lowOnly) reasons.push("the Crashlytics crashes are only LOW-confidence device matches (common device / OS / build) — may be someone else's");
  if (onOldBuild) reasons.push("participant is on an older app build than the newest seen — updating may fix it");

  const top = (nearMatching[0] || near[0] || anyMatching[0] || null)?.e || null;
  return {
    reportedAt: toIso(complaint.reportedAt), issueText: clip(text, 500) || null, ticket: complaint.ticket || null,
    symptoms, verdict, heuristic: true, reasons,
    nearReport: near.map(({ e, types }) => ({ time: e.time, source: e.source, kind: e.kind, title: e.issueTitle, types, confidence: e.attribution?.confidence ?? null, minutesBeforeReport: Math.round((reportedMs - toMs(e.time)) / 60000) })).slice(0, 10),
    lastErrorBeforeReport: lastBefore ? { time: lastBefore.time, title: lastBefore.issueTitle, minutesBeforeReport: Math.round((reportedMs - toMs(lastBefore.time)) / 60000) } : null,
    bestCandidate: top ? { source: top.source, eventid: top.eventid, issueid: top.issueid, title: top.issueTitle, time: top.time, types: errorTypesOf(top), confidence: top.attribution?.confidence ?? null } : null,
    device: { registered: devices.map((d) => ({ model: d.model, os: d.os, osVersion: d.osVersion, appVersion: d.appVersion, active: d.active })), platformMismatch: !!platformMismatch },
  };
}

/**
 * Pure projection. raw = { crashlytics: { configured, unavailable?, invalidTables[], tables[], rows[], shared?: [{model, os_version,
 * build_version, installs}], sharedFailed?, errors[], newestBuild? }, appErrors[], devices[], complaint?, sinceIso, ticketError? }.
 * opts.crashType = fatal | nonfatal | apperror.
 */
function project(raw, opts = {}) {
  const { limit, now } = parseOptions(opts);
  const cl = raw.crashlytics || { configured: false };
  const devices = (raw.devices || []).map(projectDevice).sort((a, b) => (b.lastSeen || "").localeCompare(a.lastSeen || ""));
  const complaint = raw.complaint && (raw.complaint.reportedAt || raw.complaint.issueText) ? raw.complaint : null;
  const reportedMs = toMs(complaint?.reportedAt);

  const seen = new Set();
  const allCrashes = [];
  for (const r of cl.rows || []) {
    const key = r.event_id ?? `${ts(r.event_timestamp)}|${r.issue_id}|${r.installation_uuid}`;
    if (seen.has(key)) continue; // realtime + batch tables overlap
    seen.add(key);
    allCrashes.push(projectCrash(r));
  }
  const shared = cl.sharedFailed || !Array.isArray(cl.shared) ? null
    : new Map(cl.shared.map((s) => [`${low(s.model)}|${s.os_version ?? ""}|${s.build_version ?? ""}`, Number(s.installs) || 1]));
  const { candidates, shown } = attribute(allCrashes, devices, shared, reportedMs);
  const crashes = shown.flatMap((c) => c._events.map((e) => {
    const { installKey: _k, ...rest } = e;
    return { ...rest, attribution: { by: "device", install: c.install, confidence: c.confidence, matchLevel: c.matchLevel, sharedBy: c.sharedBy } };
  }));

  const appErrors = (raw.appErrors || []).map(projectAppError);
  const all = [...crashes, ...appErrors].sort((a, b) => (b.time || "").localeCompare(a.time || ""));
  const type = opts.crashType ? String(opts.crashType).toLowerCase() : null;
  const rows = type === "fatal" ? all.filter((e) => e.fatal) : type === "nonfatal" ? all.filter((e) => e.kind === "nonFatal") : type === "apperror" ? all.filter((e) => e.kind === "appError") : all;
  const items = rows.slice(0, limit);

  const byIssue = new Map();
  for (const e of all) {
    const k = e.issueid || `${e.source}:${e.issueTitle || "unknown"}`;
    const cur = byIssue.get(k) || { issueid: e.issueid, source: e.source, title: e.issueTitle, subtitle: e.issueSubtitle ?? null, fatal: e.fatal, count: 0, lastSeen: null, builds: new Set() };
    cur.count += 1;
    if (!cur.lastSeen || (e.time && e.time > cur.lastSeen)) cur.lastSeen = e.time;
    if (e.build) cur.builds.add(e.build);
    byIssue.set(k, cur);
  }
  const issues = [...byIssue.values()].sort((a, b) => b.count - a.count).map((i) => ({ ...i, builds: [...i.builds] }));
  const lastCrash = [...crashes].sort((a, b) => (b.time || "").localeCompare(a.time || ""))[0] || null;
  const newest = buildNo(cl.newestBuild);
  const deviceBuild = buildNo(devices.find((d) => d.active)?.build ?? devices[0]?.build);
  const participantBuild = deviceBuild ?? buildNo(lastCrash?.build);
  const onOldBuild = participantBuild != null && newest != null ? participantBuild < newest : null;
  const fatal = all.filter((e) => e.fatal).length, nonFatal = all.filter((e) => e.kind === "nonFatal").length;

  const match = complaint ? matchComplaint(all, devices, complaint, onOldBuild) : null;

  const teamActions = [];
  if (onOldBuild) teamActions.push({ action: "ask_to_update_app", detail: `Participant's device is on build ${participantBuild}; build ${newest} is out — ask them to update the app.` });
  for (const i of issues.filter((x) => x.count >= REPEAT_ESCALATE)) {
    teamActions.push({ action: "escalate_to_app_team", issueid: i.issueid, source: i.source, detail: `"${i.title}" happened ${i.count} times since ${raw.sinceIso.slice(0, 10)} — share it with the app team.` });
  }
  if (match?.verdict === "likely_related" && match.bestCandidate && match.bestCandidate.confidence !== "low" && !teamActions.some((a) => a.action === "escalate_to_app_team" && a.issueid && a.issueid === match.bestCandidate.issueid)) {
    teamActions.push({ action: "escalate_to_app_team", issueid: match.bestCandidate.issueid, source: match.bestCandidate.source, detail: `The complaint matches "${match.bestCandidate.title}" (${match.bestCandidate.time?.slice(0, 16)}) — share it with the app team.` });
  }

  const deviceMatch = {
    method: "device fingerprint (model + manufacturer + OS version + app build) ↔ Crashlytics device fields; grouped by install",
    registeredDevices: devices.length,
    candidates: candidates.slice(0, MAX_CANDIDATES).map(({ _events: _e, installKey: _k, ...c }) => c),
    otherInstallsOnSameModel: Math.max(0, candidates.length - shown.length),
    best: shown[0] ? { install: shown[0].install, confidence: shown[0].confidence, matchLevel: shown[0].matchLevel, sharedBy: shown[0].sharedBy } : null,
    note: !cl.configured ? "Crashlytics not available" : !devices.some((d) => d.model) ? "no registered device with a model in FCM_token — nothing to match Crashlytics by"
      : shared == null ? "could not count installs sharing the fingerprint — confidence capped" : null,
  };

  const day = (iso) => toDay(iso) ?? "?"; // IST day
  const last = all[0] || null;
  const notes = [];
  if (!cl.configured) notes.push(`Crashlytics not available (${cl.unavailable || "export not configured"}) — native crashes not included`);
  else if (deviceMatch.best) notes.push(`native crashes matched by device: ${deviceMatch.best.confidence} confidence${deviceMatch.best.sharedBy != null ? `, fingerprint shared by ${deviceMatch.best.sharedBy} install(s)` : ""}`);
  if (raw.ticketError) notes.push(raw.ticketError);
  const headline = (all.length
    ? `${all.length} error ${all.length === 1 ? "event" : "events"} since ${day(raw.sinceIso)} (${fatal} crash, ${nonFatal} non-fatal, ${appErrors.length} app error)` +
      ` · last ${day(last.time)}: "${clip(last.issueTitle, 60) ?? "?"}"` + (last.device ? ` on ${last.device}` : last.os ? ` on ${last.os}` : "") +
      (issues[0] && issues[0].count > 1 ? ` · top: "${clip(issues[0].title, 60)}" ×${issues[0].count}` : "") +
      (onOldBuild ? " · on an old build" : "")
    : `No crashes or app errors found for this participant since ${day(raw.sinceIso)}.`) +
    (match ? ` · complaint match: ${match.verdict}` : "") +
    (match?.ticket?.attachments?.count ? ` · ticket has ${match.ticket.attachments.count} attachment(s) — read the error there` : match?.ticket?.attachments ? " · ticket has no attachment" : "") +
    (notes.length ? ` · ${notes.join(" · ")}` : "");

  return envelope({
    now,
    summary: {
      headline, exportConfigured: !!cl.configured, crashlyticsReason: cl.configured ? null : cl.unavailable || "CRASHLYTICS_TABLES not set",
      window: { from: raw.sinceIso },
      devices, deviceMatch,
      lastCrash: lastCrash ? { time: lastCrash.time, fatal: lastCrash.fatal, issueTitle: lastCrash.issueTitle, appVersion: lastCrash.appVersion, build: lastCrash.build, device: lastCrash.device, os: lastCrash.os, confidence: lastCrash.attribution.confidence } : null,
      lastAppError: appErrors[0] ? { time: appErrors[0].time, title: appErrors[0].issueTitle, os: appErrors[0].os } : null,
      newestBuildSeen: cl.newestBuild ?? null, onOldBuild,
      topIssues: issues.slice(0, 5),
      match,
      tablesQueried: cl.tables || [], tableErrors: cl.errors || [], invalidTables: cl.invalidTables || [],
      capped: (cl.rows || []).length >= ROW_CAP || appErrors.length >= ROW_CAP,
      teamActions,
    },
    counts: { total: rows.length, returned: items.length, crashes: fatal, nonFatal, appErrors: appErrors.length, issues: issues.length, devices: devices.length, candidateInstalls: candidates.length },
    items,
  });
}

/** P2: attachments on the ticket — counts and types only (no URL / file name). */
function attachmentsOf(t) {
  const files = (Array.isArray(t?.files) ? t.files : []).filter((f) => f && typeof f === "object");
  const kind = (f) => String(f.mediatype || "").toLowerCase() || (/^(png|jpe?g|gif|webp|heic)$/i.test(String(f.filetype || "")) ? "image" : /^(mp4|mov|3gp|mkv|webm)$/i.test(String(f.filetype || "")) ? "video" : "other");
  const kinds = files.map(kind);
  const images = kinds.filter((k) => k === "image").length, videos = kinds.filter((k) => k === "video").length;
  return {
    count: files.length, images, videos, other: files.length - images - videos,
    teamAction: files.length
      ? `open the ticket's ${files.length === 1 ? "attachment" : `${files.length} attachments`} (${images} image, ${videos} video) to read the error — the AI cannot see images; quote the error before diagnosing`
      : "no attachment on the ticket (or its upload from the phone never finished) — ask for the exact error text and the video name",
  };
}

/** clientissue ticket of THIS participant -> complaint fields. Never returns email / mobile / name. */
async function loadTicket(profileid, ticketNo) {
  const n = Number(ticketNo);
  const tickets = await docsOf(C.CLIENT_ISSUE, (c) => c.where("issueno", "==", Number.isFinite(n) ? n : String(ticketNo)).limit(5)).catch(() => []);
  const t = tickets.find((x) => [x.clientid, x.reportedBy, x.issueReportedBy].map((v) => refId(v) ?? v).includes(profileid));
  if (!t) return { error: tickets.length ? `ticket ${ticketNo} was not raised by this participant — ignored` : `ticket ${ticketNo} not found` };
  return { reportedAt: toIso(t.reporteddate), issueText: t.issue ?? null,
    ticket: { issueno: t.issueno ?? null, category: t.category ?? null, subcategory: t.subcategory ?? null, status: t.status?.status ?? null, reportedAt: toIso(t.reporteddate), attachments: attachmentsOf(t) } };
}

async function load(profileid, opts = {}) {
  const { now, since } = parseOptions(opts);
  let complaint = { reportedAt: toIso(opts.reportedAt), issueText: opts.issueText ? String(opts.issueText) : null, ticket: null };
  let ticketError = null;
  if (opts.ticketNo != null && opts.ticketNo !== "") {
    const t = await loadTicket(profileid, opts.ticketNo);
    if (t.error) ticketError = t.error;
    else complaint = { reportedAt: complaint.reportedAt ?? t.reportedAt, issueText: complaint.issueText ?? t.issueText, ticket: t.ticket };
  }
  const reportedMs = toMs(complaint.reportedAt);
  const sinceDate = since ? new Date(since)
    : reportedMs != null ? new Date(Math.min(reportedMs - REPORT_LOOKBACK_DAYS * DAY_MS, now.getTime() - DEFAULT_DAYS * DAY_MS))
      : new Date(now.getTime() - DEFAULT_DAYS * DAY_MS);
  const sinceIso = sinceDate.toISOString();

  // Firestore side — always available. Devices first: they are the key into Crashlytics.
  const [appErrors, devices] = await Promise.all([
    docsOf(C.APP_EXCEPTION_LOG, (c) => c.where("profileid", "==", String(profileid)).where("date", ">=", sinceDate).orderBy("date", "desc").limit(ROW_CAP))
      .catch(() => docsOf(C.APP_EXCEPTION_LOG, (c) => c.where("profileid", "==", String(profileid)).limit(ROW_CAP)).then((r) => r.filter((d) => (toMs(d.date) ?? 0) >= sinceDate.getTime())))
      .catch(() => []),
    docsOf(C.FCM_TOKEN, (c) => c.where("profile_ref", "==", col(C.PROFILE).doc(String(profileid)))).catch(() => []),
  ]);
  const models = [...new Set(devices.map((d) => low(projectDevice(d).model)).filter(Boolean))].slice(0, 20);

  // Crashlytics side — only when configured, and only for the participant's device models
  const crashlytics = await (async () => {
    const { tables, invalid } = B.crashlyticsTables();
    if (!tables.length) return { configured: false, invalidTables: invalid, unavailable: invalid.length ? "CRASHLYTICS_TABLES has no valid project.dataset.table" : "CRASHLYTICS_TABLES not set" };
    const { client, unavailable } = B.getClient();
    if (!client) return { configured: false, unavailable, invalidTables: invalid };
    if (!models.length) return { configured: true, tables, invalidTables: invalid, rows: [], shared: [], errors: [], newestBuild: null };
    const errors = [];
    const params = { since: sinceDate, models };
    const [perTable, sharedPer] = await Promise.all([
      Promise.all(tables.map((t) => B.runQuery(client, crashSql(t), params).catch((e) => { errors.push({ table: t, message: String(e?.message || e).slice(0, 300) }); return []; }))),
      Promise.all(tables.map((t) => B.runQuery(client, shareSql(t), params).catch(() => null))),
    ]);
    // realtime + batch tables overlap: per fingerprint keep the larger install count
    const sharedFailed = sharedPer.every((s) => s == null);
    const sharedMap = new Map();
    for (const s of sharedPer.filter(Boolean).flat()) {
      const k = `${low(s.model)}|${s.os_version ?? ""}|${s.build_version ?? ""}`;
      sharedMap.set(k, { ...s, installs: Math.max(Number(s.installs) || 0, Number(sharedMap.get(k)?.installs) || 0) });
    }
    const recent = new Date(now.getTime() - 7 * DAY_MS);
    const newestPer = await Promise.all(tables.map((t) => B.runQuery(client, newestBuildSql(t), { recent }).then((r) => r[0]?.newest ?? null).catch(() => null)));
    const newest = newestPer.map(buildNo).filter((n) => n != null);
    return { configured: true, tables, invalidTables: invalid, rows: perTable.flat(), shared: [...sharedMap.values()], sharedFailed, errors, newestBuild: newest.length ? String(Math.max(...newest)) : null };
  })();
  return project({ crashlytics, appErrors, devices, complaint, sinceIso, ticketError }, opts);
}

const INPUT_SCHEMA = Object.freeze({
  ...PARTICIPANT_INPUT_SCHEMA,
  properties: {
    ...PARTICIPANT_INPUT_SCHEMA.properties,
    crashType: { type: "string", enum: ["fatal", "nonfatal", "apperror"] },
    reportedAt: { type: "string", description: "ISO time the participant reported the problem (ticket time). Enables the complaint match and raises device-match confidence for crashes near it." },
    issueText: { type: "string", description: "The participant's own words describing the problem. Enables the complaint match." },
    ticketNo: { type: "string", description: "clientissue.issueno of a ticket raised by this participant — fills reportedAt / issueText from the ticket." },
  },
});

module.exports = Object.freeze({
  name: "crashes",
  description: "App crashes and errors for this participant, and whether they explain a complaint. Native crashes come from the Crashlytics BigQuery export and are attributed BY DEVICE (the participant's registered devices in FCM_token: model, manufacturer, OS version, app build) with a confidence (high / medium / low, from how many installs share that fingerprint); Dart errors come from `app exception log` (tagged with the participant). Returns devices, deviceMatch candidates, counts, last crash / app error, top issues, each event with its attribution, old-build check, team actions. Give reportedAt + issueText (or ticketNo) for summary.match: errors near the report, symptom ↔ error-type hints and a heuristic verdict (likely_related | possibly_related | unlikely_related | no_errors_found). Default window 30 days. Filter crashType=fatal|nonfatal|apperror.",
  input_schema: INPUT_SCHEMA,
  sources: ["BigQuery: Crashlytics export (CRASHLYTICS_TABLES)", C.APP_EXCEPTION_LOG.name, C.FCM_TOKEN.name, C.CLIENT_ISSUE.name],
  handler: (input, ctx = {}) => load(input.profileid, { ...input, now: ctx.now }),
  load, project, attachmentsOf, crashSql, shareSql, newestBuildSql, matchComplaint, symptomsOf, errorTypesOf, projectDevice, fingerprintMatch, attribute,
});
