export async function buildPbipPackage({ mappedOutput, normalizedMetadata, excelTables }: { mappedOutput: any; normalizedMetadata: any; excelTables: any[] }) {
  // Create a minimal PBIP-style structure as a JS object. If JSZip is available, return a Blob zip.
  const structure = {
    project: {
      name: normalizedMetadata?.app?.title || normalizedMetadata?.app?.name || 'QlikExport',
      pages: mappedOutput?.pages ?? [],
      visuals: mappedOutput?.visuals ?? mappedOutput?.pages?.flatMap((p: any) => p.visuals) ?? [],
    },
    model: {
      tables: excelTables.map((t) => ({ name: t.name, columns: t.columns }))
    },
    metadata: normalizedMetadata,
  }

  try {
    const JSZip = await import('jszip')
    const zip = new JSZip.default()
    zip.file('project.json', JSON.stringify(structure.project, null, 2))
    zip.file('model.json', JSON.stringify(structure.model, null, 2))
    zip.file('metadata.json', JSON.stringify(structure.metadata, null, 2))

    excelTables.forEach((t) => {
      const rows = [t.columns, ...t.rows]
      const csv = rows.map((r) => r.map((c: any) => String(c ?? '')).join(',')).join('\n')
      zip.file(`tables/${sanitizeName(t.name)}.csv`, csv)
    })

    const content = await zip.generateAsync({ type: 'blob' })
    return { blob: content, filename: `${sanitizeName(structure.project.name)}.pbip` }
  } catch (e) {
    // fallback: return JSON blob
    const blob = new Blob([JSON.stringify(structure, null, 2)], { type: 'application/json' })
    return { blob, filename: `${sanitizeName(structure.project.name)}.pbip.json` }
  }
}

function sanitizeName(name: string) {
  return (name || 'export').replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase()
}
