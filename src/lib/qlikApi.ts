export type QlikTable = {
  id: string
  name: string
  fieldCount: number
  rowCount: number | null
  fields: string[]
  logic: string | null
  rows?: string[][]
  columnTypes?: string[]
  json: unknown
}

export type QlikRelationship = {
  id: string
  tables: string[]
  fields: string[]
  json: unknown
}

export type QlikMeasure = {
  id: string
  title: string
  expression: string | null
  daxExpression?: string | null
  daxTranslationSource?: 'ai' | 'ai-unavailable' | 'ai-failed' | 'ai-rate-limited' | 'loading' | null
  tags: string[]
  json: unknown
}

export type MeasureModelContext = {
  name: string
  fields: string[]
}

export type DaxTranslationResponse = {
  daxExpression: string | null
  source: QlikMeasure['daxTranslationSource']
}

export type QlikVisual = {
  id: string
  type: string
  title: string | null
  fields?: string[]
  properties?: unknown
  error?: string
  json: unknown
}

export type QlikMetadata = {
  app: {
    source: string
    name: string
    title: string
  }
  connection: {
    engineUrl: string
  }
  availableApps?: QlikAppSummary[]
  summary: {
    tables: number
    measures: number
    visuals: number
    relationships: number
  }
  tables: QlikTable[]
  measures: QlikMeasure[]
  relationships: QlikRelationship[]
  visuals: QlikVisual[]
  raw: {
    loadModel: unknown
    script: string | null
  }
}

export type QlikAppSummary = {
  id: string
  name: string
  title: string
  source: string
}

const apiBaseUrl = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:4000'
export async function fetchQlikMetadata(appSource: string): Promise<QlikMetadata> {
  const requestUrl = new URL('/api/qlik/metadata', apiBaseUrl)
  requestUrl.searchParams.set('url', appSource)

  const response = await fetch(requestUrl.toString())

  if (!response.ok) {
    const errorPayload = await response.json().catch(() => null)
    const errorMessage =
      (errorPayload as { error?: string } | null)?.error ?? 'Unable to load Qlik metadata.'

    throw new Error(errorMessage)
  }

  return (await response.json()) as QlikMetadata
}

export async function fetchQlikApps(): Promise<QlikAppSummary[]> {
  const requestUrl = new URL('/api/qlik/apps', apiBaseUrl)
  const response = await fetch(requestUrl.toString())

  if (!response.ok) {
    const errorPayload = await response.json().catch(() => null)
    const errorMessage =
      (errorPayload as { error?: string } | null)?.error ?? 'Unable to load Qlik apps.'

    throw new Error(errorMessage)
  }

  const payload = (await response.json()) as { apps?: QlikAppSummary[] }
  return payload.apps ?? []
}

export async function fetchDaxTranslation(
  title: string,
  expression: string,
  modelContext: MeasureModelContext[],
): Promise<DaxTranslationResponse> {
  const requestUrl = new URL('/api/qlik/dax-translation', apiBaseUrl)
  const response = await fetch(requestUrl.toString(), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      title,
      expression,
      modelContext,
    }),
  })

  if (!response.ok) {
    const errorPayload = await response.json().catch(() => null)
    const errorMessage =
      (errorPayload as { error?: string } | null)?.error ?? 'Unable to translate the Qlik measure.'

    throw new Error(errorMessage)
  }

  return (await response.json()) as DaxTranslationResponse
}

export type QlikPbipSectionId = 'tables' | 'power-query' | 'relationships' | 'measures' | 'visuals'

export type PbipBackgroundImage = {
  name: string
  dataUrl: string
}

export async function exportQlikSectionAsPbip({
  appSource,
  sectionId,
  backgroundImage,
}: {
  appSource: string
  sectionId: QlikPbipSectionId
  backgroundImage?: PbipBackgroundImage | null
}): Promise<Blob> {
  const requestUrl = new URL('/api/qlik/export/pbip', apiBaseUrl)

  const response = await fetch(requestUrl.toString(), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      url: appSource,
      sectionId,
      ...(backgroundImage
        ? { backgroundImage: backgroundImage.dataUrl, backgroundImageName: backgroundImage.name }
        : {}),
    }),
  })

  // Ensure we return a blob even if server doesn't set content-type.


  if (!response.ok) {
    const errorPayload = await response.json().catch(() => null)
    const errorMessage =
      (errorPayload as { error?: string } | null)?.error ?? 'Unable to export PBIP.'

    throw new Error(errorMessage)
  }

  return await response.blob()
}


