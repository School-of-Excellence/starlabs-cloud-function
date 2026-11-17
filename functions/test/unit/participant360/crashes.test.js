/* global describe, test, expect, jest, beforeEach, afterEach */
/**
 * participant360 crashes tool — Crashlytics BigQuery export, read directly (fake BigQuery client, no network).
 */
const { installFirebaseMocks, requireFresh } = require("./helpers/fake-firestore");

const NOW = new Date("2026-11-17T10:00:00.000Z");
const T1 = "test-proj.firebase_crashlytics.com_soe_launchyourlegacy_ANDROID_REALTIME";
const T2 = "test-proj.firebase_crashlytics.com_soe_launchyourlegacy_ANDROID";

const row = (o) => ({
  event_id: "e1", event_timestamp: { value: "2026-11-14T01:29:09.000Z" }, is_fatal: true,
  issue_id: "i1", issue_title: "BackgroundService.updateNotificationInfo", issue_subtitle: "android.app.MissingForegroundServiceTypeException",
  error_type: "FATAL", platform: "ANDROID", display_version: "1.0.111", build_version: "122",
  device_manufacturer: "Google", device_model: "Pixel 8 Pro", os_name: "Android", os_version: "13",
  blame_file: "BackgroundService.java", blame_line: 210, blame_symbol: "updateNotificationInfo", blame_library: "id.flutter.flutter_background_service",
  process_state: "FOREGROUND",
  custom_keys: [{ key: "profileid", value: "P1" }, { key: "email", value: "a@b.c" }, { key: "screen", value: "home" }],
  breadcrumbs: [{ timestamp: { value: "2026-11-14T01:29:00.000Z" }, name: "screen_view" }],
  ...o,
});

