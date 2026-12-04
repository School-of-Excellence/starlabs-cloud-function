/**
 * communication — every WhatsApp (WATI), email (Postmark), push (FCM) and in-app message sent to the
 * participant, with delivery status where the system records it.
 *
 * Reads:
 *   wati logs          — keyed by WhatsApp number (waId / number), NOT profileid  -> matched on phone digits
 *   email archive      — one doc per email sent (profileid ARRAY -> array-contains, plus == for old string docs, #11988;
 *                        subject, broadcastname, date, sent/delivery/open flags)
 *   email logs         — one row per Postmark EVENT (profileid, emailarchiveid, RecordType Open|Delivery|"", msgstatus, time)
 *   notificationrecord — push audit; profileid[] array-contains                     -> matched on profileid
 *   notifications/{uid}/logs — in-app inbox, subcollection keyed by Firebase uid    -> matched on uid
 *   FCM_token          — devices (profile_ref == profile_data/{profileid})
 *   wati archive       — C1: one doc per WhatsApp send (profileid[] array-contains): her status from sent[] / failed[] /
 *                        communicationhold[] (numbers stored WITHOUT country code; numbermap number -> profileid)
 *   supportdesk/{uid}/messages — C2: "Broadcast in Breakthroughs" (Angular participants-analytics / participant-intelligence)
 *   clientissue/{ticket}/messages — C2: support chat replies on her tickets (clientid = profileid)
 *   email archive by address — C3: rows with no profileid (sign-up OTP: profileid [null]) matched on emailid[]
 *   coverage           — C4: known sends that are NOT recorded anywhere (so "nothing on record" is never "nothing sent")
 *   replies            — C5: the participant's own messages, item.direction "inbound" (status "received"): WhatsApp
 *                        messages she sent (wati logs eventType "message"), her support ticket chat messages, her replies
 *                        in the Breakthroughs chat (supportdesk). Email replies are never captured (no inbound handler).
 * Statuses beyond sent/failed (delivered / read / opened / clicked) exist only where a provider
 * webhook writes them back; they are read if present and never invented.
 */
const { C, col, docsOf } = require("../collection");
const { emailArchiveOf } = require("../bigCheck");
const {
  withFilter, envelope, emptyEnvelope, parseOptions,
  toIso, refId, normalizeStatus, plural, newestFirst, sinceFilter, tally, tallyText,
toDay,
} = require("../envelope");

/**
 * C4 (2026-12-04): sends found in the Angular + Cloud Functions code that leave no record this tool can read
 * (read-only code survey). Listed so a reply never says "nothing was sent" when the send simply isn't recorded.
 */
const COVERAGE = Object.freeze({
  notRecorded: Object.freeze([
    { what: "workshop progress messages (workshop / engagement / new-user dashboards, recommended playlists, participant intelligence)", channel: "email + whatsapp", where: "CF workshopprogressmessage(v2): direct Postmark, raw WATI call, no archive" },
    { what: "workshop Q&A push", channel: "push", where: "CF workshopQandA: direct FCM, no notificationrecord / inbox" },
    { what: "welcome email after sign-up verification", channel: "email", where: "CF verifyEmailOTPNewUsers: direct Postmark (archive call commented out)" },
    { what: "studio chat push (dynamic studio)", channel: "push", where: "Angular sendPushMessage: legacy FCM API from the browser, no record (API retired — likely not delivered)" },
    { what: "evolution wishlist email to family contacts", channel: "email", where: "CF evolutionFamilyWishlistOnWrite: direct Postmark" },
    { what: "manual messages by staff (wa.me / mailto links, copied Zoom links, copied phone / email)", channel: "whatsapp / email", where: "outside the system" },
  ]),
  partlyRecorded: Object.freeze([
    { what: "workshop enrolment, workshop auto-messages, EiFlix ads, welcome WhatsApp", channel: "whatsapp", where: "raw call to the eventwati WATI server — only in wati logs if that server's webhook is set" },
    { what: "B!G assignment updates", channel: "whatsapp", where: "CF updateBigParticipantsAssignment: raw WATI call, no archive" },
  ]),
  notSentAtAll: Object.freeze(["e-ticket approval (no trigger on arena e-ticket)"]),
  // C5: where the participant's REPLIES are (and are not) recorded
  replies: Object.freeze([
    { channel: "email", recorded: "never", where: "no inbound email handler — replies land in the sender mailbox (support / starlabs addresses), outside the system" },
    { channel: "whatsapp", recorded: "partly", where: "CF watiResponseCapture stores her messages in wati logs (eventType message) by phone only; it can fail before saving when her latest wati archive has no sent[] list (automated sends), so a missing reply is not proof she did not reply" },
    { channel: "supportChat", recorded: "yes", where: "clientissue/{ticket}/messages (sender_profileid = her)" },
    { channel: "inApp", recorded: "yes", where: "supportdesk/{uid}/messages (sender_uid = her uid)" },
  ]),
  note: "absence of a message here is not proof it was not sent when the topic is in notRecorded / partlyRecorded",
});

