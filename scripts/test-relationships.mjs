/**
 * Tests the relationship validation fix.
 * Covers: good rel, bad fromColumn, bad fromTable, wrong casing, synthetic key table.
 */
import { buildPbipZip } from '../server/pbipExport.mjs'
import JSZip from 'jszip'

const meta = {
  app: { title: 'qliktopowerbi', name: 'qliktopowerbi.qvf' },
  tables: [
    {
      name: 'Orders',
      fields: ['OrderId', 'CustomerId', 'Amount'],
      rows: [['1', 'C1', '500']],
      columnTypes: ['int64', 'string', 'double'],
    },
    {
      name: 'Customers',
      fields: ['CustomerId', 'Name', 'Country'],
      rows: [['C1', 'Acme', 'US']],
      columnTypes: ['string', 'string', 'string'],
    },
  ],
  measures: [],
  relationships: [
    // GOOD — exists in both tables
    { id: 'rel-good', tables: ['Orders', 'Customers'], fields: ['CustomerId'] },
    // BAD — column doesn't exist in Orders
    { id: 'rel-bad-col', tables: ['Orders', 'Customers'], fields: ['NonExistentField'] },
    // BAD — fromTable doesn't exist (Qlik synthetic key table)
    { id: 'rel-bad-table', tables: ['$Syn1', 'Customers'], fields: ['CustomerId'] },
    // CASE MISMATCH — "orders" vs "Orders" — should still work via case-insensitive lookup
    { id: 'rel-case', tables: ['orders', 'Customers'], fields: ['customerid'] },
  ],
  visuals: [],
}

const buf = await buildPbipZip({ app: meta.app, sectionId: 'all', metadata: meta })
const zip = await JSZip.loadAsync(buf)

const bim = JSON.parse(await zip.files['qliktopowerbi.SemanticModel/model.bim'].async('string'))
console.log('Relationships written to model.bim:', bim.model.relationships.length)
bim.model.relationships.forEach((r) => {
  console.log(` ✓  "${r.fromTable}"[${r.fromColumn}] → "${r.toTable}"[${r.toColumn}]`)
})

const log = await zip.files['migration-log.md'].async('string')
console.log('\n=== MIGRATION LOG (relationships section) ===')
const lines = log.split('\n').filter((l) => l.includes('elationship') || l.includes('skipped') || l.includes('not found') || l.includes('Syn') || l.includes('NonExistent') || l.includes('RELATIONSHIP'))
lines.forEach((l) => console.log(l))
