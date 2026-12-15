const apiBase = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:4000'

export async function uploadFiles(files: File[]) {
  const fd = new FormData()
  for (const f of files) fd.append('files', f, f.name)

  const res = await fetch(`${apiBase}/api/migration/upload`, {
    method: 'POST',
    body: fd,
  })

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Upload failed' }))
    throw new Error(err.error || 'Upload failed')
  }

  return await res.json()
}

export async function notifyAppSource(appSource: string) {
  const res = await fetch(`${apiBase}/api/migration/app`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ appSource }),
  })

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Notify failed' }))
    throw new Error(err.error || 'Notify failed')
  }

  return await res.json()
}