const first = (...vals) => vals.find((v) => v != null && v !== "") ?? null;
const digits = (s) => String(s || "").replace(/\D/g, "");

/** C5: a WhatsApp message the participant sent (WATI webhook eventType "message", owner not true). */
const isWatiInbound = (d) => normalizeStatus(first(d.eventType, d.eventtype, "")) === "message" && d.owner !== true;

function watiStatus(d) {
  // C5: WATI posts statusString (Sent / Delivered / Read / Failed) and eventType (templateMessageSent_v2,
  // sentMessageDELIVERED_v2, sentMessageREAD_v2, …) — read both, not only status / eventtype
  const s = normalizeStatus(first(d.status, d.statusString, d.eventType, d.eventtype, d.event, d.laststatus, ""));
  if (/read|seen/.test(s)) return "read";
  if (/deliver/.test(s)) return "delivered";
  if (/fail|error|undeliver/.test(s) || d.failed === true) return "failed";
  return "sent";
}

function emailStatus(d) {
  const s = normalizeStatus(first(d.status, d.recordtype, d.event, ""));
  if (/click/.test(s) || d.clicked === true) return "clicked";
  if (/open/.test(s) || d.opened === true) return "opened";
  if (/bounce|fail|error|reject/.test(s) || d.failed === true) return "failed";
  if (/deliver/.test(s)) return "delivered";
  return "sent";
}

function projectWati(d) {
  if (isWatiInbound(d)) {
    return {
      kind: "whatsapp", direction: "inbound", id: d.id, title: "Participant message", message: first(d.text, d.message), messageType: d.type ?? null,
      broadcastname: null, sentAt: toIso(first(d.created, d.timestamp, d.date)), status: "received", statusAt: null,
      totalSent: null, totalFailed: null, landingpage: null,
    };
  }
  return {
    kind: "whatsapp", id: d.id, title: first(d.templateName, d.template_name, d.template, d.broadcastname), message: first(d.text, d.message),
    broadcastname: first(d.broadcastname, d.broadcastName), sentAt: toIso(first(d.sentAt, d.created, d.timestamp, d.date)),
    status: watiStatus(d), statusAt: toIso(first(d.statusAt, d.updated, d.timestamp)),
    totalSent: d.totalSent ?? null, totalFailed: d.totalFailed ?? null, landingpage: null,
  };
}

const EMAIL_RANK = { sent: 0, delivered: 1, opened: 2, clicked: 3, failed: 4 };

/** One email = one `email archive` doc; its `email logs` events (by emailarchiveid) refine status + statusAt. */
function projectEmail(d, events = []) {
  const mine = events.filter((e) => e.emailarchiveid === d.id || (d.postmark_msgid && e.postmark_msgid === d.postmark_msgid));
  let status = emailStatus(d);
  if (d.open === true) status = "opened";
  else if (d.delivery === true && status === "sent") status = "delivered";
  let statusAt = null;
  for (const e of mine) {
    const s = emailStatus({ status: first(e.msgstatus, e.RecordType) });
    if ((EMAIL_RANK[s] ?? 0) >= (EMAIL_RANK[status] ?? 0)) { status = s; statusAt = toIso(first(e.time, e.ReceivedAt)) ?? statusAt; }
  }
  return {
    kind: "email", id: d.id, title: first(d.subject, d.broadcastname, d.templatename, d.templateid), message: null,
    broadcastname: first(d.broadcastname), emailid: first(d.emailid, d.email, d.to, d.Recipient), sentAt: toIso(first(d.date, d.sentAt, d.created, d.time, d.ReceivedAt)),
    status, statusAt, templateid: first(d.templateid, d.postmarktemplateid), events: mine.length,
    matchedBy: d._matchedBy ?? "profileid", createdby: d.createdby ?? null, attachments: Array.isArray(d.attachments) ? d.attachments.map((a) => (typeof a === "string" ? a : a?.name ?? a?.filename ?? null)).filter(Boolean) : [],
  };
}

