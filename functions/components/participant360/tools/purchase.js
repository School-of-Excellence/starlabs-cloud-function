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
 *
 * N1 (#11956, 2026-12-04): summary.extension — can / did the team extend app access?
 *   - CF subscriptionend_JourneystatusUpdate (participantmetadata.js:1051-1075, daily 00:05 IST) marks an initiated /
 *     ongoing journey "completed" once subscriptionend passes -> customerstatus leaves "active" -> EiFlix tier content
 *     is locked (episode.dart:91-108); recommended playlists and free series stay open.
 *   - The only extension screen: Angular Participant Intelligence -> "Extend subscription"
 *     (participant-intelligence.component.ts:1838-1853): adds N months to subscriptionend (or sets a date), sets
 *     journeystatus "ongoing", writes extendreason, and copies the doc as it was into `subscription extend log`.
 *   - It makes her "active" again only under the customerstatus rule (participantmetadata.js:363-374): exactly one
 *     live journey and NO completed / cancelled journey — otherwise customerstatus stays "none" and EiFlix stays locked.
 */
const { C, docsOf, docById, getAllByRef, stripHidden } = require("../collection");
const {
  PARTICIPANT_INPUT_SCHEMA, envelope, emptyEnvelope, parseOptions,
  toIso, toDay, daysUntil, refId, refPath, normalizeStatus, tally, tallyText, plural, sinceFilter,
} = require("../envelope");
const { datesOf } = require("../delivery");
const { statusOf } = require("./eiflixAccess");
const { ATCMODEL_FAMILY, JOURNEY_FAMILIES, familyOfDoc } = require("../program");
const { bigCheckOf, loadBigRaw } = require("../bigCheck");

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

/** N1: the journey an extension would apply to, whether one was applied, and whether it would make her active. */
function extensionOf(pjps, logs, pmd, now) {
  const rows = (pjps || []).filter((j) => normalizeStatus(j.journeystatus) !== "cancelled" && j.subscriptionend);
  if (!rows.length) return null;
  const endMs = (j) => new Date(toIso(j.subscriptionend)).getTime();
  const live = rows.filter((j) => ACTIVE_JOURNEY_STATUS.has(normalizeStatus(j.journeystatus)));
  const target = (live.length ? live : rows).slice().sort((a, b) => endMs(b) - endMs(a))[0];
  const end = toIso(target.subscriptionend), expired = endMs(target) < now.getTime();
  const status = normalizeStatus(target.journeystatus);
  const mine = (logs || []).filter((l) => (l.docid ?? l.participantjourneyproductid) === target.id);
  const others = (pjps || []).filter((j) => j.id !== target.id);
  const blocking = others.filter((j) => ["completed", "cancelled"].includes(normalizeStatus(j.journeystatus))).length;
  const otherLive = others.filter((j) => ACTIVE_JOURNEY_STATUS.has(normalizeStatus(j.journeystatus))).length;
  const wouldBeActive = blocking === 0 && otherLive === 0;
  const active = pmd?.customerstatus === "active";
  const applied = !!target.extendreason || mine.length > 0;
  const why = wouldBeActive ? null : `she has ${blocking} other completed / cancelled and ${otherLive} other live journey(s), so customerstatus stays "none" after an extension and EiFlix tier content stays locked`;
  let teamAction;
  if (!expired && active) teamAction = `subscription runs until ${toDay(end)} and she is active — no extension needed for app access; check the specific series / playlist instead`;
  else if (applied && active) teamAction = `extension applied (reason: ${target.extendreason ?? "see log"}) — access active until ${toDay(end)}`;
  else teamAction = `extension needs approval; apply it in Participant Intelligence → Extend subscription (adds months to the end date, sets the journey ongoing); tell her only after customerstatus shows active` + (why ? ` — WARNING: ${why}` : "");
  return {
    participantjourneyproductid: target.id, journeyref: refPath(target.journeyref), journeystatus: status, subscriptionend: end, expired,
    completedAfterEnd: expired && status === "completed", // the daily expiry job marks it completed (inferred from timing)
    customerstatus: pmd?.customerstatus ?? null,
    applied, extendreason: target.extendreason ?? null,
    previousEnds: mine.map((l) => toIso(l.subscriptionend)).filter(Boolean).sort(), // the log has no date of its own
    wouldBeActiveAfterExtension: wouldBeActive, notActiveReason: why,
    where: "Angular Participant Intelligence → Extend subscription",
    teamAction,
  };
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
    // app onboarding (JourneyOnboardingHome): only the in-app button sets "completed" (journeyBoardingHome.dart:380)
    orientationstatus: pjp.orientationstatus ?? null,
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

/**
 * The app's onboarding lock (breakthroughs-flutter home.dart:432-463, #11713). The app replaces everything with the
 * journey onboarding screens while ALL hold, on her participantjourneyproduct docs (every status):
 *   1. exactly one doc   2. journeystatus exactly null or "initiated"   3. orientationstatus not "completed" / "cancelled"
 *   4. a journeyref, and a journeyonboardingdetail doc with that journeyref
 * Only the in-app button sets orientationstatus "completed" (JourneyOnboardingProcess/journeyBoardingHome.dart:380).
 * pjps = raw docs; configs = journeyonboardingdetail docs for the single journey, or undefined = not checked.
 * -> { locked (true | false | null = config not checked), conditions{}, blockers[] (why it is NOT locked), … }
 */
function onboardingLockOf(pjps, configs) {
  const list = pjps || [];
  const one = list.length === 1 ? list[0] : null;
  const js = one ? one.journeystatus ?? null : undefined;
  const os = one ? one.orientationstatus ?? null : null;
  const conditions = {
    exactlyOneJourney: list.length === 1,
    journeyInitiatedOrNull: one ? js === null || js === "initiated" : false,
    orientationNotDone: one ? os !== "completed" && os !== "cancelled" : false,
    hasJourneyref: !!one?.journeyref,
    onboardingConfigured: one?.journeyref ? (configs === undefined ? null : configs.length > 0) : false,
  };
  const failed = Object.entries(conditions).filter(([, v]) => v === false).map(([k]) => k);
  const locked = failed.length ? false : conditions.onboardingConfigured === null ? null : true;
  return {
    locked, conditions, failed,
    journeyCount: list.length, participantjourneyproductid: one?.id ?? null, journeystatus: one ? js : null, orientationstatus: os,
    nextStep: locked ? "The app shows only the journey onboarding screens until she finishes them: only the in-app button sets orientationstatus \"completed\" — ask her to complete onboarding in the app." : null,
    rule: "app locked in onboarding when she has exactly one journey purchase, journeystatus null or \"initiated\", orientationstatus not completed / cancelled, and a journeyonboardingdetail doc exists for the journey",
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
const EVENT_MODES = new Set(["Event Mode", "Installation Event Mode"]);

/**
 * D2 (#12065): what the products doc says about HOW an add-on is delivered (Product Designer add-product,
 * dialog-add-product.component.ts:262-283): starting mode, deliveryplanning, selfbooking, unlimited, and the event
 * delivery types (stored only for Event Mode). The product has NO goal / category / description and NO expected
 * delivery time, so whether it fits a career goal or a deadline is not in the data.
 */
function productFactsOf(p) {
  if (!p) return null;
  const types = Array.isArray(p.deliverytype) ? p.deliverytype.map((t) => refId(t)).filter(Boolean) : [];
  return {
    mode: p.mode ?? null, startsAtEvent: p.mode != null ? EVENT_MODES.has(String(p.mode)) : null,
    deliveryplanning: p.deliveryplanning ?? null, selfbooking: typeof p.selfbooking === "boolean" ? p.selfbooking : null,
    unlimited: typeof p.unlimited === "boolean" ? p.unlimited : null, deliverytypeIds: types,
  };
}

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
  const basisId = refId(pmd?.activejourney) || activeJourneyId || refId(pmd?.lastcompletedjourney) || null;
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
    return { name, productid: p ? p.id : null, alreadyHeld: held.length > 0, status: held.length ? best ?? null : null, product: productFactsOf(p) };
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
    // D2: per add-on `product` = delivery facts only; nothing in the data says which add-on fits a goal or a deadline
    goalAndDurationInData: false,
  };
}

/**
 * Journey family / program for reply wording (LYL vs BiG, Query 3 #11710; CPM vs B!G, #11988).
 * The rule (journey.atcmodel first, else the journey name) lives in ../program.js, shared with finance and bigCheck.
 */
function journeyFamilyOf(journeyid, catalog, names) {
  if (!journeyid) return { family: null, journeyid: null, journeyname: null, journeytype: null, atcmodel: null, matchedBy: null };
  const doc = (catalog?.journeys || []).find((j) => j.id === journeyid) || names?.get?.(`journey/${journeyid}`) || null;
  const f = familyOfDoc(doc);
  return { family: f.family, journeyid, journeyname: docName(doc), journeytype: doc?.type ?? null, atcmodel: f.atcmodel, matchedBy: f.matchedBy };
}

/** journeyFamily + where it came from -> bigCheck (markers, sales record, verdict). pmd must be stripHidden already. */
function programCheckOf(pmd, raw, family, eligible) {
  const program = family?.journeyid ? { ...family, source: eligible?.basisJourney?.source ?? null } : null;
  return bigCheckOf({ pmd, pjps: raw.pjps || [], journeys: raw.catalog?.journeys || [], ...(raw.big || {}) }, program);
}

/**
 * Pure projection. raw = { pmd, pjps[], psps[], names: Map(path -> doc), catalog?: { journeys[], products[] },
 * big?: { leads[], cohorts[], invitations[], arenas[], emails[], pushes[] } (bigCheck.loadBigRaw) }
 */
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
  // programCheck (#11988, was its own tool): program = journeyFamily above, plus B!G markers and the sales record
  const pc = programCheckOf(pmd, raw, family, eligible);
  head += ` · ${pc.headlinePart}`;
  // #11713: the app's onboarding lock, from ALL her journey purchase docs (not the since / limit window)
  const onboarding = onboardingLockOf(raw.pjps, raw.onboardingConfigs);
  // N1: extension path (summary.extension)
  const extension = extensionOf(raw.pjps, raw.extendLogs, pmd, now);
  if (extension && (extension.expired || status.isActive === false)) {
    head += ` · subscription ${extension.expired ? `ended ${toDay(extension.subscriptionend)}` : `until ${toDay(extension.subscriptionend)}`}; extension ${extension.applied ? `applied (${extension.extendreason ?? "logged"})` : "none on record"}${extension.wouldBeActiveAfterExtension ? "" : " — an extension would NOT make her active"}`;
  }
  if (onboarding.locked) head += ` · APP LOCKED in journey onboarding (orientationstatus ${onboarding.orientationstatus ?? "not set"}) — she sees only the onboarding screens until she completes them in the app`;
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
      orientationstatus: a ? a.orientationstatus : null,
      onboardingLocked: onboarding.locked, onboarding,
      extension, // N1: can / did the team extend app access (Participant Intelligence → Extend subscription)
      // same rule as eiflixAccess / contentLookup: customerstatus !== "active" -> not active, EiFlix restricted
      participant: status, eiflixRestricted: status.isActive === false,
      planEventMismatch: mismatch.map((p) => ({ participantproductid: p.participantproductid, productname: p.productname, status: p.status, planMonth: p.planMonth, eventMonth: p.eventMonth, eventname: p.deliveryDate?.eventname ?? null })),
      lastsubscribedjourney: pmd?.lastsubscribedjourney ?? null, lastcompletedjourney: pmd?.lastcompletedjourney ?? null,
      higherorderpurchase: pmd?.higherorderpurchase ?? null,
      eligibleProducts: eligible,
      journeyFamily: family,
      programCheck: pc.block,
    },
    counts: {
      total, initiated: tj.initiated || 0, ongoing: tj.ongoing || 0, completed: tj.completed || 0, upgraded: tj.upgraded || 0, cancelled: tj.cancelled || 0,
      expired: journeys.filter((j) => j.subscriptionStatus === "expired").length,
      products: allProducts.length, productsCompleted: tp.completed || 0, productsOngoing: tp.ongoing || 0,
      productsInitiated: tp.initiated || 0, productsNotStarted: tp.not_started || 0, productsCancelled: tp.cancelled || 0, productsOther: otherCount(tp),
      addons: allProducts.filter((p) => p.kind === "addon").length,
      unlinkedProducts: unlinked, missingEnrollments: tp.missing_enrollment || 0, planEventMismatch: mismatch.length,
      ...pc.counts,
    },
    items: journeys,
  });
}

