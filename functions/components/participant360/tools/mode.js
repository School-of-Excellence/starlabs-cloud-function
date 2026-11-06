/**
 * mode — the mode of EACH product the participant holds, and the widgets / playlists configured for
 * that product in that mode.
 *
 * Reads:
 *   participantsproduct — per-product mode / previousmode / nextmode, written by the mode engine
 *     (participantmode.js: calculateParticipantMode + productNextModeUpdate). This is the source of
 *     truth per product. participant metadata.productmode[] is only a de-duplicated list of mode
 *     NAMES with no product attached (participantmode.js:218), so it is a fallback, never the source.
 *   product mode config — { productref, mode, widgets[{ widgetid, title, reference[], mandatory,
 *     dos[], donts[] }], modetips[] }, edited in Angular AppEngagement/product-mode-config. The same
 *     collection the engine copies into participant mode checklist (participantmode.js:264).
 *   participant metadata (participantmode, updatedAt) · profile_data.participantmode · modes (labels,
 *   sequence) · products (names) · participantmetadata exception (projection health).
 *
 * Not read (on purpose): eiflixhomewidgets — that is the EiFlix home screen config, not the
 * per-product mode playlist.
 */
const { C, docsOf, docById, getAllByRef, stripHidden } = require("../collection");
const {
  PARTICIPANT_INPUT_SCHEMA, envelope, emptyEnvelope, parseOptions,
  toIso, refPath, plural,
} = require("../envelope");

const first = (...vals) => vals.find((v) => v != null && v !== "") ?? null;

/** Widgets whose reference[] holds content (playlists / form templates). Others carry no reference. */
const CONTENT_WIDGETS = Object.freeze(["adsplaylist", "solarvoice", "eiflix", "generalcontent", "form"]);

function projectWidget(w) {
  const refs = Array.isArray(w?.reference) ? w.reference.map((r) => refPath(r) ?? (typeof r === "string" ? r : null)).filter(Boolean) : [];
  const isContent = CONTENT_WIDGETS.includes(String(w?.widgetid));
  return {
    widgetid: w?.widgetid ?? null, name: first(w?.title, w?.name, w?.widgetid), mandatory: w?.mandatory === true,
    isContentWidget: isContent, references: refs, referenceCount: refs.length,
    hasContent: isContent ? refs.length > 0 : null,
    dos: Array.isArray(w?.dos) ? w.dos.length : 0, donts: Array.isArray(w?.donts) ? w.donts.length : 0,
  };
}

/** product mode config doc for this product + mode (matched by productref path and exact mode name). */
function configFor(configs, productref, mode) {
  const p = refPath(productref);
  if (!p || mode == null) return null;
  return (configs || []).find((c) => refPath(c.productref) === p && String(c.mode) === String(mode)) || null;
}

/** What the support agent should do with this product's mode configuration. */
function configStatus(cfg, widgets) {
  if (!cfg) return "no_config";            // no product mode config doc for this product + mode
  if (!widgets.length) return "no_widgets"; // doc exists but no widgets configured
  const content = widgets.filter((w) => w.isContentWidget);
  if (content.length && content.every((w) => !w.hasContent)) return "content_missing";
  return "configured";
}

