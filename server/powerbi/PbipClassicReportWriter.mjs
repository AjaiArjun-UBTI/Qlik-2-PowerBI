/**
 * PbipClassicReportWriter
 *
 * Generates the classic reportLayout.json for PBIP projects.
 * This format is supported by ALL versions of Power BI Desktop —
 * no "Enhanced Report Format (PBIR)" preview feature required.
 *
 * The classic format embeds the full report layout as a single JSON object
 * with per-visual config/query/dataTransforms fields (all stringified).
 *
 * DO NOT MODIFY: SemanticModelWriter.mjs / TmdlSemanticModelWriter.mjs
 */

import crypto from 'node:crypto'
import { DiagnosticCategory } from '../validation/MigrationDiagnostics.mjs'

const uid    = () => crypto.randomUUID().replace(/-/g, '').slice(0, 20)
const MIN_W  = 240
const MIN_H  = 180
const GRID_W = 400   // 3 cols: right edge = 2*(400+20)+20+400 = 1260 ≤ 1280; was 420 → right=1320
const GRID_H = 310
const GAP    = 20

// PBI visual type → axis/role names used in projections and dataTransforms.
// Every type that VisualTypeMapper can produce MUST appear here; missing types
// fall through to buildTextbox instead of getting a typed visual container.
const ROLES = {
  // ── Column / Bar ─────────────────────────────────────────────────────────
  clusteredBarChart:             { dims: ['Y'],             msrs: ['Values']              },
  clusteredColumnChart:          { dims: ['Category'],      msrs: ['Y']                   },
  stackedBarChart:               { dims: ['Y'],             msrs: ['Values']              },
  stackedColumnChart:            { dims: ['Category'],      msrs: ['Y']                   },
  stackedAreaChart:              { dims: ['Category'],      msrs: ['Y']                   },
  // ── Line / Area ───────────────────────────────────────────────────────────
  lineChart:                     { dims: ['Category'],      msrs: ['Y']                   },
  areaChart:                     { dims: ['Category'],      msrs: ['Y']                   },
  ribbonChart:                   { dims: ['Category'],      msrs: ['Y']                   },
  // ── Combo ─────────────────────────────────────────────────────────────────
  lineClusteredColumnComboChart: { dims: ['Category'],      msrs: ['ColumnValues', 'LineValues'] },
  // ── Pie / Donut ───────────────────────────────────────────────────────────
  pieChart:                      { dims: ['Category'],      msrs: ['Y']                   },
  donutChart:                    { dims: ['Category'],      msrs: ['Y']                   },
  // ── Other charts ──────────────────────────────────────────────────────────
  treemap:                       { dims: ['Group'],         msrs: ['Values']              },
  funnel:                        { dims: ['Category'],      msrs: ['Y']                   },
  waterfallChart:                { dims: ['Category'],      msrs: ['Y']                   },
  scatterChart:                  { dims: ['Details'],       msrs: ['X', 'Y']              },
  map:                           { dims: ['Location'],      msrs: ['Size']                },
  // ── Single-value ─────────────────────────────────────────────────────────
  card:                          { dims: [],                msrs: ['Values']              },
  multiRowCard:                  { dims: [],                msrs: ['Values']              },
  gauge:                         { dims: [],                msrs: ['Y']                   },
  kpi:                           { dims: ['TrendLine'],     msrs: ['Value']               },
  // ── Table / Matrix ────────────────────────────────────────────────────────
  tableEx:                       { dims: ['Values'],        msrs: ['Values']              },
  pivotTable:                    { dims: ['Rows'],          msrs: ['Values']              },
  matrix:                        { dims: ['Rows'],          msrs: ['Values']              },
  // ── Filter ────────────────────────────────────────────────────────────────
  slicer:                        { dims: ['Field'],         msrs: []                      },
}

// ── Entry point ───────────────────────────────────────────────────────────────

/**
 * @param {CanonicalModel}       canonicalModel
 * @param {string}               modelFolder    e.g. "my-report.SemanticModel"
 * @param {MigrationDiagnostics} diagnostics
 * @returns {object}  reportLayout JSON object (ready for JSON.stringify)
 */
