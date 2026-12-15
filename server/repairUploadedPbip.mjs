import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import JSZip from 'jszip'

function stripNonAscii(value) {
  return String(value ?? '').replace(/[^\x00-\x7F]/g, '')
}

const input = process.argv[2] || path.resolve('qliktopowerbi-tables (5).pbip')
const output = process.argv[3] || path.resolve('uploaded.fixed.pbip')
const buf = readFileSync(input)
const zip = await JSZip.loadAsync(buf)
const outZip = new JSZip()
for (const name of Object.keys(zip.files)) {
  const entry = zip.files[name]
  if (entry.dir) {
    outZip.folder(name)
    continue
  }
  const content = await entry.async('nodebuffer')
  if (name.endsWith('.csv')) {
    // sanitize CSV text by stripping non-ASCII
    const text = content.toString('utf8')
    const lines = text.split(/\r?\n/)
    const cleaned = lines.map((line) => stripNonAscii(line)).join('\n')
    outZip.file(name, Buffer.from(cleaned, 'utf8'))
  } else if (name.endsWith('.json')) {
    // sanitize JSON strings
    let obj = null
    try {
      obj = JSON.parse(content.toString('utf8'))
      const sanitize = (v) => {
        if (v === null || v === undefined) return v
        if (typeof v === 'string') return stripNonAscii(v)
        if (Array.isArray(v)) return v.map(sanitize)
        if (typeof v === 'object') {
          const o = {}
          for (const [k, val] of Object.entries(v)) o[k] = sanitize(val)
          return o
        }
        return v
      }
      const cleaned = sanitize(obj)
      outZip.file(name, JSON.stringify(cleaned, null, 2))
    } catch (err) {
      // not valid JSON, copy as-is
      outZip.file(name, content)
    }
  } else {
    outZip.file(name, content)
  }
}
const outBuf = await outZip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
writeFileSync(output, outBuf)
console.log('Wrote repaired package to', output, 'size', outBuf.length)
