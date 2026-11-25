/**
 * purchase — every journey the participant bought (active first), its subscription window, package,
 * and the products inside it with enrollment status.
 *
 * Reads: participant metadata (projection, first) · participantjourneyproduct (record of truth; its
 * participantproducts[] = [{participantproductid, productref}] links to enrollments — see
 * participantproduct.js:267) · participantsproduct · journey / products / package (names, one getAll).
 * journeystatus vocabulary (CF): initiated | ongoing | completed. Product status (participantsproduct, as the CF writes
 * it): null -> not_started | initiated (activated, delivery not started) | ongoing | completed. "ready" is a DELIVERABLE
 * status, never a product status. Any other value is counted under `other` so it stays visible.
 */
const { C, docsOf, docById, getAllByRef, stripHidden } = require("../collection");
const {
  PARTICIPANT_INPUT_SCHEMA, envelope, emptyEnvelope, parseOptions,
  toIso, toDay, daysUntil, refId, refPath, normalizeStatus, tally, tallyText, plural, sinceFilter,
} = require("../envelope");
const { datesOf } = require("../delivery");
const { statusOf } = require("./eiflixAccess");

const ACTIVE_JOURNEY_STATUS = new Set(["initiated", "ongoing"]);
/** Product statuses with their own count; everything else (a typo, a new value) lands in `other`. */
const KNOWN_PRODUCT_STATUS = Object.freeze(["not_started", "initiated", "ongoing", "completed", "cancelled", "missing_enrollment"]);
const otherCount = (t) => Object.entries(t).filter(([k]) => !KNOWN_PRODUCT_STATUS.includes(k)).reduce((a, [, n]) => a + n, 0);

function nameOf(names, ref) {
  const d = names.get(refPath(ref));
  return d ? d.journey || d.product || d.package || d.name || d.title || null : null;
}

/** statusdate is a Timestamp on some docs and a {status: Timestamp} map on others. */
function projectStatusDate(v) {
  if (v == null) return null;
  if (typeof v.toDate === "function" || v instanceof Date || typeof v.seconds === "number") return toIso(v);
  if (typeof v === "object") {
    const out = {};
    for (const [k, t] of Object.entries(v)) out[k] = toIso(t);
    return out;
  }
  return null;
}

function kindOf(productId, pmd) {
  if (!pmd) return "core";
  if ((pmd.addons || []).includes(productId)) return "addon";
  if ((pmd.gifts || []).includes(productId)) return "gift";
  if ((pmd.bonus || []).includes(productId)) return "bonus";
  return "core";
}

function projectProduct(psp, names, pmd, link = {}) {
  if (!psp) {
    return {
      participantproductid: link.participantproductid || null,
      productref: refPath(link.productref), productname: nameOf(names, link.productref),
      deliverymode: null, deliverytype: null, sequenceorder: null,
      status: "missing_enrollment", statusdate: null, unlimited: false, tentativestart: null,
      subscriptionstart: null, subscriptionend: null, queuevariationid: null, eventref: null, kind: "core",
      planMonth: null, deliveryDate: null, eventMonth: null, planMatchesEvent: null,
      effectiveDelivery: { source: null, month: null, start: null, end: null, eventname: null, planOutdated: false, note: "no enrollment doc" },
    };
  }
  const productId = refId(psp.productref);
  // shared date rule (../delivery.js): event dates when approved for an event (eventref), else the plan month
  const dates = datesOf(psp, names);
  return {
    participantproductid: psp.id,
    productref: refPath(psp.productref), productname: nameOf(names, psp.productref),
    deliverymode: psp.deliverymode ?? null, deliverytype: psp.deliverytype ?? null,
    sequenceorder: psp.sequenceorder ?? null,
    status: normalizeStatus(psp.status), statusdate: projectStatusDate(psp.statusdate),
    unlimited: psp.unlimited === true, tentativestart: toIso(psp.tentativestart),
    subscriptionstart: toIso(psp.subscriptionstart), subscriptionend: toIso(psp.subscriptionend),
    queuevariationid: psp.queuevariationid ?? null, eventref: refPath(psp.eventref),
    kind: kindOf(productId, pmd),
    planMonth: dates.planMonth, deliveryDate: dates.deliveryDate, eventMonth: dates.eventMonth,
    planMatchesEvent: dates.planMatchesEvent, effectiveDelivery: dates.effectiveDelivery,
  };
}

