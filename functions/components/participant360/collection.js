/**
 * participant360/collection.js — the ONLY file in this module allowed to touch Firestore handles.
 *
 * Frozen allow-list of collections with the database each one lives in. Collection names with
 * spaces and the multi-database split exist only here; no tool file names a collection directly
 * and no tool accepts a free-text collection/path argument.
 *
 * Databases:
 *   default  — StarLabs (fir-sample-aae4a)
 *   forms    — named database "firestore-forms" (form submissions written by the Flutter app)
 *   watson   — the Watson finance project, opened as a secondary admin app from the WATSON_SERVICE_ACCOUNT secret,
 *              or keyless with WATSON_PROJECT_ID (the function identity; see watsonDb). Neither set => Watson
 *              reads are skipped.
 *
 * There is deliberately NO "atc" branch. `firestore-atc` / atc_* collections are off-limits for
 * anything automated (operator rule) — adding a branch here is a review-blocking change.
 */
const admin = require("firebase-admin");
const { getFirestore } = require("firebase-admin/firestore");
const { defineSecret, defineString } = require("firebase-functions/params");

/** Declared here, listed in index.js onRequest({ secrets }); .value() is only readable inside a request. */
const WATSON_SERVICE_ACCOUNT = defineSecret("WATSON_SERVICE_ACCOUNT");
/** Watson project id for the keyless connection (.env.<project>), e.g. watson-test-19. Empty = not used. */
const WATSON_PROJECT_ID = defineString("WATSON_PROJECT_ID", { default: "" });

if (!admin.apps.length) admin.initializeApp();

const WATSON_APP_NAME = "watson";
let _default = null;
let _forms = null;
let _watson = null;
let _watsonUnavailable = null;

/** GCP project id: 6-30 chars, lowercase letters / digits / hyphens, starts with a letter. */
const PROJECT_ID_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;

/** How the Watson app was opened: "service account key" | "function identity" | null. */
let _watsonAuth = null;

/**
 * Watson Firestore, opened as a secondary admin app (read-only use). Two ways, first that is configured wins:
 *   1. WATSON_SERVICE_ACCOUNT secret (key JSON);
 *   2. WATSON_PROJECT_ID param, NO key: the function's own identity (Application Default Credentials — the
 *      runtime service account). Works when that account has roles/datastore.viewer on the Watson project
 *      (operator, 2026-11-23: the permission is already granted). A missing permission shows up on the first read
 *      (PERMISSION_DENIED), which finance reports and then answers from participant metadata.
 */
function watsonDb() {
  if (_watson) return _watson;
  if (_watsonUnavailable) return null;
  let raw = null;
  try { raw = WATSON_SERVICE_ACCOUNT.value(); } catch { raw = null; }
  let projectId = "";
  try { projectId = String(WATSON_PROJECT_ID.value() || "").trim(); } catch { projectId = ""; }
  if (!raw && !projectId) {
    _watsonUnavailable = "Watson not configured (no WATSON_SERVICE_ACCOUNT secret, no WATSON_PROJECT_ID)";
    console.warn("[participant360] " + _watsonUnavailable + " — finance/systemBilling use participant metadata / return empty");
    return null;
  }
  if (!raw && !PROJECT_ID_RE.test(projectId)) {
    _watsonUnavailable = "WATSON_PROJECT_ID is not a valid project id";
    console.error("[participant360] " + _watsonUnavailable);
    return null;
  }
  try {
    const existing = admin.apps.find((a) => a && a.name === WATSON_APP_NAME);
    const app = existing || (raw
      ? admin.initializeApp({ credential: admin.credential.cert(JSON.parse(raw)) }, WATSON_APP_NAME)
      // no credential -> Application Default Credentials (the function's runtime service account)
      : admin.initializeApp({ projectId }, WATSON_APP_NAME));
    _watsonAuth = raw ? "service account key" : "function identity";
    _watson = getFirestore(app);
    return _watson;
  } catch (err) {
    _watsonUnavailable = (raw ? "WATSON_SERVICE_ACCOUNT invalid: " : "Watson app init failed: ") + err.message;
    console.error("[participant360] " + _watsonUnavailable);
    return null;
  }
}

/** -> { auth, unavailable } for reporting (summary.watson). */
function watsonConnection() {
  watsonDb();
  return { auth: _watsonAuth, unavailable: _watsonUnavailable };
}

/** Firestore instance for a registry entry, or null when that database is unavailable. */
function dbFor(entry) {
  switch (entry.db) {
    case "forms":
      if (!_forms) _forms = getFirestore("firestore-forms");
      return _forms;
    case "watson":
      return watsonDb();
    default:
      if (!_default) _default = getFirestore();
      return _default;
  }
}

