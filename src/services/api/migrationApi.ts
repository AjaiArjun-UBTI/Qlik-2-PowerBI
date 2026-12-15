const apiBase = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:4000'

export async function analyzeUploadedFiles(uploadId: string) {
  const res = await fetch(`${apiBase}/api/migration/analyze`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ uploadId }),
  })

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Analyze failed' }))
    throw new Error(err.error || 'Analyze failed')
  }

  return await res.json()
}

export async function mapToPowerBI(uploadId: string) {
  const res = await fetch(`${apiBase}/api/migration/map`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ uploadId }),
  })

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Map failed' }))
    throw new Error(err.error || 'Map failed')
  }

  return await res.json()
}

export async function translateExpressions(uploadId: string) {
  const res = await fetch(`${apiBase}/api/migration/translate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ uploadId }),
  })

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Translate failed' }))
    throw new Error(err.error || 'Translate failed')
  }

  return await res.json()
}
