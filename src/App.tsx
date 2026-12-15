import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useAppState } from './context/AppState'
import {
  BarChart3,
  Bell,
  CalendarDays,
  ChevronDown,
  Copy,
  Database,
  Download,
  FileCode2,
  FileJson2,
  Image as ImageIcon,
  Link2,
  Layers,
  RefreshCw,
  Sigma,
  X,
} from 'lucide-react'
import * as XLSX from 'xlsx'
import {
  fetchDaxTranslation,
  fetchQlikApps,
  fetchQlikMetadata,
  type DaxTranslationResponse,
  type MeasureModelContext,
  type QlikAppSummary,
  type QlikMeasure,
  type QlikMetadata,
  type QlikRelationship,
  type QlikTable,
  type QlikVisual,
} from './lib/qlikApi'

const storedAppSourceKey = 'qlik-metadata-app-source'
const fallbackAppSource = getFallbackAppSource()
const appDisplayTitle = 'Qlik Sense Metadata Analyzer'

const quickAccessButtons = [
  { id: 'tables', label: 'Tables', icon: Database },
  { id: 'power-query', label: 'Load Script', icon: FileCode2 },
  { id: 'relationships', label: 'Relationships', icon: Link2 },
  { id: 'measures', label: 'Measures', icon: Sigma },
  { id: 'visuals', label: 'Visuals', icon: BarChart3 },
] as const

type SectionId = (typeof quickAccessButtons)[number]['id']
type ExportRow = Record<string, string | number | null>
type SectionContent = {
  title: string
  jsonTitle: string
  jsonPayload: unknown
  count: number
  description: string
  content: ReactNode
  exportRows: ExportRow[]
}

type ModalContent = {
  title: string
  content: string
}

function QlikLogoMark() {
  return (
    <svg className="qlik-logo-mark" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <circle cx="16" cy="16" r="10" fill="none" stroke="#00a84f" strokeWidth="5" />
      <circle cx="16" cy="16" r="4" fill="#5f636b" />
      <path d="M23.8 23.8L28 28" fill="none" stroke="#00a84f" strokeWidth="5" strokeLinecap="round" />
    </svg>
  )
}

function PowerBiIcon() {
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true" focusable="false" className="power-bi-icon">
      <rect x="10" y="16" width="10" height="32" rx="3" fill="#f2c811" />
      <rect x="26" y="10" width="10" height="38" rx="3" fill="#f2c811" />
      <rect x="42" y="6" width="10" height="42" rx="3" fill="#f2c811" />
      <path d="M10 48L54 48" stroke="#000" strokeWidth="4" strokeLinecap="round" />
    </svg>
  )
}

/**
 * Rasterize an SVG data URL to a PNG data URL using an offscreen canvas.
 * Power BI Desktop only renders raster page backgrounds, so SVG layout images
 * must be converted before they can be used as the canvas background.
 */
function rasterizeSvgToPng(svgDataUrl: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      const width = img.naturalWidth || 1280
      const height = img.naturalHeight || 720
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        reject(new Error('Canvas 2D context unavailable'))
        return
      }
      ctx.drawImage(img, 0, 0, width, height)
      resolve(canvas.toDataURL('image/png'))
    }
    img.onerror = () => reject(new Error('Failed to load SVG for rasterization'))
    img.src = svgDataUrl
  })
}

