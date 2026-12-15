import { readFileSync } from 'node:fs'
import JSZip from 'jszip'
import path from 'node:path'

const arg = process.argv[2] || path.resolve('qliktopowerbi-tables (5).pbip')
const buf = readFileSync(arg)
const zip = await JSZip.loadAsync(buf)
const targets = [
  'analysis/qlik-export.json',
  'qliktopowerbi.SemanticModel/Data/product.csv',
  'qliktopowerbi.SemanticModel/Data/salesorderheader.csv',
  'qliktopowerbi.SemanticModel/Data/salesperson.csv',
]
for (const t of targets) {
  const file = zip.files[t]
  if (!file) {
    console.log('MISSING', t)
    continue
  }
  const content = await file.async('nodebuffer')
  const firstHigh = content.findIndex((b) => b > 127)
  console.log('\nFILE', t, 'size', content.length)
  console.log('firstHighIndex', firstHigh, 'firstHighByte', firstHigh >= 0 ? content[firstHigh].toString(16) : 'none')
  const sample = content.slice(Math.max(0, firstHigh - 8), Math.max(16, firstHigh + 24))
  console.log('sampleHex', Array.from(sample.slice(0, 128)).map((b) => b.toString(16).padStart(2, '0')).join(' '))
  console.log('sampleText', sample.toString('utf8'))
}
console.log('\nDone')
