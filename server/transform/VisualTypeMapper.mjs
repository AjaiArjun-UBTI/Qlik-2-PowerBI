/**
 * VisualTypeMapper
 *
 * Maps Qlik visual type identifiers (from GetLayout/GetProperties) to
 * Power BI visual type strings used in Report/Layout visual containers.
 *
 * Also defines how many of the incoming fields are "dimensions" (categorical)
 * versus "measures" (aggregated values) for each visual type so the report
 * writer can assign fields to the correct projection roles.
 */

/**
 * @typedef {Object} PbiVisualSpec
 * @property {string}  pbiType         Power BI visualType string
 * @property {boolean} supported
 * @property {number}  dimensionSlots  Max fields used as dimensions (categories/axes)
 * @property {number}  measureSlots    Max fields used as measures/values
 * @property {string}  [note]          Human-readable note for migration log
 */

/** @type {Record<string, PbiVisualSpec>} */
const VISUAL_MAP = {
  // ── Tables ────────────────────────────────────────────────────────────────
  'table':          { pbiType: 'tableEx',  supported: true,  dimensionSlots: 99, measureSlots: 99 },
  'straight-table': { pbiType: 'tableEx',  supported: true,  dimensionSlots: 99, measureSlots: 99 },
  'pivot-table':    { pbiType: 'matrix',   supported: true,  dimensionSlots: 3,  measureSlots: 3  },

  // ── Bar / Column charts ───────────────────────────────────────────────────
  'barchart':       { pbiType: 'clusteredBarChart',    supported: true,  dimensionSlots: 1, measureSlots: 3 },
  'columnchart':    { pbiType: 'clusteredColumnChart', supported: true,  dimensionSlots: 1, measureSlots: 3 },
  'histogram':      { pbiType: 'clusteredColumnChart', supported: true,  dimensionSlots: 1, measureSlots: 1 },

  // ── Line / Area ───────────────────────────────────────────────────────────
  'linechart':      { pbiType: 'lineChart',    supported: true,  dimensionSlots: 1, measureSlots: 3 },
  'areachart':      { pbiType: 'areaChart',    supported: true,  dimensionSlots: 1, measureSlots: 2 },

  // ── Combo ─────────────────────────────────────────────────────────────────
  'combochart':     { pbiType: 'lineClusteredColumnComboChart', supported: true, dimensionSlots: 1, measureSlots: 4 },

  // ── Pie / Donut ───────────────────────────────────────────────────────────
  'piechart':       { pbiType: 'donutChart',   supported: true,  dimensionSlots: 1, measureSlots: 1 },
  'donutchart':     { pbiType: 'donutChart',   supported: true,  dimensionSlots: 1, measureSlots: 1 },

  // ── Scatter ───────────────────────────────────────────────────────────────
  'scatterplot':    { pbiType: 'scatterChart', supported: true,  dimensionSlots: 1, measureSlots: 3 },
  'scatterchart':   { pbiType: 'scatterChart', supported: true,  dimensionSlots: 1, measureSlots: 3 },

  // ── Other charts ──────────────────────────────────────────────────────────
  'treemap':        { pbiType: 'treemap',      supported: true,  dimensionSlots: 2, measureSlots: 1 },
  'waterfallchart': { pbiType: 'waterfallChart', supported: true, dimensionSlots: 1, measureSlots: 1 },
  'funnel':         { pbiType: 'funnel',       supported: true,  dimensionSlots: 1, measureSlots: 1 },
  'gauge':          { pbiType: 'gauge',        supported: true,  dimensionSlots: 0, measureSlots: 3 },
  'bulletgauge':    { pbiType: 'gauge',        supported: true,  dimensionSlots: 0, measureSlots: 3 },
  'map':            { pbiType: 'map',          supported: true,  dimensionSlots: 1, measureSlots: 2 },
  'mekko':          { pbiType: 'clusteredColumnChart', supported: true, dimensionSlots: 2, measureSlots: 1,
                      note: 'Mekko mapped to clusteredColumnChart — consider Power BI AppSource visual for fidelity' },

  // ── KPI / Single-value ────────────────────────────────────────────────────
  'kpi':            { pbiType: 'card',         supported: true,  dimensionSlots: 0, measureSlots: 1 },
  'kpiobject':      { pbiType: 'card',         supported: true,  dimensionSlots: 0, measureSlots: 1 },
  'text-image':     { pbiType: 'textbox',      supported: true,  dimensionSlots: 0, measureSlots: 0 },
  // Qlik Sense Next's modern Text & Image object (qType "sn-text" -> key
  // "sntext" after map()'s hyphen-stripping) was previously missing here,
  // so it fell through as "unsupported" and got a tableEx fallback with no
  // data roles at all (sn-text has no dimensions/measures) — an empty
  // container with no query/fields, which renders as a blank placeholder
  // box in Power BI Desktop. Map it the same as classic 'text-image'.
  'sntext':         { pbiType: 'textbox',      supported: true,  dimensionSlots: 0, measureSlots: 0 },

  // ── Filters ───────────────────────────────────────────────────────────────
  'filterpane':     { pbiType: 'slicer',       supported: true,  dimensionSlots: 1, measureSlots: 0 },
  'listbox':        { pbiType: 'slicer',       supported: true,  dimensionSlots: 1, measureSlots: 0 },
  'currentselections': { pbiType: 'slicer',   supported: true,  dimensionSlots: 1, measureSlots: 0 },

  // ── Qlik Sense Next / sn-* extension types ────────────────────────────────
  // map() strips hyphens/underscores, so 'sn-bar-chart' → key 'snbarchart'
  'snkpi':                   { pbiType: 'card',          supported: true,  dimensionSlots: 0, measureSlots: 1 },
  'sntable':                 { pbiType: 'tableEx',       supported: true,  dimensionSlots: 99, measureSlots: 99 },
  'snstraighttable':         { pbiType: 'tableEx',       supported: true,  dimensionSlots: 99, measureSlots: 99 },
  'snpivottable':            { pbiType: 'matrix',         supported: true,  dimensionSlots: 3,  measureSlots: 3  },
  'snbarchart':              { pbiType: 'clusteredBarChart',    supported: true,  dimensionSlots: 1, measureSlots: 3 },
  'snlinechart':             { pbiType: 'lineChart',           supported: true,  dimensionSlots: 1, measureSlots: 3 },
  'snpiechart':              { pbiType: 'donutChart',          supported: true,  dimensionSlots: 1, measureSlots: 1 },
  'snscatterplot':           { pbiType: 'scatterChart',        supported: true,  dimensionSlots: 1, measureSlots: 3 },
  'sntreemap':               { pbiType: 'treemap',             supported: true,  dimensionSlots: 2, measureSlots: 1 },
  'sngauge':                 { pbiType: 'gauge',               supported: true,  dimensionSlots: 0, measureSlots: 3 },
  'snmap':                   { pbiType: 'map',                 supported: true,  dimensionSlots: 1, measureSlots: 2 },
  'snfilterpane':            { pbiType: 'slicer',              supported: true,  dimensionSlots: 1, measureSlots: 0 },
  'snwaterfallchart':        { pbiType: 'waterfallChart',      supported: true,  dimensionSlots: 1, measureSlots: 1 },
  'snfunnelchart':           { pbiType: 'funnel',              supported: true,  dimensionSlots: 1, measureSlots: 1 },
  'sncombochart':            { pbiType: 'lineClusteredColumnComboChart', supported: true, dimensionSlots: 1, measureSlots: 4 },
  'snmekkochart':            { pbiType: 'clusteredColumnChart', supported: true, dimensionSlots: 2, measureSlots: 1 },
  'snbulletchart':           { pbiType: 'gauge',               supported: true,  dimensionSlots: 0, measureSlots: 3 },
  'snorgchart':              { pbiType: null, supported: false, dimensionSlots: 0, measureSlots: 0, note: 'Org chart has no direct Power BI equivalent' },
  'snactionbutton':          { pbiType: null, supported: false, dimensionSlots: 0, measureSlots: 0, note: 'Action buttons must be recreated manually in Power BI' },
  'sndistributionplot':      { pbiType: 'scatterChart',  supported: true,  dimensionSlots: 1, measureSlots: 2 },

  // ── Unsupported ───────────────────────────────────────────────────────────
  'actionbutton':   { pbiType: null, supported: false, dimensionSlots: 0, measureSlots: 0, note: 'Buttons must be recreated manually in Power BI' },
  'video':          { pbiType: null, supported: false, dimensionSlots: 0, measureSlots: 0, note: 'Video embeds are not supported in Power BI' },
  'extension':      { pbiType: null, supported: false, dimensionSlots: 0, measureSlots: 0, note: 'Custom Qlik extensions have no auto-migration path; check Power BI AppSource' },
  'mashup':         { pbiType: null, supported: false, dimensionSlots: 0, measureSlots: 0, note: 'Mashup objects cannot be auto-migrated' },
}

export const VisualTypeMapper = Object.freeze({
  /**
   * Returns the PbiVisualSpec for a Qlik visual type, or null if unsupported.
   * @param {string} qlikType
   * @returns {PbiVisualSpec | null}
   */
  map(qlikType) {
    const key = String(qlikType ?? '').toLowerCase().replace(/[\s_-]+/g, '')
    const spec = VISUAL_MAP[key]
    if (!spec || !spec.supported || !spec.pbiType) return null
    return { ...spec }
  },

  isSupported(qlikType) { return this.map(qlikType) !== null },

  /** All Qlik type keys that have a PBI mapping */
  supportedQlikTypes() {
    return Object.entries(VISUAL_MAP)
      .filter(([, v]) => v.supported && v.pbiType)
      .map(([k]) => k)
  },

  /** Note (if any) for unsupported types — used in diagnostics */
  unsupportedNote(qlikType) {
    const key = String(qlikType ?? '').toLowerCase().replace(/[\s_-]+/g, '')
    return VISUAL_MAP[key]?.note ?? `Visual type "${qlikType}" has no known Power BI equivalent`
  },
})
