/**
 * Generate a ZIP with current code and inspect every path in it.
 * Also shows exact report.json, first page.json, first visual.json.
 */
import { mapQlikMetadataToCanonical } from './transform/QlikToCanonicalMapper.mjs'
import { buildPbipZip }               from './powerbi/PbipProjectWriter.mjs'
import { MigrationDiagnostics }       from './validation/MigrationDiagnostics.mjs'
import JSZip                          from 'jszip'

const meta = {
  app: { name: 'SalesApp', title: 'Sales Dashboard' },
  tables: [{
    id: 'Sales', name: 'Sales',
    fields: ['Region', 'Revenue'],
    columnTypes: ['string', 'double'],
    rows: [['North', '10000'], ['South', '20000']],
  }],
  measures: [{ id: 'm1', title: 'Total Revenue', expression: 'Sum(Revenue)', daxExpression: 'SUM(Sales[Revenue])' }],
  relationships: [],
  visuals: [
    { id: 'v1', type: 'barchart', title: 'Rev by Region', dimensions: ['Region'], measures: ['Revenue'],
      fields: ['Region', 'Revenue'], sheetId: 'sheet1', sheetTitle: 'Page 1', sheetOrdinal: 0,
      bounds: { x: 0, y: 0, width: 0.5, height: 0.5 } },
    { id: 'v2', type: 'kpi', title: 'Total Rev', dimensions: [], measures: ['Total Revenue'],
      fields: ['Total Revenue'], sheetId: 'sheet1', sheetTitle: 'Page 1', sheetOrdinal: 0,
      bounds: { x: 0.5, y: 0, width: 0.5, height: 0.5 } },
  ],
}

const diag   = new MigrationDiagnostics()
const canon  = mapQlikMetadataToCanonical(meta, diag)
const buf    = await buildPbipZip(canon, diag)
const zip    = await new JSZip().loadAsync(buf)
const keys   = Object.keys(zip.files).sort()
const fkeys  = keys.filter(k => !k.endsWith('/'))

console.log('\n════════════════════════════════════')
console.log('CURRENT ZIP STRUCTURE (' + fkeys.length + ' files):')
for (const k of fkeys) {
  const tag = k.endsWith('visual.json') ? ' ← VISUAL'
            : (k.endsWith('page.json') && !k.endsWith('pages.json')) ? ' ← PAGE'
            : k.endsWith('pages.json') ? ' ← PAGES'
            : k.endsWith('report.json') ? ' ← REPORT'
            : k.endsWith('definition.pbir') ? ' ← PBIR MARKER'
            : ''
  console.log('  ' + k + tag)
}

// definition.pbir
const dpKey = fkeys.find(k => k.endsWith('definition.pbir'))
if (dpKey) {
  const dp = JSON.parse(await zip.files[dpKey].async('string'))
  console.log('\ndefinition.pbir version:', dp.version)
}

// report.json
const rjKey = fkeys.find(k => k.includes('/definition/report.json'))
const rjKeyAlt = fkeys.find(k => k.endsWith('/report.json') && !k.includes('/definition/'))
console.log('\nreport.json in definition/ folder:', rjKey ?? 'NOT FOUND')
console.log('report.json directly in .Report/:  ', rjKeyAlt ?? 'none')
if (rjKey) {
  const rj = JSON.parse(await zip.files[rjKey].async('string'))
  console.log('  reportVersionAtImport:', JSON.stringify(rj?.themeCollection?.baseTheme?.reportVersionAtImport))
}

// pages.json
const pjKey = fkeys.find(k => k.endsWith('pages/pages.json'))
if (pjKey) {
  const pj = JSON.parse(await zip.files[pjKey].async('string'))
  console.log('\npages.json pageOrder:', pj.pageOrder)
}

// page.json
const pgKey = fkeys.find(k => k.endsWith('page.json') && !k.endsWith('pages.json'))
if (pgKey) {
  const pg = JSON.parse(await zip.files[pgKey].async('string'))
  console.log('\nFirst page.json (' + pgKey + '):')
  console.log(JSON.stringify(pg, null, 2))
}

// visual.json
const vKeys = fkeys.filter(k => k.endsWith('visual.json'))
console.log('\nvisual.json count:', vKeys.length)
if (vKeys.length > 0) {
  const v1 = JSON.parse(await zip.files[vKeys[0]].async('string'))
  console.log('\nFirst visual.json (' + vKeys[0] + '):')
  console.log(JSON.stringify(v1, null, 2))
}

console.log('\n════════════════════════════════════')
console.log('VALIDATION:')
console.log('  Has definition/ folder:   ', fkeys.some(k => k.includes('/definition/')))
console.log('  Has pages.json:           ', !!pjKey)
console.log('  Has page.json files:      ', fkeys.filter(k => k.endsWith('page.json') && !k.endsWith('pages.json')).length)
console.log('  Has visual.json files:    ', vKeys.length)
console.log('  Has reportVersionAtImport:', rjKey ? 'check above' : 'N/A')
console.log('  RESULT:', (pjKey && vKeys.length > 0) ? 'PASS ✓' : 'FAIL ✖')
