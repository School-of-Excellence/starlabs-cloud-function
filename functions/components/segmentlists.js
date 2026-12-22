/**
 * Segment lists (`segmentboardlist`) that follow the participants by themselves.
 *
 *   segmentListsOnParticipant  a `participant metadata` doc changes -> that one person is re-checked
 *   segmentListsNightly        00:30 IST -> everyone is re-checked (birthdays, anything missed)
 *
 * The app's Home reads these lists live: a person in no segment, or in two, sees "not configured". So leaving one
 * list and joining another is always one transaction, and lists are changed with add / remove, never overwritten.
 * Manual segments' lists are never written: STARLABS' Segment Board owns them. Rules: ./segmentrules.js
 */
const admin = require("firebase-admin");
const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { RULE_FIELDS, activeSegments, wantedSegments, ruleFieldsKey, usesMode } = require("./segmentrules");

const CONFIG = "segmentboardconfig";
const LISTS = "segmentboardlist";
const PARTICIPANTS = "participant metadata";

/** Active segments, plus the `modes` names when a condition uses the participant mode. */
async function loadRules(db) {
  const snap = await db.collection(CONFIG).get();
  const { auto, manual } = activeSegments(snap.docs.map((d) => ({ ...d.data(), id: d.id })));
  let modeNames = [];
  if (usesMode(auto)) {
    const modes = await db.collection("modes").get();
    modeNames = modes.docs.map((m) => String(m.data().mode ?? m.id).trim()).filter(Boolean);
  }
  return { auto, manual, modeNames };
}

/** What has to change for one person, given the lists that hold them now. */
function planMoves(rules, doc, currentIds, now) {
  const inManual = rules.manual.some((s) => currentIds.has(s.id));
  const wanted = new Set(wantedSegments(rules.auto, doc, { inManual, now, modeNames: rules.modeNames }));
  return {
    add: rules.auto.filter((s) => wanted.has(s.id) && !currentIds.has(s.id)),
    remove: rules.auto.filter((s) => !wanted.has(s.id) && currentIds.has(s.id)),
  };
}

/**
 * Put one person in the right automated lists. The person and their lists are read inside the transaction, so a late
 * or repeated event works from today's data, not from what it was sent.
 */
async function syncPerson(db, profileid, rules, now = new Date()) {
  const { FieldValue } = admin.firestore;
  return db.runTransaction(async (tx) => {
    const person = await tx.get(db.collection(PARTICIPANTS).doc(profileid));
    const holding = await tx.get(db.collection(LISTS).where("profilelist", "array-contains", profileid));
    const moves = planMoves(rules, person.exists ? person.data() : null, new Set(holding.docs.map((d) => d.id)), now);
    for (const s of moves.remove) {
      tx.update(db.collection(LISTS).doc(s.id), { profilelist: FieldValue.arrayRemove(profileid), lastupdated: FieldValue.serverTimestamp() });
    }
    for (const s of moves.add) {
      tx.set(db.collection(LISTS).doc(s.id), {
        segmentid: s.id, segmentname: s.name, profilelist: FieldValue.arrayUnion(profileid), lastupdated: FieldValue.serverTimestamp(),
      }, { merge: true });
    }
    return { added: moves.add.map((s) => s.id), removed: moves.remove.map((s) => s.id) };
  });
}

/** Everyone whose lists are wrong right now. Reads only; also finds list members who are no longer participants. */
async function findWrong(db, rules, now = new Date()) {
  const [people, lists] = await Promise.all([
    db.collection(PARTICIPANTS).select(...RULE_FIELDS).get(),
    db.collection(LISTS).get(),
  ]);
  const holding = new Map(); // profileid -> Set(list ids)
  for (const l of lists.docs) {
    for (const pid of l.data().profilelist || []) {
      if (!holding.has(pid)) holding.set(pid, new Set());
      holding.get(pid).add(l.id);
    }
  }
  const docs = new Map(people.docs.map((d) => [d.id, d.data()]));
  const wrong = [];
  for (const pid of new Set([...docs.keys(), ...holding.keys()])) {
    const moves = planMoves(rules, docs.get(pid) || null, holding.get(pid) || new Set(), now);
    if (moves.add.length || moves.remove.length) wrong.push({ pid, add: moves.add.map((s) => s.id), remove: moves.remove.map((s) => s.id) });
  }
  const built = new Set(lists.docs.map((d) => d.id));
  return { checked: docs.size, wrong, unbuilt: rules.auto.filter((s) => !built.has(s.id)) };
}

exports.segmentListsOnParticipant = onDocumentWritten("participant metadata/{profileid}", async (event) => {
  const before = event.data?.before?.data(), after = event.data?.after?.data();
  if (ruleFieldsKey(before) === ruleFieldsKey(after)) return; // nothing a condition reads has changed
  const { profileid } = event.params, db = admin.firestore();
  const { added, removed } = await syncPerson(db, profileid, await loadRules(db));
  if (added.length || removed.length) console.log("segment lists: moved", JSON.stringify({ profileid, added, removed }));
});

exports.segmentListsNightly = onSchedule(
  { schedule: "30 00 * * *", timeZone: "Asia/Kolkata", region: "asia-south1", timeoutSeconds: 1800, memory: "512MiB" },
  async () => {
    const db = admin.firestore(), rules = await loadRules(db);
    const { checked, wrong, unbuilt } = await findWrong(db, rules);
    for (const s of unbuilt) { // a segment no one has refreshed yet: create() never touches a list made meanwhile
      await db.collection(LISTS).doc(s.id).create({
        segmentid: s.id, segmentname: s.name, profilelist: [], lastupdated: admin.firestore.FieldValue.serverTimestamp(),
      }).catch((e) => { if (e?.code !== 6) throw e; });
    }
    let moved = 0, failed = 0;
    for (const { pid } of wrong) { // one at a time: the same few list docs are written again and again
      try {
        const r = await syncPerson(db, pid, rules);
        if (r.added.length || r.removed.length) moved++;
      } catch (e) {
        failed++;
        console.error("segment lists nightly: couldn't move", pid, e?.message || e);
      }
    }
    console.log("segment lists nightly:", JSON.stringify({ checked, wrong: wrong.length, moved, failed, newlists: unbuilt.length }));
  },
);

// for tests and the dry-run script
exports.core = { loadRules, planMoves, syncPerson, findWrong };
