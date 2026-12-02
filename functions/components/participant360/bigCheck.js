/**
 * participant360/bigCheck.js — not a tool. Feeds purchase.summary.programCheck (merged from the old programCheck tool,
 * #11988 "I am CPM, not B!G, but I get B!G messages and my journey shows B!G").
 *
 * The PROGRAM itself comes from purchase (summary.journeyFamily, program.js rule: journey.atcmodel of
 * activejourney, else the active purchase, else lastcompletedjourney). This module adds what purchase does not read:
 *
 * B!G markers (there is NO single "is B!G" flag):
 *   activejourney_big        participant metadata.activejourney is a B!G journey
 *                            -> B!G participant lists (big-cohorts / big-dashboard: activejourney in B!G journeys)
 *   lastcompletedjourney_big lastcompletedjourney is B!G and there is NO activejourney -> same lists
 *   purchased_big_journey    a participantjourneyproduct (not cancelled) on a B!G journey
 *   big_cohort_member        in a `big cohorts` doc (participantidlist has the profileid, or members has the uid)
 *   big_invitation           `biginvitation` docs for the profileid
 *   arena_participant        `arena participant` docs -> B!G arena / live event participation
 *   big_messages             email archive / push (notificationrecord) whose title or broadcast name says B!G
 *                            (WhatsApp is matched by phone — use the communication tool for it)
 *
 * Sales record = salesleads where profileid (Sales CRM sync, service.js updateSalesLead). Only LEAD_FIELDS leave
 * (no amounts, phone, email, billing or notes).
 *   status: null = pending, "Approved" / "Rejected" (saleslead screen).
 *   applied: a participantjourneyproduct has salesleadsref -> this lead, or is the lead's participantjourneyproductid /
 *     upgradeto… / downgradeto… — i.e. onboarding (create-watson-profile) has processed it.
 *   soldProgram: newest lead not rejected, with a journey, journeytype new | upgrade | downgrade.
 *   downgradeRequests: every downgrade lead; pending = not rejected and not applied yet.
 *
 * verdict: big_journey_assigned | non_big_with_big_markers | no_big_markers | unknown_program (+ nextStep).
 *
 * Read-only. No ATC data: big assignment* / big aggregate level are not read, and participant metadata must arrive
 * through stripHidden, so the B!G level map (mapatcmodeltobiglevel, a HIDDEN_KEY) is never read or returned.
 */
const { C, docsOf } = require("./collection");
const { toIso, refId, normalizeStatus } = require("./envelope");
const { familyOfDoc, programOfLabel } = require("./program");
const { roleOf } = require("./tools/finance");
const watsonApi = require("./watsonApi");

/**
 * The program Watson (finance) holds for the participant, from the Watson HTTP endpoint (same call as `finance`).
 * Watson stores no journey id: the program comes from the purchase's free-text label (programOfLabel). Current =
 * newest live purchase whose role is "journey" (not an add-on, not one upgraded / downgraded from) — finance's rule.
 * w = fetchFinance() result { status, raw?, error?, ms? } | null
 * -> { status: ok | not_found | not_configured | error | not_checked, error, current, others[] }
 */
function watsonProgramOf(w) {
  if (!w) return { status: "not_checked", error: null, current: null, others: [] };
  if (w.status !== "ok") return { status: w.status, error: w.error ?? null, current: null, others: [] };
  const rows = (w.raw?.purchases || []).map((pu) => {
    const cancelled = pu.cancelled === true || pu.purchasestatus === "cancelled";
    const label = first(pu.product, pu.purchaselabel);
    const p = programOfLabel(label);
    return { purchaseid: pu.id ?? pu.docid ?? null, label, purchasestatus: pu.purchasestatus ?? null, purchasedate: toIso(first(pu.purchasedate_ts, pu.purchasedate)),
      role: roleOf(pu, cancelled), cancelled, family: p.family, matchedBy: p.matchedBy };
  }).sort((a, b) => (b.purchasedate || "").localeCompare(a.purchasedate || ""));
  const live = rows.filter((r) => !r.cancelled);
  const current = live.find((r) => r.role === "journey") || null;
  return { status: "ok", error: null, current, others: live.filter((r) => r !== current) };
}

