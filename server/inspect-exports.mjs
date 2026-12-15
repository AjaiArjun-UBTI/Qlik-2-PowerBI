import JSZip from 'jszip'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const __dir = path.dirname(fileURLToPath(import.meta.url))

async function inspectZip(filePath) {
  let buf
  try { buf = await readFile(filePath) } catch { console.log('  NOT FOUND: ' + filePath); return }
  const zip  = await new JSZip().loadAsync(buf)
  const keys = Object.keys(zip.files).sort()
  const fileKeys = keys.filter(k => !k.endsWith('/'))

  console.log('\n=== ' + path.basename(filePath) + ' ===')
  console.log('Files (' + fileKeys.length + '):')
  for (const k of fileKeys) console.log('  ' + k)

  // report.json (PBIR)
  const rjKey = keys.find(k => k.endsWith('/definition/report.json'))
  if (rjKey) {
    const rj = JSON.parse(await zip.files[rjKey].async('string'))
    console.log('\nPBIR report.json themeCollection.baseTheme:')
    console.log('  ', JSON.stringify(rj?.themeCollection?.baseTheme ?? null))
  }

  // pages.json (PBIR)
  const pjKey = keys.find(k => k.endsWith('pages/pages.json'))
  if (pjKey) {
    const pj = JSON.parse(await zip.files[pjKey].async('string'))
    console.log('PBIR pages.json pageOrder:', pj.pageOrder)
  }

  // reportLayout.json (Classic)
  const rlKey = keys.find(k => k.endsWith('reportLayout.json'))
  if (rlKey) {
    const rl = JSON.parse(await zip.files[rlKey].async('string'))
    console.log('\nClassic reportLayout.json sections:', rl?.sections?.length ?? 0)
    for (const s of (rl?.sections ?? [])) {
      console.log('  Section:', s.name, '"' + s.displayName + '"  visualContainers:', s.visualContainers?.length)
    }
  }

  // PBIR visuals
  const visuals = fileKeys.filter(k => k.endsWith('visual.json'))
  console.log('\nPBIR visual.json count:', visuals.length)
  if (visuals.length > 0) {
    const v1 = JSON.parse(await zip.files[visuals[0]].async('string'))
    console.log('  First visual path:', visuals[0])
    console.log('  visualType:', v1?.visual?.visualType)
    console.log('  has queryState:', !!v1?.visual?.query?.queryState)
  }

  // definition.pbir
  const dpKey = keys.find(k => k.endsWith('definition.pbir'))
  if (dpKey) {
    const dp = JSON.parse(await zip.files[dpKey].async('string'))
    console.log('\ndefinition.pbir version:', dp.version)
  }
}

const targets = [
  path.join(__dir, 'test-export-from-api.pbip'),
  path.join(__dir, 'qliktopowerbi-tables-5.fixed.pbip'),
  path.join(__dir, 'test-output.pbip'),
]

for (const t of targets) {
  await inspectZip(t)
}
