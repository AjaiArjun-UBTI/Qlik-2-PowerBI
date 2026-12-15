export function normalizeParsedMetadata(parsed: Array<{ type: string; name: string; payload: any }>) {
  // Very small normalizer: extract high level items where possible
  const normalized: any = {
    app: {},
    tables: [],
    measures: [],
    visuals: [],
    relationships: [],
  }

  for (const item of parsed) {
    const p = item.payload

    if (!p) continue

    // heuristic: look for tables/measures arrays
    if (Array.isArray(p.tables) || (p.loadModel && p.loadModel.tables)) {
      const sourceTables = Array.isArray(p.tables) ? p.tables : p.loadModel.tables
      normalized.tables.push(...sourceTables)
    }

    if (Array.isArray(p.measures)) {
      normalized.measures.push(...p.measures)
    }

    if (Array.isArray(p.visuals) || Array.isArray(p.objects)) {
      normalized.visuals.push(...(p.visuals || p.objects))
    }

    if (Array.isArray(p.relationships)) {
      normalized.relationships.push(...p.relationships)
    }

    if (p.app) {
      normalized.app = { ...normalized.app, ...p.app }
    }
  }

  return normalized
}
