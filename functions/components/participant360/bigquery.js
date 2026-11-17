/**
 * participant360/bigquery.js — the ONLY file in participant360 that talks to BigQuery (read-only queries).
 * Used by tools/crashes.js to read the Firebase Crashlytics → BigQuery export (operator decision 2026-11-17:
 * BigQuery only, no Firestore copy).
 *
 * Setup (nothing here works until all are done — tools report "not configured" instead of failing):
 *   1. Firebase console → Project settings → Integrations → BigQuery → Crashlytics, streaming ON.
 *   2. Mobile app: FirebaseCrashlytics.instance.setUserIdentifier(profileid) (+ setCustomKey('profileid', …)).
 *   3. npm install @google-cloud/bigquery   (in functions/)
 *   4. Param CRASHLYTICS_TABLES = comma list of project.dataset.table, e.g.
 *      my-proj.firebase_crashlytics.com_soe_launchyourlegacy_ANDROID_REALTIME,my-proj.firebase_crashlytics.com_soe_launchyourlegacy_ANDROID
 *      (realtime + daily batch tables; rows are de-duplicated by event_id).
 *   5. Functions service account: roles/bigquery.jobUser (project) + roles/bigquery.dataViewer (firebase_crashlytics dataset).
 *
 * Safety: identifiers are validated strictly (BigQuery cannot parameterise table names); every value is a query
 * parameter; every query carries maximumBytesBilled.
 */
const { defineString } = require("firebase-functions/params");

const CRASHLYTICS_TABLES = defineString("CRASHLYTICS_TABLES", { default: "" });
const MAX_BYTES_BILLED = String(2 * 1024 ** 3); // 2 GiB per query — a participant lookup scans far less
// project.dataset.table: GCP project ids are lowercase letters / digits / hyphens; dataset and table are [A-Za-z0-9_].
const TABLE_RE = /^[a-z][a-z0-9-]{4,61}[a-z0-9]\.[A-Za-z0-9_]{1,1024}\.[A-Za-z0-9_]{1,1024}$/;

/** "a.b.c, d.e.f" -> { tables, invalid[] }. Invalid entries are dropped and reported, never spliced into SQL. */
function parseTables(value) {
  const all = String(value ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return { tables: all.filter((t) => TABLE_RE.test(t)), invalid: all.filter((t) => !TABLE_RE.test(t)) };
}

let _tablesOverride = null;
/** The probe (scripts/participant360) passes its own, already-checked tables. null resets to the param. */
function setTables(list) { _tablesOverride = Array.isArray(list) ? list : null; }

function crashlyticsTables() {
  if (_tablesOverride) return parseTables(_tablesOverride.join(","));
  let raw = "";
  try { raw = CRASHLYTICS_TABLES.value(); } catch { raw = ""; }
  return parseTables(raw);
}

let _client = null;
/** Tests inject a fake: { query({ query, params, maximumBytesBilled }) -> [rows] }. null resets. */
function setClient(c) { _client = c; }

/** -> { client } or { unavailable: reason }. */
function getClient() {
  if (_client) return { client: _client };
  try {
    const { BigQuery } = require("@google-cloud/bigquery");
    _client = new BigQuery();
    return { client: _client };
  } catch {
    return { unavailable: "@google-cloud/bigquery is not installed in functions/" };
  }
}

/** Read-only query with named params and the bytes cap. Returns rows. */
async function runQuery(client, query, params) {
  const res = await client.query({ query, params, maximumBytesBilled: MAX_BYTES_BILLED, useLegacySql: false });
  return Array.isArray(res) ? res[0] || [] : [];
}

module.exports = { CRASHLYTICS_TABLES, MAX_BYTES_BILLED, TABLE_RE, parseTables, crashlyticsTables, setTables, setClient, getClient, runQuery };