/** CollectionReference for a registry entry, or null when its database is unavailable. */
function col(entry) {
  const db = dbFor(entry);
  return db ? db.collection(entry.name) : null;
}

/** Runs a query built by `build(colRef)`; returns [] when the database is unavailable. */
async function docsOf(entry, build = (c) => c) {
  const c = col(entry);
  if (!c) return [];
  const snap = await build(c).get();
  return snap.docs.map((d) => ({ id: d.id, _path: d.ref.path, ...d.data() }));
}

/** Single document by id; null when missing or database unavailable. */
async function docById(entry, id) {
  const c = col(entry);
  if (!c || !id) return null;
  const snap = await c.doc(String(id)).get();
  return snap.exists ? { id: snap.id, _path: snap.ref.path, ...snap.data() } : null;
}

/**
 * Batch-resolve DocumentReferences (or "collection/id" paths on the default db) in one getAll().
 * @returns {Map<string, object|null>} path -> {id, ...data} | null
 */
async function getAllByRef(refs) {
  const byPath = new Map();
  for (const r of refs) {
    if (!r) continue;
    if (typeof r === "string") {
      if (!byPath.has(r)) byPath.set(r, dbFor(C.PROFILE).doc(r));
    } else if (r.path && !byPath.has(r.path)) {
      byPath.set(r.path, r);
    }
  }
  const out = new Map();
  if (byPath.size === 0) return out;
  const paths = [...byPath.keys()];
  const snaps = await dbFor(C.PROFILE).getAll(...byPath.values());
  snaps.forEach((s, i) => out.set(paths[i], s.exists ? { id: s.id, _path: s.ref.path, ...s.data() } : null));
  return out;
}