/** Pure projection. raw = { pmd, profile, modes: Map, psps[], names: Map(path -> doc), configs[], exceptions[] } */
function project(raw, opts = {}) {
  const { limit, now } = parseOptions(opts);
  const pmd = stripHidden(raw.pmd) || {};
  const modesCfg = raw.modes || new Map();
  const names = raw.names || new Map();
  const cfgOf = (m) => (m != null ? modesCfg.get(String(m)) : null) || null;
  const label = (m) => { const d = cfgOf(m); return d ? d.label || d.name || d.title || d.mode || null : null; };
  const primary = first(pmd.participantmode, raw.profile?.participantmode);

  const fromProducts = (raw.psps || []).filter((p) => p.mode != null && p.mode !== "");
  let source = "participantsproduct";
  let rows = fromProducts.map((p) => ({
    participantproductid: p.id, productref: p.productref, productStatus: p.status ?? null,
    mode: String(p.mode), previousmode: p.previousmode ?? null, nextmode: p.nextmode ?? null, sequenceorder: p.sequenceorder ?? null,
  }));
  if (!rows.length) {
    // Fallback: mode names only, no product attached -> no config can be matched.
    source = "participant metadata.productmode";
    const modeNames = (Array.isArray(pmd.productmode) ? pmd.productmode : [])
      .map((m) => (typeof m === "string" ? m : first(m?.mode, m?.participantmode, m?.status))).filter((m) => m != null);
    if (!modeNames.length && primary) modeNames.push(primary);
    rows = [...new Set(modeNames.map(String))].map((m) => ({ participantproductid: null, productref: null, productStatus: null, mode: m, previousmode: null, nextmode: null, sequenceorder: null }));
    if (!rows.length) source = null;
  }
  rows.sort((a, b) => (a.sequenceorder ?? 99) - (b.sequenceorder ?? 99));

  const items = rows.map((r) => {
    const cfg = configFor(raw.configs, r.productref, r.mode);
    const widgets = Array.isArray(cfg?.widgets) ? cfg.widgets.map(projectWidget) : [];
    const prodDoc = r.productref ? names.get(refPath(r.productref)) : null;
    return {
      participantproductid: r.participantproductid, productref: refPath(r.productref),
      productname: prodDoc ? prodDoc.product || prodDoc.name || prodDoc.title || null : null, productStatus: r.productStatus,
      mode: r.mode, modeLabel: label(r.mode), modeSequence: cfgOf(r.mode)?.sequence ?? null, modeInfo: cfgOf(r.mode)?.info || null,
      previousmode: r.previousmode, nextmode: r.nextmode, isPrimary: String(r.mode) === String(primary),
      config: {
        source: "product mode config", configid: cfg ? cfg.id : null, status: r.productref ? configStatus(cfg, widgets) : "no_product",
        modetips: Array.isArray(cfg?.modetips) ? cfg.modetips : [], lastupdate: toIso(cfg?.lastupdate),
      },
      counts: {
        widgets: widgets.length, mandatory: widgets.filter((w) => w.mandatory).length,
        contentWidgets: widgets.filter((w) => w.isContentWidget).length, withContent: widgets.filter((w) => w.hasContent === true).length,
      },
      widgets,
    };
  });
  const total = items.length;
  const shown = items.slice(0, limit);
  const exceptions = (raw.exceptions || []).map((e) => ({ logid: e.id, err: e.err ?? null, triggerdoc: e.triggerdoc ?? null, failed: e.failed ?? null, created: toIso(e.created) }));
  const byStatus = (s) => items.filter((i) => i.config.status === s).length;

  const per = shown.map((i) => `${i.productname || i.productref || "(no product)"}: ${i.mode} [${i.config.status}${i.counts.widgets ? `, ${plural(i.counts.widgets, "widget")}` : ""}]`);
  const headline = total
    ? `Mode ${primary ?? "?"}${label(primary) ? ` (${label(primary)})` : ""} · ${per.join(" · ")}` +
      (source !== "participantsproduct" ? " · per-product mode unavailable (fallback to mode names)" : "") +
      (exceptions.length ? ` · ${plural(exceptions.length, "projection exception")}` : "")
    : "No mode on record for this profile.";

  return envelope({
    now,
    summary: {
      headline, participantmode: primary ?? null, participantmodeLabel: label(primary), modeSource: source,
      lastRebuilt: toIso(pmd.updatedAt ?? pmd.updated), projectionHealthy: !exceptions.length && pmd.failed !== true, exceptions,
    },
    counts: {
      total, returned: shown.length, configured: byStatus("configured"), contentMissing: byStatus("content_missing"),
      noWidgets: byStatus("no_widgets"), noConfig: byStatus("no_config"),
      widgets: items.reduce((a, i) => a + i.counts.widgets, 0), exceptions: exceptions.length,
    },
    items: shown,
  });
}

async function load(profileid, opts = {}) {
  const [pmd, profile, modeDocs, psps, exceptions] = await Promise.all([
    docById(C.PMD, profileid),
    docById(C.PROFILE, profileid),
    docsOf(C.MODES),
    docsOf(C.PSP, (c) => c.where("profileid", "==", profileid)),
    docsOf(C.PMD_EXCEPTION, (c) => c.where("profileid", "==", profileid)).catch(() => []),
  ]);
  if (!pmd && !profile && !psps.length) return emptyEnvelope("No mode on record for this profile.", parseOptions(opts).now);
  // modes docs (starlabs-test): { docid, mode: "Event Mode", sequence: 2, info } — key by BOTH doc id and mode name
  const modes = new Map(modeDocs.flatMap((d) => [[d.id, d], ...(d.mode != null ? [[String(d.mode), d]] : [])]));
  const withMode = psps.filter((p) => p.mode != null && p.mode !== "" && p.productref);
  const productRefs = [...new Map(withMode.map((p) => [refPath(p.productref), p.productref])).values()];
  const [names, configLists] = await Promise.all([
    getAllByRef(productRefs),
    Promise.all(productRefs.map((ref) => docsOf(C.PRODUCT_MODE_CONFIG, (c) => c.where("productref", "==", ref)).catch(() => []))),
  ]);
  return project({ pmd, profile, modes, psps, names, configs: configLists.flat(), exceptions }, opts);
}

module.exports = Object.freeze({
  name: "mode",
  description: "The current mode of EACH product the participant holds (with previous / next mode) and the widgets and playlists configured for that product in that mode (product mode config): configured | content_missing | no_widgets | no_config. Plus the participant's overall mode and projection health.",
  input_schema: PARTICIPANT_INPUT_SCHEMA,
  sources: [C.PSP.name, C.PRODUCT_MODE_CONFIG.name, C.PMD.name, C.PROFILE.name, C.MODES.name, C.PRODUCTS.name, C.PMD_EXCEPTION.name],
  handler: (input, ctx = {}) => load(input.profileid, { ...input, now: ctx.now }),
  load, project, configFor, configStatus, CONTENT_WIDGETS,
});
