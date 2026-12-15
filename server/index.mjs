import 'dotenv/config'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import cors from 'cors'
import express from 'express'
import multer from 'multer'
import crypto from 'node:crypto'

const app = express()
const portRaw = process.env.PORT ?? '4000'
const port = Number(portRaw)
const safePort = Number.isFinite(port) && port >= 0 && port < 65536 ? port : 4000

const engineUrl = process.env.QLIK_ENGINE_URL ?? 'ws://localhost:4848/app/engineData'
const defaultAppSource =
  process.env.QLIK_APP_SOURCE ?? '//localhost:4848/app/QliktoPowerBI.qvf'
const aiBaseUrl = removeTrailingSlash(process.env.GITHUB_MODELS_BASE_URL ?? 'https://models.github.ai')
const aiApiKey = (process.env.GITHUB_MODELS_TOKEN ?? process.env.OPENAI_API_KEY ?? '').trim()
const aiModel = (process.env.GITHUB_MODELS_MODEL ?? process.env.OPENAI_MODEL ?? '').trim()
const aiApiVersion = (process.env.GITHUB_MODELS_API_VERSION ?? '2026-03-10').trim()
const aiTranslationTimeoutMs = Number(process.env.DAX_TRANSLATION_TIMEOUT_MS ?? 20000)
const daxTranslationCache = new Map()
const daxTranslationCacheFilePath = path.resolve(process.cwd(), 'server', '.cache', 'dax-translations.json')
let daxTranslationCacheLoaded = false

const visualTypes = new Set([
  // Classic Qlik Sense visual types
  'barchart',
  'boxplot',
  'bulletchart',
  'combochart',
  'distributionplot',
  'filterpane',
  'gauge',
  'histogram',
  'kpi',
  'linechart',
  'listbox',
  'map',
  'mekkochart',
  'piechart',
  'pivot-table',
  'scatterplot',
  'straight-table',
  'table',
  'text-image',
  'treemap',
  'waterfallchart',
  // Qlik Sense Next / sn-* modern extension types
  'sn-action-button',
  'sn-bar-chart',
  'sn-bullet-chart',
  'sn-combo-chart',
  'sn-distribution-plot',
  'sn-filter-pane',
  'sn-funnel-chart',
  'sn-gauge',
  'sn-kpi',
  'sn-line-chart',
  'sn-map',
  'sn-mekko-chart',
  'sn-org-chart',
  'sn-pie-chart',
  'sn-pivot-table',
  'sn-scatter-plot',
  'sn-straight-table',
  'sn-table',
  'sn-treemap',
  'sn-waterfall-chart',
])

const measureListDefinition = {
  qInfo: { qType: 'MeasureList' },
  qMeasureListDef: {
    qType: 'measure',
    qData: {
      title: '/title',
      measure: '/qMetaDef/measure',
      tags: '/qMetaDef/tags',
    },
  },
}

app.use(cors())
// 15mb (not the previous 1mb) to accommodate the optional base64-encoded
// canvas background layout image on /api/qlik/export/pbip.
app.use(express.json({ limit: '15mb' }))

// Multer setup for file uploads
const uploadRoot = path.resolve(process.cwd(), 'server', 'uploads')
await fs.mkdir(uploadRoot, { recursive: true }).catch(() => null)
const storage = multer.diskStorage({
  destination(req, file, cb) {
    cb(null, uploadRoot)
  },
  filename(req, file, cb) {
    const unique = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}-${file.originalname}`
    cb(null, unique)
  },
})
const upload = multer({ storage })

// Generated packages folder
const generatedRoot = path.resolve(process.cwd(), 'server', 'generated')
await fs.mkdir(generatedRoot, { recursive: true }).catch(() => null)

app.get('/api/health', (_request, response) => {
  response.json({
    status: 'ok',
    engineUrl,
    defaultAppSource,
    daxTranslation: {
      mode: isAiTranslationConfigured() ? 'ai' : 'rules',
      provider: 'github-models',
      model: aiModel || null,
    },
  })
})

app.get('/api/qlik/metadata', async (request, response) => {
  const appSource = String(request.query.url ?? request.query.app ?? defaultAppSource)

  try {
    const metadata = await extractMetadata(appSource)
    response.json(metadata)
  } catch (error) {
    response.status(500).json({
      error: error instanceof Error ? error.message : 'Failed to extract Qlik metadata.',
      appSource,
      engineUrl,
    })
  }
})

app.get('/api/qlik/apps', async (_request, response) => {
  try {
    const apps = await listAvailableApps()
    response.json({
      apps,
      engineUrl,
    })
  } catch (error) {
    response.status(500).json({
      error: error instanceof Error ? error.message : 'Failed to list Qlik apps.',
      engineUrl,
    })
  }
})

app.post('/api/qlik/dax-translation', async (request, response) => {
  const title = typeof request.body?.title === 'string' ? request.body.title.trim() : ''
  const expression = typeof request.body?.expression === 'string' ? request.body.expression.trim() : ''
  const modelContext = Array.isArray(request.body?.modelContext)
    ? request.body.modelContext.map((entry) => ({
        name: typeof entry?.name === 'string' ? entry.name : '',
        fields: Array.isArray(entry?.fields)
          ? entry.fields.filter((field) => typeof field === 'string')
          : [],
      }))
    : []

  if (!title || !expression) {
    response.status(400).json({
      error: 'Both title and expression are required for DAX translation.',
    })
    return
  }

  try {
    const translation = await translateQlikExpressionToDax({
      title,
      expression,
      modelContext,
    })

    response.json(translation)
  } catch (error) {
    response.status(500).json({
      error: error instanceof Error ? error.message : 'Failed to translate Qlik measure.',
    })
  }
})

app.post('/api/qlik/export/pbip', async (request, response) => {
  const url = typeof request.body?.url === 'string' ? request.body.url.trim() : ''
  const sectionId = typeof request.body?.sectionId === 'string' ? request.body.sectionId.trim() : ''
  // Optional layout image (data: URL) the user provides to use as the
  // migrated report's canvas background — see PbipProjectWriter.decodeBackgroundImage
  // for validation; a malformed/missing value here just means no background is set.
  const backgroundImageDataUrl = typeof request.body?.backgroundImage === 'string' ? request.body.backgroundImage : null
  const backgroundImageFileName = typeof request.body?.backgroundImageName === 'string' ? request.body.backgroundImageName : undefined
  const backgroundImage = backgroundImageDataUrl ? { dataUrl: backgroundImageDataUrl, fileName: backgroundImageFileName } : null

  const allowedSectionIds = new Set(['tables', 'power-query', 'relationships', 'measures', 'visuals'])

  if (!url || !allowedSectionIds.has(sectionId)) {
    response.status(400).json({
      error: 'url and valid sectionId are required for PBIP export.',
    })
    return
  }

  try {
    const metadata = await extractMetadata(url)
    const enrichedMetadata = await enrichMetadataForPbip(metadata)
    // Always export full metadata so model.bim has all tables, measures, relationships
    // regardless of which UI section triggered the export.

    const { buildPbipZip } = await import('./pbipExport.mjs')

    const pbipBuffer = await buildPbipZip({
      app: metadata.app,
      sectionId,
      metadata: enrichedMetadata,
      backgroundImage,
    })

    const fileName = `${sanitizeFileNameForDownload(metadata.app?.title ?? metadata.app?.name ?? 'qlik-metadata')}-migrated-package.zip`

    response.setHeader('Content-Type', 'application/zip')
    response.setHeader('Content-Disposition', `attachment; filename="${fileName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`)
    response.setHeader('Content-Length', pbipBuffer.length.toString())
    response.end(pbipBuffer)
  } catch (error) {
    response.status(500).json({
      error: error instanceof Error ? error.message : 'Failed to export PBIP.',
    })
  }
})

