/* global describe, test, expect, jest, afterEach, __dirname */
/**
 * probe-lib — the crashes tool in the probe: --crashlytics-tables, project safety for BigQuery, a client built from
 * the same key (no ADC), the read-only guard, and the tool answering through the real registry path.
 */
const path = require("path");
const { makeFirestore, installFirebaseMocks, requireFresh } = require("./helpers/fake-firestore");

const lib = require(path.join(__dirname, "../../../scripts/participant360/probe-lib.js"));
const SA = { type: "service_account", project_id: "starlabs-test", client_email: "sa@starlabs-test.iam", private_key: "KEY" };
const T = "starlabs-test.firebase_crashlytics.com_soe_launchyourlegacy_ANDROID_REALTIME";

describe("--crashlytics-tables", () => {
  test("parsed as a list; absent = null", () => {
    expect(lib.parseArgs(["P1", "--crashlytics-tables", `${T}, starlabs-test.ds.t2`]).crashlyticsTables).toEqual([T, "starlabs-test.ds.t2"]);
    expect(lib.parseArgs(["P1"]).crashlyticsTables).toBeNull();
  });
  test("tables must be in the key's project; production / denied projects hard-abort; bad shape is usage", () => {
    expect(lib.checkCrashlyticsTables([T], "starlabs-test")).toEqual([T]);
    expect(lib.checkCrashlyticsTables(null, "starlabs-test")).toEqual([]);
    const code = (fn) => { try { fn(); } catch (e) { return e.exitCode; } return 0; };
    expect(code(() => lib.checkCrashlyticsTables(["fir-sample-aae4a.firebase_crashlytics.x"], "starlabs-test"))).toBe(3);
    expect(code(() => lib.checkCrashlyticsTables(["starlabs-cicd.firebase_crashlytics.x"], "starlabs-test"))).toBe(3);
    expect(code(() => lib.checkCrashlyticsTables(["x; DROP"], "starlabs-test"))).toBe(2);
  });
});

describe("BigQuery client for the probe", () => {
  test("built from the same key with explicit credentials; missing package -> null", () => {
    const ctor = jest.fn(function (o) { this.o = o; this.query = async () => [[]]; });
    const req = (name) => { if (name === "@google-cloud/bigquery") return { BigQuery: ctor }; throw new Error("nope"); };
    expect(lib.makeBigQueryClient(SA, req)).not.toBeNull();
    expect(ctor).toHaveBeenCalledWith({ projectId: "starlabs-test", credentials: { client_email: "sa@starlabs-test.iam", private_key: "KEY" } });
    expect(lib.makeBigQueryClient(SA, () => { throw new Error("MODULE_NOT_FOUND"); })).toBeNull();
  });
  test("read-only guard: only one SELECT passes", async () => {
    const inner = { query: jest.fn(async () => [[{ ok: 1 }]]) };
    const ro = lib.readOnlyBigQuery(inner);
    await expect(ro.query({ query: "  SELECT 1" })).resolves.toEqual([[{ ok: 1 }]]);
    await expect(ro.query({ query: "SELECT 1;" })).resolves.toBeDefined();
    for (const q of ["DELETE FROM t WHERE true", "SELECT 1; DROP TABLE t", "INSERT INTO t VALUES (1)", ""]) {
      await expect(ro.query({ query: q })).rejects.toMatchObject({ exitCode: 3 });
    }
    expect(inner.query).toHaveBeenCalledTimes(2);
  });
});

describe("wireCrashlytics + the crashes tool through runTool", () => {
  let bq;
  afterEach(() => { if (bq) { bq.setClient(null); bq.setTables(null); } });

  test("no tables -> note, nothing injected", () => {
    installFirebaseMocks();
    bq = requireFresh("bigquery");
    const w = lib.wireCrashlytics({ tables: null, sa: SA, bq });
    expect(w).toMatchObject({ tables: [], client: false });
    expect(w.note).toMatch(/not configured/);
  });

  test("package missing -> note, tool still answers 'not configured'", () => {
    installFirebaseMocks();
    bq = requireFresh("bigquery");
    const w = lib.wireCrashlytics({ tables: [T], sa: SA, bq, req: () => { throw new Error("MODULE_NOT_FOUND"); } });
    expect(w).toMatchObject({ client: false });
    expect(w.note).toMatch(/not installed/);
  });

  test("tables + client injected; the tool queries the probed project's table and answers", async () => {
    // the participant's registered device is the key into Crashlytics (no user id is set by the app)
    installFirebaseMocks({ dbs: { default: makeFirestore({ FCM_token: { f1: { profile_ref: { path: "profile_data/P1", id: "P1" }, device_os: "android", active: true,
      current_version: "1.0.111.122", deviceinfo: { manufacturer: "Google", model: "Pixel 8 Pro", version: { release: "13" } } } } }) } });
    const p360 = requireFresh("index");
    bq = require("../../../components/participant360/bigquery");
    const seen = [];
    const crash = { event_id: "e1", event_timestamp: { value: "2026-11-14T01:29:09Z" }, installation_uuid: "inst-1", is_fatal: true, issue_id: "i1", issue_title: "BootReceiver.onReceive",
      display_version: "1.0.111", build_version: "122", device_manufacturer: "Google", device_model: "Pixel 8 Pro", os_version: "13" };
    function FakeBQ() {
      this.query = async (req) => {
        seen.push(req);
        if (/MAX\(/.test(req.query)) return [[{ newest: 122 }]];
        if (/COUNT\(DISTINCT/.test(req.query)) return [[{ model: "pixel 8 pro", os_version: "13", build_version: "122", installs: 1 }]];
        return [[crash]];
      };
    }
    const w = lib.wireCrashlytics({ tables: [T], sa: SA, bq, req: () => ({ BigQuery: FakeBQ }) });
    expect(w).toMatchObject({ tables: [T], client: true });
    const r = await lib.runOne(p360, "crashes", { profileid: "P1", email: null, name: null }, { limit: 20, since: null });
    expect(r.ok).toBe(true);
    expect(r.response.data.summary).toMatchObject({ exportConfigured: true, tablesQueried: [T], onOldBuild: false, deviceMatch: { best: { confidence: "high" } } });
    expect(r.response.data.counts.total).toBe(1);
    expect(seen.every((q) => q.query.includes(`\`${T}\``))).toBe(true);
    expect(seen.find((q) => q.params && q.params.models).params.models).toEqual(["pixel 8 pro"]);
  });
});
