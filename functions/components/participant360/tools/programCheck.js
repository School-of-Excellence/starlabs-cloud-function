/**
 * programCheck — which program (B!G / LYL / uP! / CPM / …) the system puts the participant in, and every B!G marker
 * on their record with what it does in the app. Built for tickets like #11988 ("I am CPM, not B!G, but I get B!G
 * messages and my journey shows B!G").
 *
 * There is NO single "is B!G" flag. The program of a journey is `journey.atcmodel` ("B!G" | "LYL" | "uP!" | "CPM" | …,
 * name match as fallback — purchase.familyOfDoc). A participant looks B!G through any of these markers:
 *   activejourney_big        participant metadata.activejourney is a B!G journey
 *                            -> B!G participant lists (big-cohorts / big-dashboard: activejourney in B!G journeys)
 *   lastcompletedjourney_big lastcompletedjourney is B!G and there is NO activejourney -> same lists
 *   purchased_big_journey    a participantjourneyproduct (not cancelled) on a B!G journey
 *   big_cohort_member        in a `big cohorts` doc (participantidlist has the profileid, or members has the uid)
 *                            -> cohort messages / event eligibility by cohort
 *   big_invitation           `biginvitation` docs for the profileid -> B!G invitation messages
 *   arena_participant        `arena participant` docs -> B!G arena / live event participation
 *   big_messages             email archive / push (notificationrecord) whose title or broadcast name says B!G
 *                            (WhatsApp is matched by phone — use the communication tool for it)
 *
 * verdict:
 *   big_journey_assigned        the system program IS B!G -> if they bought something else the journey mapping is wrong
 *   non_big_with_big_markers    program is not B!G but B!G markers exist -> those markers are why they look / hear B!G
 *   no_big_markers              nothing B!G found
 *   unknown_program             no active / last journey on record
 *
 * Read-only. No ATC data: big assignment* / big aggregate level are not read, and participant metadata goes through
 * stripHidden, so the B!G level map (mapatcmodeltobiglevel, a HIDDEN_KEY) is never read or returned — B!G level
 * questions go to eiflixAccess. Watson purchases: use finance.
 */
const { C, docsOf, docById, stripHidden } = require("../collection");
const { envelope, emptyEnvelope, parseOptions, PARTICIPANT_INPUT_SCHEMA, toIso, refId, normalizeStatus, plural } = require("../envelope");
const { familyOfDoc } = require("./purchase");
const { programOfLabel } = require("./finance");

const BIG_TEXT = /(^|[^a-z])b[i!]g([^a-z]|$)/i;
const LIVE_JOURNEY = new Set(["initiated", "ongoing"]);
const first = (...v) => v.find((x) => x != null && x !== "") ?? null;
const nameOf = (d) => (d ? d.journey || d.name || d.title || null : null);

function journeyInfo(id, journeys) {
  if (!id) return null;
  const doc = journeys.get(id) || null;
  const f = familyOfDoc(doc);
  return { journeyid: id, journeyname: nameOf(doc), atcmodel: f.atcmodel, family: doc ? f.family : null, matchedBy: f.matchedBy };
}

/** Which program the system treats as theirs: activejourney, else a live purchase, else lastcompletedjourney. */
function programOf(pmd, pjps, journeys) {
  const live = pjps.find((j) => LIVE_JOURNEY.has(normalizeStatus(j.journeystatus))) || null;
  const id = refId(pmd?.activejourney) || (live ? refId(live.journeyref) : null) || refId(pmd?.lastcompletedjourney) || null;
  const source = refId(pmd?.activejourney) ? "participant metadata.activejourney" : live ? "live participantjourneyproduct" : id ? "participant metadata.lastcompletedjourney" : null;
  const info = journeyInfo(id, journeys);
  return info ? { ...info, source } : null;
}

/**
 * Sales record = salesleads where profileid (written by the Sales CRM sync, service.js updateSalesLead). Only LEAD_FIELDS
 * leave (no amounts, phone, email, billing or notes).
 *   status: null = pending, "Approved" / "Rejected" (saleslead screen).
 *   applied: a participantjourneyproduct has salesleadsref -> this lead, or is the lead's participantjourneyproductid /
 *     upgradeto… / downgradeto… — i.e. onboarding (create-watson-profile) has processed it.
 *   soldProgram: newest lead not rejected, with a journey, journeytype new | upgrade | downgrade.
 *   downgradeRequests: every downgrade lead; pending = not rejected and not applied yet.
 */
