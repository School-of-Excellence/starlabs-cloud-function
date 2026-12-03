/* global process, __dirname */
/**
 * probe-lib.js — the shared, unit-testable core behind probe-purchase.js and probe-all.js.
 *
 * Everything that can be tested without Firebase lives here: argument parsing, service-account
 * validation (allow/deny lists), tool discovery, running tools through the real registry path
 * (runTool), plain-JSON conversion of raw docs, and report/summary formatting.
 *
 * Nothing in this file calls process.exit() or touches the network. Errors that should stop a probe
 * are thrown as ProbeError with an `exitCode`; the CLI wrappers translate them.
 *
 *   exit codes:  0 ok · 1 tool/participant failure · 2 usage / bad input · 3 safety refusal
 */
const fs = require("fs");
const path = require("path");
const os = require("os");

const DEFAULT_PROJECT = "starlabs-test"; // Firestore project behind the starlabs-test-19.web.app test site
/** The live StarLabs project. Denied by default; only clientissue-export.js --production may target it (read-only). */
const PRODUCTION_PROJECT = "fir-sample-aae4a";
const DENYLIST = Object.freeze([PRODUCTION_PROJECT, "watsonproduction-becde", "salesleadcrm", "launch-your-legacy-development"]);
/** Only these project ids may ever be probed. --project can pick one of them; nothing else. */
const ALLOWLIST = Object.freeze(["starlabs-test", "starlabs-test-19", "starlabs-cicd"]);
const TOOLS_DIR = path.join(__dirname, "..", "..", "components", "participant360", "tools");
/** Default folder for probe reports: functions/probe-output/ (git-ignored). */
const OUTPUT_DIR = path.join(__dirname, "..", "..", "probe-output");
/** Env vars that could steer the Admin SDK to another project via Application Default Credentials. */
const ADC_ENV = Object.freeze(["GOOGLE_APPLICATION_CREDENTIALS", "FIREBASE_CONFIG", "GCLOUD_PROJECT", "GOOGLE_CLOUD_PROJECT"]);

class ProbeError extends Error {
  constructor(message, exitCode = 1) { super(message); this.exitCode = exitCode; }
}

// ─── arguments ───────────────────────────────────────────────────────────────────────────────
/**
 * @param {string[]} argv          process.argv.slice(2)
 * @param {{ multiTool?: boolean }} [o]  multiTool: accept --tools a,b (probe-all) instead of --tool
 */
function parseArgs(argv, o = {}) {
  const out = { key: null, sa: null, project: DEFAULT_PROJECT, tool: "purchase", tools: null, limit: 20, since: null, outFile: null, raw: false, help: false, continueOnError: true, crashlyticsTables: null, coverage: false, days: 30 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => { if (i + 1 >= argv.length) throw new ProbeError(`${a} needs a value`, 2); return argv[++i]; };
    if (a === "--sa") out.sa = next();
    else if (a === "--coverage" && o.multiTool) out.coverage = true;
    else if (a === "--days") { out.days = Number(next()); if (!Number.isInteger(out.days) || out.days < 1 || out.days > 365) throw new ProbeError("--days must be 1..365", 2); }
    else if (a === "--crashlytics-tables") out.crashlyticsTables = next().split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--project") out.project = next();
    else if (a === "--tool") out.tool = next();
    else if (a === "--tools" && o.multiTool) out.tools = next().split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--limit") out.limit = Number(next());
    else if (a === "--since") out.since = next();
    else if (a === "--out") out.outFile = next();
    else if (a === "--raw") out.raw = true;
    else if (a === "--fail-fast" && o.multiTool) out.continueOnError = false;
    else if (a === "-h" || a === "--help") out.help = true;
    else if (!out.key && !a.startsWith("--")) out.key = a;
    else throw new ProbeError(`unknown argument: ${a}`, 2);
  }
  return out;
}

function expandHome(p) {
  return p && p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p;
}

