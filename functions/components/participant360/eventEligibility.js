/**
 * participant360/eventEligibility.js — who may take part in an event PART (`arena events` doc).
 *
 * MIRRORS starlabs-angular Events/event-participation-confirmations/event-participation-confirmations.component.ts
 * participantBucket() — the only place the rule is applied today. If that screen's rule changes, change this too.
 *
 * Config (set per part on Events/event-list/update-event-detail, saved on `arena events/{docid}.eligibility`):
 *   journeyid[]          journeys allowed ([] = any)
 *   cohortid[]           `big cohorts` doc ids; participant must be in one's participantidlist ([] = no limit)
 *   customerstatus[]     "active" / "non active" (default ["active"])
 *   productconsumption[] { productid, operator "==" | ">=" | "<=", count } — counted in pmd.consumedproducts[]; ALL must pass
 *
 * Participant side: participant metadata (activejourney ?? lastcompletedjourney, customerstatus, consumedproducts[]),
 * owner = holds the part's product in participantsproduct with status == null (bought, not started).
 *
 * Verdicts (screen spelling 'eligibile' fixed):
 *   active:     consumption or cohort fails -> not_eligible · journey not allowed -> upgrade · not owner -> addon · else eligible
 *   non active: "non active" allowed AND owner -> eligible · journey allowed -> continuity · else upgrade
 *   no metadata / any other status -> not_eligible
 * NOTE (screen quirk, kept on purpose): for an ACTIVE participant the screen never checks customerstatus[], so a
 * part with "active" unticked still lets active participants through. Reported as checks.customerStatusAllowed.
 */
const { refId } = require("./envelope");

const VERDICTS = Object.freeze(["eligible", "upgrade", "addon", "continuity", "not_eligible"]);
const arr = (v) => (Array.isArray(v) ? v : []);

/** Normalised config of a part. */
function configOf(part) {
  const e = part?.eligibility || {};
  return {
    configured: !!part?.eligibility,
    journeyid: arr(e.journeyid).map(refId).filter(Boolean),
    cohortid: arr(e.cohortid).map(refId).filter(Boolean),
    customerstatus: arr(e.customerstatus),
    productconsumption: arr(e.productconsumption).map((r) => ({ productid: refId(r?.productid), operator: r?.operator ?? null, count: r?.count ?? null })),
  };
}

function consumptionCheck(rule, counts) {
  const have = counts[rule.productid] ?? 0;
  const ok = rule.operator === "==" ? have === rule.count : rule.operator === ">=" ? have >= rule.count : rule.operator === "<=" ? have <= rule.count : false;
  return { ...rule, have, ok };
}

/**
 * ctx = { pmd, ownedProductIds: Set (participantsproduct status == null), cohortMembers: Map(cohortid -> Set(profileid)) | null,
 *         profileid, activeInQueue: bool }
 */
function evaluatePart(part, ctx) {
  const cfg = configOf(part);
  const pmd = ctx.pmd || null;
  const productid = refId(part?.productref);
  const base = { config: cfg, alreadyActiveInQueue: !!ctx.activeInQueue };
  if (!pmd) return { ...base, verdict: "not_eligible", reasons: ["no participant metadata"], checks: null };

  const journey = refId(pmd.activejourney ?? pmd.lastcompletedjourney ?? null);
  const status = pmd.customerstatus ?? null;
  const counts = {};
  for (const p of arr(pmd.consumedproducts)) { const id = refId(p); if (id) counts[id] = (counts[id] ?? 0) + 1; }

  const consumption = cfg.productconsumption.map((r) => consumptionCheck(r, counts));
  const cohortMembers = new Set();
  for (const id of cfg.cohortid) for (const m of ctx.cohortMembers?.get(id) || []) cohortMembers.add(m);
  const checks = {
    journey, journeyMatch: cfg.journeyid.length === 0 || cfg.journeyid.includes(journey),
    // like the screen: no cohort members found (none configured, or cohort docs empty/missing) = no limit
    cohortMatch: cohortMembers.size === 0 || cohortMembers.has(ctx.profileid),
    consumptionMatch: consumption.every((c) => c.ok), consumption,
    customerstatus: status, customerStatusAllowed: cfg.customerstatus.includes(status),
    isOwner: !!productid && !!ctx.ownedProductIds?.has(productid), productid,
  };

  let verdict, reasons = [];
  if (status === "active") {
    if (!checks.consumptionMatch || !checks.cohortMatch) {
      verdict = "not_eligible";
      if (!checks.consumptionMatch) reasons.push("product consumption rule not met");
      if (!checks.cohortMatch) reasons.push("not in the configured cohort");
    } else if (!checks.journeyMatch) { verdict = "upgrade"; reasons.push(`journey ${journey ?? "none"} not in the allowed journeys`); }
    else if (!checks.isOwner) { verdict = "addon"; reasons.push("does not hold the product (not started) — needs it as an add-on"); }
    else verdict = "eligible";
  } else if (status === "non active") {
    if (cfg.customerstatus.includes("non active") && checks.isOwner) verdict = "eligible";
    else if (checks.journeyMatch) { verdict = "continuity"; reasons.push("non active, journey allowed — continuity"); }
    else { verdict = "upgrade"; reasons.push("non active and journey not allowed"); }
  } else { verdict = "not_eligible"; reasons.push(`customerstatus ${status ?? "missing"}`); }
  if (ctx.activeInQueue) reasons.push("already active in this event's queue (the screen leaves them out of every bucket)");
  return { ...base, verdict, reasons, checks };
}

module.exports = { VERDICTS, configOf, evaluatePart };
