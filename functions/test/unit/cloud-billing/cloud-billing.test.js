/* global describe, test, expect, __dirname */
/**
 * cloud-billing.js — pure helpers + runBillingExport with an in-memory BigQuery and Firestore.
 * Nothing here talks to Google Cloud.
 */
const cb = require("../../../components/cloud-billing");

function fakeDb() {
  const store = new Map();
  let commits = 0;
  return {
    store, commits: () => commits,
    collection: (c) => ({ doc: (id) => ({ path: `${c}/${id}`, set: async (d) => { store.set(`${c}/${id}`, d); } }) }),
    batch: () => {
      const ops = [];
      return { set: (ref, d) => ops.push([ref.path, d]), commit: async () => { commits += 1; for (const [p, d] of ops) store.set(p, d); } };
    },
  };
}
const fakeBq = (rowsByTable, calls = []) => ({
  query: async (req) => {
    calls.push(req);
    const table = /FROM `([^`]+)`/.exec(req.query)[1];
    if (rowsByTable[table] instanceof Error) throw rowsByTable[table];
    return [rowsByTable[table] || []];
  },
});

const T1 = "billing-proj.billing_export.gcp_billing_export_v1_017123_E0A05B_76B286";
const T2 = "billing-proj.billing_export.gcp_billing_export_v1_01F069_A859E9_B60B0F";
const ROWS = [
  { day: "2026-11-10", invoice_month: "202611", billing_account_id: "017123-E0A05B-76B286", project_id: "fir-sample-aae4a", project_name: "Starlabs", service: "Cloud Firestore", currency: "INR", cost: 120.5, credits: -20.5 },
  { day: { value: "2026-11-10" }, invoice_month: "202611", billing_account_id: "017123-E0A05B-76B286", project_id: "fir-sample-aae4a", project_name: "Starlabs", service: "Cloud Run Functions", currency: "INR", cost: 30, credits: 0 },
  { day: "2026-11-11", invoice_month: "202611", billing_account_id: "017123-E0A05B-76B286", project_id: "fir-sample-aae4a", project_name: "Starlabs", service: "Cloud Firestore", currency: "INR", cost: 100, credits: -10 },
  { day: "2026-11-11", invoice_month: "202611", billing_account_id: "017123-E0A05B-76B286", project_id: null, project_name: null, service: "Support", currency: "INR", cost: 5, credits: 0 },
  { day: "2026-10-31", invoice_month: "202610", billing_account_id: "017123-E0A05B-76B286", project_id: "salesleadcrm", project_name: "CRM", service: "Cloud Storage", currency: "INR", cost: 7.25, credits: 0 },
];

describe("parseTables / buildQuery", () => {
  test("comma list of project.dataset.table; anything else rejected (the name is spliced into SQL)", () => {
    expect(cb.parseTables(` ${T1} , ${T2} `)).toEqual([T1, T2]);
    expect(cb.parseTables("")).toEqual([]);
    expect(cb.parseTables(undefined)).toEqual([]);
    for (const bad of ["dataset.table", "Proj.ds.t", "p-roj1.ds.t`; DROP TABLE x; --", "proj1x.ds.t-1", "proj1x.d s.t"]) {
      expect(() => cb.parseTables(bad)).toThrow(/not a valid project.dataset.table/);
    }
  });
  test("query: backticked table, partition + usage-day filters, named params, grouped per day / project / service", () => {
    const q = cb.buildQuery(T1);
    expect(q).toContain(`FROM \`${T1}\``);
    expect(q).toMatch(/DATE\(_PARTITIONTIME\) >= DATE_SUB\(@fromDate, INTERVAL 1 DAY\)/);
    expect(q).toMatch(/DATE\(usage_start_time, @tz\) BETWEEN @fromDate AND @toDate/);
    expect(q).toMatch(/UNNEST\(credits\)/);
    expect(q).toMatch(/GROUP BY day, invoice_month, billing_account_id, project_id, project_name, service, currency/);
    expect(() => cb.buildQuery("x`; drop")).toThrow(/invalid table/);
  });
});

describe("windowFor / istDay", () => {
  test("1st of the previous month .. today, in IST", () => {
    expect(cb.windowFor(new Date("2026-11-12T20:00:00Z"))).toEqual({ fromDate: "2026-10-01", toDate: "2026-11-13" }); // 01:30 IST on the 13th
    expect(cb.windowFor(new Date("2026-01-05T06:00:00Z"))).toEqual({ fromDate: "2025-12-01", toDate: "2026-01-05" });
    expect(cb.istDay(new Date("2026-07-31T18:30:00Z"))).toBe("2026-08-01");
  });
});