// ─── service account / project safety ────────────────────────────────────────────────────────
/**
 * Resolves and validates the service-account key. Never loads any Firebase code.
 * @returns {{ sa: object, saPath: string }}
 */
function loadServiceAccount({ sa, project, production = false }, env = process.env, fsx = fs) {
  const saPath = expandHome(sa || env.STARLABS_TEST_SA || env.GOOGLE_APPLICATION_CREDENTIALS);
  if (!saPath || !fsx.existsSync(saPath)) throw new ProbeError("service-account file not found. Pass --sa <path> or set STARLABS_TEST_SA / GOOGLE_APPLICATION_CREDENTIALS.", 2);
  let key;
  try { key = JSON.parse(fsx.readFileSync(saPath, "utf8")); } catch (e) { throw new ProbeError(`service-account file is not valid JSON: ${e.message}`, 2); }
  if (!key || key.type !== "service_account" || !key.client_email || !key.private_key || !key.project_id) {
    throw new ProbeError("file is not a Firebase service-account key (needs type=service_account, project_id, client_email, private_key).", 2);
  }
  checkProject(key.project_id, project, { production });
  return { sa: key, saPath };
}

/**
 * Deny-list wins over everything; then the target must be allow-listed; then the key must match it.
 * The single exception: `production: true` AND key AND target all equal PRODUCTION_PROJECT. Watson / CRM /
 * any other denied project can never be unlocked, and a production key without the flag still aborts.
 */
function checkProject(keyProjectId, requestedProject, { production = false } = {}) {
  if (production === true && keyProjectId === PRODUCTION_PROJECT && requestedProject === PRODUCTION_PROJECT) return;
  if (DENYLIST.includes(keyProjectId) || DENYLIST.includes(requestedProject)) {
    throw new ProbeError(`HARD ABORT: project '${keyProjectId}' is production/finance/CRM. This probe only runs against ${DEFAULT_PROJECT}.`, 3);
  }
  if (!ALLOWLIST.includes(requestedProject)) throw new ProbeError(`--project '${requestedProject}' is not an allowed probe target (${ALLOWLIST.join(", ")}).`, 3);
  if (keyProjectId !== requestedProject) throw new ProbeError(`service account is for '${keyProjectId}' but --project is '${requestedProject}'. Refusing to run.`, 3);
}

/** Refuses to run with the emulator env set and scrubs every ADC-related variable. */
function hardenEnv(env = process.env) {
  if (env.FIRESTORE_EMULATOR_HOST) throw new ProbeError("FIRESTORE_EMULATOR_HOST is set — this probe targets the test project, not the emulator. Unset it first.", 3);
  for (const k of ADC_ENV) delete env[k];
}

// ─── Crashlytics BigQuery export (crashes tool) ──────────────────────────────────────────────
/** project.dataset.table — same shape the tool itself accepts (components/participant360/bigquery.js). */
const CRASH_TABLE_RE = /^[a-z][a-z0-9-]{4,61}[a-z0-9]\.[A-Za-z0-9_]{1,1024}\.[A-Za-z0-9_]{1,1024}$/;

/**
 * Every --crashlytics-tables entry must be a valid project.dataset.table whose PROJECT is the key's (test) project:
 * the deny-list and allow-list apply to BigQuery exactly as they do to Firestore.
 */
function checkCrashlyticsTables(tables, keyProjectId) {
  const list = Array.isArray(tables) ? tables : [];
  for (const t of list) {
    if (!CRASH_TABLE_RE.test(t)) throw new ProbeError(`--crashlytics-tables: '${t}' is not project.dataset.table`, 2);
    const project = t.split(".")[0];
    if (DENYLIST.includes(project)) throw new ProbeError(`HARD ABORT: crashlytics table '${t}' is in production/finance/CRM project '${project}'.`, 3);
    if (project !== keyProjectId) throw new ProbeError(`crashlytics table '${t}' is not in the probed project '${keyProjectId}'. Refusing to run.`, 3);
  }
  return list;
}