// Migration workflow API endpoints
app.post('/api/migration/upload', upload.array('files'), async (request, response) => {
  try {
    const files = Array.isArray(request.files) ? request.files : []
    const uploadId = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}`
    const dest = path.join(uploadRoot, uploadId)
    await fs.mkdir(dest, { recursive: true })

    const savedFiles = []
    for (const f of files) {
      const src = f.path
      const target = path.join(dest, f.originalname)
      await fs.rename(src, target)
      savedFiles.push({ id: path.basename(target), name: f.originalname })
    }

    response.json({ uploadId, uploaded: true, files: savedFiles })
  } catch (error) {
    response.status(500).json({ error: error instanceof Error ? error.message : 'Upload failed' })
  }
})

app.post('/api/migration/analyze', async (request, response) => {
  const uploadId = typeof request.body?.uploadId === 'string' ? request.body.uploadId : ''
  if (!uploadId) {
    response.status(400).json({ error: 'uploadId is required' })
    return
  }

  try {
    const dirPath = path.join(uploadRoot, uploadId)
    const entries = await fs.readdir(dirPath).catch(() => [])
    // Try to find a metadata json
    const metadataFile = entries.find((n) => n.toLowerCase().endsWith('.json'))
    if (metadataFile) {
      const content = await fs.readFile(path.join(dirPath, metadataFile), 'utf8')
      const parsed = JSON.parse(content)
      // Return normalized as-is for now
      response.json({ normalized: parsed, parsed: [parsed] })
      return
    }

    // Fallback: return minimal normalized info
    response.json({ normalized: { app: { name: uploadId, title: 'Uploaded App' }, tables: [], measures: [], visuals: [] }, parsed: [] })
  } catch (error) {
    response.status(500).json({ error: error instanceof Error ? error.message : 'Analyze failed' })
  }
})

app.post('/api/migration/map', async (request, response) => {
  const uploadId = typeof request.body?.uploadId === 'string' ? request.body.uploadId : ''
  if (!uploadId) {
    response.status(400).json({ error: 'uploadId is required' })
    return
  }

  try {
    // Very small mapping stub that wraps normalized metadata into a mapped structure
    const dirPath = path.join(uploadRoot, uploadId)
    const entries = await fs.readdir(dirPath).catch(() => [])
    const metadataFile = entries.find((n) => n.toLowerCase().endsWith('.json'))
    let normalized = { app: { name: uploadId }, tables: [], measures: [], visuals: [] }
    if (metadataFile) {
      const content = await fs.readFile(path.join(dirPath, metadataFile), 'utf8')
      normalized = JSON.parse(content)
    }

    const mapped = {
      pages: [
        {
          id: 'page-1',
          title: normalized.app?.title ?? 'Page 1',
          visuals: normalized.visuals ?? [],
        },
      ],
      visuals: normalized.visuals ?? [],
    }

    response.json({ mapped })
  } catch (error) {
    response.status(500).json({ error: error instanceof Error ? error.message : 'Map failed' })
  }
})

app.post('/api/migration/translate', async (request, response) => {
  const uploadId = typeof request.body?.uploadId === 'string' ? request.body.uploadId : ''
  if (!uploadId) {
    response.status(400).json({ error: 'uploadId is required' })
    return
  }

  try {
    const dirPath = path.join(uploadRoot, uploadId)
    const entries = await fs.readdir(dirPath).catch(() => [])
    const metadataFile = entries.find((n) => n.toLowerCase().endsWith('.json'))
    if (!metadataFile) {
      response.json({ translations: [] })
      return
    }

    const content = await fs.readFile(path.join(dirPath, metadataFile), 'utf8')
    const parsed = JSON.parse(content)
    const translations = []
    const modelContext = buildMeasureModelContext(parsed.tables ?? [])

    for (const m of parsed.measures ?? []) {
      const expr = typeof m.expression === 'string' ? m.expression : ''
      const title = m.title ?? 'measure'
      const t = await translateQlikExpressionToDax({ expression: expr, title, modelContext }).catch(() => ({ daxExpression: null, source: 'failed' }))
      translations.push({ title, expression: expr, ...t })
    }

    response.json({ translations })
  } catch (error) {
    response.status(500).json({ error: error instanceof Error ? error.message : 'Translate failed' })
  }
})

app.post('/api/migration/generate', async (request, response) => {
  const uploadId = typeof request.body?.uploadId === 'string' ? request.body.uploadId : ''
  if (!uploadId) {
    response.status(400).json({ error: 'uploadId is required' })
    return
  }

  try {
    const dirPath = path.join(uploadRoot, uploadId)
    const entries = await fs.readdir(dirPath).catch(() => [])
    const metadataFile = entries.find((n) => n.toLowerCase().endsWith('.json'))
    let metadata = { app: { name: uploadId, title: 'Uploaded App' }, tables: [], measures: [], visuals: [] }
    if (metadataFile) {
      const content = await fs.readFile(path.join(dirPath, metadataFile), 'utf8')
      metadata = JSON.parse(content)
    }

    // Use server pbip builder to create a package buffer
    const { buildPbipZip } = await import('./pbipExport.mjs')
    const pbipBuffer = await buildPbipZip({ app: metadata.app, sectionId: 'all', metadata })
    const packageId = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}`
    const fname = `${sanitizeFileNameForDownload(metadata.app?.title ?? metadata.app?.name ?? 'package')}-migrated-package.zip`
    const outPath = path.join(generatedRoot, `${packageId}.zip`)
    await fs.writeFile(outPath, pbipBuffer)

    response.json({ packageId, fileName: fname })
  } catch (error) {
    response.status(500).json({ error: error instanceof Error ? error.message : 'Generate failed' })
  }
})

app.get('/api/migration/download/:id', async (request, response) => {
  const id = String(request.params.id ?? '')
  if (!id) {
    response.status(400).json({ error: 'id required' })
    return
  }

  try {
    const filePath = path.join(generatedRoot, `${id}.zip`)
    const buf = await fs.readFile(filePath)
    response.setHeader('Content-Type', 'application/octet-stream')
    response.setHeader('Content-Length', String(buf.length))
    response.end(buf)
  } catch (error) {
    response.status(404).json({ error: 'Not found' })
  }
})


function sanitizeFileNameForDownload(value) {
  return String(value ?? '')
    .trim()
    .replace(/[^a-z0-9]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-+/g, '-')
    .toLowerCase()
    .slice(0, 80)
}


const server = app.listen(safePort, () => {
  console.log(`Qlik metadata backend listening on http://localhost:${safePort}`)
})

server.on('error', (error) => {
  console.error(error)
  process.exitCode = 1
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => {
      process.exit(0)
    })
  })
}

function focusMetadataBySection(metadata, sectionId) {
  if (!metadata || typeof metadata !== 'object') {
    return metadata
  }

  const safeSectionId = String(sectionId)

  // Per requirement, we keep the package focused on the selected section.
  if (safeSectionId === 'tables') {
    return {
      app: metadata.app,
      connection: metadata.connection,
      availableApps: metadata.availableApps,
      summary: { ...metadata.summary, measures: 0, visuals: 0, relationships: 0 },
      tables: metadata.tables ?? [],
      measures: [],
      relationships: [],
      visuals: [],
      raw: metadata.raw,
    }
  }

  if (safeSectionId === 'power-query') {
    return {
      app: metadata.app,
      connection: metadata.connection,
      availableApps: metadata.availableApps,
      summary: { ...metadata.summary, tables: 0, measures: 0, visuals: 0, relationships: 0 },
      tables: [],
      measures: [],
      relationships: [],
      visuals: [],
      raw: metadata.raw,
    }
  }

  if (safeSectionId === 'relationships') {
    return {
      app: metadata.app,
      connection: metadata.connection,
      availableApps: metadata.availableApps,
      summary: { ...metadata.summary, tables: 0, measures: 0, visuals: 0 },
      tables: [],
      measures: [],
      relationships: metadata.relationships ?? [],
      visuals: [],
      raw: metadata.raw,
    }
  }

  if (safeSectionId === 'measures') {
    return {
      app: metadata.app,
      connection: metadata.connection,
      availableApps: metadata.availableApps,
      summary: { ...metadata.summary, tables: 0, relationships: 0, visuals: 0 },
      tables: [],
      measures: metadata.measures ?? [],
      relationships: [],
      visuals: [],
      raw: metadata.raw,
    }
  }

  if (safeSectionId === 'visuals') {
    return {
      app: metadata.app,
      connection: metadata.connection,
      availableApps: metadata.availableApps,
      summary: { ...metadata.summary, tables: 0, measures: 0, relationships: 0 },
      tables: [],
      measures: [],
      relationships: [],
      visuals: metadata.visuals ?? [],
      raw: metadata.raw,
    }
  }

  return metadata
}

async function enrichMetadataForPbip(metadata) {
  if (!metadata || !Array.isArray(metadata.measures)) {
    return metadata
  }

  const modelContext = buildMeasureModelContext(metadata.tables ?? [])
  const measures = []

  for (const measure of metadata.measures) {
    if (!measure.expression || measure.daxExpression) {
      measures.push(measure)
      continue
    }

    const translation = await translateQlikExpressionToDax({
      title: measure.title,
      expression: measure.expression,
      modelContext,
    })

    measures.push({
      ...measure,
      daxExpression: preferFactTableForSharedKeys(translation.daxExpression, metadata.tables ?? []),
      daxTranslationSource: translation.source,
    })
  }

  return {
    ...metadata,
    measures,
  }
}

