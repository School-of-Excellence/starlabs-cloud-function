/**
 * Segment Board rules on the server: which automated segments a participant belongs to.
 *
 * Same results as STARLABS' Segment Board, which keeps its own copy for previews and filters:
 *   segment-board.facts.ts   `participant metadata` doc -> the values conditions compare
 *   segment-board.engine.ts  OPS / matches / autoList / canonModes
 * Change a rule or a data source in both places.
 *
 * Pure functions only (no Firestore), so they can be unit-tested with plain objects.
 */

/** The only `participant metadata` fields the conditions read. A write that leaves these alone can't move anyone. */
const RULE_FIELDS = [
  "name", "customerstatus", "activejourney", "lastcompletedjourney", "lastsubscribedjourney",
  "currentjourneyonboarded", "participantmode", "financialstatus", "dateofbirth",
  "activeproduct", "consumedproducts", "unconsumedproducts",
];

const CUSTOMER_STATUS = {
  "active": "ACTIVE", "non active": "NON_ACTIVE", "discontinued": "DISCONTINUED", "late": "LATE", "banned": "BANNED",
};
const FINANCE_STATUS = {
  "regular": "REGULAR", "defaulted": "DEFAULTED", "locked": "LOCKED", "discontinued": "DISCONTINUED",
  "late": "LATE", "banned": "BANNED", "fully paid": "FULLY_PAID",
};

function statusOf(value, map) {
  const s = String(value ?? "").trim().toLowerCase();
  if (!s || s === "none" || s === "null") return "NO_STATUS";
  return map[s] ?? null; // an unexpected value matches no option
}

/** The main journey, picked by customer status; any other status has no journey. */
function journeyIdOf(d) {
  const s = String(d.customerstatus ?? "").toLowerCase();
  if (s === "active") return d.activejourney ?? null;
  if (s === "non active") return d.lastcompletedjourney ?? null;
  if (s === "discontinued") return d.lastsubscribedjourney ?? null;
  return null;
}

function countIds(ids) {
  const out = {};
  if (Array.isArray(ids)) for (const id of ids) if (typeof id === "string") out[id] = (out[id] || 0) + 1;
  return out;
}

// The board works out ages on a browser clock in India; functions run in UTC, so shift both dates to IST.
const IST_MS = 5.5 * 60 * 60 * 1000;
function ageFrom(dob, now) {
  const d = dob?.toDate ? dob.toDate() : dob instanceof Date ? dob : null;
  if (!d || isNaN(d.getTime())) return null;
  const b = new Date(d.getTime() + IST_MS), n = new Date(now.getTime() + IST_MS);
  let age = n.getUTCFullYear() - b.getUTCFullYear();
  if (n.getUTCMonth() < b.getUTCMonth() || (n.getUTCMonth() === b.getUTCMonth() && n.getUTCDate() < b.getUTCDate())) age--;
  return age;
}

const modeKey = (v) => String(v).trim().toLowerCase().replace(/\s+/g, " ").replace(/ mode$/, "");

/** participantmode -> the `modes` name it means (ignoring case, spaces and a missing " Mode"); empty -> NO_MODE. */
function modeOf(raw, modeNames) {
  if (raw == null || !String(raw).trim()) return "NO_MODE";
  const hit = modeNames.filter((n) => modeKey(n) === modeKey(raw)).pop();
  return hit ?? String(raw).trim();
}

/** One `participant metadata` doc -> the values the conditions compare. */
function toFacts(d, { now = new Date(), modeNames = [] } = {}) {
  return {
    journeyId: journeyIdOf(d),
    onboardingStatus: d.currentjourneyonboarded === true ? "ONBOARDED" : "YTO_NEW",
    participantMode: modeOf(d.participantmode, modeNames),
    customerStatus: statusOf(d.customerstatus, CUSTOMER_STATUS),
    financeStatus: statusOf(d.financialstatus, FINANCE_STATUS),
    upCount: 0, // counted from consumedProducts over the condition's picked products
    cpmCount: 0,
    age: ageFrom(d.dateofbirth, now),
    ongoingProducts: Array.isArray(d.activeproduct) ? d.activeproduct : [],
    consumedProducts: countIds(d.consumedproducts),
    unconsumedProducts: countIds(d.unconsumedproducts),
  };
}