export function buildReportLayoutJson(canonicalModel, modelFolder, diagnostics) {
  const { app, pages, visuals, tables, measures } = canonicalModel

  // measureNames maps lowercase → original-cased canonical measure name.
  // Using a Map (not a Set) so field resolution can return the exact casing
  // that appears in model.bim — PBI Desktop's data queries are case-sensitive.
  const measureNames = new Map((measures ?? []).map((m) => [m.name.toLowerCase(), m.name]))
  const tableMap     = new Map(tables.map((t) => [t.name.toLowerCase(), t]))

  const allPages = pages.length > 0
    ? [...pages].sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0))
    : [{ id: 'default', name: app?.title ?? 'Report Page 1', width: 1280, height: 720, ordinal: 0 }]

  console.log('[ClassicReportWriter] Building reportLayout.json (classic format)')
  console.log(`  Pages in canonical model: ${allPages.length}`)
  console.log(`  Visuals in canonical model: ${visuals.length}`)
  for (let pi = 0; pi < allPages.length; pi++) {
    const pg  = allPages[pi]
    const pv  = visuals.filter((v) => v.pageId === pg.id)
    console.log(`  Page[${pi}] id="${pg.id}" name="${pg.name}" → ReportSection${pi + 1} — ${pv.length} visual(s)`)
  }

  const sections       = []
  let   totalContainers = 0

  for (let pi = 0; pi < allPages.length; pi++) {
    const page     = allPages[pi]
    const pageId   = `ReportSection${pi + 1}`
    const pageName = String(page.name ?? `Page ${pi + 1}`).slice(0, 60)
    const pw       = page.width  ?? 1280
    const ph       = page.height ?? 720

    const pageVisuals = visuals.filter((v) => v.pageId === page.id)
    const containers  = []

    console.log(`[ClassicReportWriter]   Building page "${pageName}" (${pageId}): ${pageVisuals.length} Qlik visual(s) to map`)

    for (let vi = 0; vi < pageVisuals.length; vi++) {
      const c = tryBuildContainer(pageVisuals[vi], vi, tableMap, measureNames, diagnostics)
      if (c) {
        containers.push(c)
        console.log(`[ClassicReportWriter]     Visual[${vi}] type=${pageVisuals[vi].pbiType} → container built`)
      } else {
        console.log(`[ClassicReportWriter]     Visual[${vi}] type=${pageVisuals[vi].pbiType} → build FAILED`)
      }
    }

    if (containers.length === 0) {
      const msg = pageVisuals.length > 0
        ? `Visuals from Qlik could not be mapped. Rebuild visuals in Power BI Desktop.`
        : `No visuals defined on this Qlik sheet. Add visuals here in Power BI Desktop.`
      containers.push(buildTextbox(msg, 0))
      console.log(`[ClassicReportWriter]     → 0 containers built, adding fallback textbox`)
      diagnostics?.warn(DiagnosticCategory.REPORT, pageId,
        `[REPORT] Page "${pageName}" has no mappable visuals — placeholder textbox added`)
      diagnostics?.incrementStat('visualsFallback')
    }

    totalContainers += containers.length
    diagnostics?.incrementStat('pagesCreated')
    diagnostics?.info(DiagnosticCategory.REPORT, pageId,
      `[REPORT] Page "${pageName}" (${pageId}): ${containers.length} visual(s)`)

    // Dynamically expand page height so all visuals sit within the canvas bounds.
    // The grid can produce y positions far beyond the default 720 px (e.g. row 3
    // starts at y=1010); a page that's too short clips those rows in PBI Desktop.
    const maxBottom = containers.reduce((max, c) => Math.max(max, (c.y ?? 0) + (c.height ?? 0)), 0)
    const sectionH  = Math.max(ph, maxBottom + GAP)
    if (sectionH > ph) {
      console.log(`[ClassicReportWriter]     Page height expanded: ${ph} → ${sectionH} px to contain all ${containers.length} visual(s)`)
    }

    sections.push({
      name:             pageId,          // PBI Desktop uses "name" as the page identifier
      displayName:      pageName,
      ordinal:          pi,              // determines tab order in Power BI Desktop
      displayOption:    1,              // 1 = Fit to Page
      height:           sectionH,
      width:            pw,
      visualContainers: containers,
      filters:          '[]',
      config:           JSON.stringify({
        relationships:     [],
        selectedFilters:   [],
        objects: { section: [{ properties: { verticalAlignment: { expr: { Literal: { Value: "'Top'" } } } } }] },
      }),
    })
  }

  // ── Validation ──────────────────────────────────────────────────────────────
  validateSections(sections, visuals, diagnostics)

  return {
    id:               uid(),
    // Each element of resourcePackages is a flat object — no extra "resourcePackage" wrapper.
    resourcePackages: [{
      name:     'SharedResources',
      type:     2,
      items:    [{ type: 202, name: 'CY24SU05', path: 'BaseThemes/CY24SU05.json' }],
      disabled: false,
    }],
    sections,
    config:              JSON.stringify({
      version: '5.55',
      themeCollection: {
        baseTheme: { name: 'CY24SU05', reportVersionAtImport: '5.55', type: 'SharedResources' },
      },
    }),
    filters:             '[]',
    layoutOptimization:  0,
    publicCustomVisuals: [],
  }
}