function App() {
  const initialAppSource = getAppSource()
  const [qlikAppSource, setQlikAppSource] = useState(initialAppSource)
  const [metadata, setMetadata] = useState<QlikMetadata | null>(null)
  const { dispatch } = useAppState()
  const [measureTranslations, setMeasureTranslations] = useState<Record<string, DaxTranslationResponse>>({})
  const measureTranslationsRef = useRef<Record<string, DaxTranslationResponse>>({})
  const reportDropdownRef = useRef<HTMLDivElement | null>(null)
  const [availableApps, setAvailableApps] = useState<QlikAppSummary[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const [isRefreshingApps, setIsRefreshingApps] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [jsonModal, setJsonModal] = useState<ModalContent | null>(null)
  const [copyState, setCopyState] = useState<'idle' | 'done'>('idle')
  const [activeSection, setActiveSection] = useState<SectionId>('tables')
  const [isReportMenuOpen, setIsReportMenuOpen] = useState(false)
  const [isExportingPbip, setIsExportingPbip] = useState(false)
  const [backgroundImage, setBackgroundImage] = useState<{ name: string; dataUrl: string } | null>(null)


  async function loadMetadata(appSource = qlikAppSource) {
    setIsLoading(true)
    setError(null)

    try {
      const nextMetadata = await fetchQlikMetadata(appSource)
      setMetadata(nextMetadata)
      try {
        dispatch({ type: 'SET_PARSED_METADATA', payload: [{ type: 'api', name: nextMetadata.app?.source ?? 'api', payload: nextMetadata }] })
        dispatch({ type: 'SET_STEP', payload: 'analyze' })
      } catch {
        // ignore if dispatch unavailable
      }
      setMeasureTranslations({})
      measureTranslationsRef.current = {}

      const availableApps = nextMetadata.availableApps ?? []

      if (availableApps.length > 0) {
        setAvailableApps(availableApps)

        if (!appSource || !availableApps.some((app) => app.source === appSource)) {
          const firstAppSource = availableApps[0]?.source ?? ''
          if (firstAppSource && firstAppSource !== appSource) {
            setQlikAppSource(firstAppSource)
            storeAppSource(firstAppSource)
            const nextUrl = new URL(window.location.href)
            nextUrl.searchParams.set('app', firstAppSource)
            window.history.replaceState({}, '', nextUrl)
          }
        }
      } else {
        await loadAvailableApps()
      }
    } catch (loadError) {
      const message = loadError instanceof Error ? loadError.message : String(loadError)
      if (/OpenDoc:\s*App not found/i.test(message) || /App not found/i.test(message)) {
        const apps = await fetchQlikApps().catch(() => [])
        if (apps.length > 0) {
          await handleReportSelection(apps[0].source)
          return
        }
      }

      setError(message || 'Unable to connect to Qlik.')
    } finally {
      setIsLoading(false)
    }
  }

  async function loadAvailableApps() {
    setIsRefreshingApps(true)

    try {
      const apps = await fetchQlikApps()
      setAvailableApps(apps)
    } catch {
      setAvailableApps([])
    } finally {
      setIsRefreshingApps(false)
    }
  }

  async function openJsonModal(title: string, payload: unknown, options?: { rawText?: boolean }) {

    setCopyState('idle')
    setJsonModal({
      title,
      content: options?.rawText
        ? String(payload ?? '')
        : JSON.stringify(payload, null, 2),
    })
  }

  async function copyJson() {

    if (!jsonModal) {
      return
    }

    await navigator.clipboard.writeText(jsonModal.content)
    setCopyState('done')
  }

  function downloadSectionAsExcel(sectionContent: SectionContent) {
    if (sectionContent.exportRows.length === 0) {
      return
    }

    try {
      const workbook = XLSX.utils.book_new()
      const worksheet = XLSX.utils.json_to_sheet(sectionContent.exportRows)
      const appTitle = metadata?.app.title ?? metadata?.app.name ?? appDisplayTitle

      XLSX.utils.book_append_sheet(workbook, worksheet, sectionContent.title.slice(0, 31))
      XLSX.writeFile(workbook, buildExportFileName(appTitle, sectionContent.title))
    } catch (exportError) {
      setError(exportError instanceof Error ? exportError.message : 'Unable to export the current section.')
    }
  }

  async function downloadSectionAsPbip(sectionId: SectionId) {
    if (!metadata) {
      return
    }

    const hasRows = activeSectionContent.exportRows.length > 0
    const hasScript = (metadata.raw.script?.trim()?.length ?? 0) > 0



    if (sectionId === 'power-query') {
      if (!hasScript) return
    } else {
      if (!hasRows) return
    }

    setIsExportingPbip(true)
    setError(null)

    try {
      const { exportQlikSectionAsPbip } = await import('./lib/qlikApi')
      const pbipBlob = await exportQlikSectionAsPbip({
        appSource: qlikAppSource,
        sectionId,
        backgroundImage,
      })

      const appTitle = metadata.app.title ?? metadata.app.name ?? appDisplayTitle
      const fileName = buildPbipFileName(appTitle)

      const url = URL.createObjectURL(pbipBlob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = fileName
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(url)
    } catch (exportError) {
      setError(
        exportError instanceof Error
          ? exportError.message
          : 'Unable to export the current section as PBIP.',
      )
    } finally {
      setIsExportingPbip(false)
    }
  }

  function handleBackgroundImageSelect(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) {
      return
    }

    const reader = new FileReader()
    reader.onload = async () => {
      if (typeof reader.result !== 'string') {
        return
      }

      // Power BI Desktop cannot render SVG as a page background image (only
      // raster formats: PNG/JPG/GIF/BMP). Rasterize any SVG to PNG in the
      // browser before sending, otherwise the layout image is silently ignored
      // as the canvas background.
      const isSvg =
        file.type === 'image/svg+xml' || /\.svg$/i.test(file.name)

      if (isSvg) {
        try {
          const png = await rasterizeSvgToPng(reader.result)
          setBackgroundImage({ name: file.name.replace(/\.svg$/i, '.png'), dataUrl: png })
          return
        } catch {
          // Fall through to storing the original if rasterization fails.
        }
      }

      setBackgroundImage({ name: file.name, dataUrl: reader.result })
    }
    reader.readAsDataURL(file)
  }

  useEffect(() => {
    void loadMetadata()
  }, [])

  useEffect(() => {
    measureTranslationsRef.current = measureTranslations
  }, [measureTranslations])

  useEffect(() => {
    if (!isReportMenuOpen) {
      return
    }

    function handlePointerDown(event: MouseEvent) {
      if (!reportDropdownRef.current?.contains(event.target as Node)) {
        setIsReportMenuOpen(false)
      }
    }

    function handleEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setIsReportMenuOpen(false)
      }
    }

    window.addEventListener('mousedown', handlePointerDown)
    window.addEventListener('keydown', handleEscape)

    return () => {
      window.removeEventListener('mousedown', handlePointerDown)
      window.removeEventListener('keydown', handleEscape)
    }
  }, [isReportMenuOpen])

  useEffect(() => {
    if (activeSection !== 'measures' || !metadata || metadata.measures.length === 0) {
      return
    }

    const currentMetadata = metadata
    const modelContext = buildMeasureModelContextFromTables(currentMetadata.tables)
    let isCancelled = false

    async function loadMeasureTranslations() {
      for (const measure of currentMetadata.measures) {
        const expression = measure.expression?.trim()
        const existingTranslation = measureTranslationsRef.current[measure.id]

        if (!expression || isMeasureTranslationResolved(measure, existingTranslation)) {
          continue
        }

        const loadingTranslation = {
          daxExpression: null,
          source: 'loading' as const,
        }
        measureTranslationsRef.current = {
          ...measureTranslationsRef.current,
          [measure.id]: loadingTranslation,
        }
        setMeasureTranslations((current) => ({
          ...current,
          [measure.id]: loadingTranslation,
        }))

        try {
          const translation = await fetchDaxTranslation(measure.title, expression, modelContext)

          if (isCancelled) {
            return
          }

          measureTranslationsRef.current = {
            ...measureTranslationsRef.current,
            [measure.id]: translation,
          }
          setMeasureTranslations((current) => ({
            ...current,
            [measure.id]: translation,
          }))
        } catch {
          if (isCancelled) {
            return
          }

          const failedTranslation = {
            daxExpression: null,
            source: 'ai-failed' as const,
          }

          measureTranslationsRef.current = {
            ...measureTranslationsRef.current,
            [measure.id]: failedTranslation,
          }
          setMeasureTranslations((current) => ({
            ...current,
            [measure.id]: failedTranslation,
          }))
        }
      }
    }

    void loadMeasureTranslations()

    return () => {
      isCancelled = true
    }
  }, [activeSection, metadata])

  async function handleAppSourceChange(nextAppSource: string) {
    setQlikAppSource(nextAppSource)
    storeAppSource(nextAppSource)

    const nextUrl = new URL(window.location.href)
    nextUrl.searchParams.set('app', nextAppSource)
    window.history.replaceState({}, '', nextUrl)

    await loadMetadata(nextAppSource)
  }

  async function handleReportSelection(nextAppSource: string) {
    const normalizedAppSource = nextAppSource.trim()

    if (!normalizedAppSource) {
      return
    }

    setIsReportMenuOpen(false)
    await handleAppSourceChange(normalizedAppSource)
  }

  async function handleRefreshApps() {
    await loadAvailableApps()
  }

  const overviewCards = [
    {
      title: 'Available Tables',
      value: String(metadata?.summary.tables ?? 0),
      note: 'Inspect source tables, fields, and load structure.',
      icon: Database,
    },
    {
      title: 'Relationships',
      value: String(metadata?.summary.relationships ?? 0),
      note: 'Follow associations and lineage between tables.',
      icon: Link2,
    },
    {
      title: 'Measures',
      value: String(metadata?.summary.measures ?? 0),
      note: 'Review master measures and reusable expressions.',
      icon: Sigma,
    },
    {
      title: 'Visuals',
      value: String(metadata?.summary.visuals ?? 0),
      note: 'Track charts, KPIs, filters, and sheet objects.',
      icon: BarChart3,
    },
  ] as const

  const resolvedMetadata = hydrateMeasuresWithTranslations(metadata, measureTranslations)
  const activeSectionContent = getSectionContent(

    activeSection,
    resolvedMetadata,
    (title, content) => void openJsonModal(title, content, { rawText: true }),
  )
  const reportOptions = getReportOptions(availableApps, metadata)
  const selectedReportSource = getSelectedReportSource(reportOptions, qlikAppSource)
  const selectedReportTitle = reportOptions.find((report) => report.source === selectedReportSource)?.title
    ?? metadata?.app.title
    ?? metadata?.app.name
    ?? 'Loading report...'

  return (
    <main className="page-shell">
      <section className="report-header">
        <aside className="report-header-sidebar">
          <div className="report-header-copy">
            <div className="brand-lockup">
              <div className="qlik-wordmark" aria-hidden="true">
                <span className="qlik-wordmark-text">Qlik</span>
                <QlikLogoMark />
              </div>
              <p className="eyebrow">{appDisplayTitle}</p>
            </div>
            <p className="hero-copy-subtitle">
              Explore Qlik app metadata, model structure, measures, and visuals before exporting everything to Power BI.
            </p>
            <div className="report-status-row">
              <div className="report-status-pill">
                <Bell size={16} />
                <span>{metadata ? 'Connected to Qlik' : 'Connecting to Qlik...'}</span>
              </div>
              <div className="report-status-pill">
                <Layers size={16} />
                <span>{activeSectionContent.title}</span>
              </div>
              <div className="report-status-pill">
                <CalendarDays size={16} />
                <span>{isRefreshingApps ? 'Refreshing apps' : 'Ready to export'}</span>
              </div>
            </div>
          </div>
        </aside>

        <div className="report-header-main">
          <div className="report-header-support">
          <div className="report-meta-grid" aria-label="Report details">
            <div className="report-meta-card">
              <span>Report name</span>
              <div className="report-select-row">
                {reportOptions.length > 0 ? (
                  <div className="report-select-shell" ref={reportDropdownRef}>
                    <div className="report-select-copy">
                      <span className="report-select-kicker">Choose Report</span>
                      <button
                        type="button"
                        className="report-select-trigger"
                        onClick={() => setIsReportMenuOpen((current) => !current)}
                        aria-label="Select Qlik report"
                        aria-haspopup="listbox"
                        
                        disabled={isLoading}
                      >
                        <span className="report-select-value">{selectedReportTitle}</span>
                      </button>
                    </div>
                    <span
                      className={isReportMenuOpen ? 'report-select-icon is-open' : 'report-select-icon'}
                      aria-hidden="true"
                    >
                      <ChevronDown size={18} />
                    </span>
                    {isReportMenuOpen ? (
                      <div className="report-select-menu" role="listbox" aria-label="Qlik reports">
                        {reportOptions.map((report) => (
                          <button
                            key={report.source}
                            type="button"
                            role="option"
                            
                            className={report.source === selectedReportSource ? 'report-select-option is-selected' : 'report-select-option'}
                            onClick={() => void handleReportSelection(report.source)}
                          >
                            <span>{report.title}</span>
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <strong>{selectedReportTitle}</strong>
                )}
                <button
                  type="button"
                  className="report-refresh-button"
                  onClick={() => void handleRefreshApps()}
                  aria-label="Refresh report list"
                  disabled={isRefreshingApps || isLoading}
                >
                  <RefreshCw size={16} className={isRefreshingApps ? 'spin' : undefined} />
                  <span>{isRefreshingApps ? 'Refreshing...' : 'Refresh'}</span>
                </button>
              </div>
            </div>
            <div className="report-meta-card">
              <span>Source URL</span>
              <div className="report-source-readonly" aria-label="Selected Qlik source URL">
                <span className="report-source-value">{selectedReportSource || metadata?.app.source || 'Loading source...'}</span>
              </div>
            </div>
          </div>

          <article className="pbip-export-card">
            <div className="pbip-export-grid">
              <div className="pbip-export-upload-card">
                <div className="pbip-export-upload-heading">
                  <span className="pbip-export-upload-title">Upload Template</span>
                  <p className="pbip-export-upload-hint">Add a background image to use as the canvas layout for your exported report.</p>
                </div>
                <div className="pbip-bg-upload-row">
                  <label className="pbip-bg-upload-dropzone" htmlFor="pbip-bg-upload-input">
                    <span className="pbip-bg-upload-icon">
                      <ImageIcon size={18} />
                    </span>
                    <span className="pbip-bg-upload-text">
                      <strong>{backgroundImage ? 'Change layout image' : 'Upload layout image'}</strong>
                      <small>{backgroundImage ? backgroundImage.name : 'Used as canvas background — click to browse'}</small>
                    </span>
                  </label>
                  <input
                    id="pbip-bg-upload-input"
                    type="file"
                    accept="image/*"
                    onChange={handleBackgroundImageSelect}
                    style={{ display: 'none' }}
                  />
                  {backgroundImage ? (
                    <button
                      type="button"
                      className="pbip-bg-upload-clear"
                      onClick={() => setBackgroundImage(null)}
                      aria-label="Remove layout image"
                    >
                      <X size={14} />
                    </button>
                  ) : null}
                </div>
              </div>
              <div className="pbip-export-info-card">
                <span className="pbip-export-label">Power BI PBIP export</span>
                <h3>Export Qlik tables, measures &amp; relationships to Power BI</h3>
                <p>
                  Downloads a <strong>.zip</strong>. <strong>Extract all files</strong> to a folder first, then double-click the <code>.pbip</code> file to open in Power BI Desktop. Click <strong>Refresh</strong> to load data. Tables, measures, and relationships are included.
                </p>
                <button
                  type="button"
                  className="pbip-export-button"
                  onClick={() => void downloadSectionAsPbip(activeSection)}
                  aria-label="Export to Power BI"
                  disabled={isExportingPbip || !metadata}
                >
                  <PowerBiIcon />
                  <span>{isExportingPbip ? 'Exporting to Power BI...' : 'Export to Power BI'}</span>
                </button>
              </div>
            </div>
          </article>
        </div>
        </div>

        {isLoading ? <p className="hero-status">Loading metadata...</p> : null}
        {error ? <p className="status-error hero-error">{error}</p> : null}
      </section>

      <section className="overview-grid" aria-label="Overview metrics">
        {overviewCards.map(({ title, value, note, icon: Icon }) => (
          <article key={title} className="metric-card">
            <div className="metric-icon" aria-hidden="true">
              <Icon size={20} />
            </div>
            <strong className="metric-value">{value}</strong>
            <span className="metric-label">{title}</span>
            <p className="metric-note">{note}</p>
          </article>
        ))}
      </section>

      <section className="hero-panel">
        <div className="hero-copy hero-copy-nav-only">
          <nav className="floating-nav" aria-label="Metadata navigation">
            {quickAccessButtons.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                className={id === activeSection ? 'floating-nav-button is-active' : 'floating-nav-button'}
                onClick={() => setActiveSection(id)}
                
              >
                <Icon size={16} />
                <span>{label}</span>
              </button>
            ))}
          </nav>
        </div>
      </section>

      <section className="metadata-sections metadata-sections-single">
        <article className="metadata-card metadata-card-active">
          <div className="metadata-card-header">
            <div className="metadata-title-row">
              <h2>{activeSectionContent.title}</h2>
              <div className="metadata-title-actions">
                <button
                  type="button"
                  className="json-trigger export-trigger"
                  onClick={() => downloadSectionAsExcel(activeSectionContent)}
                  aria-label={`Download ${activeSectionContent.title.toLowerCase()} as Excel`}
                  disabled={activeSectionContent.exportRows.length === 0}
                >
                  <Download size={16} />
                </button>
                <button
                  type="button"
                  className="json-trigger"
                  onClick={() => void openJsonModal(activeSectionContent.jsonTitle, activeSectionContent.jsonPayload)}
                  aria-label={`Open ${activeSectionContent.title.toLowerCase()} JSON`}
                >
                  <FileJson2 size={16} />
                </button>

              </div>
            </div>
            <span>{activeSectionContent.count} items</span>
          </div>
          <p className="metadata-copy">{activeSectionContent.description}</p>
          <div className="metadata-list metadata-list-panel">{activeSectionContent.content}</div>
        </article>
      </section>

      {jsonModal ? (
        <div className="json-modal-backdrop" role="presentation" onClick={() => setJsonModal(null)}>
          <section
            className="json-modal"
            role="dialog"
            aria-modal="true"
            aria-label={jsonModal.title}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="json-modal-header">
              <div className="metadata-title-row">
                <h2>{jsonModal.title}</h2>
              </div>
              <div className="json-modal-actions">
                <button type="button" className="json-modal-button" onClick={() => void copyJson()}>
                  <Copy size={16} />
                  <span>{copyState === 'done' ? 'Copied' : 'Copy'}</span>
                </button>
                <button type="button" className="json-modal-button icon-only" onClick={() => setJsonModal(null)} aria-label="Close JSON popup">
                  <X size={16} />
                </button>
              </div>
            </div>
            <pre className="json-modal-content">{jsonModal.content}</pre>
          </section>
        </div>
      ) : null}
    </main>
  )
}

function getSectionContent(
  activeSection: SectionId,
  metadata: QlikMetadata | null,
  onOpenFullText: (title: string, content: string) => void,
): SectionContent {
  if (activeSection === 'power-query') {
    return {
      title: 'Load Script',
      jsonTitle: 'Load Script JSON',
      jsonPayload: {
        script: metadata?.raw.script ?? null,
      },
      count: metadata?.raw.script?.trim() ? 1 : 0,
      description: 'Read-only Qlik load script for the selected app, presented as the source of the data-shaping logic.',
      content: (
        <LoadScriptPanel
          script={metadata?.raw.script ?? null}
          onOpenFullText={onOpenFullText}
        />
      ),
      exportRows: getScriptExportRows(metadata?.raw.script ?? null),
    }
  }

  if (activeSection === 'relationships') {
    return {
      title: 'Relationships',
      jsonTitle: 'Relationships JSON',
      jsonPayload: metadata?.relationships ?? [],
      count: metadata?.relationships.length ?? 0,
      description: 'Table relationships and their key fields discovered in the Qlik load model.',
      content: <RelationshipsTable relationships={metadata?.relationships ?? []} />,
      exportRows: getRelationshipExportRows(metadata?.relationships ?? []),
    }
  }

  if (activeSection === 'measures') {
    return {
      title: 'Measures',
      jsonTitle: 'Measures JSON',
      jsonPayload: metadata?.measures ?? [],
      count: metadata?.measures.length ?? 0,
      description: 'Master measures retrieved from the Qlik app.',
      content: <MeasuresTable measures={metadata?.measures ?? []} />,
      exportRows: getMeasureExportRows(metadata?.measures ?? []),
    }
  }

  if (activeSection === 'visuals') {
    return {
      title: 'Visuals',
      jsonTitle: 'Visuals JSON',
      jsonPayload: metadata?.visuals ?? [],
      count: metadata?.visuals.length ?? 0,
      description: 'Visual objects and layouts pulled from the engine API.',
      content: <VisualsTable visuals={metadata?.visuals ?? []} />,
      exportRows: getVisualExportRows(metadata?.visuals ?? []),
    }
  }

  return {
    title: 'Tables',
    jsonTitle: 'Tables JSON',
    jsonPayload: metadata?.tables ?? [],
    count: metadata?.tables.length ?? 0,
    description: 'Table names and fields extracted from the Qlik load model.',
    content: <TablesTable tables={metadata?.tables ?? []} />,
    exportRows: getTableExportRows(metadata?.tables ?? []),
  }
}

function buildExportFileName(appTitle: string, sectionTitle: string) {
  const normalizedAppTitle = sanitizeFileNameForDownload(appTitle) || 'qlik-metadata'
  const normalizedSectionTitle = sanitizeFileNameForDownload(sectionTitle)

  return `${normalizedAppTitle}-${normalizedSectionTitle}.xlsx`
}

function buildPbipFileName(appTitle: string) {
  const normalizedAppTitle = sanitizeFileNameForDownload(appTitle) || 'qlik-metadata'

  return `${normalizedAppTitle}-migrated-package.zip`
}

function sanitizeFileNameForDownload(value: string) {
  return value
    .trim()
    .replace(/[^a-z0-9]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-+/g, '-')
    .toLowerCase()
    .slice(0, 80)
}

function getReportOptions(availableApps: QlikAppSummary[], metadata: QlikMetadata | null) {
  const optionsBySource = new Map<string, QlikAppSummary>()

  for (const app of availableApps) {
    optionsBySource.set(app.source, app)
  }

  const currentSource = metadata?.app.source?.trim()
  if (currentSource && !optionsBySource.has(currentSource)) {
    const currentName = metadata?.app.name?.trim() || metadata?.app.title?.trim() || currentSource
    optionsBySource.set(currentSource, {
      id: currentSource,
      name: currentName,
      title: metadata?.app.title?.trim() || currentName.replace(/\.qvf$/i, ''),
      source: currentSource,
    })
  }

  return [...optionsBySource.values()]
}

function getSelectedReportSource(reportOptions: QlikAppSummary[], currentSource: string) {
  const normalizedCurrentSource = currentSource.trim()

  if (reportOptions.some((report) => report.source === normalizedCurrentSource)) {
    return normalizedCurrentSource
  }

  return reportOptions[0]?.source ?? ''
}

function getTableExportRows(tables: QlikTable[]): ExportRow[] {
  return tables.map((table) => ({
    Table: table.name,
    Fields: table.fields.length > 0 ? table.fields.join(', ') : `${table.fieldCount} fields`,
  }))
}

function getScriptExportRows(script: string | null): ExportRow[] {
  const normalizedScript = formatScriptText(script?.trim() || '')

  if (!normalizedScript.trim()) {
    return []
  }

  return [{
    'Qlik Load Script': normalizedScript,
  }]
}

function getRelationshipExportRows(relationships: QlikRelationship[]): ExportRow[] {
  return relationships.map((relationship) => ({
    Relationship: relationship.id,
    Tables: relationship.tables.join(' <-> '),
    Keys: relationship.fields.join(', '),
  }))
}

function getMeasureExportRows(measures: QlikMeasure[]): ExportRow[] {
  return measures.map((measure) => {
    const details = getMeasureDetails(measure)

    return {
      Measure: measure.title,
      'Qlik Expression': details.expression,
      'DAX Expression': details.daxExpression,
    }
  })
}

function getVisualExportRows(visuals: QlikVisual[]): ExportRow[] {
  return visuals.map((visual) => {
    const details = getVisualDetails(visual)

    return {
      Visual: visual.title || details.fallbackTitle || visual.id,
      Type: visual.type,
      Fields: details.fields.length > 0 ? details.fields.join(', ') : 'No fields',
    }
  })
}

function getAppSource() {
  const params = new URLSearchParams(window.location.search)
  return params.get('app') ?? fallbackAppSource
}

function hydrateMeasuresWithTranslations(
  metadata: QlikMetadata | null,
  measureTranslations: Record<string, DaxTranslationResponse>,
) {
  if (!metadata) {
    return null
  }

  return {
    ...metadata,
    measures: metadata.measures.map((measure) => {
      const translation = measureTranslations[measure.id]

      if (!translation) {
        return measure
      }

      return {
        ...measure,
        daxExpression: translation.daxExpression,
        daxTranslationSource: translation.source,
      }
    }),
  }
}

function buildMeasureModelContextFromTables(tables: QlikTable[]): MeasureModelContext[] {
  return tables.map((table) => ({
    name: table.name,
    fields: table.fields,
  }))
}

function isMeasureTranslationResolved(
  measure: QlikMeasure,
  translation: DaxTranslationResponse | undefined,
) {
  const source = translation?.source ?? measure.daxTranslationSource

  return source === 'loading' || source === 'ai' || source === 'ai-failed' || source === 'ai-unavailable' || source === 'ai-rate-limited'
}

function getFallbackAppSource() {
  const configuredAppSource = import.meta.env.VITE_DEFAULT_APP_SOURCE?.trim()
  const storedAppSource = readStoredAppSource()

  return storedAppSource || configuredAppSource || '//localhost:4848/app/QliktoPowerBi.qvf'
}

function readStoredAppSource() {
  try {
    return window.localStorage.getItem(storedAppSourceKey)?.trim() ?? ''
  } catch {
    return ''
  }
}

function storeAppSource(appSource: string) {
  try {
    window.localStorage.setItem(storedAppSourceKey, appSource)
  } catch {
    // Ignore localStorage failures and continue using the in-memory value.
  }
}

function TablesTable({ tables }: { tables: QlikTable[] }) {
  return (
    <div className="data-table-wrap">
      <table className="data-table">
        <thead>
          <tr>
            <th>Table</th>
            <th>Fields</th>
          </tr>
        </thead>
        <tbody>
          {tables.length > 0 ? (
            tables.map((table) => (
              <tr key={table.id}>
                <td>{table.name}</td>
                <td>
                  <FieldList fields={table.fields} emptyLabel={`${table.fieldCount} fields`} />
                </td>
              </tr>
            ))
          ) : (
            <EmptyTableRow colSpan={2} message="No tables found." />
          )}
        </tbody>
      </table>
    </div>
  )
}

function LoadScriptPanel({
  script,
  onOpenFullText,
}: {
  script: string | null
  onOpenFullText: (title: string, content: string) => void
}) {
  const formattedScript = formatScriptText(script?.trim() || '')
  const resolvedScript = formattedScript || 'Load script is not available for the current app.'

  return (
    <section className="script-showcase">
      <div className="script-showcase-body">
        <CodePreviewPanel
          title="Qlik Load Script"
          content={resolvedScript}
          onOpenFullText={onOpenFullText}
        />
      </div>
    </section>
  )
}

function CodePreviewPanel({
  title,
  content,
  onOpenFullText,
}: {
  title: string
  content: string
  onOpenFullText: (title: string, content: string) => void
}) {
  const preview = getCodePreview(content, 10)

  return (
    <div className="code-preview-card">
      <pre className="power-query-panel">{preview.text}</pre>
      {preview.hasMore ? (
        <button
          type="button"
          className="code-preview-read-more"
          onClick={() => onOpenFullText(title, content)}
        >
          Read more
        </button>
      ) : null}
    </div>
  )
}

function FieldList({ fields, emptyLabel }: { fields: string[]; emptyLabel: string }) {
  if (fields.length === 0) {
    return <span className="field-list-empty">{emptyLabel}</span>
  }

  return (
    <div className="field-list" role="list" aria-label="Fields">
      {fields.map((field) => (
        <span key={field} className="field-pill" role="listitem">{field}</span>
      ))}
    </div>
  )
}

function RelationshipsTable({ relationships }: { relationships: QlikRelationship[] }) {
  return (
    <div className="data-table-wrap">
      <table className="data-table">
        <thead>
          <tr>
            <th>Relationship</th>
            <th>Tables</th>
            <th>Keys</th>
          </tr>
        </thead>
        <tbody>
          {relationships.length > 0 ? (
            relationships.map((relationship) => (
              <tr key={relationship.id}>
                <td>{relationship.id}</td>
                <td>{relationship.tables.join(' <-> ') || 'No tables listed'}</td>
                <td>
                  <FieldList fields={relationship.fields} emptyLabel="No keys listed" />
                </td>
              </tr>
            ))
          ) : (
            <EmptyTableRow colSpan={3} message="No relationships found." />
          )}
        </tbody>
      </table>
    </div>
  )
}

function MeasuresTable({ measures }: { measures: QlikMeasure[] }) {
  return (
    <div className="measures-comparison">
      <div className="measures-comparison-panels" aria-hidden="true">
        <div className="measure-panel-header">
          <h3>Qlik Measures</h3>
        </div>
        <div className="measure-panel-header">
          <h3>DAX Measures</h3>
        </div>
      </div>

      {measures.length > 0 ? (
        <div className="measures-row-list">
          {measures.map((measure) => {
            const details = getMeasureDetails(measure)

            return (
              <div key={measure.id} className="measure-row-pair">
                <article className="measure-entry">
                  <span className="measure-entry-name">{measure.title}</span>
                  <p className="measure-entry-expression table-mono-cell" title={details.expression}>
                    {details.singleLineExpression}
                  </p>
                </article>
                <article className="measure-entry">
                  <span className="measure-entry-name">{measure.title}</span>
                  <p className="measure-entry-expression table-mono-cell" title={details.daxExpression}>
                    {details.singleLineDaxExpression}
                  </p>
                </article>
              </div>
            )
          })}
        </div>
      ) : (
        <div className="data-table-wrap measures-empty-state">
          <table className="data-table measures-table">
            <tbody>
              <EmptyTableRow colSpan={2} message="No measures found." />
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function VisualsTable({ visuals }: { visuals: QlikVisual[] }) {
  return (
    <div className="data-table-wrap">
      <table className="data-table">
        <thead>
          <tr>
            <th>Visual</th>
            <th>Type</th>
            <th>Fields</th>
          </tr>
        </thead>
        <tbody>
          {visuals.length > 0 ? (
            visuals.map((visual) => {
              const details = getVisualDetails(visual)

              return (
                <tr key={visual.id}>
                  <td>{visual.title || details.fallbackTitle || visual.id}</td>
                  <td>{visual.type}</td>
                  <td>
                    <FieldList fields={details.fields} emptyLabel="No fields" />
                  </td>
                </tr>
              )
            })
          ) : (
            <EmptyTableRow colSpan={3} message="No visuals found." />
          )}
        </tbody>
      </table>
    </div>
  )
}

function EmptyTableRow({ colSpan, message }: { colSpan: number; message: string }) {
  return (
    <tr>
      <td colSpan={colSpan} className="data-table-empty">{message}</td>
    </tr>
  )
}

function getMeasureDetails(measure: QlikMeasure) {
  const payload = measure.json as {
    qData?: { measure?: string }
  }

  const rawExpression =
    measure.expression?.trim() ||
    payload.qData?.measure?.trim() ||
    'Expression not exposed in the current Qlik list layout.'
  const rawDaxExpression =
    measure.daxExpression?.trim() ||
    getDaxTranslationFallbackMessage(measure.daxTranslationSource)

  const formattedExpression = formatMeasureExpression(rawExpression)
  const formattedDaxExpression = formatMeasureExpression(rawDaxExpression)

  return {
    expression: formattedExpression,
    singleLineExpression: formattedExpression.replace(/\s+/g, ' ').trim(),
    daxExpression: formattedDaxExpression,
    singleLineDaxExpression: formattedDaxExpression.replace(/\s+/g, ' ').trim(),
  }
}

function formatScriptText(expression: string) {
  return expression.replace(/\r\n/g, '\n').trim()
}

function getCodePreview(content: string, lineLimit: number) {
  const normalizedContent = content.replace(/\r\n/g, '\n')
  const lines = normalizedContent.split('\n')

  if (lines.length <= lineLimit) {
    return {
      text: normalizedContent,
      hasMore: false,
    }
  }

  return {
    text: `${lines.slice(0, lineLimit).join('\n')}\n...`,
    hasMore: true,
  }
}

function getDaxTranslationFallbackMessage(source: QlikMeasure['daxTranslationSource']) {
  if (source === 'loading') {
    return 'Loading DAX translation...'
  }

  if (source === 'ai-rate-limited') {
    return 'AI provider rate limited this translation. Try again later.'
  }

  if (source === 'ai-failed') {
    return 'AI conversion failed for this measure.'
  }

  if (source === 'ai-unavailable') {
    return 'AI conversion is not configured.'
  }

  return 'DAX conversion is not available for this measure.'
}

function formatMeasureExpression(expression: string) {
  const lines = expression
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))

  while (lines[0] === '') {
    lines.shift()
  }

  while (lines[lines.length - 1] === '') {
    lines.pop()
  }

  const indentedLines = lines.filter((line) => line.trim().length > 0)
  const commonIndent = indentedLines.reduce((smallestIndent, line) => {
    const currentIndent = line.match(/^\s*/)?.[0].length ?? 0

    return Math.min(smallestIndent, currentIndent)
  }, Number.POSITIVE_INFINITY)

  const normalizedLines = lines.map((line) => {
    if (!Number.isFinite(commonIndent) || commonIndent === 0) {
      return line
    }

    return line.slice(commonIndent)
  })

  return normalizedLines.join('\n').replace(/\n{3,}/g, '\n\n')
}

function getVisualDetails(visual: QlikVisual) {
  const payload = visual.json as {
    title?: string
    visualization?: string
    qHyperCube?: {
      qDimensionInfo?: Array<{ qFallbackTitle?: string }>
      qMeasureInfo?: Array<{ qFallbackTitle?: string }>
    }
    qListObject?: {
      qDimensionInfo?: { qFallbackTitle?: string }
    }
  } | null

  const dimensions = payload?.qHyperCube?.qDimensionInfo
    ?.map((item) => item.qFallbackTitle)
    .filter(Boolean) as string[] | undefined
  const measures = payload?.qHyperCube?.qMeasureInfo
    ?.map((item) => item.qFallbackTitle)
    .filter(Boolean) as string[] | undefined
  const listObjectDimension = payload?.qListObject?.qDimensionInfo?.qFallbackTitle
  const extractedFields = visual.fields?.filter(Boolean) ?? []

  return {
    fallbackTitle: payload?.title || payload?.visualization || null,
    fields:
      extractedFields.length > 0
        ? extractedFields
        : [...(dimensions ?? []), ...(measures ?? []), ...(listObjectDimension ? [listObjectDimension] : [])],
  }
}

export default App

