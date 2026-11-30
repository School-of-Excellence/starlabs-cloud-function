/**
 * participant360/program.js — the ONE rule for "which program is this" (B!G / LYL / CPM / FTM / uP! / other).
 * Shared by purchase (journeyFamily, programCheck), finance (Watson purchase label) and bigCheck. Pure, no Firestore.
 *
 * 1. journey.atcmodel — the program the app itself uses: "B!G" | "LYL" | "uP!" | "CPM" | other models (CI,
 *    Expanding Horizon, SLD, A&H ATC). The B!G screens pick participants with journey where atcmodel == "B!G"
 *    (big-cohorts.component.ts:108); the coach health dashboard tiers on it (health-score.engine normalizeTier).
 * 2. Else the journey NAME (the journey doc's `type` is DFU | NDFU | "Eco system", not the program).
 * First match wins; anything else is "other". Watson purchases carry only a free-text label -> programOfLabel.
 */
const ATCMODEL_FAMILY = Object.freeze({ "b!g": "BiG", big: "BiG", lyl: "LYL", "up!": "uP", up: "uP", cpm: "CPM", ftm: "FTM" });
const JOURNEY_FAMILIES = Object.freeze([
  { family: "BiG", re: /(^|[^a-z])b[i!]g([^a-z]|$)/i },
  { family: "LYL", re: /(^|[^a-z])lyl([^a-z]|$)|launch\s*your\s*legacy/i },
  { family: "CPM", re: /(^|[^a-z])cpm([^a-z]|$)/i },
  { family: "FTM", re: /(^|[^a-z])ftm([^a-z]|$)/i },
  { family: "uP", re: /(^|\s)uP!?(\s|$)/ },
]);

const docName = (d) => (d ? d.product || d.journey || d.name || d.title || null : null);

function familyOfDoc(doc) {
  const atcmodel = typeof doc?.atcmodel === "string" && doc.atcmodel.trim() ? doc.atcmodel.trim() : null;
  if (atcmodel) return { family: ATCMODEL_FAMILY[atcmodel.toLowerCase()] || "other", atcmodel, matchedBy: "journey.atcmodel" };
  const name = docName(doc);
  const hit = name ? JOURNEY_FAMILIES.find((f) => f.re.test(name)) : null;
  return { family: hit ? hit.family : "other", atcmodel: null, matchedBy: hit ? "journey name" : null };
}

/** Program of a Watson purchase / sales lead from its label (no journey id / atcmodel there). */
function programOfLabel(label) {
  const hit = label ? JOURNEY_FAMILIES.find((f) => f.re.test(String(label))) : null;
  return { family: label ? (hit ? hit.family : "other") : null, matchedBy: hit ? "product label" : null };
}

module.exports = Object.freeze({ ATCMODEL_FAMILY, JOURNEY_FAMILIES, familyOfDoc, programOfLabel, docName });