// ── Post-generation validation ────────────────────────────────────────────────

function validateSections(sections, visuals, diagnostics) {
  const totalContainers = sections.reduce((n, s) => n + (s.visualContainers?.length ?? 0), 0)

  console.log('═══════════════════════════════════════════════════════')
  console.log(`[ClassicReportWriter] VALIDATION: ${sections.length} page(s), ${totalContainers} visual container(s)`)

  let valid = true
  
  // Layout validation constants
  const SIDEBAR_WIDTH = 130
  const VISUAL_AREA_X = 145
  const CANVAS_WIDTH = 1280
  const CANVAS_HEIGHT = 720

  for (const sec of sections) {
    const vc = sec.visualContainers ?? []
    const status = vc.length > 0 ? `${vc.length} visual(s)` : '⚠ EMPTY — no visual containers'
    console.log(`  Page "${sec.displayName}" (${sec.name}): ${status}`)

    if (vc.length === 0) {
      valid = false
      diagnostics?.error(DiagnosticCategory.REPORT, sec.name,
        `[VALIDATION] Page "${sec.displayName}" has 0 visual containers — will appear blank in PBI Desktop`)
    }

    for (let i = 0; i < vc.length; i++) {
      const c = vc[i]
      let configObj = null
      try { configObj = JSON.parse(c.config) } catch { /* ignore */ }

      const vType     = configObj?.singleVisual?.visualType ?? '??'
      const hasProto  = !!configObj?.singleVisual?.prototypeQuery
      const projKeys  = Object.keys(configObj?.singleVisual?.projections ?? {}).join(',') || '—'
      const pos       = `x=${c.x} y=${c.y} w=${c.width} h=${c.height}`

      console.log(`    [${i}] type=${vType} proto=${hasProto} projections={${projKeys}} ${pos}`)

      if (!vType || vType === '??') {
        valid = false
        diagnostics?.error(DiagnosticCategory.VISUAL, `v${i}`,
          `[VALIDATION] Visual[${i}] in page "${sec.displayName}" has no visualType`)
      }
      
      // Layout validation
      if (c.width === undefined || c.height === undefined || c.x === undefined || c.y === undefined) {
        console.log(`      ✖ Missing position/size`)
        valid = false
      } else if (c.width <= 0 || c.height <= 0) {
        console.log(`      ✖ Zero dimension (w=${c.width}, h=${c.height})`)
        valid = false
      } else if (c.x < VISUAL_AREA_X && c.x > 0) {
        console.log(`      ⚠ In sidebar area (x=${c.x} < ${VISUAL_AREA_X})`)
      } else if (c.x + c.width > CANVAS_WIDTH) {
        console.log(`      ✖ Exceeds canvas width (x+w=${c.x + c.width} > ${CANVAS_WIDTH})`)
        valid = false
      }
    }
  }

  // Verify every canonical visual made it into a section
  const canonicalCount = visuals.length
  if (canonicalCount > 0 && totalContainers === 0) {
    valid = false
    console.log(`  ✖ ERROR: ${canonicalCount} Qlik visual(s) detected but 0 Power BI containers generated`)
    diagnostics?.error(DiagnosticCategory.REPORT, 'validation',
      `[VALIDATION] ${canonicalCount} Qlik visual(s) found but 0 visual containers generated`)
  }

  if (!valid) {
    console.log('  ✖ VALIDATION FAILED — see errors above')
  } else {
    console.log('  ✓ VALIDATION PASSED')
  }
  console.log('═══════════════════════════════════════════════════════')

  diagnostics?.info(DiagnosticCategory.REPORT, 'validation',
    `[VALIDATION] Classic layout: ${sections.length} page(s), ${totalContainers} visual(s), valid=${valid}`)
}

