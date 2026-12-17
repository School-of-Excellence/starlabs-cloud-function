/**
 * Builds the Slack post for one submitted form (used by particpantFormSubmit_SlackIntegration).
 *
 * A form goes out as ONE message: Slack's 3,000 character limit is per section, not per message, so long
 * forms become several sections under the same header. Only a form too big for a single Slack message
 * is continued in another, and every part then carries the participant's name and "Part x of y".
 */

// Slack rejects a section over 3,000 characters; a small margin is kept.
const SECTION_LIMIT = 2900;
// Slack answers "msg_blocks_too_long" for very large messages and does not document the size.
const MESSAGE_LIMIT = 12000;
const HEADER_LIMIT = 150;

const isBlank = (value) => value === null || value === undefined || value === "";

// Slack's control characters. Left raw, an answer containing "<" can be swallowed or break the post.
const escapeText = (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function answerText(element) {
  const value = element["value"];
  if (isBlank(value)) return " ";
  if (element["type"] === "date" && typeof value.toDate === "function") return value.toDate().toDateString();
  return value;
}

/** One question with its answer, or null when there is nothing to show for it. */
function questionText(element) {
  if (["video", "audio", "label"].includes(element["type"])) return null;
  if (element["fieldname"] === null || element["fieldname"] === undefined) return null;
  let text = `*${escapeText(String(element["fieldname"]).replace(/\n/g, " "))}*\n`;
  if (element["type"] === "array") {
    for (const row of element["value"] || []) {
      for (const key in row) {
        text += `    ${escapeText(key.trim().replace(/\t/g, ""))} : ${isBlank(row[key]) ? " " : escapeText(row[key])}\n`;
      }
    }
  } else {
    text += `    ${escapeText(answerText(element))}\n`;
  }
  return text;
}

/** Cuts a text longer than one section, at a line or word break where there is one. */
function splitText(text, limit) {
  const pieces = [];
  let rest = text;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf("\n", limit - 1) + 1;
    if (cut < limit / 2) cut = rest.lastIndexOf(" ", limit - 1) + 1;
    if (cut < limit / 2) {
      cut = limit;
      // Never cut through "&amp;" or an emoji.
      const partial = rest.slice(0, cut).match(/&[a-z]{0,4}$|[\uD800-\uDBFF]$/);
      if (partial) cut -= partial[0].length;
    }
    pieces.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest.trim()) pieces.push(rest);
  return pieces;
}

/**
 * @param {{participantName: string, formName: string, submittedOn: Date, formArray: object[]}} form
 * @returns {{text: string, blocks: object[]}[]} the messages to post, in order (almost always one)
 */
function buildFormSlackMessages({ participantName, formName, submittedOn, formArray }) {
  // Fill each section with whole questions; a single oversized answer is cut across sections.
  const sections = [];
  let current = "";
  for (const element of formArray || []) {
    const question = questionText(element);
    if (question === null) continue;
    for (const piece of splitText(question, SECTION_LIMIT)) {
      if (current && current.length + piece.length > SECTION_LIMIT) {
        sections.push(current);
        current = "";
      }
      current += piece;
    }
  }
  if (current) sections.push(current);

  const parts = [[]];
  let size = 0;
  for (const section of sections) {
    if (size > 0 && size + section.length > MESSAGE_LIMIT) {
      parts.push([]);
      size = 0;
    }
    parts[parts.length - 1].push(section);
    size += section.length;
  }

  return parts.map((part, i) => {
    const partLabel = parts.length > 1 ? ` (Part ${i + 1} of ${parts.length})` : "";
    const plain = (text) => ({ type: "section", text: { type: "plain_text", text } });
    return {
      // Shown in notifications, where blocks are not.
      text: escapeText(`${participantName} : ${formName}${partLabel}`),
      blocks: [
        { type: "header", text: { type: "plain_text", text: `Participant Name : ${participantName}`.slice(0, HEADER_LIMIT) } },
        plain(`Form : ${formName}${partLabel}`),
        plain(`Submitted Date : ${submittedOn.toDateString()}`),
        // expand: show the whole answer instead of folding it behind "See more".
        ...part.map((text) => ({ type: "section", expand: true, text: { type: "mrkdwn", text } })),
      ],
    };
  });
}

module.exports = { buildFormSlackMessages, SECTION_LIMIT, MESSAGE_LIMIT };
