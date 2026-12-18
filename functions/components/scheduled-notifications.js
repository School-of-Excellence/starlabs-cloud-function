// Scheduled notifications from StarLabs (savednotifications with schedule: true), sent by the existing 5-minute job
// appointmentremainder (appointment.js). Not a cloud function of its own.
//
// Fixed 2026-12-18 (operator-approved plan, starlabs-angular specs/plans/2026-12-18-scheduled-notifications.md):
//   · The job used to take only those due in the NEXT 5 minutes. One saved after the run that covered its time was
//     never sent (21 Aug: saved 17:38:36 for 17:40, still unsent), and the rest went out up to ~3 min early.
//     Now: everything due by now and not sent, up to CATCH_UP_MINUTES back. Never early; a late save or a failed run
//     is caught by the next run. Older than that is left alone (no surprise old sends); StarLabs shows it as missed
//     (ah-notification/schedule-status.ts, same 30 minutes).
//   · Each one is claimed in a transaction (schedule false, sent true) before its record is written, so two
//     overlapping runs never send it twice.
//   · The chosen apps (receivingapp) are passed on; they used to be dropped, so every scheduled send went to
//     Breakthroughs only.
// Same query fields as before (schedule ==, sent ==, scheduledat range), so the existing Firestore index covers it.

const admin = require("firebase-admin");
const commonService = require("./service");

const CATCH_UP_MINUTES = 30;

/** The scheduledat range a run sends: from CATCH_UP_MINUTES before `now` up to `now`. */
function dueWindow(now) {
  return { from: new Date(now.getTime() - CATCH_UP_MINUTES * 60 * 1000), to: now };
}

function toDate(value) {
  if (!value) return null;
  if (typeof value.toDate === "function") return value.toDate();
  return value instanceof Date ? value : new Date(value);
}

/** The notificationrecord fields for a saved notification (the record notifyMobileApp sends). */
function recordFor(notiData, profileID, serverTimestamp) {
  return {
    title: notiData["title"] || "",
    message: notiData["message"] || "",
    subtitle: notiData["subtitle"] || null,
    date: serverTimestamp(),
    landingpage: notiData["landingpage"] || null,
    logged: notiData["logged"] ? true : false,
    profileid: profileID,
    sticky: notiData["sticky"] || false,
    notificationtype: "ahupdate",
    notificationimage: notiData["notificationimage"] || null,
    metadata: notiData["metadata"] || {},
    receivingapp: notiData["receivingapp"] || null,
  };
}

/**
 * Sends every scheduled notification that is due. Returns how many were sent.
 * `deps` is for the unit test; the job passes nothing.
 */
async function sendDue(db, now, deps = {}) {
  const save = deps.save || commonService.saveNotificationRecord;
  const serverTimestamp = deps.serverTimestamp || (() => admin.firestore.FieldValue.serverTimestamp());
  const { from, to } = dueWindow(now);

  const notiSnap = await db.collection("savednotifications")
    .where("schedule", "==", true)
    .where("sent", "==", false)
    .where("scheduledat", ">=", from)
    .where("scheduledat", "<=", to)
    .get();
  console.log("Saved Notifications:", notiSnap.size);

  let sent = 0;
  for (const notiDoc of notiSnap.docs) {
    try {
      // Claim it: only if it is still scheduled, unsent, due, and has someone to send to (read again inside the
      // transaction, so a turn-off, a re-schedule or another run in the meantime wins).
      const claimed = await db.runTransaction(async (tx) => {
        const fresh = await tx.get(notiDoc.ref);
        const data = fresh.exists ? fresh.data() : null;
        if (!data || data["schedule"] !== true || data["sent"] === true) return null;
        const at = toDate(data["scheduledat"]);
        if (!at || at > to || at < from) return null;
        const profileID = (data["profiles"] || []).map((p) => p);
        if (!profileID.length) return null;   // nobody to send to: left as it is, as before
        tx.update(notiDoc.ref, { schedule: false, sent: true, sentat: serverTimestamp() });
        return { data, profileID };
      });
      if (!claimed) {
        console.log("Saved notification skipped (already taken, changed or no recipients):", notiDoc.id);
        continue;
      }
      await save(recordFor(claimed.data, claimed.profileID, serverTimestamp));
      sent++;
      console.log("Saved notification sent:", notiDoc.id);
    } catch (err) {
      console.log("Saved Notification Error:", notiDoc.id, err);
    }
  }
  return sent;
}

module.exports = { CATCH_UP_MINUTES, dueWindow, recordFor, sendDue };