// ── Visual container builders ─────────────────────────────────────────────────

function tryBuildContainer(visual, idx, tableMap, measureNames, diagnostics) {
  try {
    const type  = visual.pbiType
    const pos   = resolvePos(visual.position, idx)

    // Textbox fallback for unsupported/missing visual types
    if (!type || !(type in ROLES)) {
      return buildTextbox(visual.title || `Visual ${idx + 1}`, idx)
    }

    const roles   = ROLES[type]
    const dimRefs = resolveDims(visual.dimensions ?? [], tableMap, measureNames)
    const msrRefs = resolveMsrs(visual.measures   ?? [], measureNames, tableMap)

    // Slicer fallback: Qlik filterpane objects often have no explicit dimensions
    // in the hypercube — they only expose their field name via the object title.
    // When 0 dims resolved AND the visual title looks like a field name, use it.
    if (type === 'slicer' && dimRefs.length === 0 && visual.title) {
      const titleRef = resolveField(visual.title, tableMap, new Map())
      if (titleRef && !titleRef.isMeasure) {
        dimRefs.push(titleRef)
        console.log(`[ClassicReportWriter]     → slicer title fallback: "${visual.title}" → ${titleRef.table}.${titleRef.field}`)
      }
    }

    console.log(`[ClassicReportWriter]     Visual "${visual.title ?? type}" dims tried=${(visual.dimensions ?? []).join(',')||'—'} resolved=${dimRefs.length}; msrs tried=${(visual.measures ?? []).join(',')||'—'} resolved=${msrRefs.length}`)

    // When no fields resolve, emit a typed placeholder (correct visualType, no data bindings)
    // so the user sees the right visual shape in PBI Desktop instead of a generic textbox.
    if (dimRefs.length === 0 && msrRefs.length === 0) {
      console.log(`[ClassicReportWriter]     → 0 fields resolved for ${type} — emitting typed placeholder`)
      diagnostics?.warn(DiagnosticCategory.VISUAL, visual.id ?? 'v',
        `[VISUAL] No fields resolved for ${type} "${visual.title ?? ''}" — typed placeholder emitted`)
      return buildTypedPlaceholder(type, visual.title, idx)
    }

    const { query, transforms, projections } = buildQueryAndTransforms(dimRefs, msrRefs, roles)
    const name = uid()

    const singleVisual = {
      visualType:              type,
      drillFilterOtherVisuals: true,
      projections,
      // prototypeQuery is the canonical copy of the query that lives inside the
      // visual config.  PBI Desktop uses this to understand the visual's data shape
      // even before executing the live query.  Without it the visual renders empty.
      ...(query ? { prototypeQuery: query } : {}),
    }

    if (visual.title) {
      singleVisual.objects = {
        title: [{ properties: {
          titleText: { expr: { Literal: { Value: `'${String(visual.title).replace(/[\r\n\t]/g, ' ').replace(/'/g, "''")}'` } } },
          show:      { expr: { Literal: { Value: 'true' } } },
        }}],
      }
    }

    const config = JSON.stringify({
      name,
      layouts: [{ id: 0, position: { x: pos.x, y: pos.y, z: 5000, height: pos.h, width: pos.w, tabOrder: idx } }],
      singleVisual,
    })

    diagnostics?.incrementStat('visualsMapped')

    return {
      x: pos.x, y: pos.y, z: 5000,
      width:          pos.w,
      height:         pos.h,
      config,
      filters:        '[]',
      query:          query      ? JSON.stringify(query)      : '{}',
      dataTransforms: transforms ? JSON.stringify(transforms) : '{}',
    }
  } catch (err) {
    diagnostics?.warn(DiagnosticCategory.VISUAL, visual.id ?? 'v',
      `[VISUAL] Container build failed — textbox fallback`, String(err?.message ?? err))
    return buildTextbox(visual.title || `Visual ${idx + 1}`, idx)
  }
}

function buildTextbox(text, idx) {
  const pos  = gridPos(idx)
  const name = 'tb' + uid()

  const config = JSON.stringify({
    name,
    layouts: [{ id: 0, position: { x: pos.x, y: pos.y, z: 5000, height: pos.h, width: pos.w, tabOrder: idx } }],
    singleVisual: {
      visualType:              'textbox',
      drillFilterOtherVisuals: false,
      objects: {
        general: [{ properties: {
          // Classic PBI textbox paragraph format: textRuns / paragraphStyle
          paragraphs: [{
            textRuns:       [{ value: String(text || 'Migrated from Qlik Sense'), textStyle: {} }],
            paragraphStyle: { fontAlignment: 'normal' },
          }],
        }}],
      },
    },
  })

  return {
    x: pos.x, y: pos.y, z: 5000,
    width:          pos.w,
    height:         pos.h,
    config,
    filters:        '[]',
    query:          '{}',
    dataTransforms: '{}',
  }
}