/** Fallback when there is no archive row: group raw Postmark events by message. */
function emailsFromEvents(events) {
  const byMsg = new Map();
  for (const e of events) {
    const k = e.emailarchiveid || e.postmark_msgid || e.MessageID || e.id;
    if (!byMsg.has(k)) byMsg.set(k, { id: k, templateid: e.templateid, Recipient: e.Recipient, email: e.email, time: e.time, ReceivedAt: e.ReceivedAt, postmark_msgid: e.postmark_msgid, status: "sent" });
  }
  return [...byMsg.values()].map((d) => projectEmail(d, events));
}

function projectPush(d, profileid) {
  // starlabs-test notificationrecord: profilesuccess[] / profilefailed[] (profile ids) + appFCM*/webFCM*/voip* device-level lists
  const arr = (v) => (Array.isArray(v) ? v : []);
  const ok = [...arr(d.profilesuccess), ...arr(d.FCMsuccess), ...arr(d.fcmsuccess), ...arr(d.appFCMSuccess), ...arr(d.webFCMSuccess)];
  const bad = [...arr(d.profilefailed), ...arr(d.FCMfailed), ...arr(d.fcmfailed), ...arr(d.appFCMFailed), ...arr(d.webFCMFailed), ...arr(d.failedlist)];
  const mine = (a) => a.filter((x) => (typeof x === "string" ? x === profileid : refId(x?.profileid ?? x?.profile_ref ?? x) === profileid)).length;
  const hasProfileLists = arr(d.profilesuccess).length || arr(d.profilefailed).length;
  const failedForMe = hasProfileLists ? mine(arr(d.profilefailed)) > 0 && mine(arr(d.profilesuccess)) === 0 : bad.length ? mine(bad) > 0 : d.success === false;
  return {
    kind: "push", id: d.id, title: d.title ?? null, message: d.message ?? null, broadcastname: null,
    sentAt: toIso(d.date), status: failedForMe ? "failed" : "sent", statusAt: null,
    fcmSuccess: ok.length ? mine(ok) : (d.success === true ? 1 : 0), fcmFailed: bad.length ? mine(bad) : (d.success === false ? 1 : 0),
    notificationtype: d.notificationtype ?? null, landingpage: d.landingpage ?? null,
  };
}

function projectInApp(d) {
  return {
    kind: "inApp", id: d.id, title: d.title ?? null, subtitle: d.subtitle ?? null, message: d.message ?? null,
    sentAt: toIso(d.date), status: d.seen === true || d.read === true ? "seen" : "unseen", statusAt: toIso(first(d.seenAt, d.readAt)),
    type: d.type ?? null, sticky: d.sticky === true, notificationimage: d.notificationimage ?? null, landingpage: d.landingpage ?? null,
  };
}

/** C1: her status in one wati archive doc (held / sent / failed / pending / unknown). */
function watiArchiveStatus(d, profileid, phone) {
  const arr = (v) => (Array.isArray(v) ? v : []);
  if (arr(d.communicationhold).map(String).includes(profileid)) return "held";
  const map = d.numbermap && typeof d.numbermap === "object" ? d.numbermap : {};
  const mine = new Set(Object.keys(map).filter((n) => refId(map[n]) === profileid || map[n] === profileid).map(digits));
  if (phone) for (const n of arr(d.numbers)) { const x = digits(n); if (x.length >= 8 && (phone === x || phone.endsWith(x))) mine.add(x); }
  const hit = (list) => arr(list).some((n) => { const x = digits(n); return x && [...mine].some((m) => m && (x === m || x.endsWith(m) || m.endsWith(x))); });
  if (hit(d.failed)) return "failed";
  if (hit(d.sent)) return "sent";
  const st = normalizeStatus(d.status);
  if (["created", "queued", "scheduled"].includes(st)) return "pending";
  if (st === "sent" && !Array.isArray(d.sent) && !Array.isArray(d.failed)) return "sent"; // automated helper: sent at create
  return "unknown";
}

function projectWatiArchive(d, profileid, phone) {
  return {
    kind: "whatsapp", source: "wati archive", id: d.id, title: first(d.watitemplateid, d.templateData?.elementName, d.broadcastname), message: null,
    broadcastname: first(d.broadcastname), sentAt: toIso(first(d.sentAt, d.date, d.queuedAt)), status: watiArchiveStatus(d, profileid, phone),
    archiveStatus: d.status ?? null, statusAt: null, workshopTitle: d.workshopTitle ?? null, type: d.type ?? null, landingpage: null,
  };
}

