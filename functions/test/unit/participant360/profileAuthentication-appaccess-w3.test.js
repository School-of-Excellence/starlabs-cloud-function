/* global describe, test, expect */
/**
 * profileAuthentication tool fix W3 (#12018, 2026-12-03): summary.appAccess = the Flutter app gates on profile_data
 * (home.dart:265-268 block / enable -> logout; :500-508 profileverified -> verification screen). Read-only mirror;
 * the Flutter app is not changed. Pure projection only. No real project is touched.
 */
const { installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");
installFirebaseMocks();

const NOW = new Date("2026-12-03T06:00:00.000Z");
const PA = () => requireFresh("tools/profileAuthentication");
const run = (profile) => PA().project({ profile, auth: null }, { now: NOW }).data.summary;
const base = { profileid: "P", name: "Dr R", email: "r@example.com", created: ts("2025-01-15T09:00:00Z") };

describe("appAccessOf", () => {
  test("ticket scenario: app 'not functional' after reinstall because the profile is blocked -> logsOut, headline says so", () => {
    const s = run({ ...base, block: true, enable: true, profileverified: true });
    expect(s.appAccess).toEqual({ block: true, enable: true, profileverified: true, logsOut: true, verificationScreen: false, blockers: ["blocked"] });
    expect(s.headline).toContain("APP LOGS OUT (blocked)");
  });

  test("enable false -> disabled, logsOut", () => {
    expect(run({ ...base, block: false, enable: false, profileverified: true }).appAccess).toMatchObject({ logsOut: true, blockers: ["disabled"] });
  });

  test("not verified -> verification screen, not a logout", () => {
    const s = run({ ...base, block: false, enable: true, profileverified: false });
    expect(s.appAccess).toMatchObject({ logsOut: false, verificationScreen: true, blockers: ["profile_not_verified"] });
    expect(s.headline).toContain("profile not verified");
    expect(s.headline).not.toContain("LOGS OUT");
  });

  test("regression: healthy profile -> no blockers, headline unchanged", () => {
    const s = run({ ...base, block: false, enable: true, profileverified: true });
    expect(s.appAccess).toMatchObject({ logsOut: false, verificationScreen: false, blockers: [] });
    expect(s.headline).not.toMatch(/LOGS OUT|not verified/);
  });

  test("missing fields: enable missing does NOT log out (only false does); profileverified missing -> verification screen", () => {
    expect(run({ ...base }).appAccess).toEqual({ block: null, enable: null, profileverified: null, logsOut: false, verificationScreen: true, blockers: ["profile_not_verified"] });
  });

  test("conflicting / odd values: strings are not booleans (the app compares == true / == false)", () => {
    expect(run({ ...base, block: "true", enable: "false", profileverified: "true" }).appAccess).toMatchObject({ logsOut: false, verificationScreen: true });
  });

  test("blocked AND disabled AND unverified -> all three blockers; headline lists the logout reasons only", () => {
    const s = run({ ...base, block: true, enable: false, profileverified: false });
    expect(s.appAccess.blockers).toEqual(["blocked", "disabled", "profile_not_verified"]);
    expect(s.headline).toContain("APP LOGS OUT (blocked, disabled)");
  });

  test("no profile -> appAccess null; appAccessOf(null) never throws", () => {
    expect(PA().project({ profile: null }, { now: NOW }).data.summary.appAccess).toBeNull();
    expect(PA().appAccessOf(null)).toMatchObject({ logsOut: false, verificationScreen: true });
  });
});