const EMPTY = "No journey purchase on record for this profile.";

async function load(profileid, opts = {}, ctx = {}) {
  const [pmd, pjps, psps, big, extendLogs] = await Promise.all([
    docById(C.PMD, profileid),
    docsOf(C.PJP, (c) => c.where("profileid", "==", profileid)),
    docsOf(C.PSP, (c) => c.where("profileid", "==", profileid)),
    loadBigRaw(profileid, ctx.participant?.uid || null, ctx.participant || null),
    docsOf(C.SUBSCRIPTION_EXTEND_LOG, (c) => c.where("profileid", "==", profileid)).catch(() => []), // N1
  ]);
  if (!pjps.length && !psps.length) {
    // no purchase, but participant metadata / sales leads / B!G markers can still say which program and why B!G
    if (!pmd && !big.leads.length) return emptyEnvelope(EMPTY, parseOptions(opts).now);
    const journeys = await docsOf(C.JOURNEY).catch(() => []);
    const clean = stripHidden(pmd);
    const basisId = refId(clean?.activejourney) || refId(clean?.lastcompletedjourney) || null;
    const family = journeyFamilyOf(basisId, { journeys }, null);
    const source = refId(clean?.activejourney) ? "activejourney" : basisId ? "lastcompletedjourney" : null;
    const pc = programCheckOf(clean, { pjps: [], catalog: { journeys }, big }, family, { basisJourney: basisId ? { source } : null });
    return emptyEnvelope(`${EMPTY} · ${pc.headlinePart}`, parseOptions(opts).now, { journeyFamily: family, programCheck: pc.block }, pc.counts);
  }
  const refs = [];
  for (const j of pjps) { refs.push(j.journeyref, j.salesleadsref); for (const pp of j.participantproducts || []) refs.push(pp.productref); }
  for (const e of psps) refs.push(e.productref, e.packageref, e.eventref); // eventref -> event / queue dates
  // journey + products catalogues (small reference collections) to match add-on / upgrade names
  // onboarding lock: the config is read only when the other app conditions already hold (one journey with a ref)
  const single = pjps.length === 1 && pjps[0].journeyref ? pjps[0] : null;
  const [names, journeys, products, onboardingConfigs] = await Promise.all([
    getAllByRef(refs),
    docsOf(C.JOURNEY).catch(() => []),
    docsOf(C.PRODUCTS).catch(() => []),
    single ? docsOf(C.JOURNEY_ONBOARDING_DETAIL, (c) => c.where("journeyref", "==", single.journeyref)).catch(() => undefined) : undefined,
  ]);
  return project({ pmd, pjps, psps, names, catalog: { journeys, products }, big, onboardingConfigs, extendLogs }, opts);
}