function fakeBq(byTable, newest = 125) {
  const calls = [];
  return {
    calls,
    query: jest.fn(async (req) => {
      calls.push(req);
      if (/MAX\(SAFE_CAST/.test(req.query)) return [[{ newest }]];
      const t = (req.query.match(/FROM `([^`]+)`/) || [])[1];
      const r = byTable[t];
      if (r instanceof Error) throw r;
      return [r || []];
    }),
  };
}

let mocks, B, CR;
function setup(tables, client) {
  mocks = installFirebaseMocks();
  if (tables != null) mocks.secrets.set("CRASHLYTICS_TABLES", tables);
  B = requireFresh("bigquery");
  CR = requireFresh("tools/crashes");
  B.setClient(client ?? null);
}
afterEach(() => B && B.setClient(null));

describe("configuration", () => {
  test("no CRASHLYTICS_TABLES -> not configured envelope, no query", async () => {
    const bq = fakeBq({});
    setup("", bq);
    const d = (await CR.load("P1", { now: NOW })).data;
    expect(d.summary).toMatchObject({ exportConfigured: false, reason: "CRASHLYTICS_TABLES not set" });
    expect(d.summary.headline).toMatch(/^Crash data not available/);
    expect(d.counts.total).toBe(0);
    expect(bq.query).not.toHaveBeenCalled();
  });
  test("invalid table names are dropped, never spliced into SQL", async () => {
    const bq = fakeBq({});
    setup("bad name; DROP TABLE x,proj.ds", bq);
    const d = (await CR.load("P1", { now: NOW })).data;
    expect(d.summary).toMatchObject({ exportConfigured: false, invalidTables: ["bad name; DROP TABLE x", "proj.ds"] });
    expect(B.parseTables(`${T1}, x`)).toEqual({ tables: [T1], invalid: ["x"] });
  });
});

describe("load", () => {
  test("parameterised query per table, bytes cap, 30-day default window, profileid as user.id or custom key", async () => {
    const bq = fakeBq({ [T1]: [row()], [T2]: [] });
    setup(`${T1},${T2}`, bq);
    await CR.load("P1", { now: NOW });
    const crashCalls = bq.calls.filter((c) => !/MAX\(/.test(c.query));
    expect(crashCalls).toHaveLength(2);
    for (const c of crashCalls) {
      expect(c.params).toEqual({ pid: "P1", since: new Date("2026-10-18T10:00:00.000Z") });
      expect(c.maximumBytesBilled).toBe(B.MAX_BYTES_BILLED);
      expect(c.query).not.toContain("P1");                 // value only as a parameter
      expect(c.query).toMatch(/user\.id = @pid/);
      expect(c.query).toMatch(/k\.key = 'profileid' AND k\.value = @pid/);
      expect(c.query).not.toMatch(/user\.email|user\.name|logs/); // never selected
    }
  });
  test("realtime + batch rows de-duplicated by event_id; a failing table is reported, others still read", async () => {
    const bq = fakeBq({ [T1]: [row(), row({ event_id: "e2", is_fatal: false, event_timestamp: { value: "2026-11-10T00:00:00Z" } })], [T2]: new Error("Access Denied: dataset") });
    setup(`${T1},${T2}`, bq);
    let d = (await CR.load("P1", { now: NOW })).data;
    expect(d.counts).toMatchObject({ total: 2, fatal: 1, nonFatal: 1 });
    expect(d.summary.tableErrors).toEqual([{ table: T2, message: "Access Denied: dataset" }]);
    const bq2 = fakeBq({ [T1]: [row()], [T2]: [row()] });
    setup(`${T1},${T2}`, bq2);
    d = (await CR.load("P1", { now: NOW })).data;
    expect(d.counts.total).toBe(1);
  });
});

describe("project", () => {
  const base = { configured: true, tables: [T1], sinceIso: "2026-10-18T10:00:00.000Z" };
  beforeEach(() => setup(T1, fakeBq({})));

  test("item shape; personal custom keys dropped; breadcrumbs names only", () => {
    const d = CR.project({ ...base, rows: [row()], newestBuild: "122" }, { now: NOW }).data;
    expect(d.items[0]).toEqual({
      eventid: "e1", time: "2026-11-14T01:29:09.000Z", fatal: true, kind: "crash", issueid: "i1",
      issueTitle: "BackgroundService.updateNotificationInfo", issueSubtitle: "android.app.MissingForegroundServiceTypeException", errorType: "FATAL",
      platform: "ANDROID", appVersion: "1.0.111", build: "122", device: "Google Pixel 8 Pro", os: "Android 13",
      blameFrame: { file: "BackgroundService.java", line: 210, symbol: "updateNotificationInfo", library: "id.flutter.flutter_background_service" },
      processState: "FOREGROUND", customKeys: { profileid: "P1", screen: "home" },
      lastBreadcrumbs: [{ time: "2026-11-14T01:29:00.000Z", name: "screen_view" }],
    });
    expect(d.summary).toMatchObject({ exportConfigured: true, onOldBuild: false, teamActions: [] });
  });

  test("summary: top issues, old build, repeated issue escalated; headline", () => {
    const rows = [
      row({ event_id: "a", build_version: "120", display_version: "1.0.109" }),
      row({ event_id: "b", event_timestamp: { value: "2026-11-12T00:00:00Z" }, build_version: "120" }),
      row({ event_id: "c", event_timestamp: { value: "2026-11-11T00:00:00Z" }, build_version: "119" }),
      row({ event_id: "d", event_timestamp: { value: "2026-11-01T00:00:00Z" }, is_fatal: false, issue_id: "i2", issue_title: "BootReceiver.onReceive" }),
    ];
    const d = CR.project({ ...base, rows, newestBuild: "125" }, { now: NOW }).data;
    expect(d.summary.topIssues[0]).toMatchObject({ issueid: "i1", count: 3, fatal: true, lastSeen: "2026-11-14T01:29:09.000Z", builds: ["120", "119"] });
    expect(d.summary).toMatchObject({ onOldBuild: true, newestBuildSeen: "125", lastCrash: { build: "120", appVersion: "1.0.109", device: "Google Pixel 8 Pro" } });
    expect(d.summary.teamActions.map((a) => a.action)).toEqual(["ask_to_update_app", "escalate_to_app_team"]);
    expect(d.summary.headline).toBe('4 crash events since 2026-10-18 (3 fatal, 1 non-fatal) · last 2026-11-14 on 1.0.109 (120), Google Pixel 8 Pro · top: "BackgroundService.updateNotificationInfo" ×3 · on an old build');
  });

  test("crashType filter, limit, empty result explains matching", () => {
    const rows = [row({ event_id: "a" }), row({ event_id: "b", is_fatal: false })];
    expect(CR.project({ ...base, rows }, { now: NOW, crashType: "nonfatal" }).data.items.map((i) => i.eventid)).toEqual(["b"]);
    expect(CR.project({ ...base, rows }, { now: NOW, crashType: "fatal", limit: 1 }).data.counts).toMatchObject({ total: 1, returned: 1 });
    const none = CR.project({ ...base, rows: [] }, { now: NOW }).data;
    expect(none.summary.headline).toMatch(/No crashes recorded .* user id \/ profileid key/);
    expect(none.summary.lastCrash).toBeNull();
    expect(CR.input_schema.properties.crashType.enum).toEqual(["fatal", "nonfatal"]);
  });
});