function subscriptionStatus(startIso, endIso, now) {
  const s = startIso ? new Date(startIso).getTime() : null;
  const e = endIso ? new Date(endIso).getTime() : null;
  if (e != null && e < now.getTime()) return "expired";
  if (s != null && s > now.getTime()) return "future";
  return "active";
}

/**
 * "Approved by the team": salesleads.initialpaymentapproved, set on the onboarding screen (create-watson-profile
 * approve button; the sales-lead list shows true = verified, false = pending). Reached through
 * participantjourneyproduct.salesleadsref. ONLY this flag is read from the sales lead — nothing else leaves.
 */
function approvalOf(pjp, names) {
  const path = refPath(pjp.salesleadsref);
  if (!path) return { status: "no_sales_lead", initialpaymentapproved: null };
  const lead = names.get(path);
  if (!lead) return { status: "sales_lead_missing", initialpaymentapproved: null };
  const v = lead.initialpaymentapproved;
  return { status: v === true ? "approved" : v === false ? "pending" : "not_set", initialpaymentapproved: typeof v === "boolean" ? v : null };
}

function projectJourney(pjp, enrollments, names, pmd, linked, now) {
  const products = (pjp.participantproducts || []).map((pp) => {
    const psp = enrollments.get(pp.participantproductid);
    if (psp) linked.add(psp.id);
    return projectProduct(psp, names, pmd, pp);
  }).sort((a, b) => (a.sequenceorder ?? 99) - (b.sequenceorder ?? 99));
  const t = tally(products, "status");
  const start = toIso(pjp.subscriptionstart), end = toIso(pjp.subscriptionend);
  const status = normalizeStatus(pjp.journeystatus);
  const pkgRef = (pjp.participantproducts || []).map((pp) => enrollments.get(pp.participantproductid)?.packageref).find(Boolean);
  return {
    participantjourneyproductid: pjp.id,
    journeyref: refPath(pjp.journeyref), journeyname: nameOf(names, pjp.journeyref),
    journeytype: pjp.journeytype ?? null, journeystatus: status, isActive: ACTIVE_JOURNEY_STATUS.has(status),
    onboarded: pjp.onboarded === true, onboardedtime: toIso(pjp.onboardedtime),
    purchasedate: toIso(pjp.purchasedate), purchaseref: refPath(pjp.purchaseref), salesleadsref: refPath(pjp.salesleadsref),
    approval: approvalOf(pjp, names),
    paymentplan: pjp.paymentplan ?? null, salesperson: pjp.salesperson ?? null,
    subscriptionstart: start, subscriptionend: end,
    subscriptionStatus: subscriptionStatus(start, end, now), daysRemaining: Math.max(0, daysUntil(end, now) ?? 0),
    package: { packageref: refPath(pkgRef), packagename: nameOf(names, pkgRef) },
    counts: { products: products.length, completed: t.completed || 0, ongoing: t.ongoing || 0, initiated: t.initiated || 0, not_started: t.not_started || 0, cancelled: t.cancelled || 0, missing_enrollment: t.missing_enrollment || 0, other: otherCount(t) },
    products,
  };
}

function headline(active, past, unlinked, totalJourneys, shown) {
  if (!active.length && !past.length && !unlinked) return "No journey purchase on record for this profile.";
  const parts = [];
  for (const j of active) {
    const sub = j.subscriptionend ? `${toDay(j.subscriptionstart) || "?"} → ${toDay(j.subscriptionend)}, ${j.daysRemaining} days left` : "subscription window unknown";
    parts.push(`Active journey ${j.journeyname || "(unknown)"} (${j.journeystatus}; ${sub}; ${j.products.length ? plural(j.products.length, "product") + ": " + tallyText(tally(j.products, "status")) : "no products"})`);
  }
  if (!active.length) parts.push("No active journey");
  if (past.length) parts.push(`${plural(past.length, "past journey")}: ${tallyText(tally(past, "journeystatus"))}`);
  if (totalJourneys > shown) parts.push(`${totalJourneys - shown} older not shown`);
  if (unlinked) parts.push(`${plural(unlinked, "product enrollment")} not linked to any journey`);
  return parts.join(" · ");
}

