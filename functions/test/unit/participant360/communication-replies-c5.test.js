/* global describe, test, expect */
/**
 * communication tool fix C5 (2026-12-04): the participant's own messages (direction "inbound", status "received") —
 * WhatsApp messages she sent (wati logs eventType "message"), her support ticket chat messages, her Breakthroughs chat
 * replies — and WATI status read from statusString / eventType. Email replies are never captured (coverage.replies).
 * Fake Firestore only. No real project is touched.
 */
const { installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");
installFirebaseMocks();

const NOW = new Date("2026-12-04T06:00:00.000Z");
const CM = () => requireFresh("tools/communication");

describe("WATI status and inbound detection", () => {
  test("statusString / eventType are read (not only status)", () => {
    expect(CM().watiStatus({ statusString: "Delivered" })).toBe("delivered");
    expect(CM().watiStatus({ eventType: "sentMessageREAD_v2" })).toBe("read");
    expect(CM().watiStatus({ eventType: "templateMessageFailed" })).toBe("failed");
    expect(CM().watiStatus({ eventType: "templateMessageSent_v2" })).toBe("sent");
  });
  test("eventType message from the contact is inbound; owner true is not", () => {
    expect(CM().isWatiInbound({ eventType: "message", owner: false })).toBe(true);
    expect(CM().isWatiInbound({ eventType: "message" })).toBe(true);
    expect(CM().isWatiInbound({ eventType: "message", owner: true })).toBe(false);
    expect(CM().isWatiInbound({ eventType: "templateMessageSent_v2" })).toBe(false);
  });
});

describe("project: sends vs her replies", () => {
  const raw = () => ({
    profileid: "P", uid: "U1", phone: "919876543210",
    wati: [
      { id: "wsend", eventType: "templateMessageSent_v2", statusString: "Read", templateName: "workshop_reminder", created: ts("2026-12-03T05:00:00Z") },
      { id: "wreply", eventType: "message", owner: false, text: "Yes I will join", type: "text", created: ts("2026-12-03T07:00:00Z") },
    ],
    supportDesk: [{ id: "sreply", message: "Thank you", time: ts("2026-12-03T06:00:00Z"), sender_uid: "U1" }],
    ticketMessages: [
      { m: { id: "staff", message: "Fixed", time: ts("2026-12-02T05:00:00Z"), sender_profileid: "EIS1" }, t: { id: "T1", issueno: 12108 } },
      { m: { id: "mine", message: "Still not working", time: ts("2026-12-02T06:00:00Z"), sender_profileid: "P" }, t: { id: "T1", issueno: 12108 } },
    ],
  });

  test("her messages are inbound / received; sends keep their status", () => {
    const d = CM().project(raw(), { now: NOW }).data;
    const by = (id) => d.items.find((i) => i.id === id);
    expect(by("wreply")).toMatchObject({ kind: "whatsapp", direction: "inbound", status: "received", message: "Yes I will join", source: "wati logs" });
    expect(by("wsend")).toMatchObject({ direction: "outbound", status: "read" });
    expect(by("sreply")).toMatchObject({ kind: "inApp", direction: "inbound", status: "received" });
    expect(by("mine")).toMatchObject({ kind: "supportChat", direction: "inbound", status: "received", issueno: 12108 });
    expect(by("staff")).toMatchObject({ direction: "outbound", status: "sent" });
  });

  test("summary: replies counted apart; last sent / sent count use sends only; headline says email replies are not captured", () => {
    const d = CM().project(raw(), { now: NOW }).data;
    expect(d.summary.replies).toEqual({ total: 3, byKind: { whatsapp: 1, inApp: 1, supportChat: 1 }, lastAt: "2026-12-03T07:00:00.000Z", lastKind: "whatsapp" });
    expect(d.summary.lastTitle).toBe("workshop_reminder");
    expect(d.counts).toMatchObject({ inbound: 3, sent: 2 });
    expect(d.summary.headline).toMatch(/3 messages from her \(last whatsapp on 2026-12-03; email replies never captured\)/);
    expect(d.summary.coverage.replies.find((r) => r.channel === "email").recorded).toBe("never");
  });
});
