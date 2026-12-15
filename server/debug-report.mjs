/**
 * debug-report.mjs
 *
 * Run with: node server/debug-report.mjs
 *
 * Exercises the PBIR pipeline (same code path as production after the switch
 * from Classic → PBIR format) with realistic sample data.  Writes each
 * visual.json to disk under server/debug/pbir/ for inspection.
 */

import { mapQlikMetadataToCanonical } from './transform/QlikToCanonicalMapper.mjs'
import { buildReportDefinitionFiles } from './powerbi/PbirReportWriter.mjs'
import { MigrationDiagnostics }        from './validation/MigrationDiagnostics.mjs'
import { writeFile, mkdir }            from 'node:fs/promises'
import path                             from 'node:path'
import { fileURLToPath }                from 'node:url'

const __dir = path.dirname(fileURLToPath(import.meta.url))
const OUT   = path.join(__dir, 'debug', 'pbir')

// ── Realistic Qlik metadata ────────────────────────────────────────────────────

const testMetadata = {
  app: { name: 'SalesApp', title: 'Sales Dashboard' },

  tables: [
    {
      id:          'Sales',
      name:        'Sales',
      fields:      ['Region', 'Month', 'Revenue', 'Units'],
      columnTypes: ['string', 'string', 'double', 'int64'],
      rows: [
        ['North', 'Jan', '10000', '100'],
        ['South', 'Feb', '20000', '200'],
      ],
    },
    {
      id:          'Products',
      name:        'Products',
      fields:      ['Product', 'Category'],
      columnTypes: ['string', 'string'],
      rows: [['Widget A', 'Electronics'], ['Widget B', 'Clothing']],
    },
  ],

  measures: [
    {
      id:            'm1',
      title:         'Total Revenue',
      expression:    'Sum(Revenue)',
      daxExpression: 'SUM(Sales[Revenue])',
    },
    {
      id:            'm2',
      title:         'Total Units',
      expression:    'Sum(Units)',
      daxExpression: 'SUM(Sales[Units])',
    },
  ],

  relationships: [],

  visuals: [
    {
      id:           'v1',
      type:         'barchart',
      title:        'Revenue by Region',
      dimensions:   ['Region'],
      measures:     ['Revenue'],
      fields:       ['Region', 'Revenue'],
      sheetId:      'sheet1',
      sheetTitle:   'Sales Overview',
      sheetOrdinal: 0,
      bounds:       { x: 0, y: 0, width: 0.45, height: 0.4 },
    },
    {
      id:           'v2',
      type:         'kpi',
      title:        'Total Revenue',
      dimensions:   [],
      measures:     ['Total Revenue'],
      fields:       ['Total Revenue'],
      sheetId:      'sheet1',
      sheetTitle:   'Sales Overview',
      sheetOrdinal: 0,
      bounds:       { x: 0.5, y: 0, width: 0.25, height: 0.4 },
    },
    {
      id:           'v3',
      type:         'table',
      title:        'Sales Detail Table',
      dimensions:   ['Region', 'Month'],
      measures:     ['Revenue', 'Units'],
      fields:       ['Region', 'Month', 'Revenue', 'Units'],
      sheetId:      'sheet1',
      sheetTitle:   'Sales Overview',
      sheetOrdinal: 0,
      bounds:       { x: 0, y: 0.45, width: 0.75, height: 0.5 },
    },
    {
      id:           'v4',
      type:         'linechart',
      title:        'Revenue Trend',
      dimensions:   ['Month'],
      measures:     ['Total Revenue'],
      fields:       ['Month', 'Total Revenue'],
      sheetId:      'sheet1',
      sheetTitle:   'Sales Overview',
      sheetOrdinal: 0,
      bounds:       { x: 0.5, y: 0.45, width: 0.45, height: 0.5 },
    },
    {
      // No matching fields — PBIR writer should fall back to table columns
      id:           'v5',
      type:         'piechart',
      title:        'Category Share',
      dimensions:   ['Unknown Dim'],
      measures:     ['Unknown Measure'],
      fields:       ['Unknown Dim', 'Unknown Measure'],
      sheetId:      'sheet2',
      sheetTitle:   'Product Analysis',
      sheetOrdinal: 1,
      bounds:       { x: 0, y: 0, width: 0.5, height: 0.5 },
    },
    {
      // Unsupported type → tableEx fallback
      id:           'v6',
      type:         'some-extension',
      title:        'Custom Visual',
      dimensions:   ['Category'],
      measures:     [],
      fields:       ['Category'],
      sheetId:      'sheet2',
      sheetTitle:   'Product Analysis',
      sheetOrdinal: 1,
      bounds:       { x: 0.5, y: 0, width: 0.5, height: 0.5 },
    },
  ],
}

