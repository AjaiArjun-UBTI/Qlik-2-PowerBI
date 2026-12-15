/**
 * PbirReportWriter
 *
 * Generates all files inside <Name>.Report/definition/ for PBIR format.
 * Schema versions match those bundled in Power BI Desktop:
 *   report/1.0.0, page/1.0.0, pagesMetadata/1.0.0, versionMetadata/1.0.0, visualContainer/1.0.0
 *
 * Key design decisions:
 *  • Page IDs use "ReportSection{N}" format — PBI Desktop's renderer
 *    silently skips pages that use arbitrary ID strings.
 *  • Visual schema version 1.0.0 — works across all PBIR-capable PBI Desktop
 *    builds; 1.2.0 is not bundled in older installs.
 *  • Every page is guaranteed at least one visual (fallback textbox).
 *  • A minimal-valid fallback report is emitted if generation throws.
 */

import { buildVisualContainers, buildFallbackTextbox } from './PbirVisualWriter.mjs'
import { DiagnosticCategory } from '../validation/MigrationDiagnostics.mjs'

const SCHEMA = 'https://developer.microsoft.com/json-schemas/fabric/item/report/definition'
const SCHEMA_VER = { report: '3.3.0', pages: '1.1.0', page: '2.1.0', versionMetadata: '1.0.0' }

// ── Entry point ───────────────────────────────────────────────────────────────

/**
 * @param {CanonicalModel}       canonicalModel
 * @param {MigrationDiagnostics} diagnostics
 * @param {{itemName: string, displayName: string}|null} backgroundImage  User-supplied
 *   layout image, already written to StaticResources/RegisteredResources/<itemName>
 *   by PbipProjectWriter — this only wires up the report.json resource
 *   registration and each page's background reference.
 * @returns {Record<string, object | Array>}
 */
export function buildReportDefinitionFiles(canonicalModel, diagnostics, backgroundImage = null) {
  try {
    return _buildFiles(canonicalModel, diagnostics, backgroundImage)
  } catch (err) {
    diagnostics?.error(
      DiagnosticCategory.REPORT,
      'report-generator',
      `[REPORT] Report generation threw an unexpected error — generating minimal fallback report`,
      String(err?.message ?? err),
    )
    diagnostics?.incrementStat('validationErrors')
    return buildMinimalFallbackReport(canonicalModel?.app?.title ?? 'Migrated Report', diagnostics)
  }
}

// ── Core builder ──────────────────────────────────────────────────────────────