const BIG_TEXT = /(^|[^a-z])b[i!]g([^a-z]|$)/i;
const LIVE_JOURNEY = new Set(["initiated", "ongoing"]);
const SOLD_TYPES = new Set(["new", "upgrade", "downgrade"]);
const first = (...v) => v.find((x) => x != null && x !== "") ?? null;
const nameOf = (d) => (d ? d.journey || d.name || d.title || null : null);
const lower = (v) => (v == null || v === "" ? null : String(v).trim().toLowerCase());

function journeyInfo(id, journeys) {
  if (!id) return null;
  const doc = journeys.get(id) || null;
  const f = familyOfDoc(doc);
  return { journeyid: id, journeyname: nameOf(doc), atcmodel: f.atcmodel, family: doc ? f.family : null, matchedBy: f.matchedBy };
}

const LEAD_FIELDS = Object.freeze(["journey", "journeytype", "purchaselabel", "status", "statusupdateddate", "purchasedate", "date",
  "salespersonname", "addons", "participantjourneyproductid", "upgradefromparticipantjourneyproductid", "upgradetoparticipantjourneyproductid",
  "downgradefromparticipantjourneyproductid", "downgradetoparticipantjourneyproductid", "downgradetonewpurchase"]);
const pickLead = (l) => Object.fromEntries([["id", l.id], ...LEAD_FIELDS.filter((k) => l[k] !== undefined).map((k) => [k, l[k]])]);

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

const check = (marker, present, detail, effect) => ({ marker, present: !!present, detail: detail ?? null, effect });

/**
 * Pure. program = purchase's journeyFamily + source ({ family, journeyid, journeyname, atcmodel, matchedBy, source }) | null.
 * raw = { pmd (already stripHidden), pjps[], journeys[], leads[], cohorts[], invitations[], arenas[], emails[], pushes[] }
 * -> { block (summary.programCheck), headlinePart, counts }
 */
