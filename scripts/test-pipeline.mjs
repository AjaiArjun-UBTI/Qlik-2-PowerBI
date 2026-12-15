import { buildPbipZip } from '../server/pbipExport.mjs'
import JSZip from 'jszip'

const meta = {
  app: { title: 'Sales Dashboard', name: 'SalesDash.qvf' },
  tables: [
    {
      name: 'Orders',
      fields: ['OrderId', 'Customer', 'Amount', 'Date'],
      rows: [['1', 'Acme', '1000', '2024-01-01'], ['2', 'Corp', '2500', '2024-01-02']],
      columnTypes: ['int64', 'string', 'double', 'datetime'],
    },
    {
      name: 'Products',
      fields: ['ProductId', 'Name', 'Category'],
      rows: [['P1', 'Widget', 'Electronics']],
      columnTypes: ['string', 'string', 'string'],
    },
  ],
  measures: [
    { title: 'Total Sales', expression: 'Sum(Amount)', daxExpression: 'SUM(Orders[Amount])', daxTranslationSource: 'ai' },
    { title: 'Order Count', expression: 'Count(OrderId)', daxExpression: null, daxTranslationSource: 'ai-failed' },
    { title: 'Avg Revenue', expression: 'Avg(Amount)', daxExpression: null, daxTranslationSource: null },
  ],
  relationships: [{ id: 'r1', tables: ['Orders', 'Products'], fields: ['ProductId'] }],
  visuals: [
    { id: 'v1', type: 'barchart', title: 'Sales by Customer', fields: ['Customer', 'Amount'] },
    { id: 'v2', type: 'kpi', title: 'Total Revenue', fields: ['Amount'] },
    { id: 'v3', type: 'table', title: 'Order Details', fields: ['OrderId', 'Customer', 'Amount'] },
    { id: 'v4', type: 'actionbutton', title: 'Click Me', fields: [] },        // unsupported
    { id: 'v5', type: 'filterpane', title: 'Category Filter', fields: ['Category'] },
  ],
}

const buf = await buildPbipZip({ app: meta.app, sectionId: 'all', metadata: meta })
const zip = await JSZip.loadAsync(buf)

const files = Object.keys(zip.files).filter((k) => !zip.files[k].dir).sort()
console.log('\n=== ZIP FILES ===')
files.forEach((f) => console.log(' ', f))

console.log('\n=== MIGRATION LOG ===')
console.log(await zip.files['migration-log.md'].async('string'))

const bimKey = files.find((f) => f.endsWith('model.bim'))
const bim = JSON.parse(await zip.files[bimKey].async('string'))
console.log('=== MODEL TABLES ===')
bim.model.tables.forEach((t) => console.log(' ', t.name, `(${t.columns?.length ?? 0} cols, ${t.measures?.length ?? 0} measures)`))
console.log('Relationships:', bim.model.relationships.length)

const measureTable = bim.model.tables.find((t) => t.name === '_Measures')
console.log('\n=== MEASURES ===')
measureTable?.measures?.forEach((m) => {
  const status = m.annotations?.find((a) => a.name === 'TranslationStatus')?.value ?? '?'
  console.log(` [${status}] ${m.name}: ${m.expression.slice(0, 60)}`)
})

const pageKey = files.find((f) => f.includes('page.json'))
const page = JSON.parse(await zip.files[pageKey].async('string'))
console.log(`\n=== PAGE: "${page.displayName}" ===`)
console.log(`Visuals: ${page.visualContainers.length} (actionbutton excluded = 4 expected)`)
page.visualContainers.forEach((v, i) => {
  const cfg = JSON.parse(v.config)
  console.log(` [${i + 1}] ${cfg.singleVisual.visualType} — "${cfg.singleVisual.objects?.title?.[0]?.properties?.text?.expr?.Literal?.Value ?? '(no title)'}"`)
})
