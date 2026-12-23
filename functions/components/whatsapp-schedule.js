/**
 * whatsapp-schedule.js: hands a WhatsApp message to WATI for later, and takes one out again (2026-12-22). WATI keeps the schedule;
 * nothing is stored on our side, and the screens read the list straight from WATI.
 *
 * No Firebase and no network of its own: WATI, the holds and the clock are passed in (`deps`).
 */
const { watiText } = require("./wati-answer");

const PART = 200;            // people in one WATI broadcast: WATI took up to a minute for 130
const MOST_PEOPLE = 1000;
const MOST_NAME = 100;       // characters of a broadcast name
const MINUTE = 60_000;
const SOONEST = 2 * MINUTE;  // WATI sends a time that has passed AT ONCE, so there is always some room
const LATEST = 31 * 24 * 60 * MINUTE;   // the screens' list looks this far back and ahead

/** Something to tell the person who asked. Nothing was scheduled or cancelled. */
class Refusal extends Error {}

/** The number as WATI takes it, digits only; '' for a field that is not a phone number (one with an email address in it). */
function watiNumber(value) {
  const text = String(value ?? "").trim();
  const digits = /^[+\d\s\-().]+$/.test(text) ? text.replace(/\D/g, "") : "";
  return digits.length >= 8 && digits.length <= 15 ? digits : "";
}

/** The broadcast's name; a message in several parts says which part, within WATI's room for a name. */
function partName(name, part, parts) {
  const which = parts > 1 ? ` (${part + 1} of ${parts})` : "";
  return name.slice(0, MOST_NAME - which.length).trimEnd() + which;
}

const saidByWati = (body) => watiText(body?.description) || watiText(body?.result) || watiText(body);
const sentence = (words) => (words && !/[.!?]$/.test(words) ? `${words}.` : words);
const said = (count) => `${count} ${count === 1 ? "person" : "people"}`;

/** What WATI's answer, or its silence, to one schedule call means: in (with its id), out, or unsure. */
function readScheduled({ status, body }) {
  if (status >= 200 && status < 300) {
    if (body?.ok === false) return { state: "out", reason: saidByWati(body) || "WATI refused it" };
    const id = watiText(body?.result?.id);
    return id ? { state: "in", id, refused: Array.isArray(body.invalidContacts) ? body.invalidContacts.length : 0 } : { state: "unsure" };
  }
  if (status >= 400 && status < 500 && status !== 408) return { state: "out", reason: saidByWati(body) || `WATI refused it (${status})` };
  return { state: "unsure" };
}

/** The same for one cancel call: `out` only when WATI says so. */
function readCancelled({ status, body }) {
  if (status >= 200 && status < 300 && body?.ok !== false && body?.result !== false) return { state: "out", reason: "" };
  if (status >= 200 && status < 500 && status !== 408) return { state: "in", reason: sentence(saidByWati(body) || `WATI refused (${status})`) };
  return { state: "unsure", reason: "" };
}

/**
 * @param {object} body the request: `action` create | cancel, …
 * @param {{now: () => number, heldIds: () => Promise<Set<string>>, schedule: (body: object) => Promise<{status: number, body: any}>,
 *   cancel: (id: string) => Promise<{status: number, body: any}>}} deps `status` 0: no answer
 * @returns {Promise<{ok: boolean, state: string, reason: string, people?: number, leftoutcount?: number, made?: object[]}>}
 *   state: in · out · unsure (WATI did not answer: it may or may not be there)
 */
async function handleSchedule(body, deps) {
  try {
    if (body?.action === "create") return await create(body, deps);
    if (body?.action === "cancel") return await cancel(body, deps);
    throw new Refusal("Unknown action");
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { ok: false, state: body?.action === "cancel" ? "in" : "out", reason: error.message };
  }
}