function _buildFiles(canonicalModel, diagnostics, backgroundImage = null) {
  const { app, pages, visuals, tables, measures, fieldOwnership, relationships } = canonicalModel

  // ── Resolve pages ─────────────────────────────────────────────────────────
  // Always produce at least one page.
  const allPages = pages.length > 0
    ? [...pages].sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0))
    : [{
        id:      'ReportSection',
        name:    app.title ?? 'Report Page 1',
        width:   1280,
        height:  720,
        ordinal: 0,
      }]

  // Use "ReportSection{N}" IDs — PBI Desktop's renderer requires this convention.
  // Arbitrary IDs (e.g. raw Qlik sheet IDs) are silently skipped at render time.
  const pageIds      = allPages.map((_, i) => `ReportSection${i + 1}`)
  const activePageId = pageIds[0]

  console.log(`[PbirReportWriter] Pages resolved: ${allPages.length}`)
  for (let i = 0; i < allPages.length; i++) {
    console.log(`  [${i}] id="${allPages[i].id}" name="${allPages[i].name}" → pbiId="${pageIds[i]}"`)
  }
  console.log(`[PbirReportWriter] Total visuals in canonical model: ${visuals.length}`)

  diagnostics?.info(
    DiagnosticCategory.REPORT,
    'pages',
    `[REPORT] Building ${allPages.length} page(s): ${allPages.map((p, i) => `${pageIds[i]}="${p.name ?? p.id}"`).join(', ')}`,
  )

  // ── Shared definition files ────────────────────────────────────────────────
  const files = {
    'version.json': {
      $schema: `${SCHEMA}/versionMetadata/${SCHEMA_VER.versionMetadata}/schema.json`,
      // "2.0.0" is the PBIR definition format version PBI Desktop 2024.09+ expects.
      // Using "1.0.0" here causes PBI Desktop to silently skip rendering pages/visuals.
      version: '2.0.0',
    },
    'report.json': {
      $schema: `${SCHEMA}/report/${SCHEMA_VER.report}/schema.json`,
      themeCollection: {
        baseTheme: {
          name: 'CY26SU05',
          reportVersionAtImport: { visual: '2.9.0', report: '3.3.0', page: '2.3.1' },
          type: 'SharedResources',
        },
      },
      objects: {
        section: [{
          properties: {
            verticalAlignment: { expr: { Literal: { Value: "'Top'" } } },
          },
        }],
      },
      resourcePackages: [
        {
          name:  'SharedResources',
          type:  'SharedResources',
          items: [{ name: 'CY26SU05', path: 'BaseThemes/CY26SU05.json', type: 'BaseTheme' }],
        },
        ...(backgroundImage ? [{
          name:  'RegisteredResources',
          type:  'RegisteredResources',
          items: [{ name: backgroundImage.itemName, path: backgroundImage.itemName, type: 'Image' }],
        }] : []),
      ],
      settings: {
        useStylableVisualContainerHeader: true,
        exportDataMode:                   'AllowSummarized',
        defaultDrillFilterOtherVisuals:   true,
        allowChangeFilterTypes:           true,
        useEnhancedTooltips:              true,
        useDefaultAggregateDisplayName:   true,
      },
    },
    'pages/pages.json': {
      $schema:        `${SCHEMA}/pagesMetadata/${SCHEMA_VER.pages}/schema.json`,
      pageOrder:      pageIds,
      activePageName: activePageId,
    },
  }

  // ── report.json schema validation log ────────────────────────────────────
  const rt = files['report.json']
  const hasBaseTheme = !!rt?.themeCollection?.baseTheme
  const hasRVI       = !!rt?.themeCollection?.baseTheme?.reportVersionAtImport
  console.log('[PbirReportWriter] report.json validation:')
  console.log(`  themeCollection.baseTheme present:               ${hasBaseTheme}`)
  console.log(`  themeCollection.baseTheme.reportVersionAtImport: ${hasRVI ? JSON.stringify(rt.themeCollection.baseTheme.reportVersionAtImport) : 'MISSING ← schema error'}`)
  if (!hasRVI) {
    diagnostics?.error(DiagnosticCategory.REPORT, 'report-json-schema',
      '[report.json] themeCollection.baseTheme.reportVersionAtImport is MISSING — PBI Desktop will show schema error')
  }

  // ── Per-page files ────────────────────────────────────────────────────────
  for (let i = 0; i < allPages.length; i++) {
    const page      = allPages[i]
    const rawPageId = page.id
    const pageId    = pageIds[i]               // "ReportSection{N}"
    const pageName  = (page.name ?? `Page ${i + 1}`).slice(0, 60)

    // Build visuals for this page
    const pageVisualsRaw = visuals.filter((v) => v.pageId === rawPageId)
    // Defensive dedup: never emit the same Qlik source visual twice on a page.
    // If upstream extraction/mapping ever yields the same visual id more than
    // once, only the first is kept so the report doesn't show repeated visuals.
    const seenVisualIds = new Set()
    const pageVisuals = pageVisualsRaw.filter((v) => {
      if (v.id != null && seenVisualIds.has(v.id)) {
        console.log(`[PbirReportWriter] Duplicate visual id="${v.id}" on page "${pageName}" — skipping repeat`)
        return false
      }
      if (v.id != null) seenVisualIds.add(v.id)
      return true
    })
    console.log(`[PbirReportWriter] Page [${i+1}/${allPages.length}] "${pageName}" (pbiId=${pageId}):`)
    console.log(`  Qlik rawPageId="${rawPageId}"  visuals matching this page=${pageVisuals.length}`)
    for (const pv of pageVisuals) {
      console.log(`    › Qlik visual id="${pv.id}" type="${pv.qlikType ?? '?'}" → pbiType="${pv.pbiType}" dims=${pv.dimensions.length} msrs=${pv.measures.length}`)
    }

    let containers = buildVisualContainers(pageVisuals, tables, measures ?? [], diagnostics, fieldOwnership ?? {}, relationships ?? [])
    console.log(`  PBI containers built=${containers.length}`)
    for (const c of containers) {
      const vType = c.content?.visual?.visualType ?? '?'
      const hasQS = !!c.content?.visual?.query?.queryState
      console.log(`    › visualId="${c.visualId}" type="${vType}" queryState=${hasQS}`)
    }

    // ── Guaranteed fallback: every page must have ≥1 visible visual ──────────
    if (containers.length === 0) {
      const msg = pageVisuals.length > 0
        ? `Qlik visuals on "${pageName}" could not be mapped. Rebuild manually — see migration-log.md.`
        : `"${pageName}" had no visuals in Qlik. Add Power BI visuals here manually.`

      const fallback = buildFallbackTextbox(msg, 0)
      containers = [fallback]
      console.log(`  → 0 containers — textbox fallback added`)
      diagnostics?.warn(
        DiagnosticCategory.REPORT,
        pageId,
        `[REPORT] Page "${pageName}" (${pageId}) has no mappable visuals — placeholder textbox added`,
        msg,
      )
      diagnostics?.incrementStat('visualsFallback')
    }

    // Page height must grow to fit whatever the resolved visual layout actually
    // needs. Visuals without usable Qlik bounds fall back to a stacked grid
    // (PbirVisualWriter.gridPosition) that can extend well past the default
    // canvas height for sheets with more than ~4 objects; a page fixed at the
    // default height silently clips those rows outside the visible
    // "FitToPage" canvas, which is one of the concrete ways this migration
    // produced pages that looked empty even though visual.json files existed
    // on disk.
    const maxBottom = containers.reduce((max, c) => {
      const bottom = (c.content?.position?.y ?? 0) + (c.content?.position?.height ?? 0)
      return Math.max(max, bottom)
    }, 0)
    const pageHeight = Math.max(page.height ?? 720, maxBottom + 20)

    files[`pages/${pageId}/page.json`] = {
      $schema:       `${SCHEMA}/page/${SCHEMA_VER.page}/schema.json`,
      name:          pageId,
      displayName:   pageName,
      displayOption: 'FitToPage',
      height:        pageHeight,
      width:         page.width  ?? 1280,
      // User-supplied layout image set as the page canvas background at 0%
      // transparency (fully opaque) — nested image.image structure is required;
      // a flat image.name/url silently fails to render in Power BI Desktop.
      ...(backgroundImage ? {
        objects: {
          background: [{
            properties: {
              image: {
                image: {
                  name:    { expr: { Literal: { Value: `'${String(backgroundImage.displayName).replace(/'/g, "''")}'` } } },
                  url:     { expr: { ResourcePackageItem: { PackageName: 'RegisteredResources', PackageType: 1, ItemName: backgroundImage.itemName } } },
                  scaling: { expr: { Literal: { Value: "'Fit'" } } },
                },
              },
              transparency: { expr: { Literal: { Value: '0D' } } },
            },
          }],
        },
      } : {}),
    }

    for (const { visualId, content } of containers) {
      files[`pages/${pageId}/visuals/${visualId}/visual.json`] = content
    }

    diagnostics?.incrementStat('pagesCreated')
    diagnostics?.info(
      DiagnosticCategory.REPORT,
      pageId,
      `[REPORT] Created page "${pageName}" (${pageId}) with ${containers.length} visual(s)`,
    )
  }

  // ── Post-generation structural validation ─────────────────────────────────
  validateReportFiles(files, pageIds, diagnostics)

  const totalFiles   = Object.keys(files).length
  const visualFiles  = Object.keys(files).filter((k) => k.endsWith('visual.json')).length
  const pageFiles    = Object.keys(files).filter((k) => k.endsWith('page.json')).length
  console.log(`[PbirReportWriter] Definition files ready: ${totalFiles} total, ${pageFiles} page(s), ${visualFiles} visual(s)`)

  return files
}

