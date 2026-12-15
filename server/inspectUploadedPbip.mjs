import { readFileSync } from 'node:fs'
import path from 'node:path'
import JSZip from 'jszip'

const arg = process.argv[2]
const filePath = arg ? path.resolve(arg) : path.resolve('server', 'uploaded.pbip')
try {
  const buf = readFileSync(filePath)
  console.log('Loaded', filePath, 'size', buf.length)
  const zip = await JSZip.loadAsync(buf)
  let anyHighName = false
  let anyHighContent = false
  for (const fileName of Object.keys(zip.files)) {
    const file = zip.files[fileName]
    const nameBytes = Buffer.from(fileName, 'utf8')
    const nameHasHigh = nameBytes.some((b) => b > 127)
    const contentBuf = file.dir ? Buffer.alloc(0) : await file.async('nodebuffer')
    const contentHasHigh = contentBuf.some((b) => b > 127)
    if (nameHasHigh || contentHasHigh) {
      console.log('NON-ASCII:', fileName, 'nameHigh=', nameHasHigh, 'contentHigh=', contentHasHigh, 'size=', contentBuf.length)
      anyHighName = anyHighName || nameHasHigh
      anyHighContent = anyHighContent || contentHasHigh
    }
  }
  console.log('Any non-ascii in names?', anyHighName)
  console.log('Any non-ascii in contents?', anyHighContent)
} catch (err) {
  console.error('Failed to inspect file:', err.message)
  process.exit(1)
}