/** Everyone in it, or nobody. */
async function create(body, deps) {
  const templateName = String(body.templateName ?? "").trim();
  if (!templateName) throw new Refusal("Choose a template.");
  const name = String(body.broadcastName ?? "").replace(/\s+/g, " ").trim();
  if (!name) throw new Refusal("Give the broadcast a name.");
  if (name.length > MOST_NAME) throw new Refusal(`The broadcast name can have at most ${MOST_NAME} characters.`);
  const at = typeof body.scheduledAt === "string" ? Date.parse(body.scheduledAt) : NaN;
  if (Number.isNaN(at)) throw new Refusal("Choose a date and a time.");
  if (at - deps.now() < SOONEST) throw new Refusal("That time is too close. Choose a later one.");
  if (at - deps.now() > LATEST) throw new Refusal("Choose a time within 30 days.");
  const people = Array.isArray(body.participants) ? body.participants : [];
  if (!people.length) throw new Refusal("There is no one to send to.");
  const params = (Array.isArray(body.customParams) ? body.customParams : []).map((p) => ({ name: String(p?.name ?? ""), value: String(p?.value ?? "") }));

  const held = await deps.heldIds().catch((error) => {
    console.error('Could not read who is on hold:', error);
    throw new Refusal("Could not check who is on hold, so nothing was scheduled. Try again.");
  });
  const ready = people.filter((p) => !(p?.profileid && held.has(String(p.profileid))) && watiNumber(p?.phonenumber));
  if (!ready.length) throw new Refusal("No one here can get it: on hold, or no usable phone number.");
  if (ready.length > MOST_PEOPLE) throw new Refusal(`At most ${MOST_PEOPLE.toLocaleString("en-US")} people can be scheduled at a time.`);

  const lists = Array.from({ length: Math.ceil(ready.length / PART) }, (_, i) => ready.slice(i * PART, (i + 1) * PART));
  let made = [], leftoutcount = people.length - ready.length, reason = "", unsure = false;
  for (let i = 0; i < lists.length && !reason && !unsure; i++) {
    if (at - deps.now() < SOONEST) { reason = "The time came too close before everyone was scheduled."; break; }
    const broadcastName = partName(name, i, lists.length);
    const answer = readScheduled(await deps.schedule({
      broadcastName, templateName, scheduledAt: new Date(at).toISOString(),
      receivers: lists[i].map((p) => ({
        whatsappNumber: watiNumber(p.phonenumber),
        // a function, not the name itself: "$&" in a name would be read as a pattern
        customParams: params.map((c) => ({ name: c.name, value: c.value.replace(/\{\{name\}\}/g, () => String(p.name ?? "").trim()) })),
      })),
    }));
    if (answer.state === "unsure") unsure = true;
    else if (answer.state === "out") reason = sentence(answer.reason);
    else {
      made.push({ id: answer.id, name: broadcastName, people: Math.max(0, lists[i].length - answer.refused) });
      if (answer.refused >= lists[i].length) reason = "WATI took none of these phone numbers.";   // a broadcast to nobody: out again, below
      else leftoutcount += answer.refused;
    }
  }
  const count = () => made.reduce((n, m) => n + m.people, 0);
  if (!reason && !unsure) return { ok: true, state: "in", reason: "", people: count(), leftoutcount, made };

  // Not everyone is in. The rest comes out again, or a second try would reach some people twice.
  const still = [];
  for (const m of made) if (readCancelled(await deps.cancel(m.id)).state !== "out" && m.people) still.push(m);
  made = still;
  if (made.length) reason = `${reason} ${said(count())} may still get it: cancel it under Scheduled before you try again.`.trim();
  return { ok: false, state: unsure || made.length ? "unsure" : "out", reason, people: count(), leftoutcount, made };
}

async function cancel(body, deps) {
  const id = String(body.id ?? "");
  if (!/^[A-Za-z0-9_-]{8,60}$/.test(id)) throw new Refusal("Missing id");
  const answer = readCancelled(await deps.cancel(id));
  return { ok: answer.state === "out", ...answer };
}

module.exports = { handleSchedule, readScheduled, readCancelled, partName, watiNumber };
