/**
 * crashes — this participant's app crashes and non-fatal errors from the Firebase Crashlytics → BigQuery export
 * (read directly, no Firestore copy — operator decision 2026-11-17). Setup: see ../bigquery.js.
 *
 * Matching: Crashlytics `user.id` (app: setUserIdentifier(profileid)) OR custom key `profileid`. Crashes from
 * builds that did not set either cannot be attributed to anyone — the tool says so instead of guessing.
 *
 * Export schema fields read (Crashlytics BigQuery export; not yet confirmed on this project's data):
 *   event_id · event_timestamp · is_fatal · issue_id · issue_title · issue_subtitle · error_type · platform
 *   application.display_version / build_version · device.manufacturer / model · operating_system.name / display_version
 *   blame_frame.file / line / symbol / library · process_state · custom_keys[{key,value}] · breadcrumbs[{timestamp,name}]
 * Privacy: user.email / user.name, log lines and breadcrumb params are NEVER selected; custom keys that look personal
 * (email / name / phone) are dropped.
 */
const B = require("../bigquery");
const { withFilter, envelope, emptyEnvelope, parseOptions, toIso } = require("../envelope");

const DEFAULT_DAYS = 30;
const ROW_CAP = 200; // per table
const REPEAT_ESCALATE = 3;
const PERSONAL_KEY = /mail|name|phone|mobile/i;
const DAY_MS = 86400000;

const ts = (v) => toIso(v && typeof v === "object" && "value" in v ? v.value : v);
const buildNo = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : null; };

/** SQL for one table. `table` was validated against TABLE_RE in ../bigquery.js. */
function crashSql(table) {
  return `SELECT event_id, event_timestamp, is_fatal, issue_id, issue_title, issue_subtitle, error_type, platform,
  application.display_version AS display_version, application.build_version AS build_version,
  device.manufacturer AS device_manufacturer, device.model AS device_model,
  operating_system.name AS os_name, operating_system.display_version AS os_version,
  blame_frame.file AS blame_file, blame_frame.line AS blame_line, blame_frame.symbol AS blame_symbol, blame_frame.library AS blame_library,
  process_state,
  ARRAY(SELECT AS STRUCT k.key, k.value FROM UNNEST(custom_keys) k) AS custom_keys,
  ARRAY(SELECT AS STRUCT b.timestamp, b.name FROM UNNEST(breadcrumbs) b ORDER BY b.timestamp DESC LIMIT 5) AS breadcrumbs
FROM \`${table}\`
WHERE event_timestamp >= @since
  AND (user.id = @pid OR EXISTS (SELECT 1 FROM UNNEST(custom_keys) k WHERE k.key = 'profileid' AND k.value = @pid))
ORDER BY event_timestamp DESC
LIMIT ${ROW_CAP}`;
}

/** Newest build anyone crashed on recently — tells whether the participant is on an old build. */
function newestBuildSql(table) {
  return `SELECT MAX(SAFE_CAST(application.build_version AS INT64)) AS newest FROM \`${table}\` WHERE event_timestamp >= @recent`;
}

function projectRow(r) {
  return {
    eventid: r.event_id ?? null, time: ts(r.event_timestamp), fatal: r.is_fatal === true, kind: r.is_fatal === true ? "crash" : "nonFatal",
    issueid: r.issue_id ?? null, issueTitle: r.issue_title ?? null, issueSubtitle: r.issue_subtitle ?? null, errorType: r.error_type ?? null,
    platform: r.platform ?? null, appVersion: r.display_version ?? null, build: r.build_version ?? null,
    device: [r.device_manufacturer, r.device_model].filter(Boolean).join(" ") || null,
    os: [r.os_name, r.os_version].filter(Boolean).join(" ") || null,
    blameFrame: r.blame_file || r.blame_symbol ? { file: r.blame_file ?? null, line: r.blame_line ?? null, symbol: r.blame_symbol ?? null, library: r.blame_library ?? null } : null,
    processState: r.process_state ?? null,
    customKeys: Object.fromEntries((Array.isArray(r.custom_keys) ? r.custom_keys : []).filter((k) => k && k.key && !PERSONAL_KEY.test(k.key)).map((k) => [k.key, k.value ?? null])),
    lastBreadcrumbs: (Array.isArray(r.breadcrumbs) ? r.breadcrumbs : []).map((b) => ({ time: ts(b.timestamp), name: b.name ?? null })),
  };
}

/**
 * Pure projection. raw = { configured, unavailable?, invalidTables[], tables[], rows[], errors[{table, message}],
 * newestBuild?, sinceIso }. opts.crashType = fatal | nonfatal.
 */
