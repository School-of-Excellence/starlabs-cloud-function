/**
 * cloud-billing.js — copy Google Cloud / Firebase COSTS from the Cloud Billing BigQuery export into
 * Firestore, so read-only tools (participant360-style) can answer "what is Firebase costing us".
 *
 * NOT DEPLOYED and NOT EXPORTED from index.js on purpose (operator, 2026-11-12). To enable it later:
 *   1. finish the BigQuery export setup (see the steps in the session write-up / commit message),
 *   2. npm install @google-cloud/bigquery   (in functions/)
 *   3. set the param:  BILLING_EXPORT_TABLES=<project>.<dataset>.gcp_billing_export_v1_XXXXXX_XXXXXX_XXXXXX[,<second table>]
 *      (one table per billing account; prod and test billing accounts each have their own)
 *   4. grant the functions service account: roles/bigquery.jobUser on the project that runs the query
 *      + roles/bigquery.dataViewer on the billing export dataset
 *   5. add to index.js:  exports.exportCloudBillingToFirestore = require("./components/cloud-billing").exportCloudBillingToFirestore
 *   6. deploy only that function:  firebase deploy --only functions:exportCloudBillingToFirestore
 *
 * COSTS ONLY. Payments to Google (invoices, card / bank transactions) are not in the export and have
 * no API — use Cloud console > Billing > Payments.
 *
 * Writes (all idempotent — each run rewrites the docs for the window, so late-arriving cost rows are
 * picked up on the next run):
 *   cloud billing daily/{YYYY-MM-DD}_{billingAccount}_{projectId}
 *       { day, invoicemonth, billingaccount, projectid, projectname, currency, cost, credits, net,
 *         services: { "<service>": { cost, credits, net } }, sourcetable, updatedAt }
 *   cloud billing monthly/{YYYYMM}_{billingAccount}
 *       { invoicemonth, billingaccount, currency, cost, credits, net, days, firstday, lastday,
 *         byproject: { "<projectId>": { cost, credits, net } }, byservice: { "<service>": { cost, credits, net } },
 *         sourcetable, updatedAt }
 *   cloud billing runs/{runId}
 *       { ok, startedAt, finishedAt, fromdate, todate, tables[], rows, dailyDocs, monthlyDocs, error }
 * cost = gross cost; credits = sum of credits (negative numbers, e.g. free tier / promotions);
 * net = cost + credits (what is actually billed). Days are in IST (Asia/Kolkata).
 *
 * Window: the 1st of the PREVIOUS month (IST) .. today, so both monthly docs are always complete.
 */
const admin = require("firebase-admin");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { defineString } = require("firebase-functions/params");

const BILLING_EXPORT_TABLES = defineString("BILLING_EXPORT_TABLES", { default: "" });

const TZ = "Asia/Kolkata";
const IST_OFFSET_MS = 330 * 60 * 1000;
const COLLECTIONS = Object.freeze({ daily: "cloud billing daily", monthly: "cloud billing monthly", runs: "cloud billing runs" });
const BATCH_LIMIT = 450; // Firestore allows 500 writes per batch
// project.dataset.table — the table name is spliced into SQL (BigQuery cannot parameterise identifiers), so it is
// validated strictly here: GCP project ids are lowercase letters / digits / hyphens; dataset and table are [A-Za-z0-9_].
const TABLE_RE = /^[a-z][a-z0-9-]{4,61}[a-z0-9]\.[A-Za-z0-9_]{1,1024}\.[A-Za-z0-9_]{1,1024}$/;

const round = (n) => Math.round((Number(n) || 0) * 1e6) / 1e6;

