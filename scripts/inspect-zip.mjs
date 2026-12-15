/**
 * Run: node scripts/inspect-zip.mjs <path-to-zip>
 * Shows every file in the ZIP and prints its content.
 */
import JSZip from 'jszip'
import { readFile } from 'node:fs/promises'

const zipPath = process.argv[2]
if (!zipPath) {
  console.error('Usage: node scripts/inspect-zip.mjs <path-to.zip>')
  process.exit(1)
}

const buf = await readFile(zipPath)
const zip = await JSZip.loadAsync(buf)

const entries = Object.entries(zip.files).filter(([, f]) => !f.dir)
console.log(`\nFiles in ZIP (${entries.length} total):\n`)

for (const [name, file] of entries.sort(([a], [b]) => a.localeCompare(b))) {
  const content = await file.async('string')
  console.log(`${'─'.repeat(60)}`)
  console.log(`FILE: ${name}`)
  console.log(`${'─'.repeat(60)}`)
  try {
    console.log(JSON.stringify(JSON.parse(content), null, 2).slice(0, 800))
  } catch {
    console.log(content.slice(0, 400))
  }
  console.log()
}
