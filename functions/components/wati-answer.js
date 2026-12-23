/**
 * wati-answer.js: who of a `sendTemplateMessages` batch WATI refused (2026-12-22). Pure, no Firebase, no network.
 *
 * WATI answers 200 with `result: true` even when it refused people. What production really answers (172 batches read):
 *   { result: true, errors: { error: '', invalidWhatsappNumbers: [], invalidCustomParameters: [] } }
 * An entry of a list is not always a number. The refusals seen were texts, for a phone field with an email address in it:
 *   "contact#39: BSUID '+91someone@example.com9876543210' not found"
 * So a person is found by the quoted text first and by a long digit run second, never by the number after `contact#`:
 * where WATI starts counting is not known.
 */

const MIN_DIGITS = 8; // shorter runs (a lone country code, a position) would match the wrong people

/** What WATI said, as one short line; '' when it said nothing readable. */
function watiText(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "string" || typeof value === "number") return String(value).replace(/\s+/g, " ").trim().slice(0, 300);
  if (typeof value !== "object" || Array.isArray(value)) return "";
  for (const key of ["info", "message", "error", "reason", "title"]) {
    const text = watiText(value[key]);
    if (text) return text;
  }
  return watiText(value.errors);
}

const plain = (value) => String(value ?? "").trim().replace(/^\+/, "").toLowerCase();
const withoutSeparators = (value) => String(value ?? "").replace(/[\s\-().]/g, "");
const longDigits = (value) => (String(value).match(/\d+/g) || []).filter((run) => run.length >= MIN_DIGITS);

/** The positions in `people` that one entry names: everyone in the batch with that number. */
function whoIs(entry, people) {
  const text = String(entry ?? "");
  const quoted = text.match(/'(.*)'/) || text.match(/"(.*)"/);
  const named = plain(quoted ? quoted[1] : text);
  const same = named ? people.flatMap((p, i) => (plain(p.phonenumber) === named ? [i] : [])) : [];
  if (same.length) return same;
  const onlyANumber = /^[+\d\s\-().]+$/.test(text);
  const runs = longDigits(onlyANumber ? withoutSeparators(text) : text.replace(/contact#\d+/gi, " "));
  if (!runs.length) return [];
  return people.flatMap((p, i) => (longDigits(withoutSeparators(p.phonenumber)).some((run) => runs.includes(run)) ? [i] : []));
}

/**
 * @param {any} body WATI's answer
 * @param {{phonenumber?: string, name?: string}[]} people the people of this batch, as sent
 * @returns {{sentCount: number, failedCount: number, watiErrors: {phone: ?string, name: ?string, reason: string}[], recognised: boolean}}
 *   sentCount + failedCount is always people.length. `recognised` false = an answer of a shape we don't know: counted as sent.
 */
function readWatiAnswer(body, people) {
  const all = Array.isArray(people) ? people : [];
  const answer = body && typeof body === "object" ? body : {};
  const errors = answer.errors && typeof answer.errors === "object" && !Array.isArray(answer.errors) ? answer.errors : {};
  const numbers = Array.isArray(errors.invalidWhatsappNumbers) ? errors.invalidWhatsappNumbers : [];
  const params = Array.isArray(errors.invalidCustomParameters) ? errors.invalidCustomParameters : [];
  const receivers = Array.isArray(answer.receivers) ? answer.receivers : [];
  const result = String(answer.result ?? "").toLowerCase();

  const reasons = new Map(); // position in the batch -> why
  const unknown = new Set(); // refusals that name nobody we sent to
  const refuse = (positions, reason) => {
    if (!positions.length) unknown.add(reason);
    positions.forEach((i) => { if (!reasons.has(i)) reasons.set(i, reason); });
  };

  numbers.forEach((entry) => {
    const text = watiText(entry);
    refuse(whoIs(text, all), /[a-z]/i.test(text) ? `Invalid phone number (WATI: ${text})` : "Number not on WhatsApp");
  });
  params.forEach((entry) => {
    const text = watiText(entry);
    refuse(whoIs(text, all), `Template variable refused (WATI: ${text || "no reason given"})`);
  });
  // The newer endpoint, used when the first one answers 401 / 404 (shape from WATI's documentation).
  receivers.forEach((receiver, i) => {
    const said = (Array.isArray(receiver?.errors) ? receiver.errors : []).map(watiText).filter(Boolean).join("; ");
    if (receiver?.isValidWhatsAppNumber !== false && !said) return;
    const found = whoIs(receiver?.waId ?? receiver?.target ?? "", all);
    refuse(found.length ? found : (receivers.length === all.length ? [i] : []), said || "Number not on WhatsApp");
  });

  // Nobody named, but WATI refused the batch as a whole.
  const batchText = watiText(errors.error);
  if (result === "false" || (!reasons.size && !unknown.size && batchText)) {
    const reason = batchText || watiText({ ...answer, errors: undefined }) || "WATI refused the message";
    all.forEach((_, i) => { if (!reasons.has(i)) reasons.set(i, reason); });
    unknown.clear(); // already counted: everyone failed
  }

  const watiErrors = [...reasons.entries()].sort((a, b) => a[0] - b[0])
    .map(([i, reason]) => ({ phone: all[i].phonenumber || null, name: all[i].name || null, reason }));
  unknown.forEach((reason) => watiErrors.push({ phone: null, name: null, reason }));
  const failedCount = Math.min(all.length, watiErrors.length);
  return {
    sentCount: all.length - failedCount,
    failedCount,
    watiErrors,
    recognised: ["true", "false"].includes(result) || receivers.length > 0 || Object.keys(errors).length > 0,
  };
}

module.exports = { readWatiAnswer, watiText };