module.exports = Object.freeze({
  name: "purchase",
  description: "Every journey the participant bought (active first): subscription window and status, package, and the products in it with enrollment status (not_started | initiated | ongoing | completed; anything else counted as other). Also summary.eligibleProducts: the add-ons and journey upgrades configured on their journey (journey.addonproducts / journeyupgrades — no eligibility rules exist), which ones they already hold and which they can still add. Each add-on carries `product` = its delivery facts (mode, startsAtEvent for Event / Installation Event Mode, deliveryplanning, selfbooking, unlimited, deliverytypeIds); products store no goal and no delivery time (goalAndDurationInData false), so fit to a career goal or a deadline is a team judgment. Each product also carries its dates on the shared rule: planMonth (tentativestart), deliveryDate (eventref), planMatchesEvent and effectiveDelivery (event dates when approved for an event, else the plan month); summary.participant / eiflixRestricted (customerstatus !== active). summary.onboardingLocked / onboarding = is the APP locked in the journey onboarding screens (app rule: exactly one journey purchase, journeystatus null or initiated, orientationstatus not completed / cancelled, journeyonboardingdetail configured for the journey — conditions and failed listed; only the in-app button completes it); each journey carries orientationstatus. summary.journeyFamily = the program (journey.atcmodel: B!G | LYL | uP! | CPM | … of activejourney, else the active purchase, else lastcompletedjourney). summary.programCheck = why they look / hear B!G: every B!G marker (B!G active / last journey, B!G purchase, B!G cohort, B!G invitations, arena participation, B!G-titled emails / push) with what it does, the sales record (salesleads, allow-listed fields only): soldProgram (new / upgrade / downgrade, approved / pending / rejected, applied or not), salesVsSystem match | mismatch | unknown, downgradeRequests (pending = not rejected, not applied), the Watson (finance) program: watsonProgram (current live journey purchase from the Watson endpoint, program from its label), watsonVsSystem / watsonVsSales and programsCompared { system, sales, watson, allAgree }, and verdict big_journey_assigned | non_big_with_big_markers | no_big_markers | unknown_program with nextStep — use for 'I am X, not B!G, but I get B!G messages / my journey shows B!G'. NOT for amounts paid or EMI (use finance), WhatsApp (use communication) or the delivery steps of the running product (use activeProduct). N1: summary.extension — the journey an app-access extension applies to, its subscription end, whether an extension was applied (extendreason / subscription extend log), whether it would make her active again (customerstatus rule: one live journey, no completed / cancelled ones) and the teamAction (Participant Intelligence → Extend subscription; never confirm an extension before customerstatus shows active).",
  input_schema: PARTICIPANT_INPUT_SCHEMA,
  sources: [C.PMD.name, C.PJP.name, C.SUBSCRIPTION_EXTEND_LOG.name, C.PSP.name, C.JOURNEY.name, C.PRODUCTS.name, C.PACKAGE.name, C.SALES_LEADS.name, C.EVENT_COLLECTION.name, C.QUEUE_GENERATION.name,
    C.BIG_COHORTS.name, C.BIG_INVITATION.name, C.ARENA_PARTICIPANT.name, C.ARENA_EVENTS.name, C.EMAIL_ARCHIVE.name, C.NOTIFICATION_RECORD.name, C.JOURNEY_ONBOARDING_DETAIL.name],
  handler: (input, ctx = {}) => load(input.profileid, { ...input, now: ctx.now }, ctx),
  load, project, extensionOf, productFactsOf, onboardingLockOf, ACTIVE_JOURNEY_STATUS, eligibleProductsOf, journeyFamilyOf, familyOfDoc, JOURNEY_FAMILIES, ATCMODEL_FAMILY,
});
