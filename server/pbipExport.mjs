/**
 * pbipExport.mjs  — compatibility entry point
 *
 * This file is the public API for both routes in index.mjs:
 *   - POST /api/qlik/export/pbip
 *   - POST /api/migration/generate
 *
 * It delegates to the layered pipeline:
 *   raw Qlik metadata
 *     → QlikToCanonicalMapper   (normalise)
 *     → PbipProjectWriter       (write PBIP v4.0 ZIP)
 *
 * The function signature { app, sectionId, metadata } is unchanged so
 * index.mjs requires no modification.
 */

import { mapQlikMetadataToCanonical } from './transform/QlikToCanonicalMapper.mjs'
import { buildPbipZip as _write }     from './powerbi/PbipProjectWriter.mjs'
import { MigrationDiagnostics }       from './validation/MigrationDiagnostics.mjs'

/**
 * @param {{ app: object, sectionId: string, metadata: object, backgroundImage?: {dataUrl: string, fileName?: string}|null }} params
 * @returns {Promise<Buffer>}  PBIP v4.0 ZIP buffer
 */
export async function buildPbipZip({ app, sectionId, metadata, backgroundImage = null }) {
  const diagnostics = new MigrationDiagnostics()

  // Merge app into metadata in case they differ (migration/generate passes metadata.app)
  const raw = { ...(metadata ?? {}), app: app ?? metadata?.app ?? {} }

  // ── Pre-generation audit ───────────────────────────────────────────────────
  const rawVisuals = Array.isArray(raw.visuals)  ? raw.visuals  : []
  const rawTables  = Array.isArray(raw.tables)   ? raw.tables   : []
  const rawMeasures= Array.isArray(raw.measures) ? raw.measures : []

  // Group raw visuals by sheetId so we can report per-sheet counts
  const sheetMap = new Map()
  for (const v of rawVisuals) {
    const sid = v.sheetId ?? '__unassigned__'
    if (!sheetMap.has(sid)) sheetMap.set(sid, { title: v.sheetTitle ?? sid, visuals: [] })
    sheetMap.get(sid).visuals.push(v)
  }

  console.log('═══════════════════════════════════════════════════')
  console.log('[pbipExport] PRE-GENERATION AUDIT')
  console.log(`  App:          ${raw.app?.title ?? raw.app?.name ?? 'unknown'}`)
  console.log(`  Tables:       ${rawTables.length}`)
  console.log(`  Measures:     ${rawMeasures.length}`)
  console.log(`  Total visuals:${rawVisuals.length}`)
  console.log(`  Sheets found: ${sheetMap.size}`)

  if (sheetMap.size === 0) {
    console.log('  ⚠  NO SHEETS FOUND — visuals have no sheetId; all go to one fallback page')
  }

  for (const [sid, { title, visuals: svs }] of sheetMap) {
    console.log(`  Sheet "${title}" (${sid}): ${svs.length} visual(s)`)
    for (const v of svs) {
      console.log(`    › [${v.type ?? 'unknown'}] id=${v.id ?? '?'} title="${v.title ?? ''}" dims=${(v.dimensions ?? []).length} msrs=${(v.measures ?? []).length}`)
    }
  }
  console.log('═══════════════════════════════════════════════════')

  const canonical = mapQlikMetadataToCanonical(raw, diagnostics)

  // ── Post-mapping audit ─────────────────────────────────────────────────────
  console.log('[pbipExport] POST-MAPPING CANONICAL MODEL')
  console.log(`  Pages:    ${canonical.pages.length}`)
  console.log(`  Visuals:  ${canonical.visuals.length}`)
  console.log(`  Tables:   ${canonical.tables.length}`)
  console.log(`  Measures: ${canonical.measures.length}`)
  for (const pg of canonical.pages) {
    const pv = canonical.visuals.filter((v) => v.pageId === pg.id)
    console.log(`  Page "${pg.name}" (id=${pg.id}): ${pv.length} mapped visual(s)`)
    for (const v of pv) {
      console.log(`    › [${v.pbiType}] id=${v.id} dims=${v.dimensions.length} msrs=${v.measures.length}`)
    }
  }
  console.log('═══════════════════════════════════════════════════')

  return _write(canonical, diagnostics, backgroundImage)
}

// Backwards-compat alias (used by index.mjs via import)
export const buildPbixFile = buildPbipZip