function bigCheckOf(raw, program) {
  const pmd = raw.pmd || null;
  const journeys = new Map((raw.journeys || []).map((j) => [j.id, j]));
  const pjps = raw.pjps || [];

  const leads = salesLeadsOf(raw.leads, pjps, journeys);
  const sold = leads.find((l) => l.status !== "rejected" && SOLD_TYPES.has(l.journeytype) && l.journey) || null;
  const soldProgram = sold ? { leadid: sold.leadid, journeytype: sold.journeytype, status: sold.status, applied: sold.applied, date: sold.date, purchaselabel: sold.purchaselabel, ...sold.journey } : null;
  const salesVsSystem = soldProgram?.family && program?.family ? (soldProgram.family === program.family ? "match" : "mismatch") : "unknown";
  // Watson (finance) program vs the system journey — "other" (a label no rule recognises) cannot be compared
  const watson = watsonProgramOf(raw.watson);
  const wf = watson.current?.family;
  const watsonVsSystem = wf && wf !== "other" && program?.family ? (wf === program.family ? "match" : "mismatch") : "unknown";
  const watsonVsSales = wf && wf !== "other" && soldProgram?.family ? (wf === soldProgram.family ? "match" : "mismatch") : "unknown";
  const watsonName = watson.current ? `${watson.current.label || watson.current.purchaseid} (${wf})` : null;
  const downgradeRequests = leads.filter((l) => l.journeytype === "downgrade").map((l) => ({ ...l, pending: l.status !== "rejected" && !l.applied }));
  const pendingDowngrades = downgradeRequests.filter((l) => l.pending);
  const soldName = soldProgram ? soldProgram.journeyname || soldProgram.purchaselabel || soldProgram.journeyid : null;

  const active = journeyInfo(refId(pmd?.activejourney), journeys);
  const last = journeyInfo(refId(pmd?.lastcompletedjourney), journeys);
  const bigPurchases = pjps
    .map((j) => ({ participantjourneyproductid: j.id, ...journeyInfo(refId(j.journeyref), journeys), journeystatus: normalizeStatus(j.journeystatus) }))
    .filter((p) => p.family === "BiG" && p.journeystatus !== "cancelled");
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
  const markers = [
    check("activejourney_big", active?.family === "BiG", active, lists),
    check("lastcompletedjourney_big", !active && last?.family === "BiG", last, lists),
    check("purchased_big_journey", bigPurchases.length, bigPurchases.length ? bigPurchases : null, "a B!G journey purchase on record (participantjourneyproduct)"),
    check("big_cohort_member", cohorts.length, cohorts.length ? cohorts : null, "in a B!G cohort: cohort messages and cohort-based event eligibility"),
    check("big_invitation", invitations.length, invitations.length ? invitations : null, "B!G invitations sent (biginvitation)"),
    check("arena_participant", arenas.length, arenas.length ? arenas : null, "B!G arena / live event participation (arena participant)"),
    check("big_messages", messages.length, messages.length ? { total: messages.length, latest: messages.slice(0, 5) } : null, "email / push titled B!G (WhatsApp: use communication)"),
  ];
  const present = markers.filter((i) => i.present);

  let verdict, nextStep;
  if (!program?.journeyid) { verdict = "unknown_program"; nextStep = "No active or last journey on record — escalate to confirm the program bought (purchase / finance / sales)."; }
  else if (program.family === "BiG") {
    verdict = "big_journey_assigned";
    nextStep = salesVsSystem === "mismatch"
      ? `The system journey is B!G but sales sold ${soldName} (${soldProgram.atcmodel || soldProgram.family}, ${soldProgram.journeytype}) — the journey mapping is wrong: correct the journey to the one sold.`
      : "The system journey itself is B!G. If they bought another program, the journey mapping is wrong: compare with finance (Watson purchase) and the sales record, then correct the journey.";
  } else if (present.length) {
    verdict = "non_big_with_big_markers";
    nextStep = `Program is ${program.atcmodel || program.family}; the B!G markers are why they look / hear B!G — the concerned team removes or corrects them.`;
  } else { verdict = "no_big_markers"; nextStep = "No B!G marker in StarLabs — check WhatsApp (communication) and the Watson purchase (finance)."; }
  if (watsonVsSystem === "mismatch") {
    nextStep += ` Watson (finance) holds ${watsonName}, not the system journey's ${program.atcmodel || program.family}` +
      (salesVsSystem === "mismatch" && watsonVsSales === "match" ? " — Watson and sales agree, so the StarLabs journey is the one to correct." : " — confirm with finance which program was bought.");
  } else if (watsonVsSystem === "match" && salesVsSystem === "mismatch") {
    nextStep += ` Watson (finance) agrees with the system (${watsonName}); only the sales lead differs — confirm with sales.`;
  } else if (watson.status !== "ok" && program?.journeyid) {
    nextStep += ` Watson not checked (${watson.status === "not_configured" ? "finance endpoint not configured" : watson.status === "not_found" ? "no Watson record" : watson.error || watson.status}) — compare with the Watson purchase by hand.`;
  }
  if (pendingDowngrades.length) nextStep += ` A downgrade request is registered and not applied yet (lead ${pendingDowngrades.map((l) => l.leadid).join(", ")}, ${pendingDowngrades[0].status}).`;
  if (!leads.length) nextStep += " No sales lead on record — escalate to sales to confirm the program sold.";

  const headlinePart = `program ${program?.journeyid ? program.atcmodel || program.family : "unknown"}` +
    (present.length ? ` · B!G markers: ${present.map((i) => i.marker).join(", ")}` : " · no B!G markers") +
    (metadataVsPurchase ? " · activejourney ≠ live purchase" : "") +
    (soldProgram ? ` · sales: ${soldName} (${soldProgram.atcmodel || soldProgram.family}, ${soldProgram.journeytype}, ${soldProgram.status})${salesVsSystem === "mismatch" ? " ≠ system" : ""}` : " · no sales lead") +
    (watson.current ? ` · Watson: ${watsonName}${watsonVsSystem === "mismatch" ? " ≠ system" : ""}` : watson.status === "ok" ? " · Watson: no live journey purchase" : ` · Watson not checked (${watson.status})`) +
    (pendingDowngrades.length ? ` · ${pendingDowngrades.length} downgrade request${pendingDowngrades.length === 1 ? "" : "s"} pending` : "") +
    ` · ${verdict}`;

  return {
    headlinePart,
    block: {
      verdict, nextStep,
      program: program?.journeyid ? program : null,
      programRule: "program = journey.atcmodel of participant metadata.activejourney, else the active purchase, else lastcompletedjourney (journey name when atcmodel is empty)",
      markers, metadataVsPurchase,
      soldProgram, salesVsSystem, downgradeRequests, salesLeads: leads,
      // Watson (finance) side: the current live journey purchase and its program (from the label)
      watsonProgram: watson, watsonVsSystem, watsonVsSales,
      // the three sources side by side; allAgree null when any side is unknown
      programsCompared: {
        system: program?.family ?? null, sales: soldProgram?.family ?? null, watson: wf && wf !== "other" ? wf : null,
        allAgree: program?.family && soldProgram?.family && wf && wf !== "other" ? program.family === soldProgram.family && soldProgram.family === wf : null,
      },
      counts: {
        bigMarkers: present.length, bigPurchases: bigPurchases.length, salesLeads: leads.length, pendingDowngrades: pendingDowngrades.length,
        bigCohorts: cohorts.length, bigInvitations: invitations.length, arenaParticipations: arenas.length, bigMessages: messages.length,
      },
    },
    counts: { bigMarkers: present.length, salesLeads: leads.length, pendingDowngrades: pendingDowngrades.length, watsonLivePurchases: watson.status === "ok" ? (watson.current ? 1 : 0) + watson.others.length : null },
  };
}