const LEAD_FIELDS = Object.freeze(["journey", "journeytype", "purchaselabel", "status", "statusupdateddate", "purchasedate", "date",
  "salespersonname", "addons", "participantjourneyproductid", "upgradefromparticipantjourneyproductid", "upgradetoparticipantjourneyproductid",
  "downgradefromparticipantjourneyproductid", "downgradetoparticipantjourneyproductid", "downgradetonewpurchase"]);
const pickLead = (l) => Object.fromEntries([["id", l.id], ...LEAD_FIELDS.filter((k) => l[k] !== undefined).map((k) => [k, l[k]])]);
const SOLD_TYPES = new Set(["new", "upgrade", "downgrade"]);
const lower = (v) => (v == null || v === "" ? null : String(v).trim().toLowerCase());

/** Allow-listed view of the participant's sales leads, newest first. Pure. */
function salesLeadsOf(leads, pjps, journeys) {
  const appliedIds = new Set(pjps.map((j) => refId(j.salesleadsref)).filter(Boolean));
  const pjpIds = new Set(pjps.map((j) => j.id));
  return (leads || []).map(pickLead).map((l) => {
    const links = {
      participantjourneyproductid: l.participantjourneyproductid ?? null,
      upgradefromparticipantjourneyproductid: l.upgradefromparticipantjourneyproductid ?? null,
      upgradetoparticipantjourneyproductid: l.upgradetoparticipantjourneyproductid ?? null,
      downgradefromparticipantjourneyproductid: l.downgradefromparticipantjourneyproductid ?? null,
      downgradetoparticipantjourneyproductid: l.downgradetoparticipantjourneyproductid ?? null,
      downgradetonewpurchase: l.downgradetonewpurchase ?? null,
    };
    const toIds = [links.participantjourneyproductid, links.upgradetoparticipantjourneyproductid, links.downgradetoparticipantjourneyproductid].filter(Boolean);
    return {
      leadid: l.id, date: toIso(first(l.purchasedate, l.date)), journeytype: lower(l.journeytype),
      status: lower(l.status) || "pending", statusupdateddate: toIso(l.statusupdateddate),
      journey: journeyInfo(refId(l.journey), journeys), purchaselabel: l.purchaselabel ?? null, labelProgram: programOfLabel(l.purchaselabel),
      salesperson: l.salespersonname ?? null, addons: Array.isArray(l.addons) ? l.addons.length : 0,
      applied: appliedIds.has(l.id) || toIds.some((id) => pjpIds.has(id)), links,
    };
  }).sort((a, b) => (b.date || "").localeCompare(a.date || ""));
}

const EMPTY = "No participant metadata, journey purchase or sales lead on record for this profile.";
const check = (marker, present, detail, effect) => ({ marker, present: !!present, detail: detail ?? null, effect });