/** Wraps a BigQuery client so only a single SELECT can ever be sent (defence in depth; the tool only SELECTs). */
function readOnlyBigQuery(client) {
  return {
    query: (req) => {
      const sql = String(req && req.query || "").trim();
      if (!/^select\b/i.test(sql) || sql.replace(/;\s*$/, "").includes(";")) return Promise.reject(new ProbeError("probe refused a non-SELECT BigQuery statement", 3));
      return client.query(req);
    },
  };
}

/**
 * BigQuery client from the SAME service-account key (explicit credentials — never ADC; hardenEnv scrubbed it).
 * Returns null when @google-cloud/bigquery is not installed (the tool then reports "not configured").
 */
function makeBigQueryClient(sa, req = require) {
  let BigQuery;
  try { ({ BigQuery } = req("@google-cloud/bigquery")); } catch { return null; }
  return readOnlyBigQuery(new BigQuery({ projectId: sa.project_id, credentials: { client_email: sa.client_email, private_key: sa.private_key } }));
}

/**
 * Points the crashes tool at the probed project's export. bq = components/participant360/bigquery.js.
 * @returns {{ tables: string[], client: boolean, note: string }}
 */
function wireCrashlytics({ tables, sa, bq, req = require }) {
  const list = checkCrashlyticsTables(tables, sa.project_id);
  if (!list.length) return { tables: [], client: false, note: "crashes: no --crashlytics-tables given — the tool will report 'not configured'" };
  const client = makeBigQueryClient(sa, req);
  if (!client) return { tables: list, client: false, note: "crashes: @google-cloud/bigquery is not installed in functions/ — the tool will report 'not configured'" };
  bq.setTables(list);
  bq.setClient(client);
  return { tables: list, client: true, note: `crashes: BigQuery ${list.length} table(s) in ${sa.project_id}, key ${sa.client_email}` };
}

// ─── --coverage: how many crashes can the crashes tool tie to a participant without a user id? ──
/**
 * Crashing installs per device fingerprint (model, OS version, app build) in the window. table already validated
 * (checkCrashlyticsTables). Read-only.
 */
function coverageSql(table) {
  return `SELECT LOWER(device.model) AS model, operating_system.display_version AS os_version, application.build_version AS build_version,
  COUNT(DISTINCT installation_uuid) AS installs
FROM \`${table}\`
WHERE event_timestamp >= @since
GROUP BY 1, 2, 3`;
}

/**
 * rows from coverageSql (all tables; realtime + batch overlap -> max per fingerprint) -> how ambiguous fingerprints are.
 * Bands match crashes.js: 1 install = high, 2-3 = medium (exact match), 4+ = low.
 */
function fingerprintUniqueness(rows) {
  const by = new Map();
  for (const r of rows || []) {
    const k = `${String(r.model ?? "").toLowerCase()}|${r.os_version ?? ""}|${r.build_version ?? ""}`;
    const n = Number(r.installs) || 0;
    const cur = by.get(k);
    if (!cur || n > cur.installs) by.set(k, { model: r.model ?? null, osVersion: r.os_version ?? null, build: r.build_version ?? null, installs: n });
  }
  const fps = [...by.values()].filter((f) => f.installs > 0);
  const installs = fps.reduce((a, f) => a + f.installs, 0);
  const band = (lo, hi) => fps.filter((f) => f.installs >= lo && f.installs <= hi).reduce((a, f) => a + f.installs, 0);
  const pct = (n, d) => (d ? Math.round((1000 * n) / d) / 10 : null);
  const high = band(1, 1), medium = band(2, 3), low = installs - high - medium;
  return {
    fingerprints: fps.length, uniqueFingerprints: fps.filter((f) => f.installs === 1).length,
    pctFingerprintsUnique: pct(fps.filter((f) => f.installs === 1).length, fps.length),
    crashingInstalls: installs,
    installsByConfidence: { high, medium, low },
    pctInstallsByConfidence: { high: pct(high, installs), medium: pct(medium, installs), low: pct(low, installs) },
    mostShared: fps.sort((a, b) => b.installs - a.installs).slice(0, 10).filter((f) => f.installs > 1),
  };
}

