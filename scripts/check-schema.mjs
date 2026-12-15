import { buildPbipZip } from '../server/pbipExport.mjs'
import JSZip from 'jszip'

const meta = {
  app: { title: 'qliktopowerbi' },
  tables: [{ name: 'Sales', fields: ['Id', 'Amount'], rows: [['1', '500']], columnTypes: ['int64', 'double'] }],
  measures: [{ title: 'Total', daxExpression: 'SUM(Sales[Amount])' }],
  relationships: [],
}

const buf = await buildPbipZip({ app: meta.app, sectionId: 'tables', metadata: meta })
const zip = await JSZip.loadAsync(buf)
const files = Object.keys(zip.files).filter((k) => !zip.files[k].dir).sort()
console.log('Files:')
files.forEach((f) => console.log(' ', f))

const check = async (path) => {
  const file = zip.files[path]
  if (!file) { console.log(path, '-> MISSING FILE'); return }
  const txt = await file.async('string')
  let obj
  try { obj = JSON.parse(txt) } catch { console.log(path, '-> PARSE ERROR'); return }
  console.log(path.split('/').pop(), '->', obj['$schema'] ? '$schema OK: ' + obj['$schema'].slice(-40) : 'MISSING $schema')
}

await check('qliktopowerbi.Report/definition/version.json')
await check('qliktopowerbi.Report/definition/report.json')
await check('qliktopowerbi.Report/definition/config.json')
await check('qliktopowerbi.Report/definition/pages/ReportSection/page.json')
