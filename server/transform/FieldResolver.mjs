/**
 * FieldResolver
 *
 * Qualified Qlik-field -> Power BI table.column resolver shared by visual
 * field binding (PbirVisualWriter) and implicit-measure generation
 * (QlikToCanonicalMapper). Exists specifically to stop duplicate column
 * names (e.g. "Name" in Product, ProductCategory, ProductSubcategory) from
 * being resolved by picking whichever table happens to be first/highest
 * scoring — that silently binds visuals to the wrong table.
 *
 * Resolution priority (never picks a table just because it was first):
 *   1. The field reference already carries its own table qualifier
 *      (e.g. "Product.Name" from Qlik's own qFieldDefs).
 *   2. Qlik's own field ownership (GetTablesAndKeys) — unambiguous when the
 *      field belongs to exactly one table.
 *   3. Unique-across-model column name (only one table has this column at all).
 *   4. Table-name-prefix structural match among the candidate tables
 *      (e.g. "ProductID" belongs to "Product").
 *   5. Visual context — a table already used elsewhere in the same visual.
 *   6. Ambiguous — returns no table; caller must log and skip/fallback
 *      rather than guess.
 */

/**
 * @param {string} qlikFieldRef  Raw Qlik field reference, e.g. "Name",
 *   "[Product.Name]", "=Name", "Product.Name".
 * @param {object} ctx
 * @param {TableModel[]} ctx.tables
 * @param {Record<string,string>} ctx.fieldOwnership  Qlik field name -> table name (unambiguous only)
 * @param {{ preferredTable?: string }} [ctx.visualContext]
 * @returns {{
 *   tableName: string|null, columnName: string|null, dataType?: string,
 *   sourceQlikField: string, confidence: 'exact-qualified'|'qlik-lineage'|'unique-column-name'|'name-prefix'|'visual-context'|'ambiguous'|'none',
 *   candidates?: string[], reason?: string,
 * }}
 */
export function resolveQlikFieldToPowerBIField(qlikFieldRef, { tables = [], fieldOwnership = {}, visualContext = null } = {}) {
  const raw = String(qlikFieldRef ?? '').replace(/^=/, '').replace(/^\[|\]$/g, '').trim()
  if (!raw) {
    return { tableName: null, columnName: null, sourceQlikField: raw, confidence: 'none', reason: 'Empty field reference' }
  }

  const dot           = raw.lastIndexOf('.')
  const qualifiedTable = dot > 0 ? raw.slice(0, dot).trim() : null
  const bareName        = dot > 0 ? raw.slice(dot + 1).trim() : raw
  const findCol = (t) => t.columns.find((c) => c.name.toLowerCase() === bareName.toLowerCase())

  // 1. Reference already carries its own table qualifier.
  if (qualifiedTable) {
    const t = tables.find((tb) => tb.name.toLowerCase() === qualifiedTable.toLowerCase())
    const col = t && findCol(t)
    if (t && col) {
      return { tableName: t.name, columnName: col.name, dataType: col.dataType, sourceQlikField: raw, confidence: 'exact-qualified' }
    }
  }

  // 2. Qlik's own unambiguous field ownership (GetTablesAndKeys).
  const ownerTable = fieldOwnership[raw] ?? fieldOwnership[bareName] ?? null
  if (ownerTable) {
    const t = tables.find((tb) => tb.name === ownerTable)
    const col = t && findCol(t)
    if (t && col) {
      return { tableName: t.name, columnName: col.name, dataType: col.dataType, sourceQlikField: raw, confidence: 'qlik-lineage' }
    }
  }

  const candidates = tables.filter((t) => findCol(t))

  // 3. Unique across the whole model.
  if (candidates.length === 1) {
    const col = findCol(candidates[0])
    return { tableName: candidates[0].name, columnName: col.name, dataType: col.dataType, sourceQlikField: raw, confidence: 'unique-column-name' }
  }

  if (candidates.length > 1) {
    // 4. Table-name-prefix structural match among the candidates.
    const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
    const bareNorm = norm(bareName)
    const prefixMatches = candidates.filter((t) => bareNorm.startsWith(norm(t.name)) && norm(t.name).length > 0)
    if (prefixMatches.length === 1) {
      const col = findCol(prefixMatches[0])
      return { tableName: prefixMatches[0].name, columnName: col.name, dataType: col.dataType, sourceQlikField: raw, confidence: 'name-prefix' }
    }

    // 5. Visual context — a table already resolved elsewhere in this visual.
    if (visualContext?.preferredTable) {
      const preferred = candidates.find((t) => t.name === visualContext.preferredTable)
      if (preferred) {
        const col = findCol(preferred)
        return { tableName: preferred.name, columnName: col.name, dataType: col.dataType, sourceQlikField: raw, confidence: 'visual-context' }
      }
    }

    // 6. Genuinely ambiguous — do not guess.
    return {
      tableName: null, columnName: null, sourceQlikField: raw, confidence: 'ambiguous',
      candidates: candidates.map((t) => t.name),
      reason: `Column "${bareName}" exists in multiple tables (${candidates.map((t) => t.name).join(', ')}) and could not be disambiguated`,
    }
  }

  return { tableName: null, columnName: null, sourceQlikField: raw, confidence: 'none', reason: `Column "${bareName}" not found in any table` }
}
