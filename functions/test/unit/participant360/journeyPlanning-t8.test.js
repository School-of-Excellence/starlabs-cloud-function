/* global describe, test, expect */
/**
 * journeyPlanning tool fix T8 (2026-12-02):
 *   - the Flutter app records a finished playlist under `completed` (AppServices.dart:1481-1566); Angular under
 *     `completedplaylist` (manage-recommended-playlist-component.ts:579). Both are read -> playlistCompleted.
 *   - headline days are IST (a plan edited 24 Aug 20:00 UTC was edited on 25 Aug in India).
 * Pure projection only. No real project is touched.
 */
const { installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");
installFirebaseMocks();

const ref = (p) => ({ path: p, id: p.split("/").pop() });
const NOW = new Date("2026-08-26T06:00:00.000Z");
const JP = () => requireFresh("tools/journeyPlanning");
const SV = ref("solar voice playlist/sv1");

describe("playlistCompletedOf", () => {
  test("ticket scenario: Flutter marked the playlist done under `completed` -> true", () => {
    expect(JP().playlistCompletedOf({ playlist: SV, completed: [ref("solar voice playlist/sv1")] }, "solar voice playlist/sv1")).toBe(true);
  });
  test("Angular `completedplaylist` still counts (regression); another playlist id does not", () => {
    expect(JP().playlistCompletedOf({ completedplaylist: [ref("solar voice playlist/sv1")] }, "solar voice playlist/sv1")).toBe(true);
    expect(JP().playlistCompletedOf({ completed: [ref("solar voice playlist/other")] }, "solar voice playlist/sv1")).toBe(false);
  });
  test("missing / null / non-array keys and a missing playlist path -> false", () => {
    expect(JP().playlistCompletedOf({}, "solar voice playlist/sv1")).toBe(false);
    expect(JP().playlistCompletedOf(null, "solar voice playlist/sv1")).toBe(false);
    expect(JP().playlistCompletedOf({ completed: "sv1", completedplaylist: null }, "solar voice playlist/sv1")).toBe(false);
    expect(JP().playlistCompletedOf({ completed: [ref("solar voice playlist/sv1")] }, null)).toBe(false);
  });
});

describe("projection", () => {
  const raw = (entry, lasteditedon = ts("2026-08-24T20:00:00Z")) => ({
    psps: [], sequence: null, templates: [], progress: [],
    plans: [{ id: "P_08_2026", profileid: "P", lasteditedon, solarvoice: [entry] }],
    names: new Map([["solar voice playlist/sv1", { name: "Morning Walk" }]]),
  });
  test("entry carries both keys and playlistCompleted", () => {
    const d = JP().project(raw({ playlist: SV, completedcontent: [ref("solar voice audios/a1")], completed: [SV] }), { now: NOW }).data;
    expect(d.items[0].content.solarvoice[0]).toMatchObject({ completedcontent: 1, completedplaylist: 0, completed: 1, playlistCompleted: true });
  });
  test("headline uses the IST day of lasteditedon", () => {
    const d = JP().project(raw({ playlist: SV }), { now: NOW }).data;
    expect(d.summary.headline).toContain("Plan last updated 2026-08-25");
  });
});