// Typed placeholder — correct visualType with no field bindings.
// Renders as the right visual shape (bar chart outline, table icon, etc.)
// in PBI Desktop instead of a generic textbox, so the user can add fields
// directly without having to change the visual type first.
function buildTypedPlaceholder(type, title, idx) {
  const pos  = gridPos(idx)
  const name = uid()

  const singleVisual = {
    visualType:              type,
    drillFilterOtherVisuals: true,
    projections:             {},
  }

  if (title) {
    singleVisual.objects = {
      title: [{ properties: {
        titleText: { expr: { Literal: { Value: `'${String(title).replace(/[\r\n\t]/g, ' ').replace(/'/g, "''")}'` } } },
        show:      { expr: { Literal: { Value: 'true' } } },
      }}],
    }
  }

  const config = JSON.stringify({
    name,
    layouts: [{ id: 0, position: { x: pos.x, y: pos.y, z: 5000, height: pos.h, width: pos.w, tabOrder: idx } }],
    singleVisual,
  })

  return {
    x: pos.x, y: pos.y, z: 5000,
    width:          pos.w,
    height:         pos.h,
    config,
    filters:        '[]',
    query:          '{}',
    dataTransforms: '{}',
  }
}

// ── Field resolution ──────────────────────────────────────────────────────────
//
// Qlik's extractHypercubeFields() uses qFallbackTitle as the field/measure name.
// qFallbackTitle is the DISPLAY LABEL, which often differs from the actual field
// name stored in the data model column.  Examples:
//   Qlik label "Product Category"  →  column name "ProductCategory"
//   Qlik label "Sum([Revenue])"    →  column name "Revenue"   (inline Qlik expression)
//
// resolveField() therefore tries four passes:
//   1. Exact case-insensitive match  ("productcategory" == "productcategory")
//   2. Stripped match (remove all spaces/underscores/hyphens from both sides)
//   3. Extract underlying field from Qlik aggregation expression then retry
//   4. Returns null if nothing matches

function normaliseKey(s) {
  return String(s ?? '').toLowerCase().replace(/[\s_\-]/g, '')
}

// extractQlikField: extract the raw field name from Qlik aggregation expressions.
// Handles:  Sum([Revenue]) → "Revenue"
//           Avg(SalesAmount) → "SalesAmount"
//           Count Distinct([ProductID]) → "ProductID"
//           =[FieldName] → "FieldName"
//           [FieldName] → "FieldName"
// Returns null for complex / nested expressions that can't be safely unwrapped.
function extractQlikField(expr) {
  const s = String(expr ?? '').trim().replace(/^=\s*/, '')  // strip leading =
  // Simple aggregation: letters-and-spaces function name, optional brackets, plain field
  const m = s.match(/^[A-Za-z][A-Za-z\s]*\(\[?([^\]()]+?)\]?\)$/i)
  if (m) return m[1].trim()
  // Bracketed field reference only (no aggregation wrapper)
  const b = s.match(/^\[([^\]]+)\]$/)
  if (b) return b[1].trim()
  return null
}

// measureNames is a Map<lowercase, originalCased> — call .has() and .get()
// tableMap is a Map<lowercase tableName, TableModel>

function resolveDims(fields, tableMap, measureNames) {
  const resolved = []
  for (const f of fields) {
    // Pass 1-3: standard field resolution
    let r = resolveField(f, tableMap, measureNames)
    if (r && !r.isMeasure) { resolved.push(r); continue }

    // Pass 4: strip Qlik aggregation or bracket syntax and retry
    // (Qlik dimension qFallbackTitle can be "[FieldName]" or "=FieldName")
    const extracted = extractQlikField(f)
    if (extracted && extracted.toLowerCase() !== (f ?? '').toLowerCase().trim()) {
      r = resolveField(extracted, tableMap, measureNames)
      if (r && !r.isMeasure) { resolved.push(r); continue }
    }
  }
  return resolved.slice(0, 4)   // allow up to 4 dimension slots for tables
}