describe("aggregate", () => {
  test("daily docs per day + account + project with services; monthly docs per invoice month + account", () => {
    const { daily, monthly } = cb.aggregate(ROWS, T1);
    expect([...daily.keys()].sort()).toEqual([
      "2026-10-31_017123-E0A05B-76B286_salesleadcrm",
      "2026-11-10_017123-E0A05B-76B286_fir-sample-aae4a",
      "2026-11-11_017123-E0A05B-76B286_fir-sample-aae4a",
      "2026-11-11_017123-E0A05B-76B286_no-project",
    ]);
    expect(daily.get("2026-11-10_017123-E0A05B-76B286_fir-sample-aae4a")).toEqual({
      day: "2026-11-10", invoicemonth: "202611", billingaccount: "017123-E0A05B-76B286", projectid: "fir-sample-aae4a", projectname: "Starlabs", currency: "INR",
      cost: 150.5, credits: -20.5, net: 130, sourcetable: T1,
      services: { "Cloud Firestore": { cost: 120.5, credits: -20.5, net: 100 }, "Cloud Run Functions": { cost: 30, credits: 0, net: 30 } },
    });
    expect(monthly.get("202611_017123-E0A05B-76B286")).toEqual({
      invoicemonth: "202611", billingaccount: "017123-E0A05B-76B286", currency: "INR", cost: 255.5, credits: -30.5, net: 225, days: 2, firstday: "2026-11-10", lastday: "2026-11-11", sourcetable: T1,
      byproject: { "fir-sample-aae4a": { cost: 250.5, credits: -30.5, net: 220 }, "no-project": { cost: 5, credits: 0, net: 5 } },
      byservice: { "Cloud Firestore": { cost: 220.5, credits: -30.5, net: 190 }, "Cloud Run Functions": { cost: 30, credits: 0, net: 30 }, Support: { cost: 5, credits: 0, net: 5 } },
    });
    expect(monthly.get("202610_017123-E0A05B-76B286")).toMatchObject({ cost: 7.25, net: 7.25, days: 1, byproject: { salesleadcrm: { cost: 7.25 } } });
  });
  test("mixed currency is flagged, missing fields are tolerated, '/' never reaches a doc id", () => {
    const { daily, monthly } = cb.aggregate([
      { day: "2026-11-01", billing_account_id: "a/b", project_id: "p", service: "S", currency: "INR", cost: 1, credits: 0 },
      { day: "2026-11-01", billing_account_id: "a/b", project_id: "p", service: "S", currency: "USD", cost: 2, credits: null },
      { day: "2026-11-02", cost: "3.5" },
    ], T1);
    expect(daily.get("2026-11-01_a_b_p")).toMatchObject({ currency: "MIXED", cost: 3, net: 3 });
    expect(monthly.get("202611_a_b").currency).toBe("MIXED"); // invoice month falls back to the usage month
    expect(daily.get("2026-11-02_unknown_no-project")).toMatchObject({ billingaccount: "unknown", projectid: "no-project", cost: 3.5, services: { unknown: { cost: 3.5 } } });
  });
});

describe("runBillingExport", () => {
  const NOW = new Date("2026-11-12T03:00:00Z");
  test("queries every table with the window params, writes daily + monthly docs, logs the run", async () => {
    const db = fakeDb(), calls = [];
    const run = await cb.runBillingExport({ bigquery: fakeBq({ [T1]: ROWS, [T2]: [] }, calls), db, tables: [T1, T2], now: NOW, location: "asia-south1" });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ params: { fromDate: "2026-10-01", toDate: "2026-11-12", tz: "Asia/Kolkata" }, location: "asia-south1" });
    expect(run).toMatchObject({ ok: true, fromdate: "2026-10-01", todate: "2026-11-12", tables: [T1, T2], rows: 5, dailyDocs: 4, monthlyDocs: 2, error: null });
    expect(db.store.get("cloud billing monthly/202611_017123-E0A05B-76B286")).toMatchObject({ net: 225, updatedAt: NOW });
    expect(db.store.get("cloud billing daily/2026-11-11_017123-E0A05B-76B286_no-project")).toMatchObject({ projectid: "no-project", cost: 5 });
    const runDoc = [...db.store.entries()].find(([k]) => k.startsWith("cloud billing runs/"))[1];
    expect(runDoc).toMatchObject({ ok: true, rows: 5, dailyDocs: 4, monthlyDocs: 2 });
  });
  test("re-running overwrites the same doc ids (idempotent); large outputs are split into several batches", async () => {
    const db = fakeDb();
    const many = Array.from({ length: 1000 }, (_, i) => ({ day: "2026-11-10", invoice_month: "202611", billing_account_id: "A", project_id: `p${i}`, service: "S", currency: "INR", cost: 1, credits: 0 }));
    await cb.runBillingExport({ bigquery: fakeBq({ [T1]: many }), db, tables: [T1], now: NOW });
    const firstCommits = db.commits();
    expect(firstCommits).toBeGreaterThanOrEqual(3); // 1000 daily docs at 450 per batch + 1 monthly
    await cb.runBillingExport({ bigquery: fakeBq({ [T1]: many }), db, tables: [T1], now: new Date(NOW.getTime() + 1000) });
    expect([...db.store.keys()].filter((k) => k.startsWith("cloud billing daily/"))).toHaveLength(1000);
    expect(db.store.get("cloud billing monthly/202611_A")).toMatchObject({ cost: 1000, days: 1 });
  });
  test("no table configured or a BigQuery error -> throws, and the run log records the failure", async () => {
    const db = fakeDb();
    await expect(cb.runBillingExport({ bigquery: fakeBq({}), db, tables: [], now: NOW })).rejects.toThrow(/BILLING_EXPORT_TABLES is empty/);
    await expect(cb.runBillingExport({ bigquery: fakeBq({ [T1]: new Error("Access Denied: Table") }), db, tables: [T1], now: new Date(NOW.getTime() + 1) })).rejects.toThrow(/Access Denied/);
    const runs = [...db.store.entries()].filter(([k]) => k.startsWith("cloud billing runs/")).map(([, v]) => v);
    expect(runs.map((r) => [r.ok, r.error])).toEqual([[false, expect.stringMatching(/empty/)], [false, "Access Denied: Table"]]);
  });
  test("the scheduled function is defined but nothing exports it from index.js (not deployable yet)", () => {
    expect(cb.exportCloudBillingToFirestore).toBeDefined();
    const index = require("fs").readFileSync(require("path").join(__dirname, "../../../index.js"), "utf8");
    expect(index).not.toMatch(/cloud-billing/);
  });
});