/**
 * Which active participants have a registered device the crashes tool can match by.
 * activeIds: profileids (participant metadata customerstatus == "active"); fcm: FCM_token docs
 * ({ profile_ref, device_os, deviceinfo: { model, utsname: { machine } }, current_version, last_modified }).
 */
function deviceCoverage(activeIds, fcm, now = new Date(), staleDays = 90) {
  const active = new Set(activeIds || []);
  const idOf = (r) => (r && typeof r === "object" ? r.id ?? String(r.path || "").split("/").pop() : r ? String(r).split("/").pop() : null);
  const toMs = (v) => (v && typeof v.toDate === "function" ? v.toDate().getTime() : v ? new Date(v).getTime() : null);
  const per = new Map();
  for (const t of fcm || []) {
    const pid = idOf(t.profile_ref);
    if (!pid || !active.has(pid)) continue;
    const ios = String(t.device_os ?? "").toLowerCase() === "ios";
    const model = ios ? t.deviceinfo?.utsname?.machine ?? t.deviceinfo?.model : t.deviceinfo?.model;
    const cur = per.get(pid) || { any: false, model: false, version: false, fresh: false, os: new Set() };
    cur.any = true;
    if (model) cur.model = true;
    if (t.current_version) cur.version = true;
    const lm = toMs(t.last_modified);
    if (model && lm != null && now.getTime() - lm <= staleDays * 86400000) cur.fresh = true;
    if (t.device_os) cur.os.add(String(t.device_os).toLowerCase());
    per.set(pid, cur);
  }
  const vals = [...per.values()];
  const n = active.size;
  const pct = (k) => (n ? Math.round((1000 * k) / n) / 10 : null);
  const withModel = vals.filter((v) => v.model).length;
  return {
    activeParticipants: n,
    withRegisteredDevice: vals.length, pctWithRegisteredDevice: pct(vals.length),
    withDeviceModel: withModel, pctWithDeviceModel: pct(withModel),
    withAppVersion: vals.filter((v) => v.version).length,
    withDeviceSeenLast90d: vals.filter((v) => v.fresh).length, pctWithDeviceSeenLast90d: pct(vals.filter((v) => v.fresh).length),
    byOs: { android: vals.filter((v) => v.os.has("android")).length, ios: vals.filter((v) => v.os.has("ios")).length },
    noDevice: n - vals.length,
  };
}

/** Rough share of a participant's native crashes the tool can tie to them, per confidence band. */
function coverageEstimate(device, uniq) {
  if (!device || device.pctWithDeviceModel == null) return null;
  const d = device.pctWithDeviceModel / 100;
  const band = (k) => (uniq && uniq.pctInstallsByConfidence[k] != null ? Math.round(1000 * d * (uniq.pctInstallsByConfidence[k] / 100)) / 10 : null);
  return {
    note: "share of active participants' native crashes the crashes tool can attribute — device registered × fingerprint ambiguity among crashing installs",
    pctHigh: band("high"), pctMedium: band("medium"), pctLow: band("low"),
    pctNoMatchNoDevice: Math.round(1000 * (1 - d)) / 10,
  };
}

/**
 * The whole --coverage run, with injected readers (testable). Read-only.
 * readActiveIds() -> string[]; readDevices() -> FCM_token docs; bq: read-only client or null; tables: checked list.
 */