const norm = (s) => String(s ?? "").trim().replace(/\s+/g, " ").toLowerCase();
const docName = (d) => (d ? d.product || d.journey || d.name || d.title || null : null);
const STATUS_RANK = { ongoing: 0, initiated: 1, completed: 2 };

/**
 * eligibleProducts — the ONLY eligibility data the system stores: the basis journey's `addonproducts[]`
 * and `journeyupgrades[]`, free-text chips typed on Product Designer > Add Journey
 * (journey-entry.component.ts:169-171) and read by nothing else in the app. No rule engine exists, so
 * this is "what the journey is configured to offer", matched by exact (case/space-insensitive) name to
 * `products` / `journey` docs and to the participant's own enrollments.
 * Basis journey = participant metadata.activejourney, else the active purchase's journey, else lastcompletedjourney.
 */
function eligibleProductsOf(pmd, activeJourneyId, catalog, psps) {
  const journeys = catalog?.journeys || [], products = catalog?.products || [];
  const basisId = pmd?.activejourney || activeJourneyId || pmd?.lastcompletedjourney || null;
  const basis = basisId ? journeys.find((j) => j.id === basisId) || null : null;
  const addonNames = Array.isArray(basis?.addonproducts) ? basis.addonproducts.map((s) => String(s).trim()).filter(Boolean) : [];
  const upgradeNames = Array.isArray(basis?.journeyupgrades) ? basis.journeyupgrades.map((s) => String(s).trim()).filter(Boolean) : [];
  const byProductName = new Map(products.filter((p) => docName(p)).map((p) => [norm(docName(p)), p]));
  const byJourneyName = new Map(journeys.filter((j) => docName(j)).map((j) => [norm(docName(j)), j]));
  const unmatched = [];
  const addons = addonNames.map((name) => {
    const p = byProductName.get(norm(name)) || null;
    if (!p) unmatched.push(name);
    const held = p ? (psps || []).filter((e) => refId(e.productref) === p.id) : [];
    const best = held.map((e) => e.status ?? null).sort((a, b) => (STATUS_RANK[a] ?? 3) - (STATUS_RANK[b] ?? 3))[0];
    return { name, productid: p ? p.id : null, alreadyHeld: held.length > 0, status: held.length ? best ?? null : null };
  });
  const upgrades = upgradeNames.map((name) => {
    const j = byJourneyName.get(norm(name)) || null;
    if (!j) unmatched.push(name);
    return { name, journeyid: j ? j.id : null, isCurrentJourney: j ? j.id === basisId : false };
  });
  return {
    source: "journey.addonproducts + journey.journeyupgrades",
    basisJourney: basisId ? { journeyid: basisId, name: docName(basis), source: pmd?.activejourney ? "activejourney" : activeJourneyId ? "active purchase" : "lastcompletedjourney" } : null,
    configured: addonNames.length + upgradeNames.length > 0,
    addons, upgrades,
    notYetHeld: addons.filter((x) => !x.alreadyHeld).map((x) => x.name),
    unmatchedNames: unmatched,
  };
}

/**
 * Journey family / program for reply wording (LYL vs BiG, Query 3 #11710; CPM vs B!G, #11988).
 * 1. journey.atcmodel — the program the app itself uses: "B!G" | "LYL" | "uP!" | "CPM" | other models (CI,
 *    Expanding Horizon, SLD, A&H ATC). The B!G screens pick participants with journey where atcmodel == "B!G"
 *    (big-cohorts.component.ts:108); the coach health dashboard tiers on it (health-score.engine normalizeTier).
 * 2. Else the journey NAME (the journey doc's `type` is DFU | NDFU | "Eco system", not the program).
 * First match wins; anything else is "other" (the reply then uses the generic wording). `type` / `atcmodel` returned as-is.
 */
const ATCMODEL_FAMILY = Object.freeze({ "b!g": "BiG", big: "BiG", lyl: "LYL", "up!": "uP", up: "uP", cpm: "CPM", ftm: "FTM" });
const JOURNEY_FAMILIES = Object.freeze([
  { family: "BiG", re: /(^|[^a-z])b[i!]g([^a-z]|$)/i },
  { family: "LYL", re: /(^|[^a-z])lyl([^a-z]|$)|launch\s*your\s*legacy/i },
  { family: "CPM", re: /(^|[^a-z])cpm([^a-z]|$)/i },
  { family: "FTM", re: /(^|[^a-z])ftm([^a-z]|$)/i },
  { family: "uP", re: /(^|\s)uP!?(\s|$)/ },
]);