/** "a.b.c, d.e.f" -> ["a.b.c", "d.e.f"]; throws on anything that is not project.dataset.table. */
function parseTables(value) {
  const tables = String(value ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  for (const t of tables) if (!TABLE_RE.test(t)) throw new Error(`BILLING_EXPORT_TABLES: '${t}' is not a valid project.dataset.table`);
  return tables;
}

/** IST calendar date "YYYY-MM-DD" for a Date. */
function istDay(d) {
  return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Window = 1st of the previous month (IST) .. today (IST). */
function windowFor(now = new Date()) {
  const today = istDay(now);
  const [y, m] = today.split("-").map(Number);
  const prev = new Date(Date.UTC(y, m - 2, 1));
  return { fromDate: prev.toISOString().slice(0, 10), toDate: today };
}

/** One SQL per export table. Standard usage cost export schema (gcp_billing_export_v1_*). */
function buildQuery(table) {
  if (!TABLE_RE.test(table)) throw new Error(`invalid table '${table}'`);
  return `
SELECT
  FORMAT_DATE('%Y-%m-%d', DATE(usage_start_time, @tz))                AS day,
  invoice.month                                                       AS invoice_month,
  billing_account_id                                                  AS billing_account_id,
  IFNULL(project.id, 'no-project')                                    AS project_id,
  project.name                                                        AS project_name,
  service.description                                                 AS service,
  currency                                                            AS currency,
  SUM(cost)                                                           AS cost,
  SUM(IFNULL((SELECT SUM(c.amount) FROM UNNEST(credits) AS c), 0))    AS credits
FROM \`${table}\`
WHERE DATE(_PARTITIONTIME) >= DATE_SUB(@fromDate, INTERVAL 1 DAY)
  AND DATE(usage_start_time, @tz) BETWEEN @fromDate AND @toDate
GROUP BY day, invoice_month, billing_account_id, project_id, project_name, service, currency`;
}

const add = (into, cost, credits) => {
  into.cost = round(into.cost + cost);
  into.credits = round(into.credits + credits);
  into.net = round(into.cost + into.credits);
};
const zero = () => ({ cost: 0, credits: 0, net: 0 });
const safeKey = (s) => String(s ?? "unknown").replace(/[/]/g, "_"); // doc ids cannot contain "/"

/** BigQuery rows -> { daily: Map(id -> doc), monthly: Map(id -> doc) }. Pure. */
function aggregate(rows, sourcetable) {
  const daily = new Map(), monthly = new Map();
  for (const r of rows || []) {
    const day = typeof r.day === "object" && r.day ? r.day.value : r.day;
    const account = r.billing_account_id || "unknown", project = r.project_id || "no-project";
    const service = r.service || "unknown", currency = r.currency || null;
    const invoicemonth = r.invoice_month || (day ? day.slice(0, 7).replace("-", "") : null);
    const cost = round(r.cost), credits = round(r.credits);

    const dId = `${day}_${safeKey(account)}_${safeKey(project)}`;
    if (!daily.has(dId)) daily.set(dId, { day, invoicemonth, billingaccount: account, projectid: project, projectname: r.project_name || null, currency, ...zero(), services: {}, sourcetable });
    const d = daily.get(dId);
    if (d.currency !== currency) d.currency = "MIXED";
    add(d, cost, credits);
    add(d.services[service] = d.services[service] || zero(), cost, credits);

    const mId = `${invoicemonth}_${safeKey(account)}`;
    if (!monthly.has(mId)) monthly.set(mId, { invoicemonth, billingaccount: account, currency, ...zero(), days: [], firstday: day, lastday: day, byproject: {}, byservice: {}, sourcetable });
    const m = monthly.get(mId);
    if (m.currency !== currency) m.currency = "MIXED";
    add(m, cost, credits);
    add(m.byproject[project] = m.byproject[project] || zero(), cost, credits);
    add(m.byservice[service] = m.byservice[service] || zero(), cost, credits);
    if (!m.days.includes(day)) m.days.push(day);
    if (day < m.firstday) m.firstday = day;
    if (day > m.lastday) m.lastday = day;
  }
  for (const m of monthly.values()) { m.days = m.days.length; }
  return { daily, monthly };
}

/** Write a Map(id -> doc) into a collection in batches. */
async function writeAll(db, collection, docs, stamp) {
  let batch = db.batch(), n = 0, written = 0;
  for (const [id, data] of docs) {
    batch.set(db.collection(collection).doc(id), { ...data, updatedAt: stamp });
    n += 1; written += 1;
    if (n >= BATCH_LIMIT) { await batch.commit(); batch = db.batch(); n = 0; }
  }
  if (n) await batch.commit();
  return written;
}

/**
 * The whole export, with injected clients so it is testable and runnable from a script.
 * bigquery: { query({ query, params, location? }) -> [rows] } · db: Firestore-like · tables: string[]
 */
async function runBillingExport({ bigquery, db, tables, now = new Date(), window = windowFor(now), location, stamp = now }) {
  const runRef = db.collection(COLLECTIONS.runs).doc(`${istDay(now)}_${now.getTime()}`);
  const run = { ok: false, startedAt: now, finishedAt: null, fromdate: window.fromDate, todate: window.toDate, tables, rows: 0, dailyDocs: 0, monthlyDocs: 0, error: null };
  try {
    if (!tables.length) throw new Error("BILLING_EXPORT_TABLES is empty — set it to the billing export table(s)");
    for (const table of tables) {
      const [rows] = await bigquery.query({ query: buildQuery(table), params: { fromDate: window.fromDate, toDate: window.toDate, tz: TZ }, ...(location ? { location } : {}) });
      const { daily, monthly } = aggregate(rows, table);
      run.rows += (rows || []).length;
      run.dailyDocs += await writeAll(db, COLLECTIONS.daily, daily, stamp);
      run.monthlyDocs += await writeAll(db, COLLECTIONS.monthly, monthly, stamp);
    }
    run.ok = true;
  } catch (err) {
    run.error = String(err && err.message ? err.message : err);
    throw err;
  } finally {
    run.finishedAt = new Date();
    await runRef.set(run).catch(() => {});
  }
  return run;
}

/** Daily at 07:30 IST (the export lags a few hours behind usage). */
const exportCloudBillingToFirestore = onSchedule(
  { schedule: "30 7 * * *", timeZone: TZ, region: "asia-south1", timeoutSeconds: 540, memory: "512MiB" },
  async () => {
    // lazy: the dependency is only needed once this function is actually wired up and deployed
    const { BigQuery } = require("@google-cloud/bigquery");
    if (!admin.apps.length) admin.initializeApp();
    const run = await runBillingExport({ bigquery: new BigQuery(), db: admin.firestore(), tables: parseTables(BILLING_EXPORT_TABLES.value()) });
    console.log("cloud billing export", JSON.stringify(run));
  },
);

module.exports = {
  exportCloudBillingToFirestore,
  runBillingExport, aggregate, buildQuery, parseTables, windowFor, istDay, COLLECTIONS, TABLE_RE,
};