const keysOf = (v) => (Array.isArray(v) ? v : Object.keys(v || {}).filter((k) => v[k] > 0));
function cmpCount(v, x) {
  const n = (v && v[x.product]) || 0;
  return x.op === "eq" ? n === x.n : x.op === "lte" ? n <= x.n : n >= x.n;
}
const OPS = {
  eq: (v, x) => v === x,
  in: (v, x) => x.includes(v),
  gte: (v, x) => typeof v === "number" && v >= x,
  lte: (v, x) => typeof v === "number" && v <= x,
  between: (v, x) => typeof v === "number" && v >= x[0] && v <= x[1],
  isEmpty: (v) => !v || keysOf(v).length === 0,
  notEmpty: (v) => !!v && keysOf(v).length > 0,
  hasAny: (v, x) => !!v && keysOf(v).some((i) => x.includes(i)),
  equals: (v, x) => { const k = keysOf(v); return k.length === x.length && x.every((i) => k.includes(i)); },
  countFor: (v, x) => cmpCount(v, x),
  counts: (v, x) => (x.mode === "any" ? x.items.some((i) => cmpCount(v, i)) : x.items.every((i) => cmpCount(v, i))),
};

function matches(node, facts) {
  if (Array.isArray(node)) return node.every((c) => matches(c, facts)); // stored rule = plain condition list
  if (node.all) return node.all.every((c) => matches(c, facts));
  if (node.any) return node.any.some((c) => matches(c, facts));
  const op = OPS[node.op];
  if (!op) throw new Error(`unknown condition operator: ${JSON.stringify(node).slice(0, 200)}`);
  const value = node.products ? node.products.reduce((a, id) => a + (facts.consumedProducts[id] || 0), 0) : facts[node.field];
  return op(value, node.value);
}

/** Does this automated segment's journey setting and conditions fit the participant? */
function segmentFits(segment, facts) {
  const journeys = segment.journeys || [];
  if (journeys.length && !journeys.includes(facts.journeyId)) return false;
  return matches(segment.rule || [], facts);
}

/** Segments that place people: not archived, not retired by the id migration, not inactive. */
function activeSegments(segments) {
  const live = segments.filter((s) => !s.archived && !s.migratedto && (s.status || "active") !== "inactive");
  return { auto: live.filter((s) => s.mode === "auto"), manual: live.filter((s) => s.mode === "manual") };
}

/**
 * The automated segment ids one participant belongs in.
 * doc null = no such participant; a doc without `name` is left out, as on the board (its query orders by name).
 * inManual = already in an active manual segment, which keeps them out of every automated one.
 */
function wantedSegments(autoSegments, doc, { inManual = false, now, modeNames } = {}) {
  if (!doc || doc.name === undefined || inManual) return [];
  const facts = toFacts(doc, { now, modeNames });
  return autoSegments.filter((s) => segmentFits(s, facts)).map((s) => s.id);
}

/** A stable text of the fields the conditions read, to tell whether a write could move anyone. */
function ruleFieldsKey(d) {
  if (!d) return "";
  const plain = (v) => (v === undefined ? "__missing__" : v?.toMillis ? v.toMillis() : v?.path ?? v);
  return JSON.stringify(RULE_FIELDS.map((f) => plain(d[f])));
}

const usesMode = (segments) => JSON.stringify(segments.map((s) => s.rule || [])).includes("\"participantMode\"");

module.exports = { RULE_FIELDS, toFacts, matches, segmentFits, activeSegments, wantedSegments, ruleFieldsKey, usesMode };