/** Pure projection. raw = { pmd, pjps[], journeys[], cohorts[], invitations[], arenas[], emails[], pushes[] } */
function project(raw, opts = {}) {
  const { now } = parseOptions(opts);
  const pmd = stripHidden(raw.pmd) || null;
  const journeys = new Map((raw.journeys || []).map((j) => [j.id, j]));
  const pjps = raw.pjps || [];
  if (!pmd && !pjps.length && !(raw.leads || []).length) return emptyEnvelope(EMPTY, now, { verdict: "unknown_program" });
  const program = programOf(pmd, pjps, journeys);

  const leads = salesLeadsOf(raw.leads, pjps, journeys);
  const sold = leads.find((l) => l.status !== "rejected" && SOLD_TYPES.has(l.journeytype) && l.journey) || null;
  const soldProgram = sold ? { leadid: sold.leadid, journeytype: sold.journeytype, status: sold.status, applied: sold.applied, date: sold.date, purchaselabel: sold.purchaselabel, ...sold.journey } : null;
  const salesVsSystem = soldProgram?.family && program?.family ? (soldProgram.family === program.family ? "match" : "mismatch") : "unknown";
  const downgradeRequests = leads.filter((l) => l.journeytype === "downgrade").map((l) => ({ ...l, pending: l.status !== "rejected" && !l.applied }));
  const pendingDowngrades = downgradeRequests.filter((l) => l.pending);
  const soldName = soldProgram ? soldProgram.journeyname || soldProgram.purchaselabel || soldProgram.journeyid : null;

  const active = journeyInfo(refId(pmd?.activejourney), journeys);
  const last = journeyInfo(refId(pmd?.lastcompletedjourney), journeys);
  const purchased = pjps.map((j) => ({
    participantjourneyproductid: j.id, ...journeyInfo(refId(j.journeyref), journeys),
    journeystatus: j.journeystatus ?? null, purchasedate: toIso(j.purchasedate), subscriptionstart: toIso(j.subscriptionstart),
  }));
  const bigPurchases = purchased.filter((p) => p.family === "BiG" && normalizeStatus(p.journeystatus) !== "cancelled");
  const livePjp = pjps.find((j) => LIVE_JOURNEY.has(normalizeStatus(j.journeystatus)));
  const metadataVsPurchase = active && livePjp && refId(livePjp.journeyref) !== active.journeyid
    ? { activejourney: active.journeyid, livePurchaseJourney: refId(livePjp.journeyref), note: "participant metadata.activejourney differs from the live purchase" } : null;

  const msg = (kind) => (d) => ({ kind, id: d.id, title: first(d.subject, d.title, d.templatename), broadcastname: first(d.broadcastname), sentAt: toIso(first(d.date, d.sentAt, d.created)) });
  const messages = [...(raw.emails || []).map(msg("email")), ...(raw.pushes || []).map(msg("push"))]
    .filter((m) => BIG_TEXT.test(`${m.title || ""} ${m.broadcastname || ""}`))
    .sort((a, b) => (b.sentAt || "").localeCompare(a.sentAt || ""));

  const cohorts = (raw.cohorts || []).map((c) => ({ cohortid: c.id, name: first(c.cohortname, c.name, c.title), marathonref: refId(c.marathonref), eventref: refId(c.eventref) }));
  const invitations = (raw.invitations || []).map((i) => ({ id: i.id, eventref: refId(i.eventref), status: i.status ?? null, created: toIso(i.created), expirydate: toIso(i.expirydate) }));
  const arenas = (raw.arenas || []).map((a) => ({ id: a.id, eventref: refId(a.eventref), queueid: refId(a.queueid), status: a.status ?? null }));

  const lists = "listed as a B!G participant (B!G cohorts / dashboard select participant metadata.activejourney, else lastcompletedjourney, in journeys with atcmodel B!G)";
  const items = [
    check("activejourney_big", active?.family === "BiG", active, lists),
    check("lastcompletedjourney_big", !active && last?.family === "BiG", last, lists),
    check("purchased_big_journey", bigPurchases.length, bigPurchases.length ? bigPurchases : null, "a B!G journey purchase on record (participantjourneyproduct)"),
    check("big_cohort_member", cohorts.length, cohorts.length ? cohorts : null, "in a B!G cohort: cohort messages and cohort-based event eligibility"),
    check("big_invitation", invitations.length, invitations.length ? invitations : null, "B!G invitations sent (biginvitation)"),
    check("arena_participant", arenas.length, arenas.length ? arenas : null, "B!G arena / live event participation (arena participant)"),
    check("big_messages", messages.length, messages.length ? { total: messages.length, latest: messages.slice(0, 5) } : null, "email / push titled B!G (WhatsApp: use communication)"),
  ];
  const present = items.filter((i) => i.present);

  let verdict, next;
  if (!program) { verdict = "unknown_program"; next = "No active or last journey on record — escalate to confirm the program bought (purchase / finance / sales)."; }
  else if (program.family === "BiG") {
    verdict = "big_journey_assigned";
    next = salesVsSystem === "mismatch"
      ? `The system journey is B!G but sales sold ${soldName} (${soldProgram.atcmodel || soldProgram.family}, ${soldProgram.journeytype}) — the journey mapping is wrong: correct the journey to the one sold.`
      : "The system journey itself is B!G. If they bought another program, the journey mapping is wrong: compare with finance (Watson purchase) and the sales record, then correct the journey.";
  }
  else if (present.length) { verdict = "non_big_with_big_markers"; next = `Program is ${program.atcmodel || program.family}; the B!G markers below are why they look / hear B!G — the concerned team removes or corrects them.`; }
  else { verdict = "no_big_markers"; next = "No B!G marker in StarLabs — check WhatsApp (communication) and the Watson purchase (finance)."; }
  if (pendingDowngrades.length) next += ` A downgrade request is registered and not applied yet (lead ${pendingDowngrades.map((l) => l.leadid).join(", ")}, ${pendingDowngrades[0].status}).`;
  if (!leads.length) next += " No sales lead on record — escalate to sales to confirm the program sold.";

  const salesText = soldProgram
    ? ` · sales: ${soldName} (${soldProgram.atcmodel || soldProgram.family}, ${soldProgram.journeytype}, ${soldProgram.status})${salesVsSystem === "mismatch" ? " ≠ system" : ""}`
    : " · no sales lead";
  const progText = program ? `${program.journeyname || program.journeyid} (${program.atcmodel || program.family}; from ${program.source})` : "none";
  const headline = `Program: ${progText} · ${present.length ? `B!G markers: ${present.map((i) => i.marker).join(", ")}` : "no B!G markers"}` +
    (metadataVsPurchase ? " · activejourney ≠ live purchase" : "") + salesText +
    (pendingDowngrades.length ? ` · ${plural(pendingDowngrades.length, "downgrade request")} pending` : "") + ` · ${verdict}`;

  return envelope({
    now,
    summary: {
      headline, verdict, nextStep: next,
      program,
      programRule: "program = journey.atcmodel of participant metadata.activejourney, else the live purchase, else lastcompletedjourney (journey name when atcmodel is empty)",
      activejourney: active, lastcompletedjourney: last, metadataVsPurchase,
      purchasedPrograms: purchased,
      soldProgram, salesVsSystem, downgradeRequests, salesLeads: leads,
      customerstatus: pmd?.customerstatus ?? null,
    },
    counts: {
      total: items.length, bigMarkers: present.length, purchases: purchased.length, bigPurchases: bigPurchases.length,
      salesLeads: leads.length, pendingDowngrades: pendingDowngrades.length,
      bigCohorts: cohorts.length, bigInvitations: invitations.length, arenaParticipations: arenas.length, bigMessages: messages.length,
    },
    items,
  });
}

