/* global describe, test, expect, jest, beforeEach, afterEach */
/**
 * participant360 crashes tool — Crashlytics (BigQuery, fake client) + app exception log + FCM_token devices
 * + the complaint match (reportedAt / issueText / ticketNo).
 */
const { makeFirestore, installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");

const NOW = new Date("2026-11-18T10:00:00.000Z");
const T1 = "test-proj.firebase_crashlytics.com_soe_launchyourlegacy_ANDROID_REALTIME";
const T2 = "test-proj.firebase_crashlytics.com_soe_launchyourlegacy_ANDROID";
const SINCE = "2026-10-19T10:00:00.000Z";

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
const appErr = (o) => ({ id: "x1", exception: "SocketException: Failed host lookup: 'firestore.googleapis.com'\nmore", stack: "#0 IOClient.send (package:http/src/io_client.dart:90)\n#1 …",
  date: ts("2026-11-14T01:20:00Z"), profileid: "P1", device_os: "android", version: "13", ...o });
const fcm = (o) => ({ id: "f1", profile_ref: { path: "profile_data/P1", id: "P1" }, device_os: "android", active: true, current_version: "1.0.110.121",
  last_modified: ts("2026-11-15T00:00:00Z"), deviceinfo: { brand: "google", model: "Pixel 8 Pro", version: { release: "13", sdkInt: 33 }, name: "Asha's phone" }, ...o });
const cl = (rows, o = {}) => ({ configured: true, tables: [T1], rows, errors: [], newestBuild: null, ...o });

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
function setup(tables, client, store = {}) {
  mocks = installFirebaseMocks({ dbs: { default: makeFirestore(store) } });
  if (tables != null) mocks.secrets.set("CRASHLYTICS_TABLES", tables);
  B = requireFresh("bigquery");
  CR = requireFresh("tools/crashes");
  B.setClient(client ?? null);
}
afterEach(() => B && B.setClient(null));
beforeEach(() => jest.spyOn(console, "warn").mockImplementation(() => {}));

describe("sources", () => {
  test("Crashlytics not configured: app exception log + devices still returned, no BigQuery query", async () => {
    const bq = fakeBq({});
    setup("", bq, { "app exception log": { x1: appErr() }, FCM_token: { f1: fcm() } });
    const d = (await CR.load("P1", { now: NOW })).data;
    expect(d.summary).toMatchObject({ exportConfigured: false, crashlyticsReason: "CRASHLYTICS_TABLES not set", lastCrash: null,
      lastAppError: { title: "SocketException: Failed host lookup: 'firestore.googleapis.com'", os: "android 13" } });
    expect(d.summary.devices).toEqual([{ os: "android", brand: "google", model: "Pixel 8 Pro", osVersion: "13", sdkInt: 33, appVersion: "1.0.110", build: "121", active: true, lastSeen: "2026-11-15T00:00:00.000Z" }]);
    expect(d.counts).toMatchObject({ total: 1, appErrors: 1, crashes: 0, devices: 1 });
    expect(d.summary.headline).toMatch(/Crashlytics not available/);
    expect(bq.query).not.toHaveBeenCalled();
    expect(JSON.stringify(d)).not.toContain("Asha"); // iOS / device names are personal
  });
  test("invalid table names are dropped, never spliced into SQL", async () => {
    setup("bad name; DROP TABLE x,proj.ds", fakeBq({}));
    const d = (await CR.load("P1", { now: NOW })).data;
    expect(d.summary).toMatchObject({ exportConfigured: false, invalidTables: ["bad name; DROP TABLE x", "proj.ds"] });
    expect(B.parseTables(`${T1}, x`)).toEqual({ tables: [T1], invalid: ["x"] });
  });
  test("parameterised query per table, bytes cap, profileid as user.id or custom key, no personal columns", async () => {
    const bq = fakeBq({ [T1]: [row()], [T2]: [] });
    setup(`${T1},${T2}`, bq);
    await CR.load("P1", { now: NOW });
    const crashCalls = bq.calls.filter((c) => !/MAX\(/.test(c.query));
    expect(crashCalls).toHaveLength(2);
    for (const c of crashCalls) {
      expect(c.params).toEqual({ pid: "P1", since: new Date(SINCE) });
      expect(c.maximumBytesBilled).toBe(B.MAX_BYTES_BILLED);
      expect(c.query).not.toContain("P1");
      expect(c.query).toMatch(/user\.id = @pid/);
      expect(c.query).not.toMatch(/user\.email|user\.name|logs/);
    }
  });
  test("realtime + batch de-duplicated by event_id; a failing table is reported, others still read", async () => {
    setup(`${T1},${T2}`, fakeBq({ [T1]: [row(), row({ event_id: "e2", is_fatal: false })], [T2]: new Error("Access Denied: dataset") }));
    let d = (await CR.load("P1", { now: NOW })).data;
    expect(d.counts).toMatchObject({ total: 2, crashes: 1, nonFatal: 1 });
    expect(d.summary.tableErrors).toEqual([{ table: T2, message: "Access Denied: dataset" }]);
    setup(`${T1},${T2}`, fakeBq({ [T1]: [row()], [T2]: [row()] }));
    d = (await CR.load("P1", { now: NOW })).data;
    expect(d.counts.total).toBe(1);
  });
});

describe("project", () => {
  beforeEach(() => setup(T1, fakeBq({})));
  test("crash item shape; personal custom keys dropped; app error item shape", () => {
    const d = CR.project({ crashlytics: cl([row()], { newestBuild: "122" }), appErrors: [appErr()], devices: [], sinceIso: SINCE }, { now: NOW }).data;
    expect(d.items[0]).toMatchObject({ source: "crashlytics", kind: "crash", device: "Google Pixel 8 Pro", deviceModel: "Pixel 8 Pro", os: "Android 13",
      customKeys: { profileid: "P1", screen: "home" }, lastBreadcrumbs: [{ name: "screen_view" }] });
    expect(d.items[1]).toEqual({ source: "app exception log", eventid: "x1", time: "2026-11-14T01:20:00.000Z", fatal: false, kind: "appError", issueid: null,
      issueTitle: "SocketException: Failed host lookup: 'firestore.googleapis.com'", exception: "SocketException: Failed host lookup: 'firestore.googleapis.com'\nmore",
      topFrame: "#0 IOClient.send (package:http/src/io_client.dart:90)", platform: "ANDROID", appVersion: null, build: null, device: null, deviceModel: null, os: "android 13" });
  });
  test("old build from the crash, else from the device's app version; repeated issue escalated", () => {
    const rows = ["a", "b", "c"].map((id, i) => row({ event_id: id, build_version: "120", event_timestamp: { value: `2026-11-1${4 - i}T00:00:00Z` } }));
    let d = CR.project({ crashlytics: cl(rows, { newestBuild: "125" }), sinceIso: SINCE }, { now: NOW }).data;
    expect(d.summary).toMatchObject({ onOldBuild: true });
    expect(d.summary.teamActions.map((a) => a.action)).toEqual(["ask_to_update_app", "escalate_to_app_team"]);
    d = CR.project({ crashlytics: cl([], { newestBuild: "125" }), devices: [fcm()], sinceIso: SINCE }, { now: NOW }).data;
    expect(d.summary.onOldBuild).toBe(true); // device build 121 < 125
  });
  test("crashType filter incl. apperror; empty result", () => {
    const raw = { crashlytics: cl([row({ event_id: "a" }), row({ event_id: "b", is_fatal: false })]), appErrors: [appErr()], sinceIso: SINCE };
    expect(CR.project(raw, { now: NOW, crashType: "nonfatal" }).data.items.map((i) => i.eventid)).toEqual(["b"]);
    expect(CR.project(raw, { now: NOW, crashType: "apperror" }).data.items.map((i) => i.eventid)).toEqual(["x1"]);
    const none = CR.project({ crashlytics: cl([]), sinceIso: SINCE }, { now: NOW }).data;
    expect(none.summary.headline).toMatch(/^No crashes or app errors recorded/);
    expect(none.summary.match).toBeNull();
    expect(CR.input_schema.properties.crashType.enum).toEqual(["fatal", "nonfatal", "apperror"]);
  });
});

describe("complaint match", () => {
  beforeEach(() => setup(T1, fakeBq({})));
  const REPORT = "2026-11-14T02:00:00.000Z";
  const run = (rows, complaint, extra = {}) => CR.project({ crashlytics: cl(rows), complaint, sinceIso: SINCE, devices: [fcm()], ...extra }, { now: NOW }).data;

  test("symptom words and error types", () => {
    expect(CR.symptomsOf("The app keeps closing when I get a notification")).toEqual(["crash", "notification"]);
    expect(CR.errorTypesOf({ issueTitle: "BootReceiver.onReceive" })).toEqual(["boot"]);
    expect(CR.errorTypesOf({ exception: "SocketException: Failed host lookup" })).toEqual(["network"]);
  });
  test("likely_related: fatal crash 31 min before the report, complaint says it keeps closing", () => {
    const d = run([row()], { reportedAt: REPORT, issueText: "App keeps closing, notifications not coming" });
    expect(d.summary.match).toMatchObject({ verdict: "likely_related", heuristic: true, symptoms: ["crash", "notification"],
      bestCandidate: { issueid: "i1", types: ["notification"] }, lastErrorBeforeReport: { minutesBeforeReport: 31 },
      device: { crashModels: ["pixel 8 pro"], platformMismatch: false } });
    expect(d.summary.match.nearReport[0]).toMatchObject({ minutesBeforeReport: 31, types: ["notification"] });
    expect(d.summary.headline).toMatch(/complaint match: likely_related/);
    expect(d.summary.teamActions.some((a) => a.action === "escalate_to_app_team" && a.issueid === "i1")).toBe(true);
  });
  test("possibly_related: near in time but the type doesn't fit; or right type but not near", () => {
    expect(run([row()], { reportedAt: REPORT, issueText: "I can't log in, OTP not received" }).summary.match.verdict).toBe("possibly_related");
    expect(run([row({ event_timestamp: { value: "2026-10-25T00:00:00Z" } })], { reportedAt: REPORT, issueText: "notifications broken" }).summary.match.verdict).toBe("possibly_related");
    expect(run([row()], { issueText: "notifications broken" }).summary.match.reasons[0]).toMatch(/no report time given/);
  });
  test("unlikely_related: complaint on iPhone, errors only Android; or nothing fits", () => {
    expect(run([row()], { reportedAt: REPORT, issueText: "On my iPhone the video does not play" }).summary.match).toMatchObject({ verdict: "unlikely_related", device: { platformMismatch: true } });
    expect(run([row({ event_timestamp: { value: "2026-10-25T00:00:00Z" } })], { reportedAt: REPORT, issueText: "I cannot see my playlist" }).summary.match.verdict).toBe("unlikely_related");
  });
  test("no_errors_found; app errors count too; crash device not among registered devices is noted", () => {
    expect(run([], { reportedAt: REPORT, issueText: "app crashes" }).summary.match.verdict).toBe("no_errors_found");
    const d = run([], { reportedAt: REPORT, issueText: "videos keep buffering, no internet error" }, { appErrors: [appErr()] });
    expect(d.summary.match).toMatchObject({ verdict: "likely_related", bestCandidate: { source: "app exception log", types: ["network"] } });
    const other = run([row({ device_model: "SM-A515F" })], { reportedAt: REPORT, issueText: "app closes" });
    expect(other.summary.match.reasons.join(" ")).toMatch(/not one of the participant's registered devices/);
  });

  test("ticketNo: reads THIS participant's clientissue (no email / mobile / name), fills reportedAt + issueText, widens the window", async () => {
    const store = { clientissue: {
      t1: { issueno: 11765, clientid: "P1", reportedBy: "P1", reporteddate: ts(REPORT), issue: "App keeps closing", category: "App", subcategory: "Crash", status: { status: "Open" }, email: "a@b.c", mobile: "99", name: "Asha" },
      t2: { issueno: 11766, clientid: "P9", reportedBy: "P9", reporteddate: ts(REPORT), issue: "other person's ticket" },
    } };
    setup("", fakeBq({}), store);
    const d = (await CR.load("P1", { now: NOW, ticketNo: "11765" })).data;
    expect(d.summary.match).toMatchObject({ reportedAt: REPORT, issueText: "App keeps closing", ticket: { issueno: 11765, category: "App", subcategory: "Crash", status: "Open" } });
    expect(JSON.stringify(d)).not.toMatch(/a@b\.c|"99"|Asha/);
    const other = (await CR.load("P1", { now: NOW, ticketNo: "11766" })).data;
    expect(other.summary.match).toBeNull();
    expect(other.summary.headline).toMatch(/ticket 11766 was not raised by this participant/);
    const old = (await CR.load("P1", { now: NOW, reportedAt: "2026-09-01T00:00:00Z" })).data;
    expect(old.summary.window.from).toBe("2026-08-18T00:00:00.000Z"); // reportedAt - 14 days
  });
});
