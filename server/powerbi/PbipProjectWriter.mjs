/**
 * PbipProjectWriter
 *
 * Top-level orchestrator for the Power BI export pipeline.
 *
 * Generates PBIR format (Enhanced Report Format) matching the working Tableau
 * migration pattern exactly.  PBI Desktop >= 2024.09 reads PBIR by default;
 * older builds require "Store reports using enhanced format (PBIR)" enabled
 * in File → Options → Preview features.
 *
 * PBIR is the ONLY report format written.  Classic reportLayout.json is NOT
 * included because having BOTH formats in the same .Report/ folder causes
 * PBI Desktop to enter an ambiguous state where neither format renders
 * correctly — confirmed by comparing with the working Tableau export which
 * is also PBIR-only.
 *
 * DO NOT MODIFY: SemanticModelWriter.mjs / TmdlSemanticModelWriter.mjs
 *
 * ZIP structure:
 *   <name>/
 *     <name>.pbip
 *     <name>.Report/
 *       .platform
 *       definition.pbir                  <- artifact marker (version 4.0 = PBIR)
 *       definition/                      <- PBIR report content
 *         version.json
 *         report.json
 *         pages/
 *           pages.json
 *           ReportSection1/
 *             page.json
 *             visuals/<id>/visual.json   <- one file per visual with full field bindings
 *       StaticResources/SharedResources/BaseThemes/CY26SU05.json
 *     <name>.SemanticModel/
 *       .platform
 *       definition.pbism
 *       model.bim
 *     migration-log.md
 *     migration-log.json
 *     !README.txt
 */

import JSZip from 'jszip'
import crypto from 'node:crypto'
import { buildModelBim }              from './SemanticModelWriter.mjs'
import { buildReportDefinitionFiles } from './PbirReportWriter.mjs'
import { DiagnosticCategory }         from '../validation/MigrationDiagnostics.mjs'

const uuid = () => crypto.randomUUID()

const PLATFORM_SCHEMA =
  'https://developer.microsoft.com/json-schemas/fabric/gitIntegration/platformProperties/2.0.0/schema.json'
const SCHEMA_URLS = {
  pbip:  'https://developer.microsoft.com/json-schemas/fabric/pbip/pbipProperties/1.0.0/schema.json',
  pbir:  'https://developer.microsoft.com/json-schemas/fabric/item/report/definitionProperties/2.0.0/schema.json',
  pbism: 'https://developer.microsoft.com/json-schemas/fabric/item/semanticModel/definitionProperties/1.0.0/schema.json',
}
const VERSION = {
  pbip:           '1.0',
  pbir:           '4.0',
  pbism:          '1.0',
  platformConfig: '2.0',
}

// Entry point

/**
 * @param {CanonicalModel}       canonicalModel
 * @param {MigrationDiagnostics} diagnostics
 * @param {{dataUrl: string, fileName?: string}|null} backgroundImageInput  User-supplied
 *   layout image (data URL) to set as every page's canvas background.
 * @returns {Promise<Buffer>}
 */