function familyOfDoc(doc) {
  const atcmodel = typeof doc?.atcmodel === "string" && doc.atcmodel.trim() ? doc.atcmodel.trim() : null;
  if (atcmodel) return { family: ATCMODEL_FAMILY[atcmodel.toLowerCase()] || "other", atcmodel, matchedBy: "journey.atcmodel" };
  const name = docName(doc);
  const hit = name ? JOURNEY_FAMILIES.find((f) => f.re.test(name)) : null;
  return { family: hit ? hit.family : "other", atcmodel: null, matchedBy: hit ? "journey name" : null };
}

function journeyFamilyOf(journeyid, catalog, names) {
  if (!journeyid) return { family: null, journeyid: null, journeyname: null, journeytype: null, atcmodel: null, matchedBy: null };
  const doc = (catalog?.journeys || []).find((j) => j.id === journeyid) || names?.get?.(`journey/${journeyid}`) || null;
  const f = familyOfDoc(doc);
  return { family: f.family, journeyid, journeyname: docName(doc), journeytype: doc?.type ?? null, atcmodel: f.atcmodel, matchedBy: f.matchedBy };
}

/** Pure projection. raw = { pmd, pjps[], psps[], names: Map(path -> doc), catalog?: { journeys[], products[] } } */
function project(raw, opts = {}) {
  const { limit, since, now } = parseOptions(opts);
  const pmd = stripHidden(raw.pmd);
  const enrollments = new Map((raw.psps || []).map((p) => [p.id, p]));
  const linked = new Set();
  let journeys = (raw.pjps || []).map((j) => projectJourney(j, enrollments, raw.names || new Map(), pmd, linked, now));
  journeys.sort((a, b) => (a.isActive !== b.isActive ? (a.isActive ? -1 : 1) : (b.subscriptionstart || "").localeCompare(a.subscriptionstart || "")));
  const total = journeys.length;
  journeys = sinceFilter(journeys, "subscriptionstart", since).slice(0, limit);
  const unlinked = [...enrollments.values()].filter((e) => !linked.has(e.id)).length;
  const active = journeys.filter((j) => j.isActive), past = journeys.filter((j) => !j.isActive);
  const allProducts = journeys.flatMap((j) => j.products);
  const tj = tally(journeys, "journeystatus"), tp = tally(allProducts, "status");
  const a = active[0] || null;
  const eligible = eligibleProductsOf(pmd, a ? refId(a.journeyref) : null, raw.catalog, raw.psps);
  const family = journeyFamilyOf(eligible.basisJourney?.journeyid ?? null, raw.catalog, raw.names);
  const status = statusOf(pmd);
  const mismatch = allProducts.filter((p) => p.planMatchesEvent === false && p.status !== "completed");
  let head = headline(active, past, unlinked, total, journeys.length);
  if (status.isActive === false) head += ` · participant ${status.customerstatus} (EiFlix restricted; last journey ${status.lastcompletedjourney ?? "none"})`;
  if (mismatch.length) head += ` · plan ≠ event: ${mismatch.map((p) => `${p.productname || p.participantproductid} planned ${p.planMonth}, event ${p.eventMonth}`).join("; ")}`;
  if (eligible.basisJourney) {
    head += !eligible.configured ? ` · no add-ons / upgrades configured for ${eligible.basisJourney.name || eligible.basisJourney.journeyid}`
      : eligible.notYetHeld.length ? ` · can add: ${eligible.notYetHeld.join(", ")}` : " · holds every configured add-on";
  }

  return envelope({
    now,
    summary: {
      headline: head,
      activeJourneyId: a ? a.participantjourneyproductid : null, activeJourneyName: a ? a.journeyname : null,
      journeystatus: a ? a.journeystatus : null, subscriptionStatus: a ? a.subscriptionStatus : null,
      approval: a ? a.approval : null,
      subscriptionstart: a ? a.subscriptionstart : null, subscriptionend: a ? a.subscriptionend : null,
      daysRemaining: a ? a.daysRemaining : null, packagename: a ? a.package.packagename : null,
      customerstatus: pmd?.customerstatus ?? null, onboarded: a ? a.onboarded : null,
      // same rule as eiflixAccess / contentLookup: customerstatus !== "active" -> not active, EiFlix restricted
      participant: status, eiflixRestricted: status.isActive === false,
      planEventMismatch: mismatch.map((p) => ({ participantproductid: p.participantproductid, productname: p.productname, status: p.status, planMonth: p.planMonth, eventMonth: p.eventMonth, eventname: p.deliveryDate?.eventname ?? null })),
      lastsubscribedjourney: pmd?.lastsubscribedjourney ?? null, lastcompletedjourney: pmd?.lastcompletedjourney ?? null,
      higherorderpurchase: pmd?.higherorderpurchase ?? null,
      eligibleProducts: eligible,
      journeyFamily: family,
    },
    counts: {
      total, initiated: tj.initiated || 0, ongoing: tj.ongoing || 0, completed: tj.completed || 0, upgraded: tj.upgraded || 0, cancelled: tj.cancelled || 0,
      expired: journeys.filter((j) => j.subscriptionStatus === "expired").length,
      products: allProducts.length, productsCompleted: tp.completed || 0, productsOngoing: tp.ongoing || 0,
      productsInitiated: tp.initiated || 0, productsNotStarted: tp.not_started || 0, productsCancelled: tp.cancelled || 0, productsOther: otherCount(tp),
      addons: allProducts.filter((p) => p.kind === "addon").length,
      unlinkedProducts: unlinked, missingEnrollments: tp.missing_enrollment || 0, planEventMismatch: mismatch.length,
    },
    items: journeys,
  });
}

