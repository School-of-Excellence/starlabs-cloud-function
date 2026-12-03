/* global describe, test, expect */
/**
 * T12 (2026-12-02): envelope.toDay is the IST calendar day (UTC+5:30). Every tool headline date goes through it
 * (calendar / crashes / events local day(), appointment, communication, content, finance, forms, mode,
 * profileAuthentication, purchase, videoAsk). Before: the UTC slice showed 00:00–05:29 IST as the day before.
 */
const { installFirebaseMocks, requireFresh } = require("./helpers/fake-firestore");
installFirebaseMocks();
const toDay = (v) => requireFresh("envelope").toDay(v);

describe("toDay -> IST day", () => {
  test("ticket scenario: IST midnight stored as 18:30 UTC the day before -> the IST day", () => {
    expect(toDay("2026-12-04T18:30:00.000Z")).toBe("2026-12-05"); // UTC slice said 2026-12-04
  });
  test("boundaries: 18:29:59 UTC is still the same day; 23:59 UTC is the next day", () => {
    expect(toDay("2026-12-04T18:29:59.999Z")).toBe("2026-12-04");
    expect(toDay("2026-12-04T23:59:00.000Z")).toBe("2026-12-05");
    expect(toDay("2026-12-31T19:00:00.000Z")).toBe("2027-01-01"); // year rollover
  });
  test("Firestore Timestamp, Date and a date-only string keep their day", () => {
    expect(toDay({ toDate: () => new Date("2026-12-04T18:30:00.000Z") })).toBe("2026-12-05");
    expect(toDay(new Date("2026-06-01T00:00:00.000Z"))).toBe("2026-06-01");
    expect(toDay("2026-12-05")).toBe("2026-12-05");
  });
  test("null / undefined / empty / invalid -> null", () => {
    expect(toDay(null)).toBeNull();
    expect(toDay(undefined)).toBeNull();
    expect(toDay("")).toBeNull();
    expect(toDay("not a date")).toBeNull();
  });
});