export async function buildPbipZip(canonicalModel, diagnostics, backgroundImageInput = null) {
  const zip = new JSZip()

  const safeTitle    = sanitizeFileName(canonicalModel.app.title ?? canonicalModel.app.name ?? 'qlik-export')
  const displayName  = strip(canonicalModel.app.title ?? canonicalModel.app.name ?? safeTitle)
  const reportFolder = `${safeTitle}.Report`
  const modelFolder  = `${safeTitle}.SemanticModel`
  const reportId     = uuid()
  const modelId      = uuid()
  const root         = `${safeTitle}/`

  console.log('═══════════════════════════════════════════════════')
  console.log('[PbipProjectWriter] Building PBIR-FORMAT PBIP ZIP')
  console.log(`  App:          ${displayName}`)
  console.log(`  Pages:        ${canonicalModel.pages.length}`)
  console.log(`  Visuals:      ${canonicalModel.visuals.length}`)
  console.log(`  Tables:       ${canonicalModel.tables.length}`)
  console.log(`  Measures:     ${canonicalModel.measures.length}`)
  console.log('═══════════════════════════════════════════════════')

  // User-supplied page background image (canvas layout reference), decoded
  // once here so both the resource file write (this function) and the
  // report.json/page.json wiring (PbirReportWriter) share the same itemName.
  const backgroundImage = decodeBackgroundImage(backgroundImageInput)
  if (backgroundImage) {
    zip.file(
      `${root}${reportFolder}/StaticResources/RegisteredResources/${backgroundImage.itemName}`,
      backgroundImage.buffer,
    )
    console.log(`[PbipProjectWriter] Background image: "${backgroundImage.displayName}" -> ${backgroundImage.itemName} (${backgroundImage.buffer.length} bytes)`)
  } else if (backgroundImageInput) {
    console.log('[PbipProjectWriter] WARNING: backgroundImage input provided but could not be decoded — skipping')
    diagnostics?.warn(DiagnosticCategory.REPORT, 'background-image',
      '[BACKGROUND] Provided layout image could not be decoded (expected a data: URL) — canvas background not set')
  }

  // README first (sorts to top via leading '!')
  zip.file(`${root}!README.txt`, readme(safeTitle))

  // Entry file
  zip.file(`${root}${safeTitle}.pbip`, j({
    $schema:   SCHEMA_URLS.pbip,
    version:   VERSION.pbip,
    artifacts: [{ report: { path: reportFolder } }],
    settings:  { enableAutoRecovery: true },
  }))

  // Report folder
  zip.file(`${root}${reportFolder}/.platform`, j(platformFile('Report', displayName, reportId)))

  // definition.pbir — required for PBIP format; artifact descriptor for both Classic and PBIR
  zip.file(`${root}${reportFolder}/definition.pbir`, j({
    $schema:          SCHEMA_URLS.pbir,
    version:          VERSION.pbir,
    datasetReference: { byPath: { path: `../${modelFolder}` } },
  }))

  // PBIR definition/ folder — ONLY report format (matches working Tableau pattern).
  // Having reportLayout.json AND definition/ simultaneously causes PBI Desktop
  // to enter an ambiguous state; PBIR-only avoids that conflict entirely.
  console.log('[PbipProjectWriter] Building PBIR definition/ folder...')
  let pbirPageCount   = 0
  let pbirVisualCount = 0
  let firstVisualJson = null
  let firstVisualPath = null

  try {
    const definitionFiles = buildReportDefinitionFiles(canonicalModel, diagnostics, backgroundImage)

    for (const [relPath, content] of Object.entries(definitionFiles)) {
      const fullPath   = `${root}${reportFolder}/definition/${relPath}`
      const serialised = j(content)
      zip.file(fullPath, serialised)

      if (relPath.endsWith('page.json') && !relPath.endsWith('pages.json')) {
        pbirPageCount++
      }
      if (relPath.endsWith('visual.json')) {
        pbirVisualCount++
        if (!firstVisualJson) { firstVisualJson = serialised; firstVisualPath = fullPath }
      }
    }

    console.log(`[PbipProjectWriter] PBIR: ${pbirPageCount} page(s), ${pbirVisualCount} visual.json file(s)`)

    if (pbirPageCount === 0) {
      console.log('[PbipProjectWriter] WARNING: 0 PBIR pages generated')
      diagnostics?.warn(DiagnosticCategory.REPORT, 'pbir-pages', '[PBIR] 0 pages generated')
    }
  } catch (err) {
    console.log(`[PbipProjectWriter] ERROR: PBIR definition/ build failed: ${err?.message ?? err}`)
    diagnostics?.error(DiagnosticCategory.REPORT, 'pbir-error',
      `[PBIR] Failed to build definition/ folder: ${err?.message ?? err}`)
  }

  // Debug dump: write first visual.json for inspection
  if (firstVisualJson) {
    try {
      const { mkdir, writeFile: wf } = await import('node:fs/promises')
      const debugDir = new URL('../debug/', import.meta.url)
      await mkdir(debugDir, { recursive: true })
      await wf(new URL('last-visual.json', debugDir), firstVisualJson, 'utf8')
      console.log(`[PbipProjectWriter] Debug dump → ${firstVisualPath}`)
    } catch (e) { /* non-fatal */ }
  }

  // Base theme
  zip.file(
    `${root}${reportFolder}/StaticResources/SharedResources/BaseThemes/CY26SU05.json`,
    j(baseTheme()),
  )

  // Semantic model folder
  zip.file(`${root}${modelFolder}/.platform`,        j(platformFile('SemanticModel', displayName, modelId)))
  zip.file(`${root}${modelFolder}/definition.pbism`, j({
    $schema:  SCHEMA_URLS.pbism,
    version:  VERSION.pbism,
    settings: {},
  }))
  zip.file(`${root}${modelFolder}/model.bim`,        j(sanitizeForAscii(buildModelBim(canonicalModel, diagnostics))))

  // ZIP structural validation
  validateZip(zip, safeTitle, reportFolder, modelFolder, root, diagnostics)

  // Diagnostics log (written last so log includes all entries)
  zip.file(`${root}migration-log.md`,   diagnostics.toMarkdown())
  zip.file(`${root}migration-log.json`, diagnostics.toJson())

  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })

  // Read-back validation: prove ZIP physically contains both formats
  await validateZipContents(buffer, root, reportFolder, modelFolder, canonicalModel, diagnostics)

  return buffer
}

// ZIP structural validation