/** C2: a "Broadcast in Breakthroughs" message (supportdesk/{uid}/messages) sent by staff; C5: or her reply (sender_uid = uid). */
function projectSupportDesk(d, uid) {
  if (uid && d.sender_uid === uid) {
    return { kind: "inApp", direction: "inbound", source: "supportdesk", id: d.id, title: "Participant message", message: d.message ?? null,
      sentAt: toIso(first(d.time, d.date)), status: "received", statusAt: null, buttonlink: null, landingpage: null };
  }
  const read = Array.isArray(d.read_by) && d.read_by.includes("user");
  return {
    kind: "inApp", source: "supportdesk", id: d.id, title: "Breakthroughs message", message: d.message ?? null,
    sentAt: toIso(first(d.time, d.date)), status: read ? "seen" : "unseen", statusAt: null, buttonlink: d.buttonlink ?? null, landingpage: null,
  };
}

/** C2: a staff reply in a support ticket chat (clientissue/{ticket}/messages); C5: or her own message. */
function projectTicketMessage(m, ticket, profileid) {
  if (profileid && m.sender_profileid === profileid) {
    return { kind: "supportChat", direction: "inbound", source: "clientissue messages", id: m.id, title: `Ticket ${ticket.issueno ?? ticket.id}`, message: m.message ?? null,
      sentAt: toIso(first(m.time, m.date)), status: "received", statusAt: null, ticketid: ticket.id, issueno: ticket.issueno ?? null, landingpage: null };
  }
  return {
    kind: "supportChat", source: "clientissue messages", id: m.id, title: `Ticket ${ticket.issueno ?? ticket.id}`, message: m.message ?? null,
    sentAt: toIso(first(m.time, m.date)), status: "sent", statusAt: null, ticketid: ticket.id, issueno: ticket.issueno ?? null, landingpage: null,
  };
}

function projectDevice(d) {
  return { FCM_id: d.FCM_id ? String(d.FCM_id).slice(0, 8) + "…" : null, device_os: d.device_os ?? null, active: d.active === true, last_modified: toIso(d.last_modified) };
}

/** Pure projection. raw = { wati[], emailArchive[], emailEvents[], email[] (legacy per-message rows), push[], inApp[], devices[], profileid } */
function project(raw, opts = {}) {
  const { limit, since, now } = parseOptions(opts);
  const channel = opts.channel ? String(opts.channel) : null;
  const events = raw.emailEvents || [];
  const emails = (raw.emailArchive || []).length ? raw.emailArchive.map((d) => projectEmail(d, events)) : (raw.email || []).length ? raw.email.map((d) => projectEmail(d, events)) : emailsFromEvents(events);
  const phone = digits(raw.phone);
  const all = newestFirst([
    ...(raw.wati || []).map((d) => ({ ...projectWati(d), source: "wati logs" })), ...(raw.watiArchive || []).map((d) => projectWatiArchive(d, raw.profileid, phone)),
    ...emails,
    ...(raw.push || []).map((d) => projectPush(d, raw.profileid)), ...(raw.inApp || []).map(projectInApp),
    ...(raw.supportDesk || []).map((d) => projectSupportDesk(d, raw.uid)),
    ...(raw.ticketMessages || []).map(({ m, t }) => projectTicketMessage(m, t, raw.profileid)),
  ], "sentAt").map((i) => ({ ...i, direction: i.direction ?? "outbound" }));
  // C5: sends vs her replies — "last sent" / sent counts use sends only
  const out = all.filter((i) => i.direction === "outbound"), inbound = all.filter((i) => i.direction === "inbound");
  let items = channel ? all.filter((i) => i.kind === channel) : all;
  const total = items.length;
  items = sinceFilter(items, "sentAt", since).slice(0, limit);
  const devices = (raw.devices || []).map(projectDevice);
  const byKind = tally(all, "kind"), byStatus = tally(all, "status");
  const lastFailed = out.find((i) => i.status === "failed") || null;
  return envelope({
    now,
    summary: {
      headline: all.length
        ? `${plural(all.length, "message")} (${tallyText(byKind)}); status: ${tallyText(byStatus)}` + (out[0] ? ` · last ${out[0].kind} "${out[0].title || ""}" on ${toDay(out[0].sentAt)}` : "") +
          (inbound.length ? ` · ${plural(inbound.length, "message")} from her (last ${inbound[0].kind} on ${toDay(inbound[0].sentAt)}; email replies never captured)` : "") + ` · ${devices.filter((d) => d.active).length} active device(s)`
        : "No communication on record for this profile.",
      lastSentAt: out[0]?.sentAt ?? null, lastChannel: out[0]?.kind ?? null, lastTitle: out[0]?.title ?? null, lastFailedAt: lastFailed?.sentAt ?? null,
      // C5: her own messages (WhatsApp, support chat, Breakthroughs chat); email replies are never captured
      replies: { total: inbound.length, byKind: tally(inbound, "kind"), lastAt: inbound[0]?.sentAt ?? null, lastKind: inbound[0]?.kind ?? null },
      activeDevices: devices.filter((d) => d.active).length, devices,
      // C1: wati logs = provider webhook events (by phone), wati archive = the send itself (by profileid) — same send can show in both
      whatsappSources: { watiLogs: all.filter((i) => i.source === "wati logs").length, watiArchive: all.filter((i) => i.source === "wati archive").length },
      // C3: emails found only by address (no profileid on the archive row, e.g. sign-up OTP)
      emailsMatchedByAddress: emails.filter((e) => e.matchedBy === "email").length,
      coverage: COVERAGE,
    },
    counts: {
      total, whatsapp: byKind.whatsapp || 0, email: byKind.email || 0, push: byKind.push || 0, inApp: byKind.inApp || 0,
      sent: out.filter((i) => i.status !== "failed").length, inbound: inbound.length, delivered: byStatus.delivered || 0, read: byStatus.read || 0, opened: byStatus.opened || 0, clicked: byStatus.clicked || 0,
      // in-app: seen + unseen (seen was not counted before, so the status counts did not add up)
      failed: byStatus.failed || 0, seen: byStatus.seen || 0, unseen: byStatus.unseen || 0,
      supportChat: byKind.supportChat || 0, held: byStatus.held || 0, pending: byStatus.pending || 0,
    },
    items,
  });
}