function project(raw, opts = {}) {
  const { limit, now } = parseOptions(opts);
  if (!raw.configured) {
    return emptyEnvelope(`Crash data not available: ${raw.unavailable || "Crashlytics BigQuery export not configured"}.`, now,
      { exportConfigured: false, reason: raw.unavailable || "CRASHLYTICS_TABLES not set", invalidTables: raw.invalidTables || [], teamActions: [] });
  }
  const seen = new Set();
  const all = [];
  for (const r of raw.rows || []) {
    const key = r.event_id ?? `${ts(r.event_timestamp)}|${r.issue_id}`;
    if (seen.has(key)) continue; // realtime + batch tables overlap
    seen.add(key);
    all.push(projectRow(r));
  }
  all.sort((a, b) => (b.time || "").localeCompare(a.time || ""));
  const type = opts.crashType ? String(opts.crashType).toLowerCase() : null;
  const rows = type === "fatal" ? all.filter((e) => e.fatal) : type === "nonfatal" ? all.filter((e) => !e.fatal) : all;
  const items = rows.slice(0, limit);

  const byIssue = new Map();
  for (const e of all) {
    const k = e.issueid || e.issueTitle || "unknown";
    const cur = byIssue.get(k) || { issueid: e.issueid, title: e.issueTitle, subtitle: e.issueSubtitle, fatal: e.fatal, count: 0, lastSeen: null, builds: new Set() };
    cur.count += 1;
    if (!cur.lastSeen || (e.time && e.time > cur.lastSeen)) cur.lastSeen = e.time;
    if (e.build) cur.builds.add(e.build);
    byIssue.set(k, cur);
  }
  const issues = [...byIssue.values()].sort((a, b) => b.count - a.count).map((i) => ({ ...i, builds: [...i.builds] }));
  const last = all[0] || null;
  const lastBuild = buildNo(last?.build);
  const newest = buildNo(raw.newestBuild);
  const onOldBuild = lastBuild != null && newest != null ? lastBuild < newest : null;
  const fatal = all.filter((e) => e.fatal).length;

  const teamActions = [];
  if (onOldBuild) teamActions.push({ action: "ask_to_update_app", detail: `Last crash was on build ${last.build} (${last.appVersion}); build ${newest} is out — ask the participant to update the app.` });
  for (const i of issues.filter((x) => x.count >= REPEAT_ESCALATE)) {
    teamActions.push({ action: "escalate_to_app_team", issueid: i.issueid, detail: `"${i.title}" happened ${i.count} times for this participant since ${raw.sinceIso.slice(0, 10)} — share the issue id with the app team.` });
  }

  const day = (iso) => (iso ? iso.slice(0, 10) : "?");
  const headline = all.length
    ? `${all.length} crash ${all.length === 1 ? "event" : "events"} since ${day(raw.sinceIso)} (${fatal} fatal, ${all.length - fatal} non-fatal)` +
      ` · last ${day(last.time)} on ${last.appVersion ?? "?"} (${last.build ?? "?"}), ${last.device ?? "unknown device"}` +
      (issues[0] ? ` · top: "${issues[0].title}" ×${issues[0].count}` : "") +
      (onOldBuild ? " · on an old build" : "")
    : `No crashes recorded for this participant since ${day(raw.sinceIso)}. (Only builds that set the Crashlytics user id / profileid key can be matched.)`;

  return envelope({
    now,
    summary: {
      headline, exportConfigured: true, window: { from: raw.sinceIso },
      lastCrash: last ? { time: last.time, fatal: last.fatal, issueTitle: last.issueTitle, appVersion: last.appVersion, build: last.build, device: last.device, os: last.os } : null,
      newestBuildSeen: raw.newestBuild ?? null, onOldBuild,
      topIssues: issues.slice(0, 5),
      tablesQueried: raw.tables || [], tableErrors: raw.errors || [], invalidTables: raw.invalidTables || [],
      capped: (raw.rows || []).length >= ROW_CAP,
      teamActions,
    },
    counts: { total: rows.length, returned: items.length, fatal, nonFatal: all.length - fatal, issues: issues.length },
    items,
  });
}

async function load(profileid, opts = {}) {
  const { now, since } = parseOptions(opts);
  const sinceDate = since ? new Date(since) : new Date(now.getTime() - DEFAULT_DAYS * DAY_MS);
  const sinceIso = sinceDate.toISOString();
  const { tables, invalid } = B.crashlyticsTables();
  if (!tables.length) return project({ configured: false, invalidTables: invalid, unavailable: invalid.length ? "CRASHLYTICS_TABLES has no valid project.dataset.table" : null }, opts);
  const { client, unavailable } = B.getClient();
  if (!client) return project({ configured: false, unavailable, invalidTables: invalid }, opts);

  const errors = [];
  const perTable = await Promise.all(tables.map((t) => B.runQuery(client, crashSql(t), { pid: String(profileid), since: sinceDate })
    .catch((e) => { errors.push({ table: t, message: String(e?.message || e).slice(0, 300) }); return []; })));
  const recent = new Date(now.getTime() - 7 * DAY_MS);
  const newestPer = await Promise.all(tables.map((t) => B.runQuery(client, newestBuildSql(t), { recent }).then((r) => r[0]?.newest ?? null).catch(() => null)));
  const newest = newestPer.map(buildNo).filter((n) => n != null);
  return project({ configured: true, tables, invalidTables: invalid, rows: perTable.flat(), errors, newestBuild: newest.length ? String(Math.max(...newest)) : null, sinceIso }, opts);
}

module.exports = Object.freeze({
  name: "crashes",
  description: "App crashes and non-fatal errors for this participant from the Firebase Crashlytics BigQuery export (matched on the Crashlytics user id / profileid key): count, last crash (time, app version, device, OS), top issues, each event with stack frame and last breadcrumbs, whether they are on an old build, and team actions (ask to update, escalate repeated issue). Default window 30 days (since=…). Filter crashType=fatal|nonfatal. Reports 'not configured' until the export is set up.",
  input_schema: withFilter("crashType", { type: "string", enum: ["fatal", "nonfatal"] }),
  sources: ["BigQuery: Crashlytics export (CRASHLYTICS_TABLES)"],
  handler: (input, ctx = {}) => load(input.profileid, { ...input, now: ctx.now }),
  load, project, crashSql, newestBuildSql,
});