function validateZip(zip, safeTitle, reportFolder, modelFolder, root, diagnostics) {
  const required = [
    `${root}${safeTitle}.pbip`,
    `${root}${reportFolder}/.platform`,
    `${root}${reportFolder}/definition.pbir`,
    `${root}${reportFolder}/definition/report.json`,
    `${root}${reportFolder}/definition/pages/pages.json`,
    `${root}${modelFolder}/.platform`,
    `${root}${modelFolder}/definition.pbism`,
    `${root}${modelFolder}/model.bim`,
  ]

  const allPaths    = Object.keys(zip.files)
  const missing     = required.filter((r) => !allPaths.includes(r))
  const visualFiles = allPaths.filter((p) => p.endsWith('visual.json'))
  const pageFiles   = allPaths.filter((p) => p.endsWith('page.json') && !p.endsWith('pages.json'))

  const hasPbir  = allPaths.some((p) => p.startsWith(`${root}${reportFolder}/definition/`))
  const hasModel = allPaths.includes(`${root}${modelFolder}/model.bim`)
  const status   = missing.length === 0 ? 'PASS' : `FAIL — ${missing.length} required file(s) missing`

  diagnostics?.info(DiagnosticCategory.REPORT, 'zip-validation',
    `[VALIDATION] ZIP: ${status} | PBIR pages: ${pageFiles.length} | PBIR visuals: ${visualFiles.length}`)

  console.log('═══════════════════════════════════════════════════')
  console.log(`[PbipProjectWriter] ZIP VALIDATION: ${status}`)
  console.log(`  PBIR definition/ folder:  ${hasPbir ? `✓ (${pageFiles.length} page(s), ${visualFiles.length} visual(s))` : '✖ MISSING'}`)
  console.log(`  model.bim:                ${hasModel ? '✓' : '✖ MISSING'}`)
  if (missing.length > 0) {
    for (const m of missing) console.log(`  ✖ Missing: ${m}`)
  }
  console.log('  Entries:')
  for (const p of allPaths.sort()) {
    const tag = p.endsWith('visual.json') ? ' <- PBIR VISUAL'
              : p.endsWith('page.json') && !p.endsWith('pages.json') ? ' <- PBIR PAGE'
              : p.endsWith('model.bim') ? ' <- DATA MODEL'
              : ''
    if (tag || !p.endsWith('/')) console.log(`    ${p}${tag}`)
  }
  console.log('═══════════════════════════════════════════════════')
}

// ZIP read-back validator