const C = Object.freeze({
  // identity / access
  PROFILE: { db: "default", name: "profile_data" },
  USER_DATA: { db: "default", name: "user_data" },
  NEW_USER_DATA: { db: "default", name: "new_user_data" },
  USERS_ROLES: { db: "default", name: "users_roles" },
  EIS_ROLES: { db: "default", name: "eisroles" },
  DASHBOARD: { db: "default", name: "dashboard" },
  FCM_TOKEN: { db: "default", name: "FCM_token" },
  APP_EXCEPTION_LOG: { db: "default", name: "app exception log" }, // Dart errors from the Flutter app (AppServices.logException)
  CLIENT_ISSUE: { db: "default", name: "clientissue" }, // support tickets — crashes reads only issueno / reporteddate / issue / category
  EMAIL_OTPS: { db: "default", name: "emailOTPs" },
  TIMELINE_LOG: { db: "default", name: "timeline log" },
  AUDIT_LOG: { db: "default", name: "firestore_audit_log" },

  // projection
  PMD: { db: "default", name: "participant metadata" },
  PMD_EXCEPTION: { db: "default", name: "participantmetadata exception" },

  // journey / products
  PJP: { db: "default", name: "participantjourneyproduct" },
  PSP: { db: "default", name: "participantsproduct" },
  JOURNEY: { db: "default", name: "journey" },
  PRODUCTS: { db: "default", name: "products" },
  PACKAGE: { db: "default", name: "package" },
  DELIVERY_SEQUENCE: { db: "default", name: "participantdeliverysequence" },
  DELIVERABLES: { db: "default", name: "deliverables" },
  PRODUCT_TO_SEQUENCE: { db: "default", name: "productToDeliverySequence" },
  MODES: { db: "default", name: "modes" },
  HOME_WIDGETS: { db: "default", name: "eiflixhomewidgets" },
  PRODUCT_MODE_CONFIG: { db: "default", name: "product mode config" },
  PARTICIPANT_PLANNING: { db: "default", name: "participantplanning" },
  WORKSHOP_CALENDAR: { db: "default", name: "workshopcampaigncalendar" },
  NEW_USER_TAGS: { db: "default", name: "newusertags" },
  TIER: { db: "default", name: "tier" },
  SERIES: { db: "default", name: "series" },
  BIG_AGGREGATE_LEVEL: { db: "default", name: "big aggregate level" },
  BIG_LEVEL: { db: "default", name: "biglevel" },
  SALES_LEADS: { db: "default", name: "salesleads" }, // purchase reads ONLY initialpaymentapproved
  BUFFERMIX: { db: "default", name: "buffermix archive" }, // master curated playlists
  SOLAR_VOICE_PLAYLIST: { db: "default", name: "solar voice playlist" },
  CONTENT_URLS: { db: "default", name: "content_urls" },
  SOLAR_VOICE_AUDIOS: { db: "default", name: "solar voice audios" },
  PARTICIPANT_CONTENT_ANALYTICS: { db: "default", name: "participant content analytics" }, // all-time rollup, doc id = profileid

  // scheduling
  APPOINTMENTS: { db: "default", name: "appointments" },
  APPOINTMENT_TYPE: { db: "default", name: "appointmenttype" },
  OPENVIDU_ROOM: { db: "default", name: "openviduroom" },

  // queue (token level only — never expands into ATC)
  QUEUE_TOKEN: { db: "default", name: "queue_token" },
  QUEUE_STAGE_LOG: { db: "default", name: "queue stage log" },
  QUEUE_ACTIVITY_LOG: { db: "default", name: "queue activity log" },
  QUEUE_GENERATION: { db: "default", name: "queue generation" },
  QUEUE_VARIATION: { db: "default", name: "queue variation" },
  LIVE_ASSIGNMENT: { db: "default", name: "live assignment" },
  QUEUE_PLANNER: { db: "default", name: "cohorts queue planner" },

  // events
  EVENT_REQUEST: { db: "default", name: "event participation request" },
  EVENT_COLLECTION: { db: "default", name: "event collection" },
  ARENA_EVENTS: { db: "default", name: "arena events" },
  EVENT_ZONES: { db: "default", name: "event zones" },
  ETICKET: { db: "default", name: "e-ticket eligibility" },
  ETICKET_LOG: { db: "default", name: "arena e-ticket log" }, // QR scans at the venue (qr-scanner): profileid, eventref, logdate = recorded attendance
  BIG_INVITATION: { db: "default", name: "biginvitation" },
  ARENA_PARTICIPANT: { db: "default", name: "arena participant" },
  BIG_COHORTS: { db: "default", name: "big cohorts" }, // event eligibility cohortid -> participantidlist[]

  // communication
  WATI_LOGS: { db: "default", name: "wati logs" },
  EMAIL_LOGS: { db: "default", name: "email logs" },
  EMAIL_ARCHIVE: { db: "default", name: "email archive" },
  NOTIFICATION_RECORD: { db: "default", name: "notificationrecord" },
  NOTIFICATIONS: { db: "default", name: "notifications" }, // notifications/{uid}/logs/{id}

  // content / recommendation
  CONTENT_ANALYTICS: { db: "default", name: "content analytics" },
  RECOMMENDED_PLAYLIST: { db: "default", name: "recommended mix playlist" },
  PROCEDURE_RECOMMEND: { db: "default", name: "procedure_recommend" },
  PROCEDURES: { db: "default", name: "procedures" },
  EPISODES: { db: "default", name: "episodes" },
  PARTICIPANT_WORKSHOP: { db: "default", name: "participant workshop" },
  TIER_ACCESS: { db: "default", name: "tier access config" },

  // videoask / evolution
  PARTICIPANT_VIDEOASK: { db: "default", name: "participantvideoask" },
  ARENA_VIDEOASK: { db: "default", name: "arenavideoask" },
  LIVE_EVOLUTION: { db: "default", name: "liveevolutionmapping" },
  EVOLUTION_VIDEO: { db: "default", name: "evolutionmappingvideo" },
  AEL_LEVELS: { db: "default", name: "accelerated evolution level" },
  PARTICIPANT_AEL: { db: "default", name: "participant AEL" },
  WISHLIST_LOG: { db: "default", name: "evolutionwishlistlog" },

  // forms (named database)
  FORMS_BY_CLIENT: { db: "forms", name: "formsByClient" },
  QUIZ_BY_CLIENTS: { db: "default", name: "quizbyclients" },

  // finance (Watson project)
  W_PARTICIPANTS: { db: "watson", name: "Participants" },
  W_PURCHASES: { db: "watson", name: "ParticipantPurchases" },
  W_PAYMENTS: { db: "watson", name: "ParticipantPayments" },
  W_SCHEDULE: { db: "watson", name: "Payment Schedule" },
});

/**
 * Keys that must never leave through a tool: the dead Tier-C derived fields on profile_data and
 * everything `atcdata_to_pmd` copies into participant metadata from the ATC database.
 */
const HIDDEN_KEYS = Object.freeze([
  "currentjourney",
  "currentjourneystatus",
  "currentproductstatus",
  "atc",
  "atcdata",
  "atc_alpha",
  "atcsummary",
  "atcstatus",
  "atcmodeltobiglevel",
  "mapatcmodeltobiglevel",
]);

function stripHidden(obj) {
  if (!obj || typeof obj !== "object") return obj;
  const out = { ...obj };
  for (const k of Object.keys(out)) {
    if (HIDDEN_KEYS.includes(k) || /^atc/i.test(k)) delete out[k];
  }
  return out;
}

module.exports = { C, col, dbFor, docsOf, docById, getAllByRef, stripHidden, HIDDEN_KEYS, admin, WATSON_SERVICE_ACCOUNT, WATSON_PROJECT_ID, watsonConnection };
