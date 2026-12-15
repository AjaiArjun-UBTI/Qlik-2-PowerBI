/**
 * PbirVisualWriter
 *
 * Converts canonical VisualModel objects into PBIR visual.json objects.
 * Returns { visualId, content }[] where each content is a valid
 * pages/[page]/visuals/[visualId]/visual.json entry.
 *
 * In PBIR format visuals are individual files, not embedded in page.json.
 *
 * Valid PBI Desktop PBIR visual type strings used here:
 *   clusteredBarChart   clusteredColumnChart   lineChart            areaChart
 *   lineClusteredColumnComboChart              donutChart           scatterChart
 *   treemap             waterfallChart         funnel               gauge
 *   map                 tableEx                matrix               card
 *   slicer              textbox
 *
 * NOTE: "barChart", "columnChart", "pivotTable" are NOT valid PBIR types.
 * PBI Desktop silently skips visuals whose visualType it does not recognise.
 */

import crypto from 'node:crypto'
import { DiagnosticCategory } from '../validation/MigrationDiagnostics.mjs'
import { resolveQlikFieldToPowerBIField } from '../transform/FieldResolver.mjs'

const uuid = () => crypto.randomUUID()

const VISUAL_SCHEMA =
  'https://developer.microsoft.com/json-schemas/fabric/item/report/definition/visualContainer/1.2.0/schema.json'

const FILTER_CONFIG = { filters: [] }

const PAGE_W  = 1280
const PAGE_H  = 720
const COLS    = 2
const CELL_W  = 604
const CELL_H  = 340
const MARGIN  = 20
const COL_GAP = 32
const MIN_W   = 220
const MIN_H   = 160

// ── Fixed "Sales Dashboard" layout ───────────────────────────────────────────
// Exact coordinates requested for the Sales Dashboard page's KPI row, header
// textbox, and pie/bar/area charts. Applied only on the page that actually
// contains this KPI set (detected by title, not by array index — visual
// order out of the canonical model is not guaranteed to match this layout),
// so no other page's visuals are affected.
// Keys must be pre-normalized (lowercase, punctuation-stripped) to match what
// resolveDashboardKpiKey() actually looks up with — both normalizeTitle(title)
// and DASHBOARD_KPI_MEASURE_ALIASES values already produce this exact form.
const DASHBOARD_KPI_LAYOUT = new Map([
  ['total products', { x: 233,  y: 83, w: 111, h: 77 }],
  ['sales amount',    { x: 458,  y: 83, w: 111, h: 77 }],
  ['quantity sold',   { x: 681,  y: 83, w: 111, h: 77 }],
  ['no of sales',     { x: 913,  y: 83, w: 111, h: 77 }],
  ['total orders',    { x: 1142, y: 83, w: 111, h: 77 }],
])
const DASHBOARD_KPI_MATCH_THRESHOLD = 3 // ≥3 of the 5 known KPIs present -> this is the dashboard page
const DASHBOARD_TEXTBOX_LAYOUT = { x: 181, y: 7,   w: 1082, h: 55 }
const DASHBOARD_AREA_LAYOUT    = { x: 181, y: 192, w: 655, h: 226 }
const DASHBOARD_PIE_LAYOUT     = { x: 853, y: 192, w: 399, h: 226 }
const DASHBOARD_LINE_LAYOUT    = { x: 181, y: 440, w: 655, h: 253 }
const DASHBOARD_BAR_LAYOUT     = { x: 853, y: 440, w: 399, h: 253 }
const DASHBOARD_TEXTBOX_TEXT       = 'Sales Dashboard'
const DASHBOARD_TEXTBOX_FONT_SIZE  = '24pt'
const DASHBOARD_TEXTBOX_FONT_COLOR = '#094780'
const DASHBOARD_TEXTBOX_ALIGNMENT  = 'center'

// KPI cards in this source app carry no visual-level title (Qlik's own KPI
// object leaves qMeta.title/layout.title blank) — their only identity is the
// bound measure's name. "No: of sales" has no measure of that exact name;
// the actual measure behind that KPI is "Number of Sales Orders", so it's
// aliased to the same requested-coordinates key.
const DASHBOARD_KPI_MEASURE_ALIASES = new Map([
  ['total products',         'total products'],
  ['sales amount',           'sales amount'],
  ['quantity sold',          'quantity sold'],
  ['total orders',           'total orders'],
  ['no of sales',            'no of sales'],
  ['number of sales orders', 'no of sales'],
])

// Slicers (Qlik filter panes) on this page have distinct fields but no
// title text either — matched by the raw Qlik field reference instead.
// Order matters: "product.name" must be checked before the bare-"Name"
// fallback, since the qualified form also contains the substring "name".
const DASHBOARD_SLICER_LAYOUT = [
  { match: /orderdate|order.?date/i, pos: { x: 4, y: 63,  w: 150, h: 64 }, title: 'OrderDate',    headerFontSize: 10 }, // Slicer 1
  { match: /sub.?category/i,         pos: { x: 4, y: 250, w: 150, h: 64 }, title: 'Subcategory',  headerFontSize: 10 }, // Slicer 3 — checked before bare-name Category (superset match)
  { match: /product\.?name/i,        pos: { x: 4, y: 337, w: 150, h: 64 }, title: 'Product Name', headerFontSize: 10 }, // Slicer 4 — checked before bare-name Category
  { match: /class/i,                 pos: { x: 4, y: 428, w: 150, h: 64 }, title: 'Class',        headerFontSize: 10 }, // Slicer 5
  { match: /account/i,               pos: { x: 4, y: 524, w: 150, h: 64 }, title: 'Account No:',  headerFontSize: 10 }, // Slicer 6
  { match: /^=?\[?name\]?$/i,        pos: { x: 4, y: 154, w: 150, h: 64 }, title: 'Category',     headerFontSize: 10 }, // Slicer 2 — bare Name field (checked last)
]