async function load(profileid, opts = {}, ctx = {}) {
  const p = ctx.participant || {};
  const phone = digits(p.phone);
  const profileRef = col(C.PROFILE).doc(profileid);
  const safe = (q) => q.catch(() => []);
  const emails = p.email ? [...new Set([String(p.email), String(p.email).toLowerCase()])] : [];
  const [wati, emailData, push, devices, inApp, watiArchive, supportDesk, tickets, archiveByEmail] = await Promise.all([
    phone ? Promise.all([
      docsOf(C.WATI_LOGS, (c) => c.where("waId", "==", phone)),
      docsOf(C.WATI_LOGS, (c) => c.where("number", "==", phone)),
    ]).then(([a, b]) => { const s = new Set(); return [...a, ...b].filter((x) => (s.has(x.id) ? false : s.add(x.id))); }) : [],
    Promise.all([
      emailArchiveOf(profileid),
      docsOf(C.EMAIL_LOGS, (c) => c.where("profileid", "==", profileid)).catch(() => []),
      p.email ? docsOf(C.EMAIL_LOGS, (c) => c.where("email", "==", p.email)).catch(() => []) : [],
    ]).then(([archive, byPid, byEmail]) => { const s = new Set(); return { archive, events: [...byPid, ...byEmail].filter((x) => (s.has(x.id) ? false : s.add(x.id))) }; }),
    docsOf(C.NOTIFICATION_RECORD, (c) => c.where("profileid", "array-contains", profileid).orderBy("date", "desc").limit(200)).catch(() => docsOf(C.NOTIFICATION_RECORD, (c) => c.where("profileid", "array-contains", profileid))),
    Promise.all([
      docsOf(C.FCM_TOKEN, (c) => c.where("profile_ref", "==", profileRef)),
      p.uid ? docsOf(C.FCM_TOKEN, (c) => c.where("uid", "==", p.uid)) : [],
    ]).then(([a, b]) => { const s = new Set(); return [...a, ...b].filter((x) => (s.has(x.id) ? false : s.add(x.id))); }),
    p.uid ? col(C.NOTIFICATIONS).doc(p.uid).collection("logs").orderBy("date", "desc").limit(200).get().then((s) => s.docs.map((d) => ({ id: d.id, ...d.data() }))).catch(() => []) : [],
    // C1: the sends themselves (profileid[]), newest first, capped
    safe(docsOf(C.WATI_ARCHIVE, (c) => c.where("profileid", "array-contains", profileid).orderBy("date", "desc").limit(200))
      .catch(() => docsOf(C.WATI_ARCHIVE, (c) => c.where("profileid", "array-contains", profileid).limit(200)))),
    // C2: Breakthroughs broadcasts in her support desk chat (staff messages only)
    p.uid ? col(C.SUPPORTDESK).doc(p.uid).collection("messages").orderBy("time", "desc").limit(200).get()
      .then((s) => s.docs.map((d) => ({ id: d.id, ...d.data() }))).catch(() => []) : [], // C5: her replies kept (direction inbound)
    // C2: her support tickets (clientid as string or profile ref)
    Promise.all([safe(docsOf(C.CLIENT_ISSUE, (c) => c.where("clientid", "==", profileid))), safe(docsOf(C.CLIENT_ISSUE, (c) => c.where("clientid", "==", profileRef)))])
      .then(([a, b]) => [...new Map([...a, ...b].map((t) => [t.id, t])).values()]),
    // C3: email archive rows by address (rows without her profileid)
    Promise.all(emails.map((e) => safe(docsOf(C.EMAIL_ARCHIVE, (c) => c.where("emailid", "array-contains", e))))).then((r) => r.flat()),
  ]);
  const recentTickets = [...tickets].sort((a, b) => String(toIso(b.reporteddate) || "").localeCompare(String(toIso(a.reporteddate) || ""))).slice(0, 20);
  const ticketMessages = (await Promise.all(recentTickets.map((t) => col(C.CLIENT_ISSUE).doc(t.id).collection("messages").orderBy("time", "desc").limit(50).get()
    .then((s) => s.docs.map((d) => ({ m: { id: d.id, ...d.data() }, t }))).catch(() => []))))
    .flat(); // C5: her own ticket messages kept (direction inbound)
  const { archive: byPid, events: emailEvents } = emailData;
  const seen = new Set(byPid.map((d) => d.id));
  const emailArchive = [...byPid, ...archiveByEmail.filter((d) => (seen.has(d.id) ? false : seen.add(d.id))).map((d) => ({ ...d, _matchedBy: "email" }))];
  if (!wati.length && !watiArchive.length && !emailArchive.length && !emailEvents.length && !push.length && !inApp.length && !supportDesk.length && !ticketMessages.length) {
    return emptyEnvelope("No communication on record for this profile (some sends are never recorded — see summary.coverage).", parseOptions(opts).now, { activeDevices: devices.filter((d) => d.active).length, devices: devices.map(projectDevice), coverage: COVERAGE });
  }
  return project({ wati, watiArchive, emailArchive, emailEvents, push, inApp, supportDesk, ticketMessages, devices, profileid, phone, uid: p.uid }, opts);
}