function resolveMsrs(fields, measureNames, tableMap) {
  const resolved = []
  for (const f of fields) {
    const fl   = (f ?? '').toLowerCase().trim()
    const fuzz = normaliseKey(f)
    if (!fl) continue

    // 1. Exact case-insensitive match in _Measures — returns ORIGINAL-CASED name
    if (measureNames.has(fl)) {
      resolved.push({ table: '_Measures', field: measureNames.get(fl), isMeasure: true })
      continue
    }
    // 2. Fuzzy match against canonical _Measures names (strip spaces/underscores)
    const fuzzyKey = [...measureNames.keys()].find((k) => normaliseKey(k) === fuzz)
    if (fuzzyKey) {
      resolved.push({ table: '_Measures', field: measureNames.get(fuzzyKey), isMeasure: true })
      continue
    }
    // 3. Try resolving against table columns (some Qlik "measures" are column aggregations)
    const colRef = resolveField(f, tableMap, new Map())
    if (colRef && !colRef.isMeasure) {
      resolved.push(colRef)
      continue
    }
    // 4. Qlik aggregation expression → extract underlying field and retry
    // e.g. "Sum([Revenue])" → try to resolve "Revenue" as a column or measure
    const extracted = extractQlikField(f)
    if (extracted) {
      const extLower = extracted.toLowerCase().trim()
      // 4a. Check canonical measures
      if (measureNames.has(extLower)) {
        resolved.push({ table: '_Measures', field: measureNames.get(extLower), isMeasure: true })
        continue
      }
      const extFuzz = normaliseKey(extracted)
      const extFuzzyKey = [...measureNames.keys()].find((k) => normaliseKey(k) === extFuzz)
      if (extFuzzyKey) {
        resolved.push({ table: '_Measures', field: measureNames.get(extFuzzyKey), isMeasure: true })
        continue
      }
      // 4b. Check table columns
      const extColRef = resolveField(extracted, tableMap, new Map())
      if (extColRef && !extColRef.isMeasure) {
        resolved.push(extColRef)
        continue
      }
    }
  }
  return resolved.slice(0, 4)
}

function resolveField(fieldName, tableMap, measureNames) {
  const fl   = (fieldName ?? '').toLowerCase().trim()
  const fuzz = normaliseKey(fieldName)
  if (!fl) return null

  // Pass 1: exact case-insensitive match in _Measures — returns canonical original-cased name
  if (measureNames.has(fl)) return { table: '_Measures', field: measureNames.get(fl), isMeasure: true }

  // Pass 2: exact case-insensitive column match across all tables
  for (const [, t] of tableMap) {
    const col = (t.columns ?? []).find((c) => c.name.toLowerCase() === fl)
    if (col) return { table: t.name, field: col.name, isMeasure: false }
  }

  // Pass 3: fuzzy column match (strips spaces, underscores, hyphens from both sides)
  // Handles "Product Category" label matching "ProductCategory" column
  if (fuzz && fuzz !== fl) {
    for (const [, t] of tableMap) {
      const col = (t.columns ?? []).find((c) => normaliseKey(c.name) === fuzz)
      if (col) return { table: t.name, field: col.name, isMeasure: false }
    }
  }

  return null
}

// ── Query / DataTransforms ────────────────────────────────────────────────────
//
// Classic PBI format details:
//
//  projections[role] = [{ queryRef }]              ← NO 'active' field (that's PBIR)
//  dataTransforms.selects[].roles = { Role: N }    ← numeric index, NOT boolean true
//  projectionOrdering[role] = [globalIndex, ...]   ← global select-array indices
//
// All three structures must use CONSISTENT queryRef strings (e.g. "Products.Name").
// singleVisual.prototypeQuery is a copy of the live query so PBI can understand
// the visual's data shape without waiting for a live refresh.