// ── Structural validation ─────────────────────────────────────────────────────

/**
 * Sanity-check the generated file map before it's zipped.
 * Logs errors for any structural problems found; does not throw.
 */
function validateReportFiles(files, pageIds, diagnostics) {
  const errors  = []
  const allKeys = Object.keys(files)

  // Required top-level files
  for (const required of ['version.json', 'report.json', 'pages/pages.json']) {
    if (!files[required]) errors.push(`Missing required file: ${required}`)
  }

  // report.json schema check
  const rj = files['report.json']
  const hasRVI = !!rj?.themeCollection?.baseTheme?.reportVersionAtImport
  if (!hasRVI) {
    errors.push('report.json: themeCollection.baseTheme.reportVersionAtImport is missing (required by report/3.3.0 schema)')
  }

  // Every page must have page.json and at least one visual
  for (const pageId of pageIds) {
    if (!files[`pages/${pageId}/page.json`]) errors.push(`Missing page.json for ${pageId}`)
    const pvs = allKeys.filter((k) => k.startsWith(`pages/${pageId}/visuals/`) && k.endsWith('visual.json'))
    if (pvs.length === 0) errors.push(`Page ${pageId} has no visual files`)
  }

  // All values must be non-null objects
  for (const [path, content] of Object.entries(files)) {
    if (content === null || content === undefined) errors.push(`Null content for file: ${path}`)
  }

  const visualCount = allKeys.filter((k) => k.endsWith('visual.json')).length

  console.log('[PbirReportWriter] POST-GENERATION VALIDATION:')
  console.log(`  report.json valid:                       ${errors.length === 0}`)
  console.log(`  reportVersionAtImport present:           ${hasRVI} ${hasRVI ? '✓' : '← SCHEMA ERROR'}`)
  console.log(`  Pages generated:                         ${pageIds.length} [${pageIds.join(', ')}]`)
  console.log(`  Visual files generated:                  ${visualCount}`)
  if (errors.length > 0) {
    for (const e of errors) {
      console.log(`  ✖ ${e}`)
      diagnostics?.error(DiagnosticCategory.REPORT, 'validation', `[VALIDATION] ${e}`)
      diagnostics?.incrementStat('validationErrors')
    }
  } else {
    console.log(`  ✓ All checks passed`)
    diagnostics?.info(
      DiagnosticCategory.REPORT, 'validation',
      `[VALIDATION] report.json valid — reportVersionAtImport present — ${pageIds.length} page(s), ${visualCount} visual(s)`,
    )
  }
}