/**
 * Correct the table of a shared-key column reference inside a plain (non-distinct)
 * aggregation.
 *
 * A key like SalesOrderID exists in both the dimension/"one" side
 * (SalesOrderHeader, where GetTablesAndKeys reports it as PERFECT_KEY — every
 * value unique) and the fact/"many" side (SalesOrderDetail, where it repeats).
 * The AI translator has no cardinality context and often picks the dimension
 * table, so a measure like COUNT(SalesOrderHeader[SalesOrderID]) ends up on the
 * wrong table. For aggregation measures the fact side is the right home, so
 * rewrite `PERFECT_KEY table` → the single non-perfect-key table for that field.
 *
 * DISTINCTCOUNT is deliberately left untouched: its result is table-independent
 * for a key, and moving it could change dimension-count semantics
 * (e.g. DISTINCTCOUNT(Customer[CustomerID]) = number of customers).
 */
function preferFactTableForSharedKeys(dax, tables) {
  if (typeof dax !== 'string' || dax === '') {
    return dax
  }

  // field (lowercased) -> [{ table, keyType }]
  const fieldTables = new Map()
  for (const t of tables) {
    const keyTypes = t?.fieldKeyTypes
    if (!keyTypes || typeof keyTypes !== 'object') continue
    for (const [field, info] of Object.entries(keyTypes)) {
      const key = field.toLowerCase()
      if (!fieldTables.has(key)) fieldTables.set(key, [])
      fieldTables.get(key).push({ table: t.name, keyType: info?.keyType ?? 'NOT_KEY' })
    }
  }

  if (fieldTables.size === 0) {
    return dax
  }

  // \bCOUNT does not match inside DISTINCTCOUNT (no word boundary between
  // "DISTINCT" and "COUNT"), so distinct counts are left alone.
  const AGG_REF = /\b(COUNT|SUM|AVERAGE|MIN|MAX)\s*\(\s*'?([A-Za-z_][A-Za-z0-9_ ]*?)'?\s*\[\s*([^\]]+?)\s*\]\s*\)/gi

  return dax.replace(AGG_REF, (full, fn, tableName, colName) => {
    const entries = fieldTables.get(colName.trim().toLowerCase())
    if (!entries || entries.length < 2) return full

    const current = entries.find((e) => e.table.toLowerCase() === tableName.trim().toLowerCase())
    if (!current || current.keyType !== 'PERFECT_KEY') return full

    const factCandidates = entries.filter((e) => e.keyType !== 'PERFECT_KEY')
    if (factCandidates.length !== 1) return full

    return `${fn}('${factCandidates[0].table}'[${colName.trim()}])`
  })
}