async function validateZipContents(buffer, root, reportFolder, modelFolder, canonicalModel, diagnostics) {
  try {
    const rb      = await new JSZip().loadAsync(buffer)
    const allKeys = Object.keys(rb.files)

    // Validate pages.json
    const pagesPath = `${root}${reportFolder}/definition/pages/pages.json`
    let pageOrder = []
    if (rb.files[pagesPath]) {
      try {
        const parsed = JSON.parse(await rb.files[pagesPath].async('string'))
        pageOrder = parsed.pageOrder ?? []
        console.log(`[PbipProjectWriter] PBIR READ-BACK: pages.json lists ${pageOrder.length} page(s): [${pageOrder.join(', ')}]`)
      } catch (e) {
        console.log(`[PbipProjectWriter] PBIR READ-BACK: pages.json parse error: ${e.message}`)
      }
    } else {
      console.log('[PbipProjectWriter] ✖ PBIR READ-BACK: pages.json NOT IN ZIP')
      diagnostics?.warn(DiagnosticCategory.REPORT, 'pbir-readback', '[PBIR READ-BACK] pages.json missing')
    }

    // Validate visual.json files
    const pbirPrefix  = `${root}${reportFolder}/definition/pages/`
    const visualPaths = allKeys.filter((k) => k.startsWith(pbirPrefix) && k.endsWith('visual.json'))
    console.log(`[PbipProjectWriter] PBIR READ-BACK: ${visualPaths.length} visual.json file(s)`)
    let validVisuals = 0

    // Issue 1: area charts must physically be visualType "areaChart", never
    // silently downgraded to "lineChart". Issue 3: slicers must carry a
    // non-empty field binding (Field.projections.length > 0) — a slicer with
    // queryState present but 0 projections is exactly the "empty slicer" bug.
    let diskAreaChartCount = 0
    const emptySlicers = []
    let slicerCount = 0
    // Bar/column charts must have BOTH a category (Y) and a value (Values)
    // projection — a bar chart with a category but no value is exactly the
    // "missing measure" bug this fix targets.
    const barChartsMissingMeasure = []
    let barChartCount = 0

    for (const vp of visualPaths) {
      try {
        const parsed = JSON.parse(await rb.files[vp].async('string'))
        const vType  = parsed?.visual?.visualType ?? 'MISSING'
        const hasQS  = !!parsed?.visual?.query?.queryState
        const rel    = vp.replace(`${root}${reportFolder}/definition/`, '')
        if (hasQS) validVisuals++
        if (vType === 'areaChart') diskAreaChartCount++
        if (vType === 'slicer') {
          slicerCount++
          const projCount = parsed?.visual?.query?.queryState?.Field?.projections?.length ?? 0
          if (projCount === 0) emptySlicers.push(rel)
        }
        if (vType === 'clusteredBarChart' || vType === 'clusteredColumnChart') {
          barChartCount++
          const qs = parsed?.visual?.query?.queryState
          const hasCategory = (qs?.Category?.projections?.length ?? 0) > 0
          const hasValues   = (qs?.Y?.projections?.length ?? 0) > 0
          if (!hasCategory || !hasValues) barChartsMissingMeasure.push({ path: rel, hasCategory, hasValues })
        }
        console.log(`  ${rel}  type=${vType}  queryState=${hasQS}`)
      } catch { /* skip */ }
    }

    console.log(`[PbipProjectWriter] Bar/column charts on disk: ${barChartCount}  missing dimension/measure: ${barChartsMissingMeasure.length}`)
    if (barChartsMissingMeasure.length > 0) {
      const bc = barChartsMissingMeasure[0]
      const msg =
        `Bar chart measure binding validation failed.\n` +
        `Qlik visual ID: (see migration-log.md for the matching sourceQlikVisualId trace)\n` +
        `Generated visual ID: ${bc.path}\n` +
        `Reason: ${!bc.hasCategory ? 'missing category/dimension binding' : 'missing measure/value binding'}\n` +
        `File checked: ${bc.path}`
      diagnostics?.error(DiagnosticCategory.VISUAL, 'bar-chart-measure-binding', '[VALIDATION] FAIL', msg)
      console.log(`[PbipProjectWriter] ✖ ${msg}`)
    }

    // Issue 2: generated visual count must equal the Qlik source visual count,
    // plus exactly one justified fallback textbox per page that had zero Qlik
    // visuals at all (PbirReportWriter's guaranteed-non-empty-page rule — a
    // real, logged exception, not an unexplained extra visual).
    const qlikVisualCount    = canonicalModel.visuals.length
    const emptyPageCount     = canonicalModel.pages.filter((p) => (p.visualIds?.length ?? 0) === 0).length
    const expectedVisualCount = qlikVisualCount + emptyPageCount
    const unexplainedExtraVisuals = visualPaths.length - expectedVisualCount

    console.log(`[PbipProjectWriter] VISUAL CONVERSION CHECKS:`)
    console.log(`  Qlik visuals detected: ${qlikVisualCount}  Justified empty-page fallbacks: ${emptyPageCount}  Expected total: ${expectedVisualCount}  Actual: ${visualPaths.length}`)
    console.log(`  Area charts on disk: ${diskAreaChartCount}`)
    console.log(`  Slicers on disk: ${slicerCount}  Empty-binding slicers: ${emptySlicers.length}${emptySlicers.length ? ` [${emptySlicers.join(', ')}]` : ''}`)

    // Per-sheet validation: each Qlik sheet's visual count must match that
    // page's generated visual count on disk (Step 6 of the visual-layout fix —
    // a global count match isn't enough if visuals silently landed on the
    // wrong page).
    const pagesSorted = [...canonicalModel.pages].sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0))
    const visualCountByDiskPage = new Map()
    for (const vp of visualPaths) {
      const m = vp.match(/\/pages\/(ReportSection\d+)\/visuals\//)
      if (m) visualCountByDiskPage.set(m[1], (visualCountByDiskPage.get(m[1]) ?? 0) + 1)
    }

    console.log('[PbipProjectWriter] PER-SHEET VISUAL COUNT:')
    for (let i = 0; i < pagesSorted.length; i++) {
      const page       = pagesSorted[i]
      const diskPageId = `ReportSection${i + 1}`
      const expected    = page.visualIds?.length ?? 0
      // A page with 0 Qlik visuals is guaranteed exactly one fallback textbox
      // (PbirReportWriter) — that's the one justified exception, not a mismatch.
      const expectedOnDisk = expected === 0 ? 1 : expected
      const actual      = visualCountByDiskPage.get(diskPageId) ?? 0
      const ok = actual === expectedOnDisk
      console.log(`  Sheet "${page.name}" (${diskPageId}): Qlik visuals=${expected} generated=${actual} ${ok ? '✓' : '✖'}`)

      if (!ok) {
        const msg =
          `Qlik visual generation validation failed.\n` +
          `Sheet: ${page.name}\n` +
          `Qlik visuals detected: ${expected}\n` +
          `Power BI visuals generated: ${actual}\n` +
          `Unexpected visuals: ${actual > expectedOnDisk ? `${actual - expectedOnDisk} extra` : 'none'}\n` +
          `Missing Qlik visuals: ${actual < expectedOnDisk ? `${expectedOnDisk - actual} missing` : 'none'}\n` +
          `Failed file/path: ${pbirPrefix}${diskPageId}/visuals/\n` +
          `Reason: Generated visual count for this sheet does not match its Qlik source visual count.`
        diagnostics?.error(DiagnosticCategory.VISUAL, 'sheet-visual-count', '[VALIDATION] FAIL', msg)
        console.log(`[PbipProjectWriter] ✖ ${msg}`)
      }
    }
    const anySheetMismatch = pagesSorted.some((page, i) => {
      const expected = page.visualIds?.length ?? 0
      const expectedOnDisk = expected === 0 ? 1 : expected
      return (visualCountByDiskPage.get(`ReportSection${i + 1}`) ?? 0) !== expectedOnDisk
    })

    if (unexplainedExtraVisuals > 0) {
      const msg =
        `Qlik visual conversion validation failed.\n` +
        `Issue: unwanted extra visuals\n` +
        `Qlik visual ID: (n/a — count mismatch)\n` +
        `Generated visual ID: (n/a — count mismatch)\n` +
        `Expected: ${expectedVisualCount} visual(s) (${qlikVisualCount} from Qlik + ${emptyPageCount} justified empty-page fallback(s))\n` +
        `Actual: ${visualPaths.length}\n` +
        `File checked: ${pbirPrefix}\n` +
        `Reason: Unexpected extra visual generated. No matching Qlik source visual ID for ${unexplainedExtraVisuals} visual(s).`
      diagnostics?.error(DiagnosticCategory.VISUAL, 'visual-count-parity', '[VALIDATION] FAIL', msg)
      console.log(`[PbipProjectWriter] ✖ ${msg}`)
    }

    if (emptySlicers.length > 0) {
      const msg =
        `Qlik visual conversion validation failed.\n` +
        `Issue: empty slicer binding\n` +
        `Generated visual ID: ${emptySlicers[0]}\n` +
        `Expected: slicer with >=1 field projection\n` +
        `Actual: 0 projections\n` +
        `File checked: ${emptySlicers[0]}\n` +
        `Reason: Slicer binding failed — field could not be resolved to a source table/column.`
      diagnostics?.error(DiagnosticCategory.VISUAL, 'slicer-empty-binding', '[VALIDATION] FAIL', msg)
      console.log(`[PbipProjectWriter] ✖ ${msg}`)
    }

    // Validate report.json schema (reportVersionAtImport)
    const reportJsonKey = `${root}${reportFolder}/definition/report.json`
    let reportJsonValid = false
    let hasRVI = false
    if (rb.files[reportJsonKey]) {
      try {
        const rj = JSON.parse(await rb.files[reportJsonKey].async('string'))
        hasRVI = !!rj?.themeCollection?.baseTheme?.reportVersionAtImport
        reportJsonValid = hasRVI
        console.log(`[PbipProjectWriter] READ-BACK report.json:`)
        console.log(`  themeCollection.baseTheme.reportVersionAtImport: ${hasRVI ? JSON.stringify(rj.themeCollection.baseTheme.reportVersionAtImport) : 'MISSING ← will cause PBI Desktop schema error'}`)
      } catch (e) {
        console.log(`  report.json parse error: ${e.message}`)
      }
    } else {
      console.log('[PbipProjectWriter] ✖ READ-BACK: report.json NOT IN ZIP')
    }

    // Read back model.bim and check the M partitions physically written to disk
    // for the two patterns the migration must never produce: a table that isn't
    // one of the real Qlik-extracted tables (an injected/hardcoded table), and a
    // self-referencing step (`X = X`) — a cyclic/degenerate query.
    const modelBimPath = `${root}${modelFolder}/model.bim`
    const expectedTableNames = new Set([...canonicalModel.tables.map((t) => t.name), '_Measures'])
    let generatedTableCount = 0
    let hardcodedTablesFound = []
    let cyclicTablesFound = []
    let generatedRelationships = []
    let invalidRelationshipsFound = []
    let duplicateRelationshipsFound = []
    let missingImplicitMeasures = []
    if (rb.files[modelBimPath]) {
      try {
        const bim = JSON.parse(await rb.files[modelBimPath].async('string'))
        const bimTables = bim?.model?.tables ?? []
        generatedTableCount = bimTables.length

        const columnsByTable = new Map()
        for (const t of bimTables) {
          if (!expectedTableNames.has(t.name)) {
            hardcodedTablesFound.push(t.name)
          }
          columnsByTable.set(t.name, new Set((t.columns ?? []).map((c) => c.name)))
          const mLines = t.partitions?.[0]?.source?.expression ?? []
          for (const line of mLines) {
            const stepMatch = String(line).match(/^\s*(#"[^"]+"|[A-Za-z_][A-Za-z0-9_]*)\s*=\s*(#"[^"]+"|[A-Za-z_][A-Za-z0-9_]*)\s*,?\s*$/)
            if (stepMatch && stepMatch[1] === stepMatch[2]) {
              cyclicTablesFound.push(`${t.name} (${stepMatch[1]} = ${stepMatch[2]})`)
            }
          }
        }
        console.log(`[PbipProjectWriter] PBIR READ-BACK: model.bim lists ${generatedTableCount} table(s)`)

        generatedRelationships = bim?.model?.relationships ?? []
        const seenRelKeys = new Set()
        for (const r of generatedRelationships) {
          const fromCols = columnsByTable.get(r.fromTable)
          const toCols   = columnsByTable.get(r.toTable)
          if (!fromCols || !expectedTableNames.has(r.fromTable)) {
            invalidRelationshipsFound.push(`${r.fromTable}.${r.fromColumn} -> ${r.toTable}.${r.toColumn} (fromTable "${r.fromTable}" missing/hardcoded)`)
            continue
          }
          if (!toCols || !expectedTableNames.has(r.toTable)) {
            invalidRelationshipsFound.push(`${r.fromTable}.${r.fromColumn} -> ${r.toTable}.${r.toColumn} (toTable "${r.toTable}" missing/hardcoded)`)
            continue
          }
          if (!fromCols.has(r.fromColumn)) {
            invalidRelationshipsFound.push(`${r.fromTable}.${r.fromColumn} -> ${r.toTable}.${r.toColumn} (column "${r.fromColumn}" missing in ${r.fromTable})`)
            continue
          }
          if (!toCols.has(r.toColumn)) {
            invalidRelationshipsFound.push(`${r.fromTable}.${r.fromColumn} -> ${r.toTable}.${r.toColumn} (column "${r.toColumn}" missing in ${r.toTable})`)
            continue
          }
          const relKey = `${r.fromTable}|${r.fromColumn}|${r.toTable}|${r.toColumn}`
          if (seenRelKeys.has(relKey)) {
            duplicateRelationshipsFound.push(relKey)
            continue
          }
          seenRelKeys.add(relKey)
        }
        console.log(`[PbipProjectWriter] PBIR READ-BACK: model.bim lists ${generatedRelationships.length} relationship(s)`)

        // Issue 5: every implicit (visual-local, non-library) measure the
        // canonical model generated must physically exist in _Measures.
        const measuresTable = bimTables.find((t) => t.name === '_Measures')
        const bimMeasureNames = new Set((measuresTable?.measures ?? []).map((m) => m.name))
        const implicitMeasures = canonicalModel.measures.filter((m) => m.isImplicit)
        missingImplicitMeasures = implicitMeasures.filter((m) => !bimMeasureNames.has(m.name))
        console.log(`[PbipProjectWriter] Implicit measures expected: ${implicitMeasures.length}  found in model.bim: ${implicitMeasures.length - missingImplicitMeasures.length}`)
        if (missingImplicitMeasures.length > 0) {
          const m = missingImplicitMeasures[0]
          const msg =
            `Qlik visual conversion validation failed.\n` +
            `Issue: implicit measure missing\n` +
            `Qlik visual ID: (see migration-log.md for source visual)\n` +
            `Generated visual ID: (n/a)\n` +
            `Expected: measure "${m.name}" present in _Measures\n` +
            `Actual: not found in model.bim\n` +
            `File checked: ${modelBimPath}\n` +
            `Reason: Implicit measure generation failed. Expression: ${m.qlikExpression}`
          diagnostics?.error(DiagnosticCategory.EXPRESSION, 'implicit-measure-missing', '[VALIDATION] FAIL', msg)
          console.log(`[PbipProjectWriter] ✖ ${msg}`)
        }
      } catch (e) {
        console.log(`[PbipProjectWriter] model.bim parse error: ${e.message}`)
      }
    } else {
      console.log('[PbipProjectWriter] ✖ READ-BACK: model.bim NOT IN ZIP')
    }

    const hardcodedQueriesFound  = hardcodedTablesFound.length > 0
    const cyclicReferencesFound  = cyclicTablesFound.length > 0
    const invalidRelationships   = invalidRelationshipsFound.length > 0
    const duplicateRelationships = duplicateRelationshipsFound.length > 0
    const qlikAssociationsDetected = diagnostics?.stats?.qlikAssociationsDetected ?? 0
    // Only require >0 generated relationships when Qlik actually exposed associations —
    // an app with no associations legitimately produces 0 relationships.
    const relationshipCountOk = qlikAssociationsDetected === 0 || generatedRelationships.length > 0

    const pass = pageOrder.length > 0 && visualPaths.length > 0 && hasRVI &&
      !hardcodedQueriesFound && !cyclicReferencesFound &&
      !invalidRelationships && !duplicateRelationships && relationshipCountOk &&
      unexplainedExtraVisuals <= 0 && emptySlicers.length === 0 && missingImplicitMeasures.length === 0 &&
      !anySheetMismatch && barChartsMissingMeasure.length === 0

    console.log(`[PbipProjectWriter] ═══ DISK-LEVEL VALIDATION ═══`)
    console.log(`  report.json valid (reportVersionAtImport present): ${hasRVI ? '✓' : '✖'}`)
    console.log(`  Pages in pages.json:  ${pageOrder.length} ${pageOrder.length > 0 ? '✓' : '✖'}`)
    console.log(`  Visual files in ZIP:  ${visualPaths.length} (${validVisuals} with queryState) ${visualPaths.length > 0 ? '✓' : '✖'}`)
    console.log(`  Visual count parity: expected=${expectedVisualCount} actual=${visualPaths.length} ${unexplainedExtraVisuals <= 0 ? '✓' : '✖'}`)
    console.log(`  Empty-binding slicers: ${emptySlicers.length} ${emptySlicers.length === 0 ? '✓' : '✖'}`)
    console.log(`  Missing implicit measures: ${missingImplicitMeasures.length} ${missingImplicitMeasures.length === 0 ? '✓' : '✖'}`)
    console.log(`  Tables in model.bim:  ${generatedTableCount}`)
    console.log(`  Hardcoded/unexpected tables: ${hardcodedQueriesFound ? `✖ ${hardcodedTablesFound.join(', ')}` : 'none ✓'}`)
    console.log(`  Cyclic/self-referencing steps: ${cyclicReferencesFound ? `✖ ${cyclicTablesFound.join(', ')}` : 'none ✓'}`)
    console.log(`  Relationships in model.bim: ${generatedRelationships.length} (Qlik associations detected: ${qlikAssociationsDetected})`)
    console.log(`  Invalid relationships (missing table/column): ${invalidRelationships ? `✖ ${invalidRelationshipsFound.join('; ')}` : 'none ✓'}`)
    console.log(`  Duplicate relationships: ${duplicateRelationships ? `✖ ${duplicateRelationshipsFound.join('; ')}` : 'none ✓'}`)
    console.log(`  Overall result:       ${pass ? 'PASS ✓' : 'FAIL ✖'}`)

    if (!pass) {
      const reason = !hasRVI ? 'report.json missing reportVersionAtImport'
                   : pageOrder.length === 0 ? '0 pages generated — check Qlik sheet extraction'
                   : visualPaths.length === 0 ? '0 visual files generated — check Qlik visual extraction'
                   : hardcodedQueriesFound ? `Hardcoded/unexpected table(s) not present in Qlik metadata: ${hardcodedTablesFound.join(', ')}`
                   : cyclicReferencesFound ? `Cyclic/self-referencing quer${cyclicTablesFound.length === 1 ? 'y' : 'ies'}: ${cyclicTablesFound.join(', ')}`
                   : invalidRelationships ? `Relationship(s) reference missing/hardcoded tables or columns: ${invalidRelationshipsFound.join('; ')}`
                   : duplicateRelationships ? `Duplicate relationship(s) in model.bim: ${duplicateRelationshipsFound.join('; ')}`
                   : unexplainedExtraVisuals > 0 ? `Unexpected extra visual(s) generated with no matching Qlik source visual — ${unexplainedExtraVisuals} unexplained`
                   : emptySlicers.length > 0 ? `Slicer(s) with empty field binding: ${emptySlicers.join(', ')}`
                   : missingImplicitMeasures.length > 0 ? `Implicit measure(s) not found in model.bim: ${missingImplicitMeasures.map((m) => m.name).join(', ')}`
                   : anySheetMismatch ? 'One or more sheets have a generated visual count that does not match their Qlik source visual count (see PER-SHEET VISUAL COUNT log)'
                   : barChartsMissingMeasure.length > 0 ? `Bar/column chart(s) missing dimension or measure binding: ${barChartsMissingMeasure.map((b) => b.path).join(', ')}`
                   : `Qlik associations detected (${qlikAssociationsDetected}) but 0 Power BI relationships were generated`
      const msg =
        `Qlik migration validation failed.\n` +
        `Qlik tables detected: ${canonicalModel.tables.length}\n` +
        `Generated tables: ${generatedTableCount}\n` +
        `Hardcoded queries found: ${hardcodedQueriesFound}\n` +
        `Cyclic references found: ${cyclicReferencesFound}\n` +
        `Qlik sheets detected: ${canonicalModel.pages.length}\n` +
        `Pages generated from disk: ${pageOrder.length}\n` +
        `Qlik visuals detected: ${canonicalModel.visuals.length}\n` +
        `Visuals generated from disk: ${visualPaths.length}\n` +
        `Qlik associations detected: ${qlikAssociationsDetected}\n` +
        `Power BI relationships generated: ${generatedRelationships.length}\n` +
        `Failed path: ${modelBimPath}\n` +
        `Reason: ${reason}`
      diagnostics?.error(DiagnosticCategory.REPORT, 'disk-validation', `[DISK VALIDATION] FAIL`, msg)
      console.log(`[PbipProjectWriter] ✖ VALIDATION FAILED:\n${msg}`)
    } else {
      diagnostics?.info(DiagnosticCategory.REPORT, 'disk-validation',
        `[DISK VALIDATION] PASS — report.json valid, ${pageOrder.length} page(s), ${visualPaths.length} visual(s), ` +
        `${generatedTableCount} table(s), ${generatedRelationships.length} relationship(s), ` +
        `no hardcoded queries, no cyclic references, no invalid/duplicate relationships`)
    }
  } catch (err) {
    console.log(`[PbipProjectWriter] ZIP read-back error: ${err?.message ?? err}`)
  }
}

// Helpers

function platformFile(type, displayName, logicalId) {
  return {
    $schema:  PLATFORM_SCHEMA,
    metadata: { type, displayName },
    config:   { version: VERSION.platformConfig, logicalId },
  }
}

function readme(safeTitle) {
  return [
    'Power BI PBIP Migration Package (PBIR Enhanced Report Format)',
    '=============================================================',
    '',
    'STEP 1 - EXTRACT THE ZIP BEFORE OPENING ANYTHING',
    '-------------------------------------------------',
    '1. RIGHT-CLICK the ZIP file in Windows Explorer.',
    '   Select "Extract All..." and choose a destination folder.',
    '',
    '2. Navigate into the extracted folder, then into the',
   `   "${safeTitle}" subfolder inside it.`,
    '',
   `3. Double-click "${safeTitle}.pbip"`,
    '   Power BI Desktop opens with pages and visuals populated.',
    '',
    '4. Click  Home -> Refresh All  to reload the inline data.',
    '',
    'FORMAT INFORMATION',
    '------------------',
    'This package uses PBIR (Enhanced Report Format) — the same format used',
    'by the working Tableau to Power BI Migrator.',
    '',
    'Requirements:',
    '  - Power BI Desktop >= 2024.09, OR',
    '  - Enable "Store reports using enhanced format (PBIR)" in:',
    '    File -> Options & settings -> Options -> Preview features',
    '    Then restart Power BI Desktop.',
    '',
    'IF YOU SEE PAGES BUT NO VISUALS:',
    '  The visual field bindings may need review.',
    '  Check migration-log.md for details.',
    '',
    'IF YOU SEE: "ArtifactShortcut: Required artifact is missing"',
    '------------------------------------------------------------',
    '  You opened the .pbip file from INSIDE the ZIP.',
    '  Extract the ZIP first, then open the .pbip file.',
    '',
    'Generated by: Qlik Sense -> Power BI Migrator',
  ].join('\r\n')
}

function j(obj)   { return JSON.stringify(obj, null, 2) }
function strip(v) { return String(v ?? '').replace(/[^\x20-\x7E]/g, '') }

function baseTheme() {
  return {
    name:        'CY26SU05',
    dataColors:  ['#118DFF', '#12239E', '#E66C37', '#6B007B', '#E044A7', '#744EC2', '#D9B300', '#D64550'],
    background:  '#FFFFFF',
    foreground:  '#252423',
    tableAccent: '#118DFF',
    // Global font family — applies "Segoe UI" to every visual's text (titles,
    // labels, callouts, headers) so all visuals share the same typeface.
    textClasses: {
      callout: { fontFace: 'Segoe UI' },
      title:   { fontFace: 'Segoe UI' },
      header:  { fontFace: 'Segoe UI' },
      label:   { fontFace: 'Segoe UI' },
    },
    visualStyles: {
      '*': {
        '*': {
          title:      [{ show: [true]  }],
          background: [{ show: [false] }],
          border:     [{ show: [false] }],
          dropShadow: [{ show: [false] }],
        },
      },
    },
  }
}

function sanitizeFileName(v) {
  return String(v).trim().replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 80)
}