module.exports = Object.freeze({
  name: "communication",
  description: "Every WhatsApp (WATI), email, push notification, in-app message and support chat reply sent to the participant with status (sent | delivered | read | opened | clicked | failed | held (delivery on hold) | pending (queued / scheduled); in-app seen | unseen) and registered devices. WhatsApp from both wati logs (provider events by phone) and wati archive (the send itself, by profileid — same send can appear in both; item.source says which); in-app includes Breakthroughs broadcasts (supportdesk); supportChat = staff replies on her support tickets; emails also matched by address (sign-up OTP rows have no profileid, item.matchedBy). summary.coverage lists sends that are NEVER recorded (workshop progress messages, workshop Q&A push, welcome email, studio chat push, wishlist email, manual staff messages) and partly recorded ones — never say 'nothing was sent' about those topics. C5: the participant's own messages are items with direction 'inbound' (status received): WhatsApp messages she sent, her support ticket chat messages, her Breakthroughs chat replies; summary.replies counts them. Email replies are NEVER captured and WhatsApp replies can be lost (summary.coverage.replies) — never say 'she did not reply' from absence. Filter channel=whatsapp|email|push|inApp|supportChat.",
  input_schema: withFilter("channel", { type: "string", enum: ["whatsapp", "email", "push", "inApp", "supportChat"] }),
  sources: [C.WATI_LOGS.name, C.WATI_ARCHIVE.name, C.EMAIL_ARCHIVE.name, C.EMAIL_LOGS.name, C.NOTIFICATION_RECORD.name, C.NOTIFICATIONS.name, C.SUPPORTDESK.name, C.CLIENT_ISSUE.name, C.FCM_TOKEN.name],
  handler: (input, ctx = {}) => load(input.profileid, { ...input, now: ctx.now }, ctx),
  load, project, watiArchiveStatus, watiStatus, isWatiInbound, COVERAGE,
});