async function extractMetadata(appSource) {

const appName = getAppName(appSource)

  // When user provides full desktop source like //host/app/<name>.qvf, OpenDoc expects only the app name.
  // getAppName() returns the last segment, but keep it resilient.
  const normalizedAppName = appName
    .trim()
    .replace(/^\/+/, '')
    .replace(/^app\//i, '')
    .replace(/\.qvf$/i, '')
  const connectionUrl = getConnectionUrl(appSource)
  const client = await createRpcClient(connectionUrl)

  try {
    const appHandle = await openQlikDocument(client, normalizedAppName || appName, {
      isAppScopedConnection: connectionUrl !== engineUrl,
    })

    const [appLayout, allInfos, loadModelLayout, measureLayout, script, availableApps, tablesAndKeys] = await Promise.all([
      client.call(appHandle, 'GetAppLayout', []),
      client.call(appHandle, 'GetAllInfos', []),
      getLoadModelLayout(client, appHandle),
      getMeasureLayout(client, appHandle),
      getScript(client, appHandle),
      listAvailableApps().catch(() => []),
      getTablesAndKeys(client, appHandle),
    ])

    const mappedTables = mapTables(loadModelLayout.tables ?? [], script, tablesAndKeys)
    const tables = await enrichTablesWithData(client, appHandle, mappedTables)
    const relationships = mapRelationships(loadModelLayout.associations ?? {}, loadModelLayout.tables ?? [])
    const measures = await getMeasures(
      client,
      appHandle,
      measureLayout.qMeasureList?.qItems ?? [],
    )
    const visuals = await getVisuals(client, appHandle, allInfos.qInfos ?? [])

    return {
      app: {
        source: appSource,
        name: appName,
        title: appLayout.qLayout?.qTitle ?? appName,
      },
      connection: {
        engineUrl,
        sessionUrl: connectionUrl,
      },
      availableApps,
      summary: {
        tables: tables.length,
        measures: measures.length,
        visuals: visuals.length,
        relationships: relationships.length,
      },
      tables,
      measures,
      relationships,
      visuals,
      raw: {
        loadModel: loadModelLayout,
        script,
      },
    }
  } finally {
    client.close()
  }
}

async function listAvailableApps() {
  const client = await createRpcClient(engineUrl)

  try {
    const docListResult = await client.call(-1, 'GetDocList', [])
    const docs = Array.isArray(docListResult.qDocList) ? docListResult.qDocList : []

    return docs
      .map((doc) => mapQlikAppSummary(doc))
      .filter(Boolean)
      .sort((left, right) => left.title.localeCompare(right.title))
  } finally {
    client.close()
  }
}

function mapQlikAppSummary(doc) {
  const rawName = doc?.qDocName?.trim() || doc?.qTitle?.trim()

  if (!rawName) {
    return null
  }

  return {
    id: doc.qDocId ?? rawName,
    name: rawName,
    title: doc.qTitle?.trim() || rawName.replace(/\.qvf$/i, ''),
    source: buildDesktopAppSource(rawName),
  }
}

function buildDesktopAppSource(appName) {
  try {
    const parsedEngineUrl = new URL(engineUrl)
    return `//${parsedEngineUrl.host}/app/${encodeURIComponent(appName)}`
  } catch {
    return `//localhost:4848/app/${encodeURIComponent(appName)}`
  }
}

function getAppName(appSource) {
  const trimmedSource = appSource.trim()

  if (trimmedSource.startsWith('//') || trimmedSource.includes('://')) {
    const normalizedUrl = trimmedSource.startsWith('//')
      ? `http:${trimmedSource}`
      : trimmedSource
    const parsedUrl = new URL(normalizedUrl)
    return decodeURIComponent(parsedUrl.pathname.split('/').filter(Boolean).at(-1) ?? '')
  }

  return trimmedSource
}

function getConnectionUrl(appSource) {
  const trimmedSource = appSource.trim()

  if (!trimmedSource.startsWith('//') && !trimmedSource.includes('://')) {
    return engineUrl
  }

  try {
    const normalizedUrl = trimmedSource.startsWith('//')
      ? `http:${trimmedSource}`
      : trimmedSource
    const parsedUrl = new URL(normalizedUrl)

    if (!/\/app\//i.test(parsedUrl.pathname)) {
      return engineUrl
    }

    const protocol = parsedUrl.protocol === 'https:' ? 'wss:' : 'ws:'
    const appPath = parsedUrl.pathname.startsWith('/app/')
      ? parsedUrl.pathname.slice('/app/'.length)
      : ''

    if (!appPath) {
      return engineUrl
    }

    return `${protocol}//${parsedUrl.host}/app/${encodeURI(decodeURIComponent(appPath))}`
  } catch {
    return engineUrl
  }
}

async function openQlikDocument(client, appName, options = {}) {
  try {
    const openDocument = await client.call(-1, 'OpenDoc', [appName])
    const appHandle = openDocument.qReturn?.qHandle

    if (typeof appHandle !== 'number') {
      throw new Error(`Unable to open Qlik app '${appName}'.`)
    }

    return appHandle
  } catch (error) {
    const isAlreadyOpenError =
      error instanceof Error && /OpenDoc:\s*App already open/i.test(error.message)

    if (options.isAppScopedConnection && isAlreadyOpenError) {
      return 1
    }

    throw error
  }
}

async function getLoadModelLayout(client, appHandle) {
  const loadModelObject = await client.call(appHandle, 'GetObject', ['LoadModel'])
  const loadModelHandle = loadModelObject.qReturn?.qHandle

  if (typeof loadModelHandle !== 'number') {
    throw new Error('Load model handle was not returned by Qlik.')
  }

  const loadModelLayout = await client.call(loadModelHandle, 'GetLayout', [])
  return loadModelLayout.qLayout ?? {}
}

async function getMeasureLayout(client, appHandle) {
  const measureList = await client.call(appHandle, 'CreateSessionObject', [measureListDefinition])
  const measureHandle = measureList.qReturn?.qHandle

  if (typeof measureHandle !== 'number') {
    throw new Error('Measure session object could not be created.')
  }

  const measureLayout = await client.call(measureHandle, 'GetLayout', [])
  return measureLayout.qLayout ?? {}
}

async function getScript(client, appHandle) {
  try {
    const scriptResult = await client.call(appHandle, 'GetScript', [])
    return scriptResult.qScript ?? null
  } catch {
    return null
  }
}

async function getSheetLayouts(client, appHandle, allInfos) {
  const sheetInfos = allInfos.filter((i) => i.qType === 'sheet')
  // objectId → { sheetId, sheetTitle, sheetOrdinal, bounds, cellType }
  const positionMap = new Map()

  for (let ord = 0; ord < sheetInfos.length; ord++) {
    const info = sheetInfos[ord]
    try {
      const ref    = await client.call(appHandle, 'GetObject', [info.qId])
      const handle = ref.qReturn?.qHandle
      if (typeof handle !== 'number') continue

      const layout      = await client.call(handle, 'GetLayout', [])
      const sheetLayout = layout.qLayout ?? {}

      const sheetTitle = sheetLayout.qMeta?.title
        ?? sheetLayout.title
        ?? `Sheet ${ord + 1}`

      // Qlik Sense returns sheet children in `cells[]`.
      // Older versions may use qChildList.qItems[].
      const cells = sheetLayout.cells
        ?? (sheetLayout.qChildList?.qItems ?? []).map((item) => ({
            name:   item.qInfo?.qId,
            type:   item.qInfo?.qType,
            bounds: item.qData?.bounds ?? item.qData?.cells?.[0]?.bounds ?? null,
          }))

      for (const cell of (cells ?? [])) {
        const objId = cell.name ?? cell.qInfo?.qId
        if (!objId) continue
        // First sheet that lists this object wins for position/page assignment
        if (!positionMap.has(objId)) {
          positionMap.set(objId, {
            sheetId:      info.qId,
            sheetTitle,
            sheetOrdinal: ord,
            bounds:       cell.bounds ?? null,
            cellType:     cell.type   ?? null,
          })
        }
      }
    } catch {
      // Skip unreadable sheets
    }
  }

  return positionMap
}

// Types that are structural Qlik objects, not visuals — skip without trying to map
const NON_VISUAL_TYPES = new Set([
  'sheet', 'bookmark', 'measure', 'dimension', 'masterobject',
  'story', 'slide', 'slideitem', 'snapshotlist', 'appprops',
  'measurelist', 'dimensionlist', 'fieldlist', 'variablemodel',
  // Internal/structural Qlik objects that are not user-created visuals —
  // previously these fell through to VisualTypeMapper as "unsupported" and
  // got a fake tableEx fallback container generated for them (an extra
  // visual with no real Qlik visual behind it).
  'LoadModel', 'singlepublic',
])

async function getVisuals(client, appHandle, allInfos) {
  const positionMap = await getSheetLayouts(client, appHandle, allInfos)

  // Work queue: ALL objects found in sheet cells (in sheet ordinal order),
  // plus any visual-type objects from allInfos that are not on any sheet.
  // We do NOT pre-filter by visualTypes — VisualTypeMapper decides at mapping time.
  const processedIds = new Set()
  const workQueue    = []

  const bySheet = [...positionMap.entries()]
    .sort((a, b) => (a[1].sheetOrdinal ?? 0) - (b[1].sheetOrdinal ?? 0))

  for (const [objId, sheetData] of bySheet) {
    processedIds.add(objId)
    workQueue.push({ qId: objId, sheetData })
  }

  // Fallback: known visual-type objects from allInfos not placed on any sheet
  for (const info of allInfos) {
    if (!processedIds.has(info.qId) && !NON_VISUAL_TYPES.has(info.qType)) {
      workQueue.push({ qId: info.qId, sheetData: null })
      processedIds.add(info.qId)
    }
  }

  const visuals = []

  for (const { qId, sheetData } of workQueue) {
    try {
      const objectRef    = await client.call(appHandle, 'GetObject', [qId])
      const objectHandle = objectRef.qReturn?.qHandle
      if (typeof objectHandle !== 'number') continue

      const [layout, visualProperties] = await Promise.all([
        client.call(objectHandle, 'GetLayout', []),
        client.call(objectHandle, 'GetProperties', []).catch(() => null),
      ])
      const visualLayout = layout.qLayout ?? {}
      const properties   = visualProperties?.qProp ?? null

      // Resolve the canonical type: allInfos entry is most reliable (set by Qlik engine),
      // fall back to what the object reports in its own layout, then the sheet cell type.
      const infoEntry = allInfos.find((i) => i.qId === qId)
      let qType     = infoEntry?.qType
        ?? visualLayout.qInfo?.qType
        ?? sheetData?.cellType
        ?? ''

      // Skip non-visual structural objects
      if (!qType || NON_VISUAL_TYPES.has(qType)) continue

      // Classic Qlik Sense area charts are NOT a distinct qType — the engine
      // reports them as qType:"linechart" with a separate property flag
      // (lineType:"area") that only GetProperties exposes. Reclassify here so
      // VisualTypeMapper (which maps "areachart" -> areaChart) sees the real
      // chart type instead of always mapping to lineChart.
      if (qType === 'linechart' && properties?.lineType === 'area') {
        console.log(`[getVisuals] Qlik visual type: area (object ${qId}, reported qType=linechart, lineType=area)`)
        qType = 'areachart'
      }

      let dimensions = []
      let measures   = []
      let dimensionFieldDefs = []
      let measureDefs = []

      const isFilterType = qType === 'filterpane'
        || qType === 'sn-filter-pane'
        || qType === 'listbox'
        || qType === 'currentselections'

      if (isFilterType) {
        const filterFields = await getFilterPaneFields(client, appHandle, objectHandle, visualLayout, properties)
        dimensions = filterFields.map((f) => f.title)
        dimensionFieldDefs = filterFields.map((f) => f.fieldDef)
      } else {
        const extracted = extractHypercubeFields(visualLayout, properties)
        dimensions         = extracted.dimensions
        measures           = extracted.measures
        dimensionFieldDefs = extracted.dimensionFieldDefs
        measureDefs        = extracted.measureDefs
      }

      visuals.push({
        id:           qId,
        type:         qType,
        title:        getVisualTitle(visualLayout),
        fields:       [...dimensions, ...measures],
        dimensions,
        measures,
        dimensionFieldDefs, // raw Qlik qFieldDefs per dimension, same order as `dimensions` — used for lineage-based table resolution
        measureDefs,        // [{title, qLibraryId, expression}] per measure, same order as `measures` — used for implicit-measure DAX generation
        json:         visualLayout,
        properties,
        sheetId:      sheetData?.sheetId      ?? null,
        sheetTitle:   sheetData?.sheetTitle   ?? null,
        sheetOrdinal: sheetData?.sheetOrdinal ?? 0,
        bounds:       sheetData?.bounds       ?? null,
      })
    } catch (error) {
      console.warn(`[getVisuals] skipped ${qId}:`, error instanceof Error ? error.message : error)
    }
  }

  return visuals
}

/**
 * @param {object} visualLayout  GetLayout().qLayout
 * @param {object|null} properties  GetProperties().qProp — carries the raw
 *   qDef.qDef expression text / qLibraryId that the layout alone doesn't expose.
 * @returns {{dimensions:string[], measures:string[], dimensionFieldDefs:string[], measureDefs:{title:string,qLibraryId:string|null,expression:string|null}[]}}
 */
function extractHypercubeFields(visualLayout, properties = null) {
  const cube = visualLayout.qHyperCube ?? {}
  const propDims = properties?.qHyperCubeDef?.qDimensions ?? []
  const propMsrs = properties?.qHyperCubeDef?.qMeasures ?? []

  const dimensionInfos = cube.qDimensionInfo ?? []
  const dimensions = dimensionInfos
    .map((d) => d.qFallbackTitle || (Array.isArray(d.qGroupFallbackTitles) ? d.qGroupFallbackTitles[0] : null))
    .filter(Boolean)
  // Raw field reference (e.g. "[Product.Name]" or "=Name") — positionally matched
  // to propDims since layout and property arrays share the same dimension order.
  // Falls back to the layout's own qGroupFieldDefs, then the display title, so a
  // field def is always available even when GetProperties failed for this object.
  const dimensionFieldDefs = dimensionInfos.map((d, i) => {
    const raw = propDims[i]?.qDef?.qFieldDefs?.[0]
      ?? (Array.isArray(d.qGroupFieldDefs) ? d.qGroupFieldDefs[0] : null)
      ?? d.qFallbackTitle
      ?? null
    return normalizeVisualFieldDef(raw)
  })

  const measureInfos = cube.qMeasureInfo ?? []
  const measures = measureInfos
    .map((m) => m.qFallbackTitle || (Array.isArray(m.qGroupFallbackTitles) ? m.qGroupFallbackTitles[0] : null))
    .filter(Boolean)
  const measureDefs = measureInfos.map((m, i) => ({
    title:      m.qFallbackTitle || (Array.isArray(m.qGroupFallbackTitles) ? m.qGroupFallbackTitles[0] : null) || '',
    qLibraryId: propMsrs[i]?.qLibraryId || null,
    // Inline/ad-hoc expression text (e.g. "Count(DISTINCT (ProductID))") — only
    // present when this measure is NOT a reference to a shared library measure.
    expression: !propMsrs[i]?.qLibraryId ? (propMsrs[i]?.qDef?.qDef ?? null) : null,
  }))

  return { dimensions, measures, dimensionFieldDefs, measureDefs }
}

/**
 * @param {object} layout  Already-fetched GetLayout().qLayout for this object
 *   (avoids a redundant GetLayout call — caller already has it).
 * @param {object|null} properties  Already-fetched GetProperties().qProp.
 * @returns {{title:string, fieldDef:string}[]}
 */
async function getFilterPaneFields(client, appHandle, objectHandle, layout, properties) {
  const fields = []
  const push = (title, fieldDef) => {
    const t = normalizeVisualFieldDef(title)
    const f = normalizeVisualFieldDef(fieldDef) ?? t
    if (t && !fields.some((x) => x.title === t)) fields.push({ title: t, fieldDef: f })
  }

  // Case 1: the object IS a standalone listbox (qType:"listbox") — it carries
  // its own single dimension directly on qListObject/qListObjectDef, NOT via
  // qChildList. Previously this case fell straight through to the "children"
  // logic below, found no children, and returned zero fields — producing a
  // slicer with no field binding at all (empty slicer in Power BI).
  const ownDimInfo = layout?.qListObject?.qDimensionInfo
  if (ownDimInfo) {
    const title    = ownDimInfo.qFallbackTitle
      ?? (Array.isArray(ownDimInfo.qGroupFallbackTitles) ? ownDimInfo.qGroupFallbackTitles[0] : null)
    const fieldDef = properties?.qListObjectDef?.qDef?.qFieldDefs?.[0]
      ?? (Array.isArray(ownDimInfo.qGroupFieldDefs) ? ownDimInfo.qGroupFieldDefs[0] : null)
      ?? title
    push(title, fieldDef)
  }

  // Case 2: filterpane CONTAINER — read child list boxes from qChildList.qItems.
  if (fields.length === 0) {
    try {
      const childItems = layout?.qChildList?.qItems ?? []
      for (const item of childItems) {
        const dimInfo = item.qData?.qListObject?.qDimensionInfo
        const title = dimInfo?.qFallbackTitle
          ?? (Array.isArray(dimInfo?.qGroupFallbackTitles) ? dimInfo.qGroupFallbackTitles[0] : null)
        const fieldDef = item.qData?.qListObjectDef?.qDef?.qFieldDefs?.[0]
          ?? (Array.isArray(dimInfo?.qGroupFieldDefs) ? dimInfo.qGroupFieldDefs[0] : null)
          ?? title
        if (title || fieldDef) push(title, fieldDef)
      }
    } catch {
      // Fall through to secondary method
    }
  }

  // Case 3: GetChildInfos → GetObject on each child (works for app-level children
  // not reflected in this object's own layout). Only run when nothing found yet.
  if (fields.length === 0) {
    const childInfoResult = await client.call(objectHandle, 'GetChildInfos', []).catch(() => null)
    const childInfos = collectChildInfos(childInfoResult)

    for (const childInfo of childInfos) {
      if (!childInfo?.qId) continue
      try {
        const childRef    = await client.call(appHandle, 'GetObject', [childInfo.qId])
        const childHandle = childRef.qReturn?.qHandle
        if (typeof childHandle !== 'number') continue

        const [childLayout, childProperties] = await Promise.all([
          client.call(childHandle, 'GetLayout', []).catch(() => null),
          client.call(childHandle, 'GetProperties', []).catch(() => null),
        ])
        const dimInfo  = childLayout?.qLayout?.qListObject?.qDimensionInfo
        const title    = dimInfo?.qFallbackTitle
          ?? (Array.isArray(dimInfo?.qGroupFallbackTitles) ? dimInfo.qGroupFallbackTitles[0] : null)
        const fieldDef = childProperties?.qProp?.qListObjectDef?.qDef?.qFieldDefs?.[0]
          ?? (Array.isArray(dimInfo?.qGroupFieldDefs) ? dimInfo.qGroupFieldDefs[0] : null)
          ?? title
        if (title || fieldDef) push(title, fieldDef)
      } catch {
        // Ignore individual child extraction failures
      }
    }
  }

  return fields
}

function collectChildInfos(payload, childInfos = []) {
  if (!payload || typeof payload !== 'object') {
    return childInfos
  }

  if (typeof payload.qId === 'string') {
    childInfos.push({
      qId: payload.qId,
      qType: typeof payload.qType === 'string' ? payload.qType : null,
    })
  }

  for (const value of Object.values(payload)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        collectChildInfos(item, childInfos)
      }
      continue
    }

    if (value && typeof value === 'object') {
      collectChildInfos(value, childInfos)
    }
  }

  return childInfos
}