const IMAGE_MIME_EXT = {
  'image/png':     'png',
  'image/jpeg':    'jpg',
  'image/jpg':     'jpg',
  'image/gif':     'gif',
  'image/webp':    'webp',
  'image/bmp':     'bmp',
  'image/svg+xml': 'svg',
}

/**
 * Decode a `data:<mime>;base64,<data>` URL into a Buffer plus the on-disk
 * item name Power BI's ResourcePackageItem reference expects — a unique
 * timestamp-suffixed filename (matches Power BI Desktop's own convention for
 * uploaded images, avoiding collisions across repeated exports).
 * Returns null for anything that isn't a well-formed image data URL.
 */
function decodeBackgroundImage(input) {
  const dataUrl = input?.dataUrl
  if (typeof dataUrl !== 'string') return null

  const match = /^data:([^;,]+)(;charset=[^;,]+)?;base64,(.+)$/i.exec(dataUrl.trim())
  if (!match) return null

  const mime = match[1].toLowerCase()
  const ext  = IMAGE_MIME_EXT[mime]
  if (!ext) return null

  let buffer
  try {
    buffer = Buffer.from(match[3], 'base64')
  } catch {
    return null
  }
  if (buffer.length === 0) return null

  const displayName = strip(input?.fileName ?? `background.${ext}`) || `background.${ext}`
  const baseName     = sanitizeFileName(displayName.replace(/\.[^.]+$/, '')) || 'background'
  const itemName     = `${baseName}${Date.now()}.${ext}`

  return { buffer, itemName, displayName, mime }
}

function sanitizeForAscii(obj) {
  if (obj === null || obj === undefined) return obj
  if (typeof obj === 'string')           return strip(obj)
  if (Array.isArray(obj))                return obj.map(sanitizeForAscii)
  if (typeof obj === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(obj)) out[k] = sanitizeForAscii(v)
    return out
  }
  return obj
}
