const apiBase = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:4000'

export async function generatePbipPackage(uploadId: string) {
  const res = await fetch(`${apiBase}/api/migration/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ uploadId }),
  })

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Generate failed' }))
    throw new Error(err.error || 'Generate failed')
  }

  return await res.json()
}

export async function downloadPackage(packageId: string) {
  const res = await fetch(`${apiBase}/api/migration/download/${encodeURIComponent(packageId)}`)

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Download failed' }))
    throw new Error(err.error || 'Download failed')
  }

  const blob = await res.blob()
  return blob
}