// ── Run pipeline ───────────────────────────────────────────────────────────────

async function main() {
  console.log('══════════════════════════════════════════════════════')
  console.log('  debug-report.mjs — PBIR pipeline smoke test')
  console.log('══════════════════════════════════════════════════════')

  const diagnostics = new MigrationDiagnostics()

  // Stage 1: canonical mapping
  console.log('\n[Stage 1] mapQlikMetadataToCanonical')
  const canonical = mapQlikMetadataToCanonical(testMetadata, diagnostics)

  console.log(`  Tables:   ${canonical.tables.length}`)
  console.log(`  Measures: ${canonical.measures.length}`)
  console.log(`  Pages:    ${canonical.pages.length}`)
  console.log(`  Visuals:  ${canonical.visuals.length}`)

  for (const p of canonical.pages) {
    const pv = canonical.visuals.filter((v) => v.pageId === p.id)
    console.log(`  Page "${p.name}" (id=${p.id}): ${pv.length} visual(s)`)
    for (const v of pv) {
      console.log(`    [${v.pbiType}] id=${v.id} dims=${JSON.stringify(v.dimensions)} msrs=${JSON.stringify(v.measures)}`)
    }
  }

  if (canonical.pages.length === 0) {
    console.error('\n  ✖ FATAL: No pages — check mapVisuals in QlikToCanonicalMapper.mjs')
    process.exit(1)
  }

  // Stage 2: PBIR definition files
  console.log('\n[Stage 2] buildReportDefinitionFiles (PBIR)')
  const definitionFiles = buildReportDefinitionFiles(canonical, diagnostics)
  const paths           = Object.keys(definitionFiles)

  const pageFiles   = paths.filter((p) => p.endsWith('page.json') && !p.endsWith('pages.json'))
  const visualFiles = paths.filter((p) => p.endsWith('visual.json'))

  console.log(`  Total definition files: ${paths.length}`)
  console.log(`  page.json files:        ${pageFiles.length}`)
  console.log(`  visual.json files:      ${visualFiles.length}`)

  // Stage 3: write to disk
  await mkdir(OUT, { recursive: true })

  for (const [relPath, content] of Object.entries(definitionFiles)) {
    const fullPath = path.join(OUT, relPath.replace(/\//g, path.sep))
    await mkdir(path.dirname(fullPath), { recursive: true })
    await writeFile(fullPath, JSON.stringify(content, null, 2), 'utf8')
  }
  console.log(`\n[Stage 3] Written ${paths.length} file(s) to: ${OUT}`)

  // Stage 4: validate visual.json files
  console.log('\n[Stage 4] Validating visual.json files')
  let validVisuals = 0
  for (const vPath of visualFiles) {
    const content = definitionFiles[vPath]
    const vType   = content?.visual?.visualType ?? 'MISSING'
    const hasQS   = !!content?.visual?.query?.queryState
    const roles   = hasQS ? Object.keys(content.visual.query.queryState).join(', ') : '—'
    const ok      = vType !== 'MISSING' && hasQS
    if (ok) validVisuals++
    console.log(`  ${ok ? '✓' : '✖'} ${vPath}`)
    console.log(`      visualType=${vType}  queryState=${hasQS}  roles={${roles}}`)
    if (hasQS) {
      for (const [role, rs] of Object.entries(content.visual.query.queryState)) {
        const projs = rs?.projections ?? []
        for (const p of projs) {
          const qr = p.queryRef ?? '?'
          console.log(`        ${role}: ${qr}`)
        }
      }
    }
  }

  // Final verdict
  console.log('\n══════════════════════════════════════════════════════')
  if (visualFiles.length === 0) {
    console.error('  ✖ FAIL: 0 visual.json files generated')
    process.exit(1)
  } else {
    console.log(`  ✓ PASS: ${visualFiles.length} visual.json file(s) across ${pageFiles.length} page(s)`)
    console.log(`  Valid (have queryState): ${validVisuals}/${visualFiles.length}`)
    console.log(`  Output dir: ${OUT}`)
  }
  console.log('══════════════════════════════════════════════════════')
}

main().catch((err) => {
  console.error('[debug-report] Unhandled error:', err)
  process.exit(1)
})