async function load(profileid, opts = {}, ctx = {}) {
  const uid = ctx.participant?.uid || null;
  const [pmd, pjps, journeys, leads, byPid, byUid, invitations, arenas, emails, pushes] = await Promise.all([
    docById(C.PMD, profileid),
    docsOf(C.PJP, (c) => c.where("profileid", "==", profileid)),
    docsOf(C.JOURNEY).catch(() => []),
    docsOf(C.SALES_LEADS, (c) => c.where("profileid", "==", profileid)).then((ls) => ls.map(pickLead)).catch(() => []),
    docsOf(C.BIG_COHORTS, (c) => c.where("participantidlist", "array-contains", profileid)).catch(() => []),
    uid ? docsOf(C.BIG_COHORTS, (c) => c.where("members", "array-contains", uid)).catch(() => []) : [],
    docsOf(C.BIG_INVITATION, (c) => c.where("profileid", "==", profileid)).catch(() => []),
    docsOf(C.ARENA_PARTICIPANT, (c) => c.where("profileid", "==", profileid)).catch(() => []),
    docsOf(C.EMAIL_ARCHIVE, (c) => c.where("profileid", "==", profileid)).catch(() => []),
    docsOf(C.NOTIFICATION_RECORD, (c) => c.where("profileid", "array-contains", profileid)).catch(() => []),
  ]);
  if (!pmd && !pjps.length && !leads.length) return emptyEnvelope(EMPTY, parseOptions(opts).now, { verdict: "unknown_program" });
  const seen = new Set();
  const cohorts = [...byPid, ...byUid].filter((c) => (seen.has(c.id) ? false : seen.add(c.id)));
  return project({ pmd, pjps, journeys, leads, cohorts, invitations, arenas, emails, pushes }, opts);
}

module.exports = Object.freeze({
  name: "programCheck",
  description: "Which program the system puts the participant in (journey.atcmodel: B!G | LYL | uP! | CPM | …, from activejourney, else the live purchase, else lastcompletedjourney) and every B!G marker on their record with what it does: B!G active / last journey (B!G participant lists), B!G purchase, B!G cohort membership, B!G invitations, arena participation, B!G-titled emails / push. Plus the sales record (salesleads, allow-listed fields only): soldProgram (journey sold, new / upgrade / downgrade, approved / pending / rejected, applied by onboarding or not), salesVsSystem match | mismatch | unknown, and downgradeRequests (pending = not rejected, not applied). verdict big_journey_assigned | non_big_with_big_markers | no_big_markers | unknown_program, with the next step. Use for 'I am X, not B!G, but I get B!G messages / my journey shows B!G'. Watson purchase: use finance; WhatsApp: use communication.",
  input_schema: PARTICIPANT_INPUT_SCHEMA,
  sources: [C.PMD.name, C.PJP.name, C.JOURNEY.name, C.SALES_LEADS.name, C.BIG_COHORTS.name, C.BIG_INVITATION.name, C.ARENA_PARTICIPANT.name, C.EMAIL_ARCHIVE.name, C.NOTIFICATION_RECORD.name],
  handler: (input, ctx = {}) => load(input.profileid, { ...input, now: ctx.now }, ctx),
  load, project, programOf, salesLeadsOf, pickLead, LEAD_FIELDS,
});
