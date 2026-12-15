import JSZip from 'jszip'
import { readFileSync } from 'node:fs'

const buf = readFileSync(new URL('./test-output.pbip', import.meta.url))
const zip = await JSZip.loadAsync(buf)
for (const fileName of Object.keys(zip.files)) {
  console.log(fileName)
  if (fileName.endsWith('.json') || fileName.endsWith('.pbip') || fileName.endsWith('.pbism') || fileName.endsWith('.pbir')) {
    const content = await zip.file(fileName).async('string')
    console.log('---', fileName, content.slice(0, 360).replace(/\n/g, ' '))
  }
}
