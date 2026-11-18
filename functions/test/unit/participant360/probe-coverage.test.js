/* global describe, test, expect, jest, __dirname */
/**
 * probe-lib --coverage: how many native crashes the crashes tool can tie to a participant WITHOUT a user id —
 * registered devices (FCM_token) × fingerprint ambiguity among crashing installs (Crashlytics BigQuery export).
 */
const path = require("path");
const lib = require(path.join(__dirname, "../../../scripts/participant360/probe-lib.js"));

const NOW = new Date("2026-11-18T10:00:00.000Z");
const ref = (id) => ({ path: `profile_data/${id}`, id });
const day = (iso) => ({ toDate: () => new Date(iso) });

describe("arguments", () => {
  test("--coverage only for probe-all; --days validated", () => {
    expect(lib.parseArgs(["--coverage", "--days", "60"], { multiTool: true })).toMatchObject({ coverage: true, days: 60, key: null });
    expect(() => lib.parseArgs(["--coverage"])).toThrow(/unknown argument/);
    expect(() => lib.parseArgs(["--coverage", "--days", "0"], { multiTool: true })).toThrow(/--days/);
    expect(lib.parseArgs(["P1"], { multiTool: true })).toMatchObject({ coverage: false, days: 30 });
  });
});

describe("fingerprintUniqueness", () => {
  test("bands like the crashes tool: 1 install high, 2-3 medium, 4+ low; realtime/batch overlap -> max", () => {
    const rows = [
      { model: "pixel 8 pro", os_version: "13", build_version: "121", installs: 1 },
      { model: "Pixel 8 Pro", os_version: "13", build_version: "121", installs: 1 }, // same fingerprint from the other table
      { model: "sm-a515f", os_version: "12", build_version: "121", installs: 2 },
      { model: "redmi note 12", os_version: "13", build_version: "121", installs: 5 },
      { model: "x", os_version: "1", build_version: "1", installs: 0 },
    ];
    const u = lib.fingerprintUniqueness(rows);
    expect(u).toMatchObject({ fingerprints: 3, uniqueFingerprints: 1, pctFingerprintsUnique: 33.3, crashingInstalls: 8,
      installsByConfidence: { high: 1, medium: 2, low: 5 }, pctInstallsByConfidence: { high: 12.5, medium: 25, low: 62.5 } });
    expect(u.mostShared.map((f) => f.installs)).toEqual([5, 2]);
    expect(lib.fingerprintUniqueness([])).toMatchObject({ fingerprints: 0, crashingInstalls: 0, pctFingerprintsUnique: null });
  });
  test("coverage SQL is a single read-only SELECT over the window, no user fields", () => {
    const sql = lib.coverageSql("starlabs-test.firebase_crashlytics.t");
    expect(sql.trim()).toMatch(/^SELECT/);
    expect(sql).toMatch(/event_timestamp >= @since/);
    expect(sql).toMatch(/COUNT\(DISTINCT installation_uuid\)/);
    expect(sql).not.toMatch(/user\.|;/);
  });
});

describe("deviceCoverage", () => {
  const fcm = [
    { profile_ref: ref("A"), device_os: "android", deviceinfo: { model: "Pixel 8 Pro" }, current_version: "1.0.110.121", last_modified: day("2026-11-10T00:00:00Z") },
    { profile_ref: ref("A"), device_os: "android", deviceinfo: { model: "Pixel 6" }, last_modified: day("2025-01-01T00:00:00Z") },
    { profile_ref: ref("B"), device_os: "ios", deviceinfo: { utsname: { machine: "iPhone15,2" } }, current_version: "1.0.110.121", last_modified: day("2026-06-01T00:00:00Z") },
    { profile_ref: ref("C"), device_os: "android", deviceinfo: {} },             // registered, no model (old app version)
    { profile_ref: ref("Z"), device_os: "android", deviceinfo: { model: "X" } }, // not an active participant
    { profile_ref: "profile_data/D", device_os: "android", deviceinfo: { model: "SM-A515F" }, last_modified: "2026-11-01T00:00:00Z" },
  ];
  test("per active participant: registered / has a model / seen recently / OS; inactive ones ignored", () => {
    expect(lib.deviceCoverage(["A", "B", "C", "D", "E"], fcm, NOW)).toEqual({
      activeParticipants: 5, withRegisteredDevice: 4, pctWithRegisteredDevice: 80, withDeviceModel: 3,
      pctWithDeviceModel: 60, withAppVersion: 2, withDeviceSeenLast90d: 2, pctWithDeviceSeenLast90d: 40,
      byOs: { android: 3, ios: 1 }, noDevice: 1,
    });
  });
  test("estimate = device coverage × uniqueness bands", () => {
    const e = lib.coverageEstimate({ pctWithDeviceModel: 80 }, { pctInstallsByConfidence: { high: 75, medium: 20, low: 5 } });
    expect(e).toMatchObject({ pctHigh: 60, pctMedium: 16, pctLow: 4, pctNoMatchNoDevice: 20 });
    expect(lib.coverageEstimate({ pctWithDeviceModel: 80 }, null)).toMatchObject({ pctHigh: null, pctNoMatchNoDevice: 20 });
  });
});

describe("runCoverage + summary", () => {
  const readers = { readActiveIds: async () => ["A", "B"], readDevices: async () => [{ profile_ref: ref("A"), device_os: "android", deviceinfo: { model: "Pixel 8 Pro" } }] };
  test("Firestore only (no tables): device coverage, Crashlytics not measured", async () => {
    const rep = await lib.runCoverage({ ...readers, bq: null, tables: [], now: NOW });
    expect(rep).toMatchObject({ mode: "coverage", deviceCoverage: { activeParticipants: 2, withDeviceModel: 1 }, fingerprintUniqueness: null, crashlytics: { ran: false } });
    expect(lib.coverageSummary(rep)).toMatch(/Crashlytics: not measured/);
  });
  test("with tables: one parameterised query per table through the read-only guard; a failing table is reported", async () => {
    const inner = { query: jest.fn(async (req) => (req.query.includes("bad") ? Promise.reject(new Error("Access Denied")) : [[{ model: "pixel 8 pro", os_version: "13", build_version: "121", installs: 1 }]])) };
    const bq = lib.readOnlyBigQuery(inner);
    const rep = await lib.runCoverage({ ...readers, bq, tables: ["starlabs-test.ds.good", "starlabs-test.ds.bad"], days: 30, now: NOW });
    expect(inner.query.mock.calls[0][0]).toMatchObject({ params: { since: new Date("2026-10-19T10:00:00.000Z") }, maximumBytesBilled: String(2 * 1024 ** 3) });
    expect(rep.crashlytics).toMatchObject({ ran: true, errors: [{ table: "starlabs-test.ds.bad", message: "Access Denied" }] });
    expect(rep.fingerprintUniqueness).toMatchObject({ crashingInstalls: 1, pctInstallsByConfidence: { high: 100 } });
    expect(rep.estimate).toMatchObject({ pctHigh: 50, pctNoMatchNoDevice: 50 });
    const text = lib.coverageSummary(rep);
    expect(text).toMatch(/Active participants: 2/);
    expect(text).toMatch(/high 100% · medium 0% · low 0%/);
    expect(text).toMatch(/Estimate — native crashes attributable: high 50%/);
    expect(text).toMatch(/table errors: starlabs-test\.ds\.bad: Access Denied/);
  });
});