function resolveDashboardSlicerLayout(visual) {
  const ref = String(visual.dimensionFieldDefs?.[0] ?? visual.dimensions?.[0] ?? '')
  for (const entry of DASHBOARD_SLICER_LAYOUT) {
    if (entry.match.test(ref)) return entry
  }
  return null
}

function normalizeTitle(title) {
  return String(title ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ')
}

/**
 * Resolve which (if any) of the 5 known dashboard KPIs this visual is —
 * title match first (in case a future export does carry a title), falling
 * back to the visual's bound measure name/alias since that's the only
 * reliable identity KPI cards actually carry here.
 */
function resolveDashboardKpiKey(visual) {
  const titleKey = normalizeTitle(visual.title)
  if (DASHBOARD_KPI_LAYOUT.has(titleKey)) return titleKey

  const measureNames = [
    ...(visual.measures ?? []),
    ...(visual.measureDefs ?? []).map((m) => m?.title),
  ].map((m) => normalizeTitle(bare(m)))

  for (const mn of measureNames) {
    const aliasKey = DASHBOARD_KPI_MEASURE_ALIASES.get(mn)
    if (aliasKey) return aliasKey
  }
  return null
}

// ── Entry point ───────────────────────────────────────────────────────────────

/**
 * Build all visual.json containers for one page.
 *
 * Every container returned here corresponds to exactly one real Qlik source
 * visual (`visuals` — never fabricated). Previously, pages with zero Qlik
 * visuals synthesized up to 6 extra "table browser" visuals out of thin air;
 * that logic has been removed — an empty page's single fallback textbox is
 * handled one level up in PbirReportWriter, not here.
 *
 * @param {VisualModel[]}        visuals    Mapped visuals for this page (1:1 with Qlik source visuals)
 * @param {TableModel[]}         tables     All canonical tables (for field validation)
 * @param {MeasureModel[]}       measures   All canonical measures
 * @param {MigrationDiagnostics} diagnostics
 * @param {Record<string,string>} fieldOwnership  Qlik field name -> table name (unambiguous only)
 * @param {RelationshipModel[]}  relationships  Used to disambiguate genuinely-shared
 *   association fields (e.g. a date field linking a fact table to a calendar table)
 *   in favour of refusing to bind at all.
 * @returns {{ visualId: string, content: object }[]}
 */
export function buildVisualContainers(visuals, tables, measures, diagnostics, fieldOwnership = {}, relationships = []) {
  const tableMap   = new Map(tables.map((t) => [t.name.toLowerCase(), t]))
  const measureMap = new Map((measures ?? []).map((m) => [m.name.toLowerCase(), m.name]))
  // Qlik qLibraryId (measure.id) -> exact model measure name. Lets a visual's
  // measure binding survive a title mismatch between its own hypercube label
  // and the shared library measure's registered name (see validateMsrs).
  const measureIdMap = new Map((measures ?? []).filter((m) => m.id).map((m) => [m.id, m.name]))

  const usedIds = new Set()
  const result  = []
  // Each fixed "Sales Dashboard" slot (pie/bar/area/textbox/a specific KPI or
  // slicer) holds exactly one visual. When the source app has more than one
  // visual of the same role, only the first claims the fixed coordinate; the
  // rest keep their own Qlik bounds so they don't stack on top of each other
  // and look like duplicated/repeated visuals.
  const usedDashboardSlots = new Set()

  // Detect whether this page is the "Sales Dashboard" page by title match
  // alone, independent of mapType()'s card/donut/bar/area classification —
  // that classification happens per-visual further down, so this only needs
  // to know if enough of the known KPI titles are present anywhere on the page.
  const kpiMatches = visuals.filter((v) => resolveDashboardKpiKey(v) !== null).length
  const isDashboardPage = kpiMatches >= DASHBOARD_KPI_MATCH_THRESHOLD
  if (isDashboardPage) {
    console.log(`[PbirVisualWriter] Sales Dashboard page detected (${kpiMatches} known KPIs matched) — enforcing fixed layout coordinates`)
  }

  for (let idx = 0; idx < visuals.length; idx++) {
    const sourceVisual = visuals[idx]
    const entry = buildVisualEntry(sourceVisual, idx, tableMap, measureMap, diagnostics, fieldOwnership, relationships, measureIdMap, isDashboardPage, usedDashboardSlots)
    if (!entry) {
      diagnostics?.incrementStat('visualsSkipped')
      continue
    }
    while (usedIds.has(entry.visualId)) {
      entry.visualId     = uuid().replace(/-/g, '').slice(0, 20)
      entry.content.name = entry.visualId
    }
    usedIds.add(entry.visualId)
    result.push(entry)

    // Source trace: every generated visual must be traceable to exactly one
    // Qlik source visual — logged (not embedded in visual.json, which has a
    // strict additionalProperties:false schema that would reject extra keys).
    diagnostics?.info(
      DiagnosticCategory.REPORT,
      entry.visualId,
      `[VISUAL] Created ${entry.content.visual.visualType} visual — pos {x:${entry.content.position.x}, y:${entry.content.position.y}, w:${entry.content.position.width}, h:${entry.content.position.height}}`,
      `sourceQlikVisualId=${sourceVisual.id} sourceQlikSheetId=${sourceVisual.sourceSheetId ?? sourceVisual.pageId} ` +
      `sourceQlikVisualType=${sourceVisual.qlikType} sourceQlikTitle="${sourceVisual.title ?? ''}" fallbackUsed=${sourceVisual.isFallback === true}`,
    )
    diagnostics?.incrementStat('visualsMapped')
  }

  return result
}

/**
 * Build a fallback textbox that always appears on canvas, requires no data
 * binding, and signals to the user that layout migration needs manual attention.
 */
export function buildFallbackTextbox(text, idx = 0) {
  const pos      = gridPosition(idx)
  const visualId = 'fb' + uuid().replace(/-/g, '').slice(0, 18)
  return {
    visualId,
    content: {
      $schema:  VISUAL_SCHEMA,
      name:     visualId,
      position: {
        x:        Math.max(0, pos.x),
        y:        Math.max(0, pos.y),
        height:   Math.max(MIN_H, pos.h),
        width:    Math.max(MIN_W, pos.w),
        z:        pos.z,
        tabOrder: pos.tabOrder,
      },
      visual: {
        visualType:              'textbox',
        drillFilterOtherVisuals: true,
      },
      filterConfig: FILTER_CONFIG,
    },
  }
}

// ── Visual entry builder ──────────────────────────────────────────────────────

function buildVisualEntry(visual, idx, tableMap, measureMap, diagnostics, fieldOwnership = {}, relationships = [], measureIdMap = new Map(), isDashboardPage = false, usedDashboardSlots = new Set()) {
  const visualType = mapType(visual.pbiType)
  // mapType() never returns falsy — it falls back to 'tableEx' for any unrecognised
  // pbiType. Log a warning so the migration log shows the fallback was triggered
  // (the previous guard `if (!visualType)` was dead code since mapType never returns null).
  if (visualType !== visual.pbiType) {
    diagnostics?.warn(
      DiagnosticCategory.VISUAL,
      visual.id ?? `visual_${idx}`,
      `[VISUAL] pbiType "${visual.pbiType ?? 'null'}" is not a valid PBIR type — rendered as tableEx`,
    )
    diagnostics?.incrementStat('visualsFallback')
  }

  // On the Sales Dashboard page, specific visuals get exact fixed coordinates
  // instead of Qlik's own bounds or the generic grid fallback — requested
  // verbatim (KPI cards by title, textbox/pie/bar/area by role) and must
  // override whatever position Qlik reported.
  let dashboardLayout = null
  let dashboardSlotKey = null
  let dashboardTitleOverride = null
  let dashboardHeaderFontSize = null
  let dashboardCardLabelOverride = null
  const isDashboardTextbox = isDashboardPage && visualType === 'textbox'
  if (isDashboardPage) {
    if (visualType === 'card') {
      const kpiKey = resolveDashboardKpiKey(visual)
      dashboardLayout = DASHBOARD_KPI_LAYOUT.get(kpiKey) ?? null
      dashboardCardLabelOverride = dashboardLayout?.label ?? null
      dashboardSlotKey = kpiKey ? `card:${kpiKey}` : null
    }
    else if (visualType === 'areaChart') { dashboardLayout = DASHBOARD_AREA_LAYOUT; dashboardSlotKey = 'area' }
    else if (visualType === 'donutChart') { dashboardLayout = DASHBOARD_PIE_LAYOUT; dashboardSlotKey = 'pie' }
    else if (visualType === 'lineChart') { dashboardLayout = DASHBOARD_LINE_LAYOUT; dashboardSlotKey = 'line' }
    else if (visualType === 'clusteredBarChart' || visualType === 'clusteredColumnChart') { dashboardLayout = DASHBOARD_BAR_LAYOUT; dashboardSlotKey = 'bar' }
    else if (visualType === 'slicer') {
      const slicerEntry = resolveDashboardSlicerLayout(visual)
      dashboardLayout = slicerEntry?.pos ?? null
      dashboardTitleOverride = slicerEntry?.title ?? null
      dashboardHeaderFontSize = slicerEntry?.headerFontSize ?? null
      dashboardSlotKey = slicerEntry?.title ? `slicer:${slicerEntry.title}` : null
    }
    else if (isDashboardTextbox) { dashboardLayout = DASHBOARD_TEXTBOX_LAYOUT; dashboardSlotKey = 'textbox' }

    // A fixed slot holds exactly one visual. If this slot was already taken by
    // an earlier visual of the same role, drop the override so this visual uses
    // its own Qlik bounds instead of stacking on top of the first (which is what
    // made duplicate-role visuals look repeated).
    if (dashboardLayout && dashboardSlotKey) {
      if (usedDashboardSlots.has(dashboardSlotKey)) {
        console.log(`[PbirVisualWriter] Dashboard slot "${dashboardSlotKey}" already used — "${visual.title || ''}" keeps its Qlik position`)
        dashboardLayout = null
        dashboardTitleOverride = null
        dashboardHeaderFontSize = null
        dashboardCardLabelOverride = null
      } else {
        usedDashboardSlots.add(dashboardSlotKey)
      }
    }
  }

  const hasQlikPos = visual.position &&
    visual.position.width  > 0 &&
    visual.position.height > 0
  const rawPos = hasQlikPos ? visual.position : null
  const pos    = dashboardLayout
    ? { x: dashboardLayout.x, y: dashboardLayout.y, w: dashboardLayout.w, h: dashboardLayout.h, z: 0, tabOrder: idx }
    : rawPos
    ? {
        x:        Math.min(Math.max(0, rawPos.x ?? 0), PAGE_W - MIN_W),
        y:        Math.min(Math.max(0, rawPos.y ?? 0), PAGE_H - MIN_H),
        w:        Math.max(MIN_W, rawPos.width),
        h:        Math.max(MIN_H, rawPos.height),
        z:        0,
        tabOrder: idx,
      }
    : gridPosition(idx)
  if (dashboardLayout) {
    console.log(`[PbirVisualWriter] Dashboard layout applied: ${visualType} "${visual.title || ''}" -> {x:${pos.x}, y:${pos.y}, w:${pos.w}, h:${pos.h}}`)
  }

  const visualId = uuid().replace(/-/g, '').slice(0, 20)

  const table  = resolveTable(visual, tableMap, fieldOwnership, diagnostics, relationships)
  let entity = table?.name ?? guessEntity(visual)
  if (!entity && tableMap.size > 0) {
    entity = tableMap.values().next().value?.name ?? null
    diagnostics?.warn(
      DiagnosticCategory.VISUAL, visual.id ?? `visual_${idx}`,
      `[FIELD] Visual "${visual.title || visual.id}" has no resolvable table from its fields — defaulted to first table "${entity}"`,
      `dimensions: [${(visual.dimensionFieldDefs ?? visual.dimensions ?? []).join(', ')}]`,
    )
  }

  const queryState = buildQueryState(visual, entity, table, visualType, measureMap, diagnostics, measureIdMap)

  // Required debug trace for bar/column charts specifically: dimension +
  // measure binding must both be visible in the log for auditing.
  if (visualType === 'clusteredBarChart' || visualType === 'clusteredColumnChart') {
    const boundMeasure = queryState?.Y?.projections?.[0]?.queryRef ?? null
    const boundCategory = queryState?.Category?.projections?.[0]?.queryRef ?? null
    console.log(
      `[PbirVisualWriter] Bar/column chart: qlikVisualId=${visual.id} title="${visual.title || ''}" ` +
      `qlikDimensions=[${(visual.dimensions ?? []).join(', ')}] qlikMeasures=[${(visual.measures ?? []).join(', ')}] ` +
      `dimensionBinding=${boundCategory ?? 'MISSING'} measureBinding=${boundMeasure ?? 'MISSING'}`,
    )
    if (!boundMeasure) {
      console.log(`Bar chart ${visual.id} has no Qlik measure metadata.`)
    }
  }

  // Bar chart: sort descending by its bound measure. Scoped to clusteredBarChart
  // only (not the shared clusteredColumnChart path) per explicit request.
  let sortDefinition = null
  if (visualType === 'clusteredBarChart') {
    const measureProjection = queryState?.Y?.projections?.[0]
    if (measureProjection) {
      sortDefinition = {
        sort: [{ field: measureProjection.field, direction: 'Descending' }],
        isDefaultSort: true,
      }
      console.log(`[PbirVisualWriter] Bar chart ${visual.id}: sort descending by ${measureProjection.queryRef}`)
    }
  }

  // Slicer: render as a Dropdown (matching Qlik's listbox/filter-pane UI)
  // instead of Power BI's default vertical list. objects.data[0].properties.mode
  // is the documented property for this — only valid on visualType "slicer"
  // (not listSlicer/advancedSlicerVisual), which is exactly what filter panes
  // and listboxes map to here.
  const objectsDef = {}
  if (visualType === 'slicer') {
    objectsDef.data = [{
      properties: {
        mode: { expr: { Literal: { Value: "'Dropdown'" } } },
      },
    }]
    console.log(`[PbirVisualWriter] Slicer ${visual.id}: style set to Dropdown`)
  }
  // Dashboard slicers: the visible inline label ("Name", "All ▾") is the
  // slicer's own "header" object, NOT the generic visual "title" chrome —
  // objects.header.properties.text is what Power BI Desktop actually renders
  // inside the slicer body; objects.title is a separate (for slicers,
  // effectively invisible) container title bar and does not affect it.
  if (visualType === 'slicer' && dashboardTitleOverride) {
    objectsDef.header = [{
      properties: {
        show:     { expr: { Literal: { Value: 'true' } } },
        text:     { expr: { Literal: { Value: `'${String(dashboardTitleOverride).replace(/[\r\n\t]/g, ' ').replace(/'/g, "''")}'` } } },
        ...(dashboardHeaderFontSize != null ? { textSize: { expr: { Literal: { Value: `${dashboardHeaderFontSize}D` } } } } : {}),
      },
    }]
    console.log(`[PbirVisualWriter] Dashboard slicer header text: "${dashboardTitleOverride}"`)
  }
  // Dashboard KPI card: the label under the big number defaults to the bound
  // measure's own name — objects.label.properties.text overrides it, but
  // requires the "selector": {"id":"default"} entry or Power BI Desktop
  // silently ignores the whole object.
  if (visualType === 'card' && dashboardCardLabelOverride) {
    objectsDef.label = [{
      properties: {
        show: { expr: { Literal: { Value: 'true' } } },
        text: { expr: { Literal: { Value: `'${String(dashboardCardLabelOverride).replace(/[\r\n\t]/g, ' ').replace(/'/g, "''")}'` } } },
      },
      selector: { id: 'default' },
    }]
    console.log(`[PbirVisualWriter] Dashboard KPI card label: "${dashboardCardLabelOverride}"`)
  }
  // Visual title text is applied via visualContainerObjects.title in
  // applyReferenceStyling (matching the reference file), not objects.title.
  const titleText = visual.title
    ? `'${String(visual.title).replace(/[\r\n\t]/g, ' ').replace(/'/g, "''")}'`
    : null

  // Dashboard header textbox: force its body text/style rather than leave it
  // empty — textboxes carry no queryState, so without this the container
  // would render with no visible content at all.
  if (isDashboardTextbox) {
    objectsDef.general = [{
      properties: {
        paragraphs: [{
          horizontalTextAlignment: DASHBOARD_TEXTBOX_ALIGNMENT,
          textRuns: [{
            value: DASHBOARD_TEXTBOX_TEXT,
            textStyle: { fontSize: DASHBOARD_TEXTBOX_FONT_SIZE, color: DASHBOARD_TEXTBOX_FONT_COLOR },
          }],
        }],
      },
    }]
    console.log(`[PbirVisualWriter] Dashboard textbox: text="${DASHBOARD_TEXTBOX_TEXT}" fontSize=${DASHBOARD_TEXTBOX_FONT_SIZE} color=${DASHBOARD_TEXTBOX_FONT_COLOR} align=${DASHBOARD_TEXTBOX_ALIGNMENT}`)
  }

  const visualDef = {
    visualType,
    drillFilterOtherVisuals: true,
    // queryState goes inside visual.query.queryState per PBIR visualContainer/1.2.0 schema.
    // (visual.queryState is rejected — additionalProperties:false enforced at the visual level.)
    ...(queryState ? { query: { queryState, ...(sortDefinition ? { sortDefinition } : {}) } } : {}),
    ...(Object.keys(objectsDef).length > 0 ? { objects: objectsDef } : {}),
  }

  applyReferenceStyling(visualType, visualDef, titleText)

  return {
    visualId,
    content: {
      $schema:      VISUAL_SCHEMA,
      name:         visualId,
      position:     { x: pos.x, y: pos.y, z: 0, width: pos.w, height: pos.h, tabOrder: pos.tabOrder },
      visual:       visualDef,
      filterConfig: FILTER_CONFIG,
    },
  }
}

// ── Reference visual styling ──────────────────────────────────────────────────

const FONT_FAMILY_LITERAL = "'Segoe UI'"
const litExpr = (value) => ({ expr: { Literal: { Value: value } } })

/**
 * Apply the visual styling from the reference Power BI file (fontSize, font
 * family "Segoe UI", title wrap, background, border). Card visuals get the
 * exact label/categoryLabel font sizes (18pt / 9pt) shown in the reference;
 * every styled visual carries a wrapped title, solid background, and 1px
 * border via visualContainerObjects. Font family is also enforced globally
 * through the report theme's textClasses.
 */
function applyReferenceStyling(visualType, visualDef, titleText = null) {
  if (visualType === 'card') {
    const objects = visualDef.objects ?? (visualDef.objects = {})
    objects.labels = [{
      properties: {
        fontSize:   litExpr('18D'),
        fontFamily: litExpr(FONT_FAMILY_LITERAL),
      },
    }]
    objects.categoryLabels = [{
      properties: {
        fontSize:   litExpr('9D'),
        fontFamily: litExpr(FONT_FAMILY_LITERAL),
      },
    }]
  }

  // Bar, area, and line charts: enable data labels (objects.labels[].show = true).
  if (visualType === 'areaChart' || visualType === 'clusteredBarChart' || visualType === 'clusteredColumnChart' || visualType === 'lineChart') {
    const objects = visualDef.objects ?? (visualDef.objects = {})
    objects.labels = [{
      properties: {
        show:       litExpr('true'),
        fontFamily: litExpr(FONT_FAMILY_LITERAL),
      },
    }]
  }

  const titleProperties = {
    titleWrap:  litExpr('true'),
    fontFamily: litExpr(FONT_FAMILY_LITERAL),
  }
  if (titleText) {
    titleProperties.show = litExpr('true')
    titleProperties.text = litExpr(titleText)
  }

  visualDef.visualContainerObjects = {
    title: [{ properties: titleProperties }],
    background: [{
      properties: {
        show:         litExpr('true'),
        transparency: litExpr('0D'),
      },
    }],
    border: [{
      properties: {
        width: litExpr('1D'),
      },
    }],
  }
}

// ── Query state dispatcher ────────────────────────────────────────────────────

function buildQueryState(visual, entity, table, visualType, measureMap, diagnostics, measureIdMap = new Map()) {
  // Textboxes display static content only — they must not have queryState.
  // Adding projections to a textbox causes Visual Container JSON Invalid.
  if (visualType === 'textbox') return null

  if (!entity) return null

  const rawColFields = visual.dimensions.map(bare).filter(Boolean)
  // NOT filtered yet — index i must still line up with visual.measureDefs[i]
  // so validateMsrs can resolve by Qlik's own qLibraryId, not just by title.
  const rawMsrFields = visual.measures.map(bare)

  const colFields = validateCols(rawColFields, table)
  const msrFields = validateMsrs(rawMsrFields, visual.measureDefs, measureMap, measureIdMap, table)

  if ((rawColFields.length > 0 || rawMsrFields.length > 0) &&
      colFields.length === 0 && msrFields.length === 0) {
    diagnostics?.warn(
      DiagnosticCategory.VISUAL,
      visual.id ?? entity,
      `[FIELD] All field references for visual "${visual.title || visual.id}" could not be resolved — using table columns as fallback`,
      `dimensions: [${rawColFields.join(', ')}]  measures: [${rawMsrFields.join(', ')}]`,
    )
    const cols = (table?.columns ?? []).filter((c) => !c.isHidden).slice(0, 10).map((c) => c.name)
    colFields.push(...cols)
  }

  if (colFields.length === 0 && msrFields.length === 0) {
    const cols = (table?.columns ?? []).filter((c) => !c.isHidden).slice(0, 10).map((c) => c.name)
    colFields.push(...cols)
  }

  if (colFields.length === 0 && msrFields.length === 0) return null

  switch (visualType) {
    case 'card':
      return buildCardState(entity, colFields, msrFields, measureMap)
    case 'gauge':
      return buildGaugeState(entity, colFields, msrFields, measureMap)
    case 'slicer':
      return buildSlicerState(entity, colFields)
    case 'scatterChart':
      return buildScatterState(entity, colFields, msrFields, measureMap)
    case 'matrix':
      return buildMatrixState(entity, colFields, msrFields, measureMap)
    case 'clusteredBarChart':
    case 'clusteredColumnChart':
    case 'lineChart':
    case 'areaChart':
    case 'lineClusteredColumnComboChart':
    case 'donutChart':
    case 'treemap':
    case 'waterfallChart':
    case 'funnel':
    case 'map':
      return buildChartState(entity, colFields, msrFields, visualType, measureMap)
    default: // tableEx
      return buildTableState(entity, colFields, msrFields, measureMap)
  }
}

// ── Per-visual-type state builders ────────────────────────────────────────────

function buildCardState(entity, colFields, msrFields, measureMap) {
  if (msrFields[0]) {
    return { Values: { projections: [proj(msrOrColRef(entity, msrFields[0], measureMap), queryRef(entity, msrFields[0], measureMap))] } }
  }
  return { Values: { projections: [proj(colRef(entity, colFields[0]), `${entity}.${colFields[0]}`)] } }
}

function buildGaugeState(entity, colFields, msrFields, measureMap) {
  if (msrFields[0]) {
    return { Value: { projections: [proj(msrOrColRef(entity, msrFields[0], measureMap), queryRef(entity, msrFields[0], measureMap))] } }
  }
  return { Value: { projections: [proj(colRef(entity, colFields[0]), `${entity}.${colFields[0]}`)] } }
}

function buildSlicerState(entity, colFields) {
  if (!colFields[0]) return null
  // Slicers only recognise "Values" as a queryState role — "Field" is
  // schema-shaped correctly (role: {projections:[...]}) so it passes
  // validation, but Power BI Desktop doesn't bind it to anything, which
  // renders as an empty/unconfigured slicer. Slicer projections also need
  // nativeQueryRef (bare column name) alongside the qualified queryRef.
  return {
    Values: {
      projections: [{
        field:          colRef(entity, colFields[0]),
        queryRef:       `${entity}.${colFields[0]}`,
        nativeQueryRef: colFields[0],
        active:         true,
      }],
    },
  }
}

/**
 * Clustered bar chart (horizontal): categories on Y axis, values role is
 * "Values" (not "X") — bar chart value axis role name differs from column chart.
 */
/**
 * Scatter chart: Details (categorical), X (first measure), Y (second measure).
 */
function buildScatterState(entity, colFields, msrFields, measureMap) {
  const state = {}
  if (colFields[0]) {
    state['Details'] = { projections: [proj(colRef(entity, colFields[0]), `${entity}.${colFields[0]}`)] }
  }
  if (msrFields[0]) {
    state['X'] = { projections: [proj(msrOrColRef(entity, msrFields[0], measureMap), queryRef(entity, msrFields[0], measureMap))] }
  }
  if (msrFields[1]) {
    state['Y'] = { projections: [proj(msrOrColRef(entity, msrFields[1], measureMap), queryRef(entity, msrFields[1], measureMap))] }
  } else if (colFields[1]) {
    state['Y'] = { projections: [proj(colRef(entity, colFields[1]), `${entity}.${colFields[1]}`)] }
  }
  return Object.keys(state).length > 0 ? state : null
}

/**
 * Matrix (pivot table): Rows (row dimensions), Values (measures).
 */
function buildMatrixState(entity, colFields, msrFields, measureMap) {
  const state = {}
  if (colFields.length > 0) {
    state['Rows'] = {
      projections: colFields.slice(0, 3).map((f) => proj(colRef(entity, f), `${entity}.${f}`)),
    }
  }
  if (msrFields.length > 0) {
    state['Values'] = {
      projections: msrFields.slice(0, 4).map((f) => proj(msrOrColRef(entity, f, measureMap), queryRef(entity, f, measureMap))),
    }
  }
  return Object.keys(state).length > 0 ? state : null
}

/**
 * Column chart, line chart, area, donut, treemap, waterfall, funnel, map, combo.
 * Each type uses specific PBIR queryState role names — see chartRoleKeys().
 */
function buildChartState(entity, colFields, msrFields, visualType, measureMap) {
  const state              = {}
  const { catKey, valKey } = chartRoleKeys(visualType)

  if (colFields[0]) {
    state[catKey] = { projections: [proj(colRef(entity, colFields[0]), `${entity}.${colFields[0]}`)] }
  }

  const valueField = msrFields[0] ?? colFields[1]
  if (valueField) {
    if (msrFields[0]) {
      state[valKey] = { projections: [proj(msrOrColRef(entity, msrFields[0], measureMap), queryRef(entity, msrFields[0], measureMap))] }
    } else {
      state[valKey] = { projections: [proj(colRef(entity, colFields[1]), `${entity}.${colFields[1]}`)] }
    }
  }

  return Object.keys(state).length > 0 ? state : null
}

function chartRoleKeys(visualType) {
  switch (visualType) {
    case 'donutChart':                   return { catKey: 'Category', valKey: 'Y'       }
    case 'treemap':                       return { catKey: 'Group',    valKey: 'Values'  }
    case 'map':                           return { catKey: 'Location', valKey: 'Size'    }
    case 'lineClusteredColumnComboChart': return { catKey: 'Category', valKey: 'ColumnY' }
    default:                              return { catKey: 'Category', valKey: 'Y'       }
  }
}

/**
 * Table visual (tableEx): all fields in the Values role.
 */
function buildTableState(entity, colFields, msrFields, measureMap) {
  const projections = [
    ...colFields.slice(0, 8).map((f)  => proj(colRef(entity, f),                         `${entity}.${f}`)),
    ...msrFields.slice(0, 4).map((f)  => proj(msrOrColRef(entity, f, measureMap), queryRef(entity, f, measureMap))),
  ]
  if (projections.length === 0) return null
  return { Values: { projections } }
}

// ── Field reference builders ──────────────────────────────────────────────────

function proj(field, qRef) {
  return { field, queryRef: qRef, active: true }
}

function colRef(entity, property) {
  return {
    Column: {
      Expression: { SourceRef: { Entity: entity } },
      Property: property,
    },
  }
}

function measureRef(entity, property) {
  return {
    Measure: {
      Expression: { SourceRef: { Entity: entity } },
      Property: property,
    },
  }
}

function msrOrColRef(entity, field, measureMap) {
  if (measureMap && measureMap.has(field.toLowerCase())) {
    return measureRef('_Measures', measureMap.get(field.toLowerCase()))
  }
  return colRef(entity, field)
}

function queryRef(entity, field, measureMap) {
  if (measureMap && measureMap.has(field.toLowerCase())) {
    return `_Measures.${measureMap.get(field.toLowerCase())}`
  }
  return `${entity}.${field}`
}

// ── Field validation helpers ──────────────────────────────────────────────────

function validateCols(fields, table) {
  if (!table || fields.length === 0) return [...fields]
  // Return exact column names from the model (not Qlik-cased input) so that
  // colRef / queryRef produce Property strings that match model.bim exactly.
  const colMap = new Map((table.columns ?? []).map((c) => [c.name.toLowerCase(), c.name]))
  return fields.map((f) => colMap.get(f.toLowerCase())).filter(Boolean)
}

/**
 * @param {string[]} fields  Bare measure display titles (index-aligned with measureDefs)
 * @param {{title:string,qLibraryId:string|null}[]} measureDefs  Same order as `fields`
 * @param {Map<string,string>} measureMap  lowercase measure name -> exact measure name
 * @param {Map<string,string>} measureIdMap  Qlik qLibraryId -> exact measure name
 * @param {TableModel|null} table
 *
 * Resolves each field to the model's exact measure/column name. Title-only
 * matching (measureMap) is the fallback, not the only path: a visual's own
 * hypercube can report a slightly different qFallbackTitle than the shared
 * library measure's registered name (a custom per-visual label, whitespace,
 * etc), which would silently drop the measure even though it exists in the
 * semantic model. qLibraryId is Qlik's own stable identity for a shared
 * measure, so it's checked first and survives that mismatch.
 */
function validateMsrs(fields, measureDefs, measureMap, measureIdMap, table) {
  if (fields.length === 0) return []
  // Return exact names from the model (measure or column) so projections use
  // the same casing as model.bim — PBI Desktop's PBIR parser is case-sensitive.
  const colMap = table
    ? new Map((table.columns ?? []).map((c) => [c.name.toLowerCase(), c.name]))
    : new Map()
  return fields
    .map((f, i) => {
      const qLibraryId = measureDefs?.[i]?.qLibraryId
      if (qLibraryId && measureIdMap?.has(qLibraryId)) return measureIdMap.get(qLibraryId)
      const fl = f.toLowerCase()
      if (measureMap.has(fl)) return measureMap.get(fl)
      if (colMap.has(fl))      return colMap.get(fl)
      return null
    })
    .filter(Boolean)
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Validate that pbiType is a known PBIR visual type string.
 * Falls back to tableEx for unknown types rather than generating an invalid
 * visualType that PBI Desktop would silently skip.
 */
function mapType(pbiType) {
  const VALID_PBIR_TYPES = new Set([
    'clusteredBarChart', 'clusteredColumnChart',
    'lineChart', 'areaChart', 'lineClusteredColumnComboChart',
    'donutChart', 'pieChart', 'scatterChart',
    'treemap', 'waterfallChart', 'funnel', 'gauge', 'map',
    'tableEx', 'matrix', 'card', 'slicer', 'textbox',
  ])
  return VALID_PBIR_TYPES.has(pbiType) ? pbiType : 'tableEx'
}

function gridPosition(idx) {
  // Dashboard-style grid layout matching the Sales Dashboard:
  // - Visual -1 (if exists): Text box header "Sales Dashboard"
  // - Visuals 0-4: KPI cards in top row with specific positions
  // - Visual 5: Pie chart (left middle)
  // - Visual 6: Bar chart (right middle)
  // - Visual 7: Area chart (bottom full-width)
  // - Additional visuals: Continue grid below
  
  // Text box header (Sales Dashboard) - if used as visual -1 or special case
  if (idx === -1) {
    return { x: 145, y: 8, z: 0, w: 1118, h: 56, tabOrder: idx }
  }
  
  // KPI cards in top row (visuals 0-4) with specific coordinates
  if (idx === 0) {
    // Total Products
    return { x: 200, y: 83, z: 0, w: 153, h: 79, tabOrder: idx }
  }
  if (idx === 1) {
    // Total sales Amount
    return { x: 417, y: 83, z: 0, w: 153, h: 71, tabOrder: idx }
  }
  if (idx === 2) {
    // Total Quantity Sold
    return { x: 651, y: 83, z: 0, w: 144, h: 71, tabOrder: idx }
  }
  if (idx === 3) {
    // No: of sales
    return { x: 885, y: 90, z: 0, w: 135, h: 64, tabOrder: idx }
  }
  if (idx === 4) {
    // Total Orders
    return { x: 1111, y: 79, z: 0, w: 141, h: 87, tabOrder: idx }
  }
  
  // Pie chart (visual 5)
  if (idx === 5) {
    return { x: 160, y: 197, z: 0, w: 506, h: 209, tabOrder: idx }
  }
  
  // Bar chart (visual 6)
  if (idx === 6) {
    return { x: 693, y: 210, z: 0, w: 560, h: 210, tabOrder: idx }
  }
  
  // Area chart (visual 7)
  if (idx === 7) {
    return { x: 160, y: 450, z: 0, w: 1093, h: 240, tabOrder: idx }
  }
  
  // Additional visuals beyond 8: Continue grid below
  const extraIdx = idx - 8
  const col = extraIdx % 2  // 2 columns
  const row = Math.floor(extraIdx / 2)
  const startY = 700  // Start below the area chart
  
  return {
    x: 160 + col * 563,  // Align with main visuals
    y: startY + row * 280,
    z: 0,
    w: 526,
    h: 239,
    tabOrder: idx,
  }
}

function bare(field) {
  const f   = String(field ?? '').replace(/^\[|\]$/g, '').trim()
  const dot = f.lastIndexOf('.')
  return dot >= 0 ? f.slice(dot + 1).trim() : f
}

/**
 * Resolve which table a visual's fields belong to. Never picks a table just
 * because it scored an arbitrary tie or came first in iteration order —
 * duplicate column names (e.g. "Name" in Product AND ProductCategory AND
 * ProductSubcategory) are disambiguated via resolveQlikFieldToPowerBIField's
 * lineage-first priority (qualified ref -> Qlik field ownership -> unique
 * column -> table-name-prefix), with a majority vote across the visual's
 * dimension fields when more than one is present (e.g. tables/matrices).
 */
function resolveTable(visual, tableMap, fieldOwnership = {}, diagnostics = null, relationships = []) {
  const tables  = [...tableMap.values()]
  const dimRefs = (visual.dimensionFieldDefs?.length ? visual.dimensionFieldDefs : visual.dimensions) ?? []

  const votes = new Map()
  let lastAmbiguous = null

  for (const ref of dimRefs) {
    const resolved = resolveQlikFieldToPowerBIField(ref, { tables, fieldOwnership })
    if (resolved.tableName) {
      votes.set(resolved.tableName, (votes.get(resolved.tableName) ?? 0) + 1)
    } else if (resolved.confidence === 'ambiguous') {
      lastAmbiguous = resolved
    }
  }

  if (votes.size > 0) {
    const [bestTableName] = [...votes.entries()].sort((a, b) => b[1] - a[1])[0]
    return tableMap.get(bestTableName.toLowerCase()) ?? null
  }

  if (lastAmbiguous) {
    // Not every "ambiguous" case is a real collision (like "Name" existing
    // independently in three unrelated tables) — some are a genuinely SHARED
    // Qlik association field (e.g. "OrderDate" linking SalesOrderHeader and
    // Calendar via a real relationship). For those, either candidate table is
    // correct data-wise since Power BI cross-filters through the relationship,
    // so prefer the relationship's "one"/dimension side over refusing to bind
    // at all — refusing here would otherwise fall through to an unrelated
    // default table further down and dump in that table's own columns instead.
    const relMatch = relationships.find((r) =>
      lastAmbiguous.candidates.includes(r.fromTable) && lastAmbiguous.candidates.includes(r.toTable) &&
      (bare(lastAmbiguous.sourceQlikField).toLowerCase() === r.fromColumn.toLowerCase() ||
       bare(lastAmbiguous.sourceQlikField).toLowerCase() === r.toColumn.toLowerCase()),
    )
    if (relMatch) {
      const oneSideTable = tableMap.get(relMatch.toTable.toLowerCase())
      console.log(`[QlikToCanonicalMapper] Ambiguous field "${lastAmbiguous.sourceQlikField}" resolved via existing relationship -> "${relMatch.toTable}" (dimension/one side)`)
      diagnostics?.info(
        DiagnosticCategory.VISUAL, visual.id ?? 'unknown',
        `[FIELD] Ambiguous field "${lastAmbiguous.sourceQlikField}" resolved via relationship to "${relMatch.toTable}" (one side)`,
        `Candidates were: ${lastAmbiguous.candidates.join(', ')}`,
      )
      if (oneSideTable) return oneSideTable
    }

    console.log('Ambiguous field binding detected.')
    console.log(`Qlik visual ID: ${visual.id}`)
    console.log(`Field: ${lastAmbiguous.sourceQlikField}`)
    console.log(`Candidate tables: ${lastAmbiguous.candidates.join(', ')}`)
    console.log('Selected table: (none — skipped rather than guessed)')
    console.log(`Reason: ${lastAmbiguous.reason}`)
    diagnostics?.warn(
      DiagnosticCategory.VISUAL, visual.id ?? 'unknown',
      `[FIELD] Ambiguous field binding — "${lastAmbiguous.sourceQlikField}" exists in multiple tables and could not be disambiguated`,
      `Candidate tables: ${lastAmbiguous.candidates.join(', ')}`,
    )
  }

  // Last resort: measures alone (e.g. a KPI with zero dimensions) carry no
  // table lineage of their own (they resolve against _Measures) — try the
  // same resolver against measure names purely to anchor a table for the
  // visual's title/positioning; this does not affect measure binding itself.
  for (const f of visual.measures ?? []) {
    const resolved = resolveQlikFieldToPowerBIField(f, { tables, fieldOwnership })
    if (resolved.tableName) return tableMap.get(resolved.tableName.toLowerCase()) ?? null
  }

  return null
}

function guessEntity(visual) {
  const first = [...(visual.dimensionFieldDefs ?? visual.dimensions ?? []), ...visual.measures][0] ?? ''
  const dot   = first.indexOf('.')
  return dot >= 0 ? first.slice(0, dot).trim() : null
}