function normalizeVisualFieldDef(fieldDef) {
  if (typeof fieldDef !== 'string') {
    return null
  }

  return fieldDef
    .trim()
    .replace(/^=/, '')
    .replace(/^\[(.*)\]$/, '$1')
    .trim() || null
}

function getVisualTitle(layout) {
  return (
    layout.title ??
    layout.qMeta?.title ??
    layout.qHyperCube?.qMeasureInfo?.[0]?.qFallbackTitle ??
    layout.qListObject?.qDimensionInfo?.qFallbackTitle ??
    null
  )
}

function mapTables(tables, script, tablesAndKeys) {
  const logicByTable = buildScriptLogicMap(script)
  const keyInfoByTable = tablesAndKeys?.keyInfoByTable ?? new Map()
  const rowCountByTable = tablesAndKeys?.rowCountByTable ?? new Map()

  return tables.map((table, index) => {
    const fields = table.fields ?? table.qFields ?? []
    const tableName =
      table.tableName ??
      table.tableAlias ??
      table.name ??
      table.qName ??
      `Table ${index + 1}`

    // GetTablesAndKeys reports the real row count across the FULL table, not
    // capped at any sample size — prefer it over LoadModel's noOfRows (which
    // this engine/app doesn't populate) so cardinality detection downstream
    // isn't stuck comparing two tables that both look "200 rows" because
    // that's just the sample-fetch cap.
    const realRowCount = rowCountByTable.get(tableName) ?? null
    const fieldKeyTypesMap = keyInfoByTable.get(tableName) ?? null
    // Plain object (not Map) so it survives JSON serialization on the
    // /api/qlik/metadata debug route as well as the in-process export path.
    const fieldKeyTypes = fieldKeyTypesMap
      ? Object.fromEntries([...fieldKeyTypesMap.entries()].map(([k, v]) => [k, v]))
      : null

    return {
      id: table.id ?? table.qId ?? `table-${index + 1}`,
      name: tableName,
      fieldCount: fields.length,
      rowCount: realRowCount ?? table.noOfRows ?? table.qNoOfRows ?? null,
      fields: fields
        .map((field) => field.name ?? field.qName ?? field.fieldName ?? null)
        .filter(Boolean),
      fieldKeyTypes,
      logic: logicByTable.get(normalizeScriptName(tableName)) ?? null,
      json: table,
    }
  })
}

/**
 * Qlik's own associative engine already classifies every field's key
 * strength across the FULL dataset (GetTablesAndKeys) — far more reliable
 * than inferring cardinality from a capped sample of rows. qKeyType is one
 * of NOT_KEY | ANY_KEY | PERFECT_KEY (PERFECT_KEY = every value in this
 * table is unique for this field, i.e. this is the "one" side of any
 * relationship that uses it). qk[] additionally lists Qlik's own detected
 * synthetic keys (shared field name spanning tables) for cross-checking.
 */
