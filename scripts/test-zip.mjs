import { buildPbipZip } from '../server/pbipExport.mjs'
import JSZip from 'jszip'

const fakeMetadata = {
  app: { title: 'TestApp', name: 'TestApp' },
  tables: [
    {
      name: 'Sales',
      fields: ['OrderId', 'Amount', 'Date'],
      rows: [['1', '100', '2024-01-01'], ['2', '200', '2024-01-02']],
      columnTypes: ['int64', 'double', 'datetime'],
    },
  ],
  measures: [{ title: 'Total Sales', expression: 'sum(Amount)', daxExpression: 'SUMX(Sales, Sales[Amount])' }],
  relationships: [],
}

const buf = await buildPbipZip({ app: fakeMetadata.app, sectionId: 'tables', metadata: fakeMetadata })
const zip = await JSZip.loadAsync(buf)
const files = Object.keys(zip.files).filter((k) => !zip.files[k].dir).sort()

console.log('FILES IN ZIP:')
for (const f of files) console.log(' ', f)

const show = async (label, key) => {
  const file = zip.files[key]
  console.log(`\n${'─'.repeat(50)}\n${label} (${key})\n${'─'.repeat(50)}`)
  if (!file) { console.log('  *** MISSING ***'); return }
  console.log(await file.async('string'))
}

await show('Entry .pbip', 'TestApp.pbip')
await show('definition.pbir', 'TestApp.Report/definition.pbir')
await show('.platform (Report)', 'TestApp.Report/.platform')
await show('definition/report.json', 'TestApp.Report/definition/report.json')
await show('definition/config.json', 'TestApp.Report/definition/config.json')
await show('definition/filters.json', 'TestApp.Report/definition/filters.json')
await show('page.json', 'TestApp.Report/definition/pages/ReportSection/page.json')
await show('definition.pbism', 'TestApp.SemanticModel/definition.pbism')
await show('.platform (Model)', 'TestApp.SemanticModel/.platform')