async function runCoverage({ readActiveIds, readDevices, bq, tables, days = 30, now = new Date(), log = () => {} }) {
  const [activeIds, fcm] = await Promise.all([readActiveIds(), readDevices()]);
  log(`▶ coverage: ${activeIds.length} active participants, ${fcm.length} FCM_token docs`);
  const device = deviceCoverage(activeIds, fcm, now);
  let uniq = null;
  const bigquery = { tables: tables || [], errors: [], ran: false };
  if (bq && tables && tables.length) {
    const since = new Date(now.getTime() - days * 86400000);
    const rows = [];
    for (const t of tables) {
      try { const r = await bq.query({ query: coverageSql(t), params: { since }, useLegacySql: false, maximumBytesBilled: String(2 * 1024 ** 3) }); rows.push(...(r[0] || [])); }
      catch (e) { bigquery.errors.push({ table: t, message: String(e && e.message || e).slice(0, 300) }); }
    }
    bigquery.ran = true;
    uniq = fingerprintUniqueness(rows);
  }
  return { mode: "coverage", generatedAt: now.toISOString(), windowDays: days, deviceCoverage: device, crashlytics: bigquery, fingerprintUniqueness: uniq, estimate: coverageEstimate(device, uniq) };
}

/** Terminal lines for a coverage report. */
function coverageSummary(rep) {
  const d = rep.deviceCoverage, u = rep.fingerprintUniqueness, e = rep.estimate;
  const lines = [
    `Active participants: ${d.activeParticipants}`,
    `  with a registered device (FCM_token): ${d.withRegisteredDevice} (${d.pctWithRegisteredDevice ?? "-"}%)`,
    `  with a device MODEL to match by:      ${d.withDeviceModel} (${d.pctWithDeviceModel ?? "-"}%) · seen in last 90 days: ${d.withDeviceSeenLast90d} · android ${d.byOs.android} / ios ${d.byOs.ios}`,
  ];
  if (u) {
    lines.push(`Crashing installs (last ${rep.windowDays} days): ${u.crashingInstalls} over ${u.fingerprints} fingerprints (${u.pctFingerprintsUnique ?? "-"}% unique)`);
    lines.push(`  confidence if matched: high ${u.pctInstallsByConfidence.high ?? "-"}% · medium ${u.pctInstallsByConfidence.medium ?? "-"}% · low ${u.pctInstallsByConfidence.low ?? "-"}%`);
  } else lines.push("Crashlytics: not measured (no --crashlytics-tables or @google-cloud/bigquery not installed)");
  if (rep.crashlytics.errors.length) lines.push(`  table errors: ${rep.crashlytics.errors.map((x) => `${x.table}: ${x.message}`).join("; ")}`);
  if (e && u) lines.push(`Estimate — native crashes attributable: high ${e.pctHigh}% · medium ${e.pctMedium}% · low ${e.pctLow}% · no device ${e.pctNoMatchNoDevice}%`);
  return lines.join("\n");
}

// ─── tools ───────────────────────────────────────────────────────────────────────────────────
function listTools(dir = TOOLS_DIR, fsx = fs) {
  return fsx.readdirSync(dir).filter((f) => f.endsWith(".js")).map((f) => f.replace(/\.js$/, "")).sort();
}

/** Validates the requested tool name(s) against the folder; returns the ordered list to run. */
function selectTools({ tool, tools }, available) {
  const wanted = tools && tools.length ? tools : [tool];
  const unknown = wanted.filter((t) => !available.includes(t));
  if (unknown.length) throw new ProbeError(`unknown tool(s) '${unknown.join(", ")}'. Tools: ${available.join(", ")}`, 2);
  return wanted;
}

/** Canonical run order for probe-all: cheapest / most certain first, Watson-dependent last. */
const ALL_ORDER = Object.freeze(["roles", "mode", "purchase", "activeProduct", "journeyPlanning", "appointment", "queue", "events", "calendar", "videoAsk", "evolutionMapping", "content", "workshop", "workshopVideos", "workshopIncidents", "recommendation", "eiflixAccess", "contentLookup", "communication", "forms", "profileAuthentication", "finance", "systemBilling", "crashes"]);

