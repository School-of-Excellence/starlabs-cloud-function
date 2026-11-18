/* global describe, test, expect, jest, beforeEach, afterEach */
/**
 * participant360 crashes tool — Crashlytics (BigQuery, fake client) attributed BY DEVICE FINGERPRINT (no user id),
 * app exception log (tagged with profileid), FCM_token devices, and the complaint match.
 */
const { makeFirestore, installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");

const NOW = new Date("2026-11-18T10:00:00.000Z");
const T1 = "test-proj.firebase_crashlytics.com_soe_launchyourlegacy_ANDROID_REALTIME";
const T2 = "test-proj.firebase_crashlytics.com_soe_launchyourlegacy_ANDROID";
const SINCE = "2026-10-19T10:00:00.000Z";
const PREF = { path: "profile_data/P1", id: "P1" };

const row = (o) => ({
  event_id: "e1", event_timestamp: { value: "2026-11-14T01:29:09.000Z" }, installation_uuid: "inst-aaaa-1111", is_fatal: true,
  issue_id: "i1", issue_title: "BackgroundService.updateNotificationInfo", issue_subtitle: "android.app.MissingForegroundServiceTypeException",
  error_type: "FATAL", platform: "ANDROID", display_version: "1.0.110", build_version: "121",
  device_manufacturer: "Google", device_model: "Pixel 8 Pro", os_name: "Android", os_version: "13",
  blame_file: "BackgroundService.java", blame_line: 210, blame_symbol: "updateNotificationInfo", blame_library: "id.flutter.flutter_background_service",
  process_state: "FOREGROUND",
  custom_keys: [{ key: "email", value: "a@b.c" }, { key: "screen", value: "home" }],
  breadcrumbs: [{ timestamp: { value: "2026-11-14T01:29:00.000Z" }, name: "screen_view" }],
  ...o,
});
const appErr = (o) => ({ id: "x1", exception: "SocketException: Failed host lookup: 'firestore.googleapis.com'\nmore", stack: "#0 IOClient.send (package:http/src/io_client.dart:90)\n#1 …",
  date: ts("2026-11-14T01:20:00Z"), profileid: "P1", device_os: "android", version: "13", ...o });
const fcm = (o) => ({ id: "f1", profile_ref: PREF, device_os: "android", active: true, current_version: "1.0.110.121",
  last_modified: ts("2026-11-15T00:00:00Z"), deviceinfo: { manufacturer: "Google", brand: "google", model: "Pixel 8 Pro", version: { release: "13", sdkInt: 33 }, name: "Asha's phone" }, ...o });
const share = (installs, o = {}) => ({ model: "pixel 8 pro", os_version: "13", build_version: "121", installs, ...o });
const cl = (rows, o = {}) => ({ configured: true, tables: [T1], rows, shared: [share(1)], errors: [], newestBuild: null, ...o });

function fakeBq(byTable, { newest = 125, shared = [share(1)] } = {}) {
  const calls = [];
  return {
    calls,
    query: jest.fn(async (req) => {
      calls.push(req);
      if (/MAX\(SAFE_CAST/.test(req.query)) return [[{ newest }]];
      if (/COUNT\(DISTINCT installation_uuid\)/.test(req.query)) return [shared];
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
const P = (raw, opts = {}) => CR.project({ devices: [fcm()], sinceIso: SINCE, ...raw }, { now: NOW, ...opts }).data;

describe("sources", () => {
  test("Crashlytics not configured: app exception log + devices still returned, no BigQuery query", async () => {
    const bq = fakeBq({});
    setup("", bq, { "app exception log": { x1: appErr() }, FCM_token: { f1: fcm() } });
    const d = (await CR.load("P1", { now: NOW })).data;
    expect(d.summary).toMatchObject({ exportConfigured: false, crashlyticsReason: "CRASHLYTICS_TABLES not set", lastCrash: null,
      lastAppError: { title: "SocketException: Failed host lookup: 'firestore.googleapis.com'", os: "android 13" } });
    expect(d.summary.devices).toEqual([{ os: "android", manufacturer: "Google", brand: "google", model: "Pixel 8 Pro", osVersion: "13", sdkInt: 33, appVersion: "1.0.110", build: "121", active: true, lastSeen: "2026-11-15T00:00:00.000Z" }]);
    expect(d.counts).toMatchObject({ total: 1, appErrors: 1, crashes: 0, devices: 1 });
    expect(d.items[0].attribution).toEqual({ by: "profileid", confidence: "certain" });
    expect(bq.query).not.toHaveBeenCalled();
    expect(JSON.stringify(d)).not.toContain("Asha");
  });
  test("invalid table names are dropped, never spliced into SQL", async () => {
    setup("bad name; DROP TABLE x,proj.ds", fakeBq({}));
    const d = (await CR.load("P1", { now: NOW })).data;
    expect(d.summary).toMatchObject({ exportConfigured: false, invalidTables: ["bad name; DROP TABLE x", "proj.ds"] });
  });
  test("Crashlytics queried by the participant's DEVICE MODELS (no user fields), bytes cap, install counts asked", async () => {
    const bq = fakeBq({ [T1]: [row()], [T2]: [] });
    setup(`${T1},${T2}`, bq, { FCM_token: { f1: fcm(), f2: fcm({ id: "f2", deviceinfo: { manufacturer: "samsung", model: "SM-A515F", version: { release: "12" } } }) } });
    await CR.load("P1", { now: NOW });
    const dataCalls = bq.calls.filter((c) => !/MAX\(/.test(c.query));
    expect(dataCalls).toHaveLength(4); // crash + share query per table
    for (const c of dataCalls) {
      expect(c.params).toEqual({ since: new Date(SINCE), models: expect.arrayContaining(["pixel 8 pro", "sm-a515f"]) });
      expect(c.maximumBytesBilled).toBe(B.MAX_BYTES_BILLED);
      expect(c.query).toMatch(/LOWER\(device\.model\) IN UNNEST\(@models\)/);
      expect(c.query).not.toMatch(/user\.|logs|P1/);
    }
  });
  test("no registered device -> Crashlytics not queried, said so", async () => {
    const bq = fakeBq({ [T1]: [row()] });
    setup(T1, bq, {});
    const d = (await CR.load("P1", { now: NOW })).data;
    expect(bq.calls.filter((c) => !/MAX\(/.test(c.query))).toHaveLength(0);
    expect(d.summary.deviceMatch.note).toMatch(/no registered device/);
  });
  test("realtime + batch de-duplicated; a failing table is reported, others still read", async () => {
    setup(`${T1},${T2}`, fakeBq({ [T1]: [row(), row({ event_id: "e2", is_fatal: false })], [T2]: new Error("Access Denied: dataset") }), { FCM_token: { f1: fcm() } });
    let d = (await CR.load("P1", { now: NOW })).data;
    expect(d.counts).toMatchObject({ total: 2, crashes: 1, nonFatal: 1 });
    expect(d.summary.tableErrors).toEqual([{ table: T2, message: "Access Denied: dataset" }]);
    setup(`${T1},${T2}`, fakeBq({ [T1]: [row()], [T2]: [row()] }), { FCM_token: { f1: fcm() } });
    d = (await CR.load("P1", { now: NOW })).data;
    expect(d.counts.total).toBe(1);
  });
});

describe("device attribution", () => {
  beforeEach(() => setup(T1, fakeBq({})));
  const conf = (rows, shared, extra = {}) => P({ crashlytics: cl(rows, { shared }), ...extra }).summary.deviceMatch;

  test("model + manufacturer + OS + build match and only this install has that fingerprint -> high", () => {
    const m = conf([row()], [share(1)]);
    expect(m.best).toEqual({ install: "inst-aaa", confidence: "high", matchLevel: "exact", sharedBy: 1 });
    expect(m.candidates[0]).toMatchObject({ osMatches: true, buildMatches: true, events: 1, crashDevice: { model: "Pixel 8 Pro", osVersion: "13", build: "121" } });
  });
  test("exact but shared by 2-3 installs -> medium; shared widely -> low", () => {
    expect(conf([row()], [share(3)]).best.confidence).toBe("medium");
    expect(conf([row()], [share(12)]).best.confidence).toBe("low");
  });
  test("OS or build differs -> strong (medium if unique); model only -> low; other model / manufacturer -> not a candidate", () => {
    expect(conf([row({ build_version: "119" })], [share(1, { build_version: "119" })]).best).toMatchObject({ matchLevel: "strong", confidence: "medium" });
    expect(conf([row({ build_version: "119", os_version: "14" })], [share(1, { build_version: "119", os_version: "14" })]).best).toMatchObject({ matchLevel: "model", confidence: "low" });
    expect(conf([row({ device_model: "SM-A515F" })], []).best).toBeNull();
    expect(conf([row({ device_manufacturer: "OtherCo" })], []).best).toBeNull();
  });
  test("several installs on the same model: only the confident one is shown, the rest counted", () => {
    const rows = [row(), row({ event_id: "o1", installation_uuid: "other-bbbb", os_version: "14", build_version: "118" })];
    const d = P({ crashlytics: cl(rows, { shared: [share(1), share(1, { os_version: "14", build_version: "118" })] }) });
    expect(d.items.map((i) => i.attribution.install)).toEqual(["inst-aaa"]);
    expect(d.summary.deviceMatch).toMatchObject({ otherInstallsOnSameModel: 1 });
    expect(d.summary.deviceMatch.candidates.map((c) => [c.install, c.confidence])).toEqual([["inst-aaa", "high"], ["other-bb", "low"]]);
  });
  test("only low candidates: the best one is shown, flagged low; install count unknown caps confidence", () => {
    const d = P({ crashlytics: cl([row()], { shared: [share(9)] }) });
    expect(d.items[0].attribution).toMatchObject({ by: "device", confidence: "low", sharedBy: 9 });
    expect(P({ crashlytics: cl([row()], { sharedFailed: true }) }).summary.deviceMatch).toMatchObject({ best: { confidence: "low", sharedBy: null }, note: expect.stringMatching(/could not count/) });
  });
  test("a crash near the complaint time raises confidence one step", () => {
    const d = P({ crashlytics: cl([row()], { shared: [share(3)] }), complaint: { reportedAt: "2026-11-14T02:00:00Z", issueText: "app closes" } });
    expect(d.summary.deviceMatch.best).toMatchObject({ confidence: "high", sharedBy: 3 });
  });
  test("iOS: the machine id (utsname.machine) is the model, not the generic 'iPhone'", () => {
    const dev = CR.projectDevice({ device_os: "ios", current_version: "1.0.110.121", deviceinfo: { model: "iPhone", systemVersion: "17.1.2", utsname: { machine: "iPhone15,2" }, name: "Asha's iPhone" } });
    expect(dev).toMatchObject({ manufacturer: "Apple", model: "iPhone15,2", osVersion: "17.1.2" });
    expect(JSON.stringify(dev)).not.toContain("Asha");
  });
});

describe("project", () => {
  beforeEach(() => setup(T1, fakeBq({})));
  test("crash item carries its attribution; personal custom keys dropped; installation id shortened", () => {
    const d = P({ crashlytics: cl([row()]) });
    expect(d.items[0]).toMatchObject({ source: "crashlytics", kind: "crash", device: "Google Pixel 8 Pro", os: "Android 13", customKeys: { screen: "home" },
      attribution: { by: "device", install: "inst-aaa", confidence: "high", matchLevel: "exact", sharedBy: 1 } });
    expect(JSON.stringify(d)).not.toMatch(/inst-aaaa-1111|a@b\.c/);
  });
  test("old build from the participant's device; repeated issue escalated", () => {
    const rows = ["a", "b", "c"].map((id, i) => row({ event_id: id, event_timestamp: { value: `2026-11-1${4 - i}T00:00:00Z` } }));
    const d = P({ crashlytics: cl(rows, { newestBuild: "125" }) });
    expect(d.summary).toMatchObject({ onOldBuild: true, newestBuildSeen: "125" });
    expect(d.summary.teamActions.map((a) => a.action)).toEqual(["ask_to_update_app", "escalate_to_app_team"]);
  });
  test("crashType filter incl. apperror; empty result", () => {
    const raw = { crashlytics: cl([row({ event_id: "a" }), row({ event_id: "b", is_fatal: false })]), appErrors: [appErr()] };
    expect(P(raw, { crashType: "nonfatal" }).items.map((i) => i.eventid)).toEqual(["b"]);
    expect(P(raw, { crashType: "apperror" }).items.map((i) => i.eventid)).toEqual(["x1"]);
    const none = P({ crashlytics: cl([]) });
    expect(none.summary.headline).toMatch(/^No crashes or app errors found/);
    expect(none.summary.match).toBeNull();
  });
});

describe("complaint match", () => {
  beforeEach(() => setup(T1, fakeBq({})));
  const REPORT = "2026-11-14T02:00:00.000Z";
  const run = (rows, complaint, extra = {}) => P({ crashlytics: cl(rows), complaint, ...extra });

  test("symptom words and error types", () => {
    expect(CR.symptomsOf("The app keeps closing when I get a notification")).toEqual(["crash", "notification"]);
    expect(CR.errorTypesOf({ issueTitle: "BootReceiver.onReceive" })).toEqual(["boot"]);
    expect(CR.errorTypesOf({ exception: "SocketException: Failed host lookup" })).toEqual(["network"]);
  });
  test("likely_related: device-matched fatal crash 31 min before the report, complaint says it keeps closing", () => {
    const d = run([row()], { reportedAt: REPORT, issueText: "App keeps closing, notifications not coming" });
    expect(d.summary.match).toMatchObject({ verdict: "likely_related", heuristic: true, symptoms: ["crash", "notification"],
      bestCandidate: { issueid: "i1", types: ["notification"], confidence: "high" }, lastErrorBeforeReport: { minutesBeforeReport: 31 } });
    expect(d.summary.teamActions.some((a) => a.action === "escalate_to_app_team" && a.issueid === "i1")).toBe(true);
  });
  test("low-confidence device match is flagged in the reasons and not escalated", () => {
    const d = run([row()], { reportedAt: "2026-11-01T00:00:00Z", issueText: "notifications broken" }, { crashlytics: cl([row()], { shared: [share(15)] }) });
    expect(d.summary.match.reasons.join(" ")).toMatch(/only LOW-confidence device matches/);
    expect(d.summary.teamActions.find((a) => a.action === "escalate_to_app_team" && a.issueid === "i1")).toBeUndefined();
  });
  test("possibly / unlikely / no errors", () => {
    expect(run([row()], { reportedAt: REPORT, issueText: "I can't log in, OTP not received" }).summary.match.verdict).toBe("possibly_related");
    expect(run([row()], { issueText: "notifications broken" }).summary.match.reasons[0]).toMatch(/no report time given/);
    expect(run([row()], { reportedAt: REPORT, issueText: "On my iPhone the video does not play" }).summary.match).toMatchObject({ verdict: "unlikely_related", device: { platformMismatch: true } });
    expect(run([], { reportedAt: REPORT, issueText: "app crashes" }).summary.match.verdict).toBe("no_errors_found");
    const d = run([], { reportedAt: REPORT, issueText: "videos keep buffering, no internet error" }, { appErrors: [appErr()] });
    expect(d.summary.match).toMatchObject({ verdict: "likely_related", bestCandidate: { source: "app exception log", types: ["network"], confidence: "certain" } });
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
    expect(old.summary.window.from).toBe("2026-08-18T00:00:00.000Z");
  });
});