async function getTablesAndKeys(client, appHandle) {
  try {
    const result = await client.call(appHandle, 'GetTablesAndKeys', [
      { qcx: 10000, qcy: 10000 },
      { qcx: 10000, qcy: 10000 },
      0,
      true,
      false,
    ])

    const keyInfoByTable = new Map()
    const rowCountByTable = new Map()

    for (const t of result.qtr ?? []) {
      const tableName = t.qName
      if (!tableName) continue

      if (typeof t.qNoOfRows === 'number') {
        rowCountByTable.set(tableName, t.qNoOfRows)
      }

      const fieldMap = new Map()
      for (const f of t.qFields ?? []) {
        if (!f.qName) continue
        // qTags is Qlik's own authoritative field-type classification, computed
        // by scanning the FULL column (not a capped sample): $text/$ascii,
        // $numeric, $integer, $date, $timestamp. Needed for tables like
        // Calendar where a capped-sample value-sniffing heuristic misreads
        // date-typed fields (stored internally as serial numbers) as int64.
        fieldMap.set(f.qName, {
          keyType:  f.qKeyType ?? 'NOT_KEY',
          cardinal: f.qCardinal ?? null,
          tags:     Array.isArray(f.qTags) ? f.qTags : [],
        })
      }
      keyInfoByTable.set(tableName, fieldMap)
    }

    const syntheticKeys = (result.qk ?? []).map((k) => ({
      fields: k.qKeyFields ?? [],
      tables: k.qTables ?? [],
    }))

    return { keyInfoByTable, rowCountByTable, syntheticKeys }
  } catch (error) {
    console.warn(`[getTablesAndKeys] Failed to fetch Qlik key metadata: ${error instanceof Error ? error.message : error}`)
    return { keyInfoByTable: new Map(), rowCountByTable: new Map(), syntheticKeys: [] }
  }
}

async function enrichTablesWithData(client, appHandle, tables) {
  // Raised from 200: calculated reference tables with no live source
  // connection (e.g. a Calendar table) embed these rows directly in the
  // final M query, and 200 silently truncated a 1000+ row calendar to a
  // small fraction of its real dates. Live-connected tables never use this
  // sample for their actual M output (they pull from source), so raising it
  // only changes behavior for tables that actually need the extra rows.
  const maxRows = 2000
  // Qlik's engine returns qError 7009 ("too complex"/cell-limit) when a
  // SINGLE hypercube page requests too many rows across many dimensions at
  // once — confirmed live against this app's 9-dimension Calendar table:
  // 500 rows in one page succeeds, ~1000+ fails outright with 0 rows and no
  // exception thrown (the error lands in qHyperCube.qError, not a JSON-RPC
  // error). Fetch in safe-sized pages via GetHyperCubeData instead of one
  // large qInitialDataFetch.
  const PAGE_SIZE = 500
  const enrichedTables = []

  for (const table of tables) {
    if (!Array.isArray(table.fields) || table.fields.length === 0) {
      enrichedTables.push(table)
      continue
    }

    const qDimensions = table.fields.map((field) => ({
      qDef: {
        qFieldDefs: [field],
      },
      qNullSuppression: false,
    }))

    const fieldCount  = table.fields.length
    const targetRows  = Math.min(maxRows, table.rowCount ?? maxRows)
    const firstHeight = Math.min(PAGE_SIZE, targetRows)
    const hyperCubeDefinition = {
      qInfo: {
        qType: 'TableData',
      },
      qHyperCubeDef: {
        qDimensions,
        qMeasures: [
          {
            qDef: {
              qDef: '1',
            },
            qLibraryId: '',
            qLabel: 'RowIndex',
          },
        ],
        qInitialDataFetch: [
          {
            qTop: 0,
            qLeft: 0,
            qHeight: firstHeight,
            qWidth: fieldCount + 1,
          },
        ],
        qSuppressMissing: true,
      },
    }

    try {
      const createResult = await client.call(appHandle, 'CreateSessionObject', [hyperCubeDefinition])
      const sessionHandle = createResult.qReturn?.qHandle

      if (typeof sessionHandle !== 'number') {
        console.warn(
          `[enrichTablesWithData] CreateSessionObject returned no handle for table "${table.name}" — 0 rows (ROOT CAUSE F)`,
        )
        enrichedTables.push(table)
        continue
      }

      const layoutResult = await client.call(sessionHandle, 'GetLayout', [])
      const initialCube  = layoutResult.qLayout?.qHyperCube
      if (initialCube?.qError) {
        console.warn(`[enrichTablesWithData] qError on initial fetch for table "${table.name}": ${JSON.stringify(initialCube.qError)}`)
      }

      const matrixRows = []
      for (const page of initialCube?.qDataPages ?? []) {
        if (Array.isArray(page.qMatrix)) matrixRows.push(...page.qMatrix)
      }

      // Page in any remaining rows beyond the initial fetch, in PAGE_SIZE-row
      // chunks that stay under the engine's per-request limit.
      while (matrixRows.length < targetRows) {
        const height = Math.min(PAGE_SIZE, targetRows - matrixRows.length)
        try {
          const pageResult = await client.call(sessionHandle, 'GetHyperCubeData', [
            '/qHyperCubeDef',
            [{ qTop: matrixRows.length, qLeft: 0, qHeight: height, qWidth: fieldCount + 1 }],
          ])
          const pages = pageResult.qDataPages ?? []
          const before = matrixRows.length
          for (const page of pages) {
            if (Array.isArray(page.qMatrix) && page.qMatrix.length > 0) {
              matrixRows.push(...page.qMatrix)
            }
          }
          if (matrixRows.length === before) break // engine returned nothing more
        } catch (pageErr) {
          console.warn(
            `[enrichTablesWithData] Pagination fetch failed for table "${table.name}" at offset ${matrixRows.length}: ` +
            `${pageErr instanceof Error ? pageErr.message : pageErr}`,
          )
          break
        }
      }

      // Date/timestamp-tagged fields (e.g. "MonthYear") carry a qText that's
      // just a formatted rendering of their qNum serial (e.g. "Sept 2011"),
      // not a categorical label — that text must NOT override qNum below, or
      // the column stays typed dateTime while holding an unparsable string.
      const dateTaggedCols = table.fields.map((f) => {
        const tags = table.fieldKeyTypes?.[f]?.tags
        return Array.isArray(tags) && (tags.includes('$date') || tags.includes('$timestamp'))
      })

      const rows = matrixRows.map((matrixRow) => (
        Array.isArray(matrixRow)
          ? matrixRow.slice(0, fieldCount).map((cell, i) => {
              if (cell == null) return ''
              const n = cell.qNum
              const text = typeof cell.qText === 'string' ? cell.qText : ''
              // Qlik dual values whose label is genuinely textual (e.g. Month(OrderDate)
              // => qText:"Jan", qNum:1) must keep that label instead of being collapsed
              // to the number. Gated on qText containing letters AND the field not
              // being a date/timestamp so purely numeric/date-serial dual values
              // still fall through to the qNum preference below unaffected.
              if (!dateTaggedCols[i] && /[a-zA-Z]/.test(text)) return text
              // Qlik's null-number sentinel for non-numeric cells is ~9.97e35.
              // For cells with a real finite numeric value, prefer qNum over qText
              // so locale-formatted strings like "1,234.56" or "42.00" never reach
              // Table.TransformColumnTypes and cause M-query evaluation errors.
              if (
                typeof n === 'number' &&
                !Number.isNaN(n) &&
                isFinite(n) &&
                Math.abs(n) < 9.9e35
              ) {
                return String(n)
              }
              return text
            })
          : []
      ))

      await client.call(appHandle, 'DestroySessionObject', [sessionHandle]).catch(() => null)

      console.log(`[enrichTablesWithData] table="${table.name}" fetched ${rows.length} row(s) (target ${targetRows})`)

      // Dual-value fields kept as text labels above (e.g. Month -> "Jan") are
      // now string columns, so Power BI sorts them alphabetically by default.
      // Give each such column a hidden numeric "(Sort)" companion column
      // holding its original qNum (e.g. 1 for "Jan"), and record the mapping
      // in sortColumnMap so QlikToCanonicalMapper can wire up the model's
      // standard Sort-by-Column mechanism and restore natural ordering.
      const extraFields    = []
      const extraRowValues = rows.map(() => [])
      const sortColumnMap  = {}

      for (let i = 0; i < fieldCount; i += 1) {
        if (dateTaggedCols[i]) continue
        const hasAlpha = rows.some((r) => /[a-zA-Z]/.test(String(r?.[i] ?? '')))
        if (!hasAlpha) continue

        let sortFieldName = `${table.fields[i]} (Sort)`
        let suffix = 2
        while (table.fields.includes(sortFieldName) || extraFields.includes(sortFieldName)) {
          sortFieldName = `${table.fields[i]} (Sort ${suffix})`
          suffix += 1
        }

        const colIdx = extraFields.length
        extraFields.push(sortFieldName)
        matrixRows.forEach((matrixRow, rowIdx) => {
          const cell = Array.isArray(matrixRow) ? matrixRow[i] : null
          const n    = cell?.qNum
          extraRowValues[rowIdx][colIdx] =
            (typeof n === 'number' && !Number.isNaN(n) && isFinite(n) && Math.abs(n) < 9.9e35)
              ? String(Math.trunc(n))
              : ''
        })
        sortColumnMap[table.fields[i]] = sortFieldName
      }

      const finalFields = [...table.fields, ...extraFields]
      const finalRows    = rows.map((r, idx) => [...r, ...extraRowValues[idx]])

      enrichedTables.push({
        ...table,
        fields:      finalFields,
        rows:        finalRows,
        columnTypes: inferColumnTypes(finalRows, finalFields.length),
        sortColumnMap,
      })
    } catch (err) {
      console.error(
        `[enrichTablesWithData] Row extraction FAILED for table "${table.name}" — ` +
        `table will have 0 rows in model.bim (ROOT CAUSE F). ` +
        `Error: ${err?.message ?? err}`,
      )
      enrichedTables.push(table)
    }
  }

  return enrichedTables
}