// ─── running ─────────────────────────────────────────────────────────────────────────────────
/** Firestore Timestamp → ISO, DocumentReference → "<ref path>", everything else untouched. */
function toPlain(value) {
  return JSON.parse(JSON.stringify(value === undefined ? null : value, (k, v) => {
    if (v && typeof v.toDate === "function") return v.toDate().toISOString();
    if (v && typeof v === "object" && typeof v.path === "string" && typeof v.id === "string" && !Array.isArray(v)) return `<ref ${v.path}>`;
    return v;
  }));
}

/**
 * Runs one tool through the real registry path (runTool → load → project → assertShape).
 * @returns {{ tool, ok, ms, response?, error? }}
 */
async function runOne(p360, tool, participant, opts, log = () => {}) {
  const started = Date.now();
  const outcome = await p360.runTool(tool, { profileid: participant.profileid, limit: opts.limit, since: opts.since }, { participant, audit: (rec) => log(`▶ audit ${JSON.stringify(rec)}`) });
  const ms = Date.now() - started;
  return outcome.ok ? { tool, ok: true, ms, response: outcome.result } : { tool, ok: false, ms, error: outcome };
}

/**
 * Runs several tools sequentially (one shared participant resolution). A failing tool is recorded and
 * the run continues unless opts.continueOnError === false.
 */
async function runMany(p360, tools, participant, opts, log = () => {}) {
  const results = [];
  for (const tool of tools) {
    log(`▶ ${tool} …`);
    let r;
    try { r = await runOne(p360, tool, participant, opts, log); }
    catch (err) { r = { tool, ok: false, ms: 0, error: { ok: false, error: "internal", message: err && err.message } }; }
    results.push(r);
    log(r.ok ? `✓ ${tool} ${r.ms} ms — ${r.response.data.summary.headline}` : `✗ ${tool} ${r.ms} ms — ${r.error.error}: ${r.error.message ?? ""}`);
    if (!r.ok && opts.continueOnError === false) break;
  }
  return results;
}

/** One line per tool for the terminal. */
function summaryTable(results) {
  const w = Math.max(...results.map((r) => r.tool.length), 4);
  const lines = results.map((r) => {
    const status = r.ok ? "OK  " : "FAIL";
    const detail = r.ok ? `total ${r.response.data.counts.total}, returned ${r.response.data.counts.returned} — ${r.response.data.summary.headline}` : `${r.error.error}${r.error.message ? ": " + r.error.message : ""}`;
    return `${status}  ${r.tool.padEnd(w)}  ${String(r.ms).padStart(5)} ms  ${detail}`;
  });
  const okCount = results.filter((r) => r.ok).length;
  lines.push(`${okCount}/${results.length} tools ok`);
  return lines.join("\n");
}

/** The JSON report written by both probes. */
function buildReport({ project, participant, key, results, raw = null }) {
  const byTool = Object.fromEntries(results.map((r) => [r.tool, r.ok ? r.response : { ok: false, ...r.error }]));
  return { ok: results.every((r) => r.ok), project, key, participant, generatedAt: new Date().toISOString(), tools: results.map((r) => ({ tool: r.tool, ok: r.ok, ms: r.ms })), results: byTool, ...(raw ? { raw } : {}) };
}

/** Exit code for a finished run. */
function exitCodeFor(results) {
  return results.length && results.every((r) => r.ok) ? 0 : 1;
}

module.exports = { ProbeError, DEFAULT_PROJECT, PRODUCTION_PROJECT, DENYLIST, ALLOWLIST, ALL_ORDER, ADC_ENV, TOOLS_DIR, OUTPUT_DIR, CRASH_TABLE_RE, parseArgs, expandHome, loadServiceAccount, checkProject, hardenEnv, checkCrashlyticsTables, readOnlyBigQuery, makeBigQueryClient, wireCrashlytics, coverageSql, fingerprintUniqueness, deviceCoverage, coverageEstimate, runCoverage, coverageSummary, listTools, selectTools, toPlain, runOne, runMany, summaryTable, buildReport, exitCodeFor };