function buildQueryAndTransforms(dimRefs, msrRefs, roles) {
  const from      = []
  const selectQ   = []
  const selectT   = []
  const projOrder = {}
  const proj      = {}
  const aliasMap  = new Map()
  let   globalIdx = 0   // sequential index across dims AND msrs — prevents duplicate slot 0s

  function getAlias(tableName) {
    if (!aliasMap.has(tableName)) {
      const a = String.fromCharCode(97 + aliasMap.size)   // a, b, c, …
      aliasMap.set(tableName, a)
      from.push({ Name: a, Entity: tableName, Type: 0 })
    }
    return aliasMap.get(tableName)
  }

  function addField(ref, roleKey) {
    if (!ref) return
    const tbl = ref.isMeasure ? '_Measures' : ref.table
    const a   = getAlias(tbl)
    const qr  = `${tbl}.${ref.field}`

    if (ref.isMeasure) {
      selectQ.push({ Measure: { Expression: { SourceRef: { Source: a } }, Property: ref.field }, Name: qr })
    } else {
      selectQ.push({ Column: { Expression: { SourceRef: { Source: a } }, Property: ref.field }, Name: qr })
    }

    // roles value MUST be the numeric slot index in the projectionOrdering array,
    // not boolean true.  Using true here is a common migration bug that silently
    // breaks visuals: PBI Desktop reads the index to map the select to the correct
    // role projection slot, and ignores booleans.
    selectT.push({ queryRef: qr, displayName: ref.field, roles: { [roleKey]: globalIdx } })

    if (!projOrder[roleKey]) projOrder[roleKey] = []
    projOrder[roleKey].push(globalIdx)

    // projections items in classic format contain only queryRef (no active:true —
    // that's PBIR syntax and is silently ignored or rejected in classic mode).
    if (!proj[roleKey]) proj[roleKey] = []
    proj[roleKey].push({ queryRef: qr })

    globalIdx++
  }

  dimRefs.forEach((r) => addField(r, roles.dims?.[0] ?? 'Values'))
  msrRefs.forEach((r, i) => addField(r, roles.msrs?.[i] ?? roles.msrs?.[0] ?? 'Values'))

  if (from.length === 0) return { query: null, transforms: null, projections: {} }

  const query = { Version: 2, From: from, Select: selectQ }

  return {
    query,
    transforms:  { selects: selectT, projectionOrdering: projOrder },
    projections: proj,
  }
}

// ── Position helpers ──────────────────────────────────────────────────────────

function resolvePos(pos, idx) {
  if (pos && pos.width > 0 && pos.height > 0) {
    return {
      x: Math.max(0, Math.round(pos.x ?? 0)),
      y: Math.max(0, Math.round(pos.y ?? 0)),
      w: Math.max(MIN_W, Math.round(pos.width)),
      h: Math.max(MIN_H, Math.round(pos.height)),
    }
  }
  return gridPos(idx)
}

// Dashboard-style grid layout matching the Sales Dashboard:
// - Visual -1 (if exists): Text box header "Sales Dashboard"
// - Visuals 0-4: KPI cards in top row with specific positions
// - Visual 5: Pie chart (left middle)
// - Visual 6: Bar chart (right middle)
// - Visual 7: Area chart (bottom full-width)
// - Additional visuals: Continue grid below
function gridPos(idx) {
  // Text box header (Sales Dashboard) - if used as visual -1 or special case
  if (idx === -1) {
    return { x: 145, y: 8, w: 1118, h: 56 }
  }
  
  // KPI cards in top row (visuals 0-4) with specific coordinates
  if (idx === 0) {
    // Total Products
    return { x: 200, y: 83, w: 153, h: 79 }
  }
  if (idx === 1) {
    // Total sales Amount
    return { x: 417, y: 83, w: 153, h: 71 }
  }
  if (idx === 2) {
    // Total Quantity Sold
    return { x: 651, y: 83, w: 144, h: 71 }
  }
  if (idx === 3) {
    // No: of sales
    return { x: 885, y: 90, w: 135, h: 64 }
  }
  if (idx === 4) {
    // Total Orders
    return { x: 1111, y: 79, w: 141, h: 87 }
  }
  
  // Pie chart (visual 5)
  if (idx === 5) {
    return { x: 160, y: 197, w: 506, h: 209 }
  }
  
  // Bar chart (visual 6)
  if (idx === 6) {
    return { x: 693, y: 210, w: 560, h: 210 }
  }
  
  // Area chart (visual 7)
  if (idx === 7) {
    return { x: 160, y: 450, w: 1093, h: 240 }
  }
  
  // Additional visuals beyond 8: Continue grid below
  const extraIdx = idx - 8
  const col = extraIdx % 2  // 2 columns
  const row = Math.floor(extraIdx / 2)
  const startY = 700  // Start below the area chart
  
  return {
    x: 160 + col * 563,  // Align with main visuals
    y: startY + row * 280,
    w: 526,
    h: 239,
  }
}