async function load(profileid, opts = {}) {
  const [pmd, pjps, psps] = await Promise.all([
    docById(C.PMD, profileid),
    docsOf(C.PJP, (c) => c.where("profileid", "==", profileid)),
    docsOf(C.PSP, (c) => c.where("profileid", "==", profileid)),
  ]);
  if (!pjps.length && !psps.length) return emptyEnvelope("No journey purchase on record for this profile.", parseOptions(opts).now);
  const refs = [];
  for (const j of pjps) { refs.push(j.journeyref, j.salesleadsref); for (const pp of j.participantproducts || []) refs.push(pp.productref); }
  for (const e of psps) refs.push(e.productref, e.packageref, e.eventref); // eventref -> event / queue dates
  // journey + products catalogues (small reference collections) to match add-on / upgrade names
  const [names, journeys, products] = await Promise.all([
    getAllByRef(refs),
    docsOf(C.JOURNEY).catch(() => []),
    docsOf(C.PRODUCTS).catch(() => []),
  ]);
  return project({ pmd, pjps, psps, names, catalog: { journeys, products } }, opts);
}

module.exports = Object.freeze({
  name: "purchase",
  description: "Every journey the participant bought (active first): subscription window and status, package, and the products in it with enrollment status (not_started | initiated | ongoing | completed; anything else counted as other). Also summary.eligibleProducts: the add-ons and journey upgrades configured on their journey (journey.addonproducts / journeyupgrades — no eligibility rules exist), which ones they already hold and which they can still add. Each product also carries its dates on the shared rule: planMonth (tentativestart), deliveryDate (eventref), planMatchesEvent and effectiveDelivery (event dates when approved for an event, else the plan month); summary.participant / eiflixRestricted (customerstatus !== active). NOT for amounts paid or EMI (use finance) or the delivery steps of the running product (use activeProduct).",
  input_schema: PARTICIPANT_INPUT_SCHEMA,
  sources: [C.PMD.name, C.PJP.name, C.PSP.name, C.JOURNEY.name, C.PRODUCTS.name, C.PACKAGE.name, C.SALES_LEADS.name, C.EVENT_COLLECTION.name, C.QUEUE_GENERATION.name],
  handler: (input, ctx = {}) => load(input.profileid, { ...input, now: ctx.now }),
  load, project, ACTIVE_JOURNEY_STATUS, eligibleProductsOf, journeyFamilyOf, familyOfDoc, JOURNEY_FAMILIES, ATCMODEL_FAMILY,
});