function inferColumnTypes(rows, fieldCount) {
  const inferredTypes = Array.from({ length: fieldCount }, () => 'string')

  for (let columnIndex = 0; columnIndex < fieldCount; columnIndex += 1) {
    let sawNumber = false
    let sawInteger = false
    let sawBoolean = false
    let sawDate = false
    let sawString = false

    for (const row of rows) {
      const rawValue = row?.[columnIndex]
      if (rawValue == null) {
        continue
      }

      const value = String(rawValue).trim()
      if (value === '') {
        continue
      }

      if (/^(true|false)$/i.test(value)) {
        sawBoolean = true
        continue
      }

      const integerMatch = /^[+-]?\d+$/
      if (integerMatch.test(value)) {
        sawInteger = true
        continue
      }

      const numberValue = Number(value.replace(/,/g, ''))
      if (!Number.isNaN(numberValue) && /[0-9]/.test(value)) {
        sawNumber = true
        continue
      }

      const dateValue = Date.parse(value)
      if (!Number.isNaN(dateValue)) {
        sawDate = true
        continue
      }

      sawString = true
      break
    }

    if (sawString) {
      inferredTypes[columnIndex] = 'string'
    } else if (sawDate && !sawNumber && !sawInteger && !sawBoolean) {
      inferredTypes[columnIndex] = 'datetime'
    } else if (sawNumber) {
      inferredTypes[columnIndex] = 'double'
    } else if (sawInteger) {
      inferredTypes[columnIndex] = 'int64'
    } else if (sawBoolean) {
      inferredTypes[columnIndex] = 'bool'
    }
  }

  return inferredTypes
}

function buildScriptLogicMap(script) {
  const logicByTable = new Map()

  if (typeof script !== 'string' || script.trim() === '') {
    return logicByTable
  }

  const blockPattern = /^\s*([^\r\n:]+)\s*:\s*(?:\r?\n)?([\s\S]*?)(?=^\s*[^\r\n:]+\s*:\s*(?:\r?\n)?|(?![\s\S]))/gm
  const renamePattern = /RENAME\s+TABLE\s+\[?([^\]\r\n]+)\]?\s+TO\s+\[?([^\]\r\n]+)\]?\s*;/gi
  const renamedTables = new Map()

  for (const renameMatch of script.matchAll(renamePattern)) {
    const currentName = renameMatch[1]?.trim()
    const finalName = renameMatch[2]?.trim()

    if (!currentName || !finalName) {
      continue
    }

    renamedTables.set(normalizeScriptName(currentName), normalizeScriptName(finalName))
  }

  // Track every `LIB CONNECT TO '<name>'` / `CONNECT TO [name];` statement with its
  // position in the script. Qlik applies a CONNECT statement to every LOAD/SELECT
  // block that follows it until the next CONNECT statement, so the correct source
  // connection for a given table block is whichever CONNECT occurred most recently
  // before that block started. This is captured here (not per-block) because the
  // CONNECT statement itself is not inside any `[TableName]:` block and would
  // otherwise be silently dropped, leaving downstream M generation with no way to
  // know which real data-source system a table actually came from.
  const connectPattern = /^\s*(?:LIB\s+)?CONNECT\s+TO\s+\[?([^\];\r\n]+?)\]?\s*(?:\(([^)]*)\))?\s*;/gim
  const connections = []
  for (const connMatch of script.matchAll(connectPattern)) {
    // Strip a single layer of surrounding quotes ('name' or "name") — Qlik always
    // quotes the connection name, and re-quoting it later (LIB CONNECT TO '${name}')
    // would otherwise double the quotes and break downstream parsing.
    const rawConnName = connMatch[1]?.trim() ?? ''
    const unquoted = rawConnName.replace(/^'([^']*)'$/, '$1').replace(/^"([^"]*)"$/, '$1')
    connections.push({ index: connMatch.index ?? 0, name: unquoted })
  }

  function connectionForOffset(offset) {
    let active = null
    for (const conn of connections) {
      if (conn.index <= offset) {
        active = conn
      } else {
        break
      }
    }
    return active
  }

  for (const match of script.matchAll(blockPattern)) {
    const rawName = match[1]?.trim()
    const rawLogic = match[2]?.trim()

    if (!rawName || !rawLogic) {
      continue
    }

    if (!/(load|select|sql|resident|inline|mapping|concatenate|noconcatenate|join|keep|let|set)/i.test(rawLogic)) {
      continue
    }

    // Prepend the real Qlik data-connection statement (if any applies to this block)
    // so table.sourceScript carries the actual source system, not just the SELECT.
    const activeConnection = connectionForOffset(match.index ?? 0)
    const logicWithConnection = activeConnection
      ? `LIB CONNECT TO '${activeConnection.name}';\n\n${rawLogic}`
      : rawLogic

    const normalizedName = normalizeScriptName(rawName)
    addLogicBlock(logicByTable, normalizedName, logicWithConnection)

    const renamedTarget = renamedTables.get(normalizedName)

    if (renamedTarget) {
      addLogicBlock(logicByTable, renamedTarget, logicWithConnection)
    }
  }

  return logicByTable
}

function addLogicBlock(logicByTable, tableName, rawLogic) {
  const existingLogic = logicByTable.get(tableName)

  if (!existingLogic) {
    logicByTable.set(tableName, rawLogic)
    return
  }

  if (existingLogic.includes(rawLogic)) {
    return
  }

  logicByTable.set(tableName, `${existingLogic}\n\n${rawLogic}`)
}