// ── Minimal fallback report ───────────────────────────────────────────────────

/**
 * Generate the simplest possible valid PBIR report with one page and one
 * textbox explaining that layout migration failed.  The semantic model is
 * unaffected — only the report layer uses this fallback.
 */
function buildMinimalFallbackReport(appTitle, diagnostics) {
  const pageId  = 'ReportSection1'
  const textbox = buildFallbackTextbox(
    'Report layout could not be fully migrated. ' +
    'The semantic model was migrated successfully. ' +
    'Please review migration-log.md and rebuild visuals manually.',
    0,
  )

  diagnostics?.incrementStat('pagesCreated')
  diagnostics?.incrementStat('visualsFallback')
  diagnostics?.warn(
    DiagnosticCategory.REPORT, 'fallback',
    `[FALLBACK] Generated minimal valid report with one placeholder page`,
  )

  return {
    'version.json': {
      $schema: `${SCHEMA}/versionMetadata/${SCHEMA_VER.versionMetadata}/schema.json`,
      // "2.0.0" is the PBIR definition format version PBI Desktop 2024.09+ expects.
      // Using "1.0.0" here causes PBI Desktop to silently skip rendering pages/visuals.
      version: '2.0.0',
    },
    'report.json': {
      $schema: `${SCHEMA}/report/${SCHEMA_VER.report}/schema.json`,
      themeCollection: {
        baseTheme: {
          name: 'CY26SU05',
          reportVersionAtImport: { visual: '2.9.0', report: '3.3.0', page: '2.3.1' },
          type: 'SharedResources',
        },
      },
      objects: {
        section: [{
          properties: {
            verticalAlignment: { expr: { Literal: { Value: "'Top'" } } },
          },
        }],
      },
      resourcePackages: [{
        name:  'SharedResources',
        type:  'SharedResources',
        items: [{ name: 'CY26SU05', path: 'BaseThemes/CY26SU05.json', type: 'BaseTheme' }],
      }],
      settings: {
        useStylableVisualContainerHeader: true,
        exportDataMode:                   'AllowSummarized',
        defaultDrillFilterOtherVisuals:   true,
        allowChangeFilterTypes:           true,
        useEnhancedTooltips:              true,
        useDefaultAggregateDisplayName:   true,
      },
    },
    'pages/pages.json': {
      $schema:        `${SCHEMA}/pagesMetadata/${SCHEMA_VER.pages}/schema.json`,
      pageOrder:      [pageId],
      activePageName: pageId,
    },
    [`pages/${pageId}/page.json`]: {
      $schema:       `${SCHEMA}/page/${SCHEMA_VER.page}/schema.json`,
      name:          pageId,
      displayName:   (appTitle ?? 'Report Page 1').slice(0, 60),
      displayOption: 'FitToPage',
      height:        720,
      width:         1280,
    },
    [`pages/${pageId}/visuals/${textbox.visualId}/visual.json`]: textbox.content,
  }
}
