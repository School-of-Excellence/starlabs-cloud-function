// Which apps a push notification goes to: notificationrecord.receivingapp (operator 2026-12-18).
//
// StarLabs' notification dialog has one checkbox per app and stores the choice as ONE text value
// (starlabs-angular .../ah-notification/receiving-apps.ts, same rules):
//   absent / empty   -> Breakthroughs only (the behaviour before receivingapp existed)
//   one app          -> that app, e.g. "eiflixapp"
//   "all"            -> every app
//   two apps         -> joined by a comma, e.g. "breakthroughsapp,eiflixapp"
// An unknown value reaches no app, as before.

const APPS = ["breakthroughsapp", "eiflixapp", "solarvoiceapp"];

/** The apps a stored receivingapp value names, in APPS order. */
function parse(value) {
  if (value === null || value === undefined || value === "") return ["breakthroughsapp"];
  const text = Array.isArray(value) ? value.join(",") : String(value);
  if (text.trim() === "all") return [...APPS];
  const picked = new Set(text.split(",").map((s) => s.trim()));
  return APPS.filter((a) => picked.has(a));
}

/**
 * The receivingapp text written on each in-app log (notifications/{uid}/logs). The apps read it as one value: EiFlix
 * shows "eiflixapp" and "all" only (workshop repo lib/widgets/notifications/notification_logic.dart). So: one app ->
 * that app; every app, or EiFlix with one other -> "all"; Breakthroughs + Solar Voice -> "breakthroughsapp", which
 * keeps it out of EiFlix. null when no app is named. The exact list goes on the log as receivingapps too.
 */
function logTag(apps) {
  const list = APPS.filter((a) => (apps || []).includes(a));
  if (!list.length) return null;
  if (list.length === 1) return list[0];
  if (list.length === APPS.length || list.includes("eiflixapp")) return "all";
  return "breakthroughsapp";
}

module.exports = { APPS, parse, logTag };