/**
 * The extra reads for bigCheckOf (purchase.load runs them in parallel with its own). Each failure -> [].
 * participant = ctx.participant ({ profileid, email, uid }) — email is how Watson finds the participant first.
 */
async function loadBigRaw(profileid, uid, participant = null) {
  const safe = (p) => p.catch(() => []);
  const [leads, byPid, byUid, invitations, arenas, emails, pushes, watson] = await Promise.all([
    safe(docsOf(C.SALES_LEADS, (c) => c.where("profileid", "==", profileid)).then((ls) => ls.map(pickLead))),
    safe(docsOf(C.BIG_COHORTS, (c) => c.where("participantidlist", "array-contains", profileid))),
    uid ? safe(docsOf(C.BIG_COHORTS, (c) => c.where("members", "array-contains", uid))) : [],
    safe(docsOf(C.BIG_INVITATION, (c) => c.where("profileid", "==", profileid))),
    safe(docsOf(C.ARENA_PARTICIPANT, (c) => c.where("profileid", "==", profileid))),
    safe(docsOf(C.EMAIL_ARCHIVE, (c) => c.where("profileid", "==", profileid))),
    safe(docsOf(C.NOTIFICATION_RECORD, (c) => c.where("profileid", "array-contains", profileid))),
    // Watson purchases through the finance endpoint (never throws; not configured -> status not_configured, no call)
    watsonApi.fetchFinance({ email: participant?.email ?? null, profileid }).catch((e) => ({ status: "error", error: e.message })),
  ]);
  const cohorts = [...new Map([...byPid, ...byUid].map((c) => [c.id, c])).values()];
  return { leads, cohorts, invitations, arenas, emails, pushes, watson };
}

module.exports = Object.freeze({ bigCheckOf, loadBigRaw, salesLeadsOf, pickLead, watsonProgramOf, LEAD_FIELDS, BIG_TEXT });
