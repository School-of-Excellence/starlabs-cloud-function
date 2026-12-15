// view_as.js — "View as participant" sign-in passes (full access).
//
// viewAsToken (onCall)
//   in:  { profileid }                      — the participant to view (profile_data doc id)
//   out: { token, uid, profileid, name }    — a Firebase custom token for THAT participant's uid
//
// Who can call it: only a signed-in user whose role doc (profile_data.role_ref) has admin: true.
// The same check STARLABS uses for roles (authguard.service.ts getRoles: profile_data where
// user_ref == user_data/<uid>, then role_ref).
//
// What the token does: the Breakthroughs app (the browser viewer in the Segment Board, or the installed app
// after scanning the board's QR code; there is no way in from inside the app) signs in with it and runs as the
// participant, with the real app logic and FULL ACCESS: every change made in that session is saved to the
// participant's account. The token carries the developer claim `viewer: true`, which the app reads to show
// the "Viewing as" bar and to keep this device off the participant's push and call tokens. `viewerBy`
// records the admin's uid inside the token (not stored anywhere).
//
// History: the first version (2026-12-06) was read-only, with Firestore/Storage rules refusing writes from
// `viewer` tokens. That was removed on 2026-12-07 at the user's request; no rules use the claim now.
// Not logged on purpose: the user decided on 2026-12-06, and again for production on 2026-12-15, that
// viewing needs no log.
"use strict";

const admin = require("firebase-admin");
const { onCall, HttpsError } = require("firebase-functions/v2/https");

// profile_data.user_ref is normally a DocumentReference to user_data/<uid>. Older docs may hold the
// path or the bare uid as a string, so accept those too.
function uidFromUserRef(userRef) {
  if (!userRef) return null;
  if (typeof userRef === "string") {
    const last = userRef.split("/").filter(Boolean).pop();
    return last || null;
  }
  if (typeof userRef.id === "string" && userRef.id) return userRef.id;
  return null;
}

async function isAdminUid(db, uid) {
  const userRef = db.collection("user_data").doc(uid);
  const profiles = await db.collection("profile_data").where("user_ref", "==", userRef).limit(1).get();
  if (profiles.empty) return false;
  const roleRef = profiles.docs[0].get("role_ref");
  if (!roleRef || typeof roleRef.get !== "function") return false;
  const role = await roleRef.get();
  return role.exists && role.get("admin") === true;
}

async function viewAsTokenCore({ callerUid, callerClaims, profileid }, { db, auth }) {
  if (!callerUid) throw new HttpsError("unauthenticated", "Sign-in required.");
  if (callerClaims && callerClaims.viewer === true) {
    throw new HttpsError("permission-denied", "A View-as session can't start another one. Exit first.");
  }
  if (typeof profileid !== "string" || !profileid.trim() || profileid.includes("/")) {
    throw new HttpsError("invalid-argument", "profileid must be a profile_data document id.");
  }
  if (!(await isAdminUid(db, callerUid))) {
    throw new HttpsError("permission-denied", "Only admins can use View as participant.");
  }

  const profile = await db.collection("profile_data").doc(profileid.trim()).get();
  if (!profile.exists) throw new HttpsError("not-found", "No participant with that profile id.");

  const uid = uidFromUserRef(profile.get("user_ref"));
  if (!uid) throw new HttpsError("failed-precondition", "This participant has no app login yet.");
  try {
    await auth.getUser(uid);
  } catch (err) {
    if (err && err.code === "auth/user-not-found") {
      throw new HttpsError("failed-precondition", "This participant has no app login yet.");
    }
    throw err;
  }

  const token = await auth.createCustomToken(uid, { viewer: true, viewerBy: callerUid });
  return { token, uid, profileid: profile.id, name: profile.get("name") || "" };
}

exports.viewAsToken = onCall(async (request) => {
  return viewAsTokenCore(
    {
      callerUid: request.auth && request.auth.uid,
      callerClaims: request.auth && request.auth.token,
      profileid: request.data && request.data.profileid,
    },
    { db: admin.firestore(), auth: admin.auth() }
  );
});

// exported for unit tests
exports.viewAsTokenCore = viewAsTokenCore;
exports.uidFromUserRef = uidFromUserRef;
exports.isAdminUid = isAdminUid;
