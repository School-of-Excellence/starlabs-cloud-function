/* global describe, test, expect */
/**
 * communication tool fixes C1–C4 (2026-12-04):
 *   C1 wati archive by profileid — her status from sent[] / failed[] / communicationhold[] (numbers without country code)
 *   C2 supportdesk/{uid}/messages (Breakthroughs broadcasts) + clientissue/{ticket}/messages (support chat replies)
 *   C3 email archive rows matched by address (sign-up OTP rows carry profileid [null]); datamodel (OTP) never returned
 *   C4 summary.coverage — sends that are never / partly recorded
 * Fake Firestore only. No real project is touched.
 */
const { makeFirestore, installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");
installFirebaseMocks();

const ref = (p) => ({ path: p, id: p.split("/").pop() });
const NOW = new Date("2026-12-04T06:00:00.000Z");
const CM = () => requireFresh("tools/communication");
const arch = (o = {}) => ({ id: "w1", profileid: ["P"], numbers: ["9876543210", "9123456789"], numbermap: { 9876543210: "P", 9123456789: "Q" }, watitemplateid: "workshop_reminder", broadcastname: "WS_04_12", date: ts("2026-12-03T10:00:00Z"), status: "sent", ...o });

describe("C1 wati archive status", () => {
  const st = (o) => CM().watiArchiveStatus(arch(o), "P", "919876543210");
  test("sent / failed lists (country code on one side only), hold, pending, legacy helper", () => {
    expect(st({ sent: ["919876543210"], failed: ["9123456789"] })).toBe("sent");
    expect(st({ sent: ["919123456789"], failed: ["9876543210"] })).toBe("failed");
    expect(st({ communicationhold: ["P"], sent: ["919876543210"] })).toBe("held");
    expect(st({ status: "queued" })).toBe("pending");
    expect(st({ status: "scheduled" })).toBe("pending");
    expect(st({})).toBe("sent"); // automated helper: status sent at create, no per-number lists
    expect(st({ sent: ["919123456789"] })).toBe("unknown");
  });
  test("projected as whatsapp items with source; both sources counted", () => {
    const d = CM().project({ profileid: "P", phone: "+91 98765 43210", wati: [{ id: "l1", waId: "919876543210", status: "read", timestamp: ts("2026-12-03T10:01:00Z") }], watiArchive: [arch({ sent: ["919876543210"] })] }, { now: NOW }).data;
    expect(d.items.find((i) => i.id === "w1")).toMatchObject({ kind: "whatsapp", source: "wati archive", title: "workshop_reminder", status: "sent", archiveStatus: "sent" });
    expect(d.items.find((i) => i.id === "l1").source).toBe("wati logs");
    expect(d.summary.whatsappSources).toEqual({ watiLogs: 1, watiArchive: 1 });
  });
});

describe("C2 in-app broadcasts and support chat", () => {
  test("supportdesk message seen when read_by has user; ticket replies are supportChat", () => {
    const d = CM().project({ profileid: "P",
      supportDesk: [{ id: "s1", message: "Your workshop starts tomorrow", time: ts("2026-12-02T05:00:00Z"), read_by: ["admin", "user"], buttonlink: "https://x" }],
      ticketMessages: [{ m: { id: "m1", message: "We have fixed your access", time: ts("2026-12-03T05:00:00Z") }, t: { id: "T1", issueno: 12108 } }] }, { now: NOW, channel: undefined }).data;
    expect(d.items.find((i) => i.id === "s1")).toMatchObject({ kind: "inApp", source: "supportdesk", status: "seen", buttonlink: "https://x" });
    expect(d.items.find((i) => i.id === "m1")).toMatchObject({ kind: "supportChat", title: "Ticket 12108", issueno: 12108 });
    expect(d.counts.supportChat).toBe(1);
  });
});

describe("C4 coverage", () => {
  test("always in the summary, also on the empty envelope", async () => {
    const d = CM().project({ profileid: "P", emailArchive: [{ id: "e1", subject: "Hi", date: ts("2026-12-01T05:00:00Z") }] }, { now: NOW }).data;
    expect(d.summary.coverage.notRecorded.map((x) => x.what).join(" ")).toMatch(/workshop progress messages.*workshop Q&A push.*welcome email/);
    installFirebaseMocks({ dbs: { default: makeFirestore({}) } });
    const e = (await CM().load("P", { now: NOW }, { participant: {} })).data;
    expect(e.summary.headline).toMatch(/some sends are never recorded/);
    expect(e.summary.coverage.partlyRecorded.length).toBeGreaterThan(0);
  });
});

describe("load (fake Firestore): C1 + C2 + C3", () => {
  test("archive by profileid, OTP email by address (no OTP leaked), supportdesk + ticket replies (own messages kept as inbound — C5)", async () => {
    const seed = {
      "wati archive": { w1: arch({ sent: ["919876543210"] }), w2: arch({ profileid: ["Q"] }) },
      "email archive": {
        e1: { profileid: ["P"], emailid: ["asha@x.com"], subject: "Receipt", date: ts("2026-12-01T05:00:00Z") },
        otp: { profileid: [null], emailid: ["asha@x.com"], subject: "Your OTP", datamodel: { otp: "482913" }, date: ts("2026-11-30T05:00:00Z") },
      },
      supportdesk: { U1: { uid: "U1" } },
      "supportdesk/U1/messages": { s1: { message: "Broadcast", time: ts("2026-12-02T05:00:00Z"), sender_uid: "ADMIN", read_by: ["admin"] }, s2: { message: "my reply", time: ts("2026-12-02T06:00:00Z"), sender_uid: "U1" } },
      clientissue: { T1: { clientid: ref("profile_data/P"), issueno: 12108, reporteddate: ts("2026-12-01T05:00:00Z") }, T2: { clientid: "Q", issueno: 1 } },
      "clientissue/T1/messages": { m1: { message: "staff reply", time: ts("2026-12-03T05:00:00Z"), sender_profileid: "EIS1" }, m2: { message: "her text", time: ts("2026-12-03T04:00:00Z"), sender_profileid: "P" } },
    };
    installFirebaseMocks({ dbs: { default: makeFirestore(seed) } });
    const d = (await CM().load("P", { now: NOW }, { participant: { phone: "919876543210", email: "asha@x.com", uid: "U1" } })).data;
    const ids = d.items.map((i) => i.id).sort();
    expect(ids).toEqual(["e1", "m1", "m2", "otp", "s1", "s2", "w1"]); // C5: her own messages kept as inbound
    expect(d.items.filter((i) => i.direction === "inbound").map((i) => i.id).sort()).toEqual(["m2", "s2"]);
    expect(d.items.find((i) => i.id === "otp").matchedBy).toBe("email");
    expect(d.summary.emailsMatchedByAddress).toBe(1);
    expect(JSON.stringify(d)).not.toContain("482913");
  });
});