function normalizeScriptName(value) {
  return String(value)
    .replace(/[\[\]'`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

function mapRelationships(associations, tables) {
  const mappedTables = mapTables(tables)

  return Object.entries(associations).map(([fieldName, links], index) => {
    const exactMatches = mappedTables.filter((table) => table.fields.includes(fieldName))
    const compositeParts = fieldName
      .split('-')
      .map((part) => part.trim())
      .filter(Boolean)

    const fallbackMatches =
      exactMatches.length > 0
        ? []
        : mappedTables.filter((table) =>
            compositeParts.some((part) => table.fields.includes(part)),
          )

    return {
      id: `relationship-${index + 1}`,
      tables: (exactMatches.length > 0 ? exactMatches : fallbackMatches).map((table) => table.name),
      fields: [fieldName],
      json: {
        fieldName,
        links,
      },
    }
  })
}

async function getMeasures(client, appHandle, items) {
  const measures = []

  for (const [index, item] of items.entries()) {
    const measureId = item.qInfo?.qId ?? `measure-${index + 1}`

    try {
      const measureRef = await client.call(appHandle, 'GetMeasure', [measureId])
      const measureHandle = measureRef.qReturn?.qHandle

      if (typeof measureHandle !== 'number') {
        measures.push(mapMeasure(item, null, null, index))
        continue
      }

      const [layout, properties] = await Promise.all([
        client.call(measureHandle, 'GetLayout', []),
        client.call(measureHandle, 'GetProperties', []),
      ])

      measures.push(mapMeasure(item, layout.qLayout ?? null, properties.qProp ?? null, index))
    } catch {
      measures.push(mapMeasure(item, null, null, index))
    }
  }

  return measures
}

function mapMeasure(item, layout, properties, index) {
  const expression =
    layout?.qMeasure?.qDef ??
    properties?.qMeasure?.qDef ??
    item.qData?.measure ??
    item.qMeta?.measure ??
    ''
  const title =
    layout?.qMeta?.title ??
    properties?.qMetaDef?.title ??
    item.qMeta?.title ??
    item.qData?.title ??
    `Measure ${index + 1}`

  return {
    id: item.qInfo?.qId ?? `measure-${index + 1}`,
    title,
    expression,
    daxExpression: null,
    daxTranslationSource: null,
    tags:
      layout?.qMeta?.tags ??
      properties?.qMetaDef?.tags ??
      item.qMeta?.tags ??
      item.qData?.tags ??
      [],
    json: {
      ...item,
      layout,
      properties,
    },
  }
}

function buildMeasureModelContext(tables) {
  return tables.map((table, index) => ({
    name:
      table.tableName ??
      table.tableAlias ??
      table.name ??
      table.qName ??
      `Table ${index + 1}`,
    // `metadata.tables[].fields` is an array of plain field-name strings (see
    // mapTables), but older callers passed field *objects*. Handle both so the
    // AI always receives the real column list — otherwise it gets an empty
    // schema and has to guess which table a shared field belongs to.
    fields: (table.fields ?? table.qFields ?? [])
      .map((field) =>
        typeof field === 'string'
          ? field
          : field?.name ?? field?.qName ?? field?.fieldName ?? null,
      )
      .filter(Boolean),
  }))
}

async function translateQlikExpressionToDax({ expression, title, modelContext }) {
  if (!isAiTranslationConfigured()) {
    return {
      daxExpression: null,
      source: 'ai-unavailable',
    }
  }

  const cacheKey = JSON.stringify({ title, expression, modelContext })
  await ensureDaxTranslationCacheLoaded()

  if (daxTranslationCache.has(cacheKey)) {
    return daxTranslationCache.get(cacheKey)
  }

  try {
    const aiTranslation = await requestAiDaxTranslation({
      expression,
      title,
      modelContext,
    })

    const finalTranslation = {
      daxExpression: aiTranslation,
      source: 'ai',
    }
    daxTranslationCache.set(cacheKey, finalTranslation)
    await persistDaxTranslationCache()
    return finalTranslation
  } catch (error) {
    console.warn(
      `AI DAX translation failed for '${title}': ${error instanceof Error ? error.message : 'Unknown error'}`,
    )

    return {
      daxExpression: null,
      source: isRateLimitedAiError(error) ? 'ai-rate-limited' : 'ai-failed',
    }
  }
}

function isAiTranslationConfigured() {
  return aiApiKey !== '' && aiModel !== ''
}

function isEnvFlagEnabled(value) {
  return typeof value === 'string' && /^(1|true|yes|on)$/i.test(value.trim())
}

function isRateLimitedAiError(error) {
  return error instanceof Error && /\b429\b|too many requests/i.test(error.message)
}

async function ensureDaxTranslationCacheLoaded() {
  if (daxTranslationCacheLoaded) {
    return
  }

  daxTranslationCacheLoaded = true

  try {
    const fileContent = await fs.readFile(daxTranslationCacheFilePath, 'utf8')
    const parsedEntries = JSON.parse(fileContent)

    if (!Array.isArray(parsedEntries)) {
      return
    }

    for (const entry of parsedEntries) {
      const cacheKey = typeof entry?.cacheKey === 'string' ? entry.cacheKey : null
      const daxExpression = typeof entry?.daxExpression === 'string' ? entry.daxExpression : null
      const source = entry?.source === 'ai' ? 'ai' : null

      if (!cacheKey || !daxExpression || !source) {
        continue
      }

      daxTranslationCache.set(cacheKey, {
        // Heal any cache entries that were persisted before the assignment-prefix
        // fix (e.g. "Total Orders = COUNT(...)"), so already-cached measures don't
        // keep producing invalid DAX on re-export.
        daxExpression: stripDaxAssignmentPrefix(daxExpression),
        source,
      })
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      console.warn(`Unable to load DAX translation cache: ${error instanceof Error ? error.message : 'Unknown error'}`)
    }
  }
}

async function persistDaxTranslationCache() {
  const serializableEntries = []

  for (const [cacheKey, translation] of daxTranslationCache.entries()) {
    if (translation?.source !== 'ai' || typeof translation?.daxExpression !== 'string') {
      continue
    }

    serializableEntries.push({
      cacheKey,
      daxExpression: translation.daxExpression,
      source: translation.source,
    })
  }

  await fs.mkdir(path.dirname(daxTranslationCacheFilePath), { recursive: true })
  await fs.writeFile(daxTranslationCacheFilePath, JSON.stringify(serializableEntries, null, 2), 'utf8')
}

async function requestAiDaxTranslation({ expression, title, modelContext }) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), aiTranslationTimeoutMs)

  try {
    const response = await fetch(`${aiBaseUrl}/inference/chat/completions`, {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aiApiKey}`,
        'X-GitHub-Api-Version': aiApiVersion,
      },
      body: JSON.stringify({
        model: aiModel,
        temperature: 0,
        messages: [
          {
            role: 'system',
            content:
              'You convert Qlik measure expressions into valid Power BI DAX measure expressions. Return JSON only with one property: {"dax":"..."}. Do not include markdown fences or explanations. Preserve business meaning, prefer syntactically valid DAX, and use the provided model schema when deciding table or column references.',
          },
          {
            role: 'user',
            content: JSON.stringify({
              measureTitle: title,
              qlikExpression: expression,
              modelSchema: modelContext,
              instructions: [
                'Return only JSON.',
                'If the Qlik expression is ambiguous, still return your best valid DAX attempt.',
                'Output only the DAX expression body, not commentary.',
              ],
            }),
          },
        ],
      }),
      signal: controller.signal,
    })

    if (!response.ok) {
      const errorBody = await response.text().catch(() => '')
      throw new Error(`AI API request failed with ${response.status}: ${errorBody || response.statusText}`)
    }

    const payload = await response.json()
    const aiContent = payload?.choices?.[0]?.message?.content
    const dax = extractDaxFromAiContent(aiContent)

    if (!dax) {
      throw new Error('AI response did not include a dax value.')
    }

    return dax
  } finally {
    clearTimeout(timeout)
  }
}

function extractDaxFromAiContent(content) {
  if (typeof content !== 'string' || content.trim() === '') {
    return null
  }

  const normalizedContent = content
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')

  try {
    const parsed = JSON.parse(normalizedContent)
    return typeof parsed?.dax === 'string' && parsed.dax.trim() !== ''
      ? stripDaxAssignmentPrefix(parsed.dax.trim())
      : null
  } catch {
    return null
  }
}

/**
 * The AI model is asked for the DAX expression *body* only, but it sometimes
 * returns a full measure definition instead — e.g. `Total Orders = COUNT(Sales…)`.
 * A Power BI measure's `expression` must hold only the body; a leading
 * "<MeasureName> =" makes the DAX invalid and surfaces in Power BI as
 * "Parameter is not the correct type." plus cascading "Cannot find name '…'"
 * errors, and the measure returns wrong/blank values. Strip a single leading
 * "<name> =" assignment where <name> is a plain, 'quoted', "quoted" or
 * [bracketed] identifier and the "=" is a real assignment (not "==", ">=", "<=").
 */
function stripDaxAssignmentPrefix(dax) {
  if (typeof dax !== 'string') {
    return dax
  }

  const match = dax.match(
    /^\s*(?:'[^']*'|"[^"]*"|\[[^\]]*\]|[A-Za-z_][A-Za-z0-9_ ]*)\s*=(?![=<>])\s*([\s\S]+)$/,
  )

  if (match && match[1].trim() !== '') {
    return match[1].trim()
  }

  return dax
}

function removeTrailingSlash(value) {
  return value.replace(/\/+$/, '')
}

async function createRpcClient(url) {
  if (typeof WebSocket === 'undefined') {
    throw new Error('WebSocket is not available in the current Node.js runtime.')
  }

  const socket = new WebSocket(url)
  const pending = new Map()
  let nextId = 0

  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data)

    if (!message.id || !pending.has(message.id)) {
      return
    }

    const request = pending.get(message.id)
    pending.delete(message.id)

    if (message.error) {
      request.reject(
        new Error(`${request.method}: ${message.error.message ?? JSON.stringify(message.error)}`),
      )
      return
    }

    request.resolve(message.result)
  })

  return await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error(`Timed out connecting to Qlik engine at ${url}.`))
      try {
        socket.close()
      } catch {
        // Ignore close errors during timeout handling.
      }
    }, 5000)

    socket.addEventListener('open', () => {
      clearTimeout(timeout)
      resolve({
        call(handle, method, params = []) {
          return new Promise((resolveCall, rejectCall) => {
            const id = ++nextId
            pending.set(id, { resolve: resolveCall, reject: rejectCall, method })
            socket.send(JSON.stringify({ jsonrpc: '2.0', id, handle, method, params }))
          })
        },
        close() {
          if (
            socket.readyState === WebSocket.OPEN ||
            socket.readyState === WebSocket.CONNECTING
          ) {
            socket.close()
          }
        },
      })
    })

    socket.addEventListener('error', () => {
      clearTimeout(timeout)
      reject(new Error(`Unable to connect to the Qlik engine at ${url}.`))
    })
  })
}
