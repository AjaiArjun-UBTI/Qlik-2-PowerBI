/**
 * QlikToCanonicalMapper
 *
 * Converts the raw Qlik metadata object (as returned by server/index.mjs
 * extractMetadata → enrichMetadataForPbip) into the canonical domain model.
 *
 * Nothing in here writes any Power BI files. It only normalises Qlik
 * concepts into the neutral internal representation defined in
 * server/canonical/models.mjs.
 */

import {
  createAppModel,
  createColumnModel,
  createTableModel,
  createMeasureModel,
  createRelationshipModel,
  createVisualModel,
  createPageModel,
  createCanonicalModel,
} from '../canonical/models.mjs'

import { VisualTypeMapper } from './VisualTypeMapper.mjs'
import { translateExpression } from './QlikExpressionTranslator.mjs'
import { resolveQlikFieldToPowerBIField } from './FieldResolver.mjs'
import { DiagnosticCategory } from '../validation/MigrationDiagnostics.mjs'

// ── Entry point ───────────────────────────────────────────────────────────────

/**
 * @param {object}             rawMetadata  Shape from enrichMetadataForPbip()
 * @param {MigrationDiagnostics} diagnostics
 * @returns {CanonicalModel}
 */
export function mapQlikMetadataToCanonical(rawMetadata, diagnostics) {
  const app          = mapApp(rawMetadata?.app)
  const tables       = mapTables(rawMetadata?.tables ?? [], diagnostics)
  const fieldOwnership = buildFieldOwnership(rawMetadata?.tables ?? [])
  const measures     = mapMeasures(rawMetadata?.measures ?? [], tables, diagnostics)
  // Pass tables so we can mark key columns and pre-validate field existence
  const relationships = mapRelationships(rawMetadata?.relationships ?? [], tables, diagnostics)
  const { pages, visuals } = mapVisuals(rawMetadata?.visuals ?? [], diagnostics)

  // Implicit measures: Qlik visual expressions not backed by a shared library
  // measure (e.g. an ad-hoc "Count(DISTINCT (ProductID))" typed directly into
  // a KPI) never appear in rawMetadata.measures at all, so mapMeasures() above
  // has no way to see them. Generate them now from each visual's own
  // measureDefs and bind the visual to the generated measure.
  const implicitMeasures = generateImplicitMeasures(visuals, tables, measures, fieldOwnership, diagnostics)
  measures.push(...implicitMeasures)

  // Bar/column charts specifically must never end up with a category axis and
  // no value axis — if the Qlik object truly has zero measures (not even an
  // inline one caught above), synthesize a COUNTROWS fallback tied to this
  // same visual rather than leaving the Values role unbound.
  const barChartFallbackMeasures = generateBarChartFallbackMeasures(visuals, tables, measures, fieldOwnership, diagnostics)
  measures.push(...barChartFallbackMeasures)

  return createCanonicalModel({ app, tables, measures, relationships, pages, visuals, fieldOwnership })
}

/**
 * Qlik's own per-table field list (GetTablesAndKeys, threaded through as
 * table.fieldKeyTypes in server/index.mjs) already disambiguates fields that
 * collide by name across tables — e.g. "Name" stays bare only for the table
 * that never had a colliding sibling, while Product's/ProductSubcategory's
 * get auto-renamed to "Product.Name"/"ProductSubcategory.Name" internally.
 * Build a reverse lookup (field -> owning table) for fields that belong to
 * exactly one table, so visual field binding can resolve duplicate column
 * names using real Qlik lineage instead of guessing.
 */
function buildFieldOwnership(rawTables) {
  const owners = new Map()
  for (const t of rawTables) {
    for (const fieldName of Object.keys(t.fieldKeyTypes ?? {})) {
      if (!owners.has(fieldName)) owners.set(fieldName, new Set())
      owners.get(fieldName).add(t.name)
    }
  }
  const ownership = {}
  for (const [field, tableNames] of owners) {
    if (tableNames.size === 1) ownership[field] = [...tableNames][0]
  }
  return ownership
}

// ── App ───────────────────────────────────────────────────────────────────────

function mapApp(rawApp = {}) {
  return createAppModel({
    id:    rawApp.source ?? rawApp.name ?? '',
    name:  rawApp.name  ?? '',
    title: rawApp.title ?? rawApp.name ?? 'Qlik Export',
  })
}

// ── Tables ────────────────────────────────────────────────────────────────────

function mapTables(rawTables, diagnostics) {
  const tables = []

  for (const t of rawTables) {
    const name = sanitize(t.name ?? t.tableName ?? `Table_${t.id ?? tables.length}`)
    if (!name) continue

    const fields       = Array.isArray(t.fields) ? t.fields : []
    const columnTypes  = Array.isArray(t.columnTypes) ? t.columnTypes : []
    // Matches the raised cap in server/index.mjs enrichTablesWithData — a
    // calculated table with no live source (e.g. Calendar) embeds these rows
    // directly in its M query, so truncating here would undo that fix.
    const rows         = Array.isArray(t.rows) ? t.rows.slice(0, 2000) : []
    // field name -> hidden "(Sort)" companion field name, for dual-value
    // label fields (e.g. Month -> "Jan") that enrichTablesWithData paired
    // with a numeric sort-key column so their text still sorts naturally.
    const sortColumnMap  = t.sortColumnMap && typeof t.sortColumnMap === 'object' ? t.sortColumnMap : {}
    const sortColumnSet  = new Set(Object.values(sortColumnMap))

    const columns = fields
      .map((field, i) => {
        const colName = sanitize(field)
        if (!colName) return null
        const keyInfo  = t.fieldKeyTypes?.[field] ?? null
        // A Qlik dual value's $numeric/$integer tag describes its qNum
        // component, but enrichTablesWithData (server/index.mjs) keeps the
        // qText label instead whenever it contains letters (e.g.
        // Month(OrderDate) -> "May"). Detect that case from the actual
        // extracted samples so the column type matches what's really in the
        // rows — otherwise Table.TransformColumnTypes tries to cast "May" to
        // a number and Power Query throws DataFormat.Error on refresh.
        const hasAlphaSample = rows.some((row) => /[a-zA-Z]/.test(String(row?.[i] ?? '')))
        const dt       = resolveColumnDataType(columnTypes[i], keyInfo, hasAlphaSample)
        const idLike   = looksLikeIdOrCode(field)
        const usedTags = Array.isArray(keyInfo?.tags) && keyInfo.tags.length > 0
        const isSortHelper  = sortColumnSet.has(field)
        const sortByField   = sortColumnMap[field] ?? null
        const sortByColName = sortByField ? sanitize(sortByField) : null

        console.log(
          `[QlikToCanonicalMapper] Column type: table=${name} column=${colName} ` +
          `qlikTags=${usedTags ? `[${keyInfo.tags.join(',')}]` : 'none'} ` +
          `sampleInferred=${columnTypes[i] ?? 'n/a'} finalType=${dt} ` +
          `source=${usedTags ? 'qlik-tags' : 'sample-value-fallback'} idLikeName=${idLike}` +
          (sortByColName ? ` sortByColumn=${sortByColName}` : '') +
          (isSortHelper ? ' (hidden sort-key helper column)' : ''),
        )

        return createColumnModel({
          name:       colName,
          dataType:   dt,
          isHidden:   isSortHelper || undefined,
          sourceField: field,
          summarizeBy: isSortHelper ? 'none' : (isNumeric(dt) && !idLike) ? 'sum' : 'none',
          qlikKeyType: keyInfo?.keyType ?? null,
          qlikCardinal: keyInfo?.cardinal ?? null,
          sortByColumn: sortByColName,
        })
      })
      .filter(Boolean)

    if (columns.length === 0) {
      diagnostics.warn(
        DiagnosticCategory.TABLE, name,
        'Table has no fields — placeholder column added so the model loads',
      )
      columns.push(createColumnModel({ name: '_key', dataType: 'string', isHidden: true }))
    }

    diagnostics.incrementStat('tablesProcessed')

    const sourceScript = t.logic ?? ''
    if (!sourceScript) {
      diagnostics.warn(
        DiagnosticCategory.TABLE, name,
        `Table "${name}" has no Qlik load script (sourceScript is empty). ` +
        `Power Query partition will embed inline data only. ` +
        `Check that the Qlik load script section for this table was extracted correctly.`,
      )
    }

    tables.push(createTableModel({
      id:           t.id ?? name,
      name,
      columns,
      rows,
      rowCount:     t.rowCount ?? rows.length,
      sourceScript,
    }))
  }

  return tables
}

// ── Measures ──────────────────────────────────────────────────────────────────

function mapMeasures(rawMeasures, tables, diagnostics) {
  const tableNames = tables.map((t) => t.name)

  return rawMeasures.map((m) => {
    const name        = sanitize(m.title ?? `Measure_${m.id ?? ''}`)
    const qlikExpr    = m.expression ?? ''

    // Prefer the AI-translated DAX if it was already computed
    let daxExpression     = ''
    let translationStatus = 'manual-review'
    let translationNotes  = ''

    if (m.daxExpression && m.daxExpression.trim()) {
      // The AI translator occasionally returns a full "MeasureName = <expr>"
      // assignment instead of just the expression body, even though it's
      // asked for the expression only. That gets written verbatim as
      // measure.expression in model.bim, and Power BI Desktop then displays
      // it as "MeasureName = MeasureName = <expr>" (it prepends its own
      // name). Strip a leading "<this measure's name> =" if present —
      // scoped to an exact match on this measure's own name so it can never
      // mangle a legitimate DAX expression that just happens to start with
      // an equals sign somewhere unrelated.
      daxExpression     = stripLeadingMeasureNameAssignment(m.daxExpression.trim(), name)
      translationStatus = 'translated'
      translationNotes  = `Source: ${m.daxTranslationSource ?? 'ai'}`
    } else {
      // Fall back to rule-based translator
      const tableHint = guessTable(qlikExpr, tableNames)
      const local     = translateExpression(qlikExpr, tableHint)
      daxExpression     = local.dax
      translationStatus = local.status
      translationNotes  = local.notes
    }

    if (translationStatus === 'translated') {
      diagnostics.incrementStat('measuresTranslated')
    } else {
      diagnostics.incrementStat('measuresFallback')
      diagnostics.warn(
        DiagnosticCategory.EXPRESSION, name,
        `Measure requires manual DAX review (status: ${translationStatus})`,
        qlikExpr.slice(0, 200),
      )
    }

    return createMeasureModel({
      id:                m.id ?? '',
      name,
      qlikExpression:    qlikExpr,
      daxExpression,
      translationStatus,
      translationNotes,
    })
  })
}

// ── Implicit (visual-local) measures ─────────────────────────────────────────

/**
 * Qlik visual expressions that are NOT backed by a shared library measure
 * (qLibraryId) never appear in rawMetadata.measures — mapMeasures() above
 * only sees the measure library, not ad-hoc expressions typed directly into
 * a chart. Scan every visual's measureDefs for these and generate a real DAX
 * measure for each, resolving the expression's referenced field to its
 * correct table via the same qualified resolver used for visual field
 * binding (never guesses a random table for a duplicate column name).
 *
 * Mutates each visual's `measures` array in place so it references the
 * generated measure's name (buildQueryState's measureMap lookup then binds
 * to it) — this must run after mapVisuals() and before the semantic model
 * is built.
 */
function generateImplicitMeasures(visuals, tables, measures, fieldOwnership, diagnostics) {
  const existingNames = new Set(measures.map((m) => m.name.toLowerCase()))
  const generated = []

  for (const visual of visuals) {
    const defs = Array.isArray(visual.measureDefs) ? visual.measureDefs : []

    for (let i = 0; i < defs.length; i++) {
      const def = defs[i]
      // Library measures (qLibraryId set) are already covered by mapMeasures()
      // via the shared measure list — nothing to generate here.
      if (!def || def.qLibraryId || !def.expression) continue
      // A measure with this exact title already exists (e.g. was somehow
      // also present in the library) — bind to it instead of duplicating.
      if (existingNames.has((def.title || '').toLowerCase())) continue

      const fieldMatch = def.expression.match(/\(\s*(?:distinct\s+)?\(?\s*\[?([A-Za-z_][A-Za-z0-9_. ]*?)\]?\s*\)?\s*\)/i)
      const rawFieldRef = fieldMatch?.[1]?.trim() ?? ''
      const resolved = rawFieldRef
        ? resolveQlikFieldToPowerBIField(rawFieldRef, { tables, fieldOwnership, visualContext: { preferredTable: guessVisualTable(visual, tables, fieldOwnership) } })
        : { tableName: null, confidence: 'none', reason: 'Expression has no recognisable field reference' }

      const tableHint = resolved.tableName ?? ''
      const translated = translateExpression(def.expression, tableHint)

      const baseName = def.title?.trim() || `${rawFieldRef || 'Measure'} ${i + 1}`
      const measureName = uniqueMeasureName(baseName, existingNames)
      existingNames.add(measureName.toLowerCase())

      const status = resolved.tableName ? translated.status : 'manual-review'
      const notes  = resolved.tableName
        ? translated.notes
        : `Could not resolve field "${rawFieldRef}" to a table (${resolved.reason ?? 'unknown'}) — verify DAX table reference manually.`

      if (!resolved.tableName) {
        diagnostics.warn(
          DiagnosticCategory.EXPRESSION, visual.id ?? measureName,
          `[MEASURE] Implicit measure generation could not resolve field for "${measureName}"`,
          `Expression: ${def.expression}  Reason: ${notes}`,
        )
      }

      generated.push(createMeasureModel({
        name:              measureName,
        qlikExpression:    def.expression,
        daxExpression:     translated.dax,
        translationStatus: status,
        translationNotes:  notes,
        isImplicit:        true,
      }))
      diagnostics.incrementStat(status === 'translated' ? 'measuresTranslated' : 'measuresFallback')

      console.log(
        `[QlikToCanonicalMapper] Implicit measure generated: visual=${visual.id} expression="${def.expression}" ` +
        `-> measure="${measureName}" dax="${translated.dax}" table=${resolved.tableName ?? 'UNRESOLVED'}`,
      )

      // Point the visual's measure reference at the generated measure name
      // (was the display title, e.g. "Total Products") so buildQueryState's
      // measureMap lookup finds it instead of failing to match any column.
      visual.measures = visual.measures.map((m, idx) => (idx === i ? measureName : m))
    }
  }

  return generated
}

/** Best-effort table context for an implicit measure: majority vote across the visual's own dimension fields, if any. */
function guessVisualTable(visual, tables, fieldOwnership) {
  const dimRefs = visual.dimensionFieldDefs?.length ? visual.dimensionFieldDefs : (visual.dimensions ?? [])
  for (const ref of dimRefs) {
    const r = resolveQlikFieldToPowerBIField(ref, { tables, fieldOwnership })
    if (r.tableName) return r.tableName
  }
  return null
}

function uniqueMeasureName(baseName, existingNamesLower) {
  let name = baseName
  let suffix = 2
  while (existingNamesLower.has(name.toLowerCase())) {
    name = `${baseName} ${suffix++}`
  }
  return name
}

/**
 * Bar/column charts need a value axis to render anything meaningful. If a
 * Qlik bar/column visual has zero measures — not even an inline one (those
 * are already handled by generateImplicitMeasures above) — synthesize a
 * COUNTROWS fallback measure scoped to this exact visual's resolved table,
 * rather than shipping a container with a category axis and no values.
 * Never creates a whole new visual — only fills in the missing value role
 * for a bar/column chart that already exists.
 */
function generateBarChartFallbackMeasures(visuals, tables, measures, fieldOwnership, diagnostics) {
  const existingNames = new Set(measures.map((m) => m.name.toLowerCase()))
  const generated = []

  for (const visual of visuals) {
    if (visual.pbiType !== 'clusteredBarChart' && visual.pbiType !== 'clusteredColumnChart') continue
    if ((visual.measures ?? []).length > 0) continue

    console.log(`Bar chart ${visual.id} has no Qlik measure metadata.`)
    diagnostics.warn(
      DiagnosticCategory.VISUAL, visual.id ?? 'unknown',
      `[MEASURE] Bar chart "${visual.title || visual.id}" has no Qlik measure metadata — creating COUNTROWS fallback`,
      `Qlik dimensions: [${(visual.dimensions ?? []).join(', ')}]`,
    )

    const tableName = guessVisualTable(visual, tables, fieldOwnership)
    if (!tableName) {
      diagnostics.warn(
        DiagnosticCategory.VISUAL, visual.id ?? 'unknown',
        `[MEASURE] Could not resolve a table for bar chart "${visual.title || visual.id}" — fallback measure skipped`,
        'No dimension on this visual resolved to a known table.',
      )
      continue
    }

    const baseName = `${visual.title || visual.qlikType || 'Bar Chart'} Count`
    const measureName = uniqueMeasureName(baseName, existingNames)
    existingNames.add(measureName.toLowerCase())

    const dax = `COUNTROWS('${tableName}')`
    generated.push(createMeasureModel({
      name:              measureName,
      qlikExpression:    '',
      daxExpression:     dax,
      translationStatus: 'fallback',
      translationNotes:  `No Qlik measure metadata on this bar/column chart — row-count fallback over "${tableName}" (resolved from the visual's own dimension).`,
      isImplicit:        true,
    }))
    diagnostics.incrementStat('measuresFallback')

    console.log(`[QlikToCanonicalMapper] Bar chart fallback measure: visual=${visual.id} -> measure="${measureName}" dax="${dax}" table=${tableName}`)

    visual.measures = [measureName]
  }

  return generated
}

// ── Relationships ─────────────────────────────────────────────────────────────

function mapRelationships(rawRels, tables, diagnostics) {
  const result = []
  const seen   = new Set()

  // Build a fast lookup: lower(tableName) → lower(colName) → exact colName
  // This lets us validate and correct casing before the relationship reaches model.bim.
  const tableIndex = new Map()
  for (const t of tables) {
    const colMap = new Map()
    for (const c of t.columns) colMap.set(c.name.toLowerCase(), c.name)
    tableIndex.set(t.name.toLowerCase(), { exactName: t.name, colMap })
  }

  const totalFields = tables.reduce((sum, t) => sum + t.columns.length, 0)
  const candidateCount = rawRels.reduce((sum, r) => sum + (r.fields?.length ?? 0), 0)
  const commonKeyFields = [...new Set(rawRels.flatMap((r) => r.fields ?? []))]
  console.log('[QlikToCanonicalMapper] Relationship extraction:')
  console.log(`  Qlik table count: ${tables.length}`)
  console.log(`  Qlik field count: ${totalFields}`)
  console.log(`  Detected common key fields: ${commonKeyFields.length} [${commonKeyFields.slice(0, 12).join(', ')}${commonKeyFields.length > 12 ? ', ...' : ''}]`)
  console.log(`  Detected associations count: ${rawRels.length}`)
  console.log(`  Detected candidate relationships count: ${candidateCount}`)

  for (const rel of rawRels) {
    if (!Array.isArray(rel.tables) || rel.tables.length < 2) continue

    for (const field of rel.fields ?? []) {
      const fromTableRaw = sanitize(rel.tables[0])
      const toTableRaw   = sanitize(rel.tables[1])
      const colRaw       = sanitize(field)
      if (!fromTableRaw || !toTableRaw || !colRaw) continue

      // Resolve exact names from the index (case-insensitive fallback)
      const fromEntry = tableIndex.get(fromTableRaw.toLowerCase())
      const toEntry   = tableIndex.get(toTableRaw.toLowerCase())

      if (!fromEntry) {
        skipRelationship(diagnostics, rel.id ?? colRaw,
          `${fromTableRaw}.${colRaw}`, `${toTableRaw}.${colRaw}`,
          `source table "${fromTableRaw}" was not extracted from Qlik (may be a synthetic key table ($Syn) or an unmapped table)`)
        continue
      }

      if (!toEntry) {
        skipRelationship(diagnostics, rel.id ?? colRaw,
          `${fromTableRaw}.${colRaw}`, `${toTableRaw}.${colRaw}`,
          `target table "${toTableRaw}" was not extracted from Qlik (may be a synthetic key table ($Syn) or an unmapped table)`)
        continue
      }

      // Direct same-name field match first (the common Qlik associative case).
      let fromCol = fromEntry.colMap.get(colRaw.toLowerCase())
      let toCol   = toEntry.colMap.get(colRaw.toLowerCase())

      // If that fails and the association field name looks like a Qlik
      // synthetic/composite key (e.g. "BusinessEntityID-SalesPersonID" —
      // Qlik concatenates differently-named fields when it can't find one
      // common field name across the tables), try to resolve it back to the
      // two original real fields instead of silently dropping it.
      if ((!fromCol || !toCol) && colRaw.includes('-')) {
        const resolved = resolveSyntheticKey(colRaw, fromEntry, toEntry, diagnostics, rel)
        if (resolved) {
          fromCol = resolved.fromCol
          toCol   = resolved.toCol
        }
      }

      if (!fromCol) {
        skipRelationship(diagnostics, rel.id ?? colRaw,
          `${fromEntry.exactName}.${colRaw}`, `${toEntry.exactName}.${colRaw}`,
          `field "${colRaw}" not found in table "${fromEntry.exactName}". Available columns: ${[...fromEntry.colMap.values()].slice(0, 8).join(', ')}`)
        continue
      }

      if (!toCol) {
        skipRelationship(diagnostics, rel.id ?? colRaw,
          `${fromEntry.exactName}.${colRaw}`, `${toEntry.exactName}.${colRaw}`,
          `field "${colRaw}" not found in table "${toEntry.exactName}". Available columns: ${[...toEntry.colMap.values()].slice(0, 8).join(', ')}`)
        continue
      }

      const key = `${fromEntry.exactName}|${fromCol}|${toEntry.exactName}|${toCol}`
      if (seen.has(key)) {
        diagnostics.incrementStat('relationshipsDuplicate')
        skipRelationship(diagnostics, rel.id ?? colRaw,
          `${fromEntry.exactName}.${fromCol}`, `${toEntry.exactName}.${toCol}`,
          'duplicate of an already-created relationship between the same table/column pair')
        continue
      }
      seen.add(key)

      // Mark both columns as key columns so they're never hidden
      markColumnAsKey(tables, fromEntry.exactName, fromCol)
      markColumnAsKey(tables, toEntry.exactName, toCol)

      result.push(createRelationshipModel({
        id:         rel.id ?? key,
        fromTable:  fromEntry.exactName,
        fromColumn: fromCol,
        toTable:    toEntry.exactName,
        toColumn:   toCol,
      }))
      diagnostics.incrementStat('relationshipsCreated')
    }
  }

  // Power BI requires both sides of a relationship to share the same column
  // data type. Qlik's per-column type resolution (qTags, sample fallback) is
  // done independently per table, so the two sides of an association can
  // disagree — e.g. SalesOrderHeader.SalesPersonID resolving to "string"
  // while SalesPerson.BusinessEntityID resolves to "int64" for the exact
  // same key. A relationship whose columns don't match a Power BI Desktop
  // schema check either fails to activate or silently matches zero rows, so
  // reconcile any mismatch here rather than let it reach model.bim.
  for (const rel of result) {
    reconcileRelationshipColumnTypes(tables, rel, diagnostics)
  }

  // Determine cardinality for every relationship that survived validation.
  // Preferred order: (1) structural name-prefix match, (2) declared/sample
  // row-count comparison, (3) dedup-aware column-uniqueness check. If none
  // of these can determine a side, the relationship is kept but deactivated
  // (never guessed as an active many-to-many) so it doesn't silently corrupt
  // filter propagation — the user can review and activate it manually.
  for (const rel of result) {
    const { cardinality, method } = detectCardinality(rel, tables)
    rel.cardinality       = cardinality
    rel.cardinalityMethod = method

    if (method === 'undetermined') {
      rel.isActive = false
      diagnostics.incrementStat('relationshipsCardinalityUnresolved')
      diagnostics.warn(
        DiagnosticCategory.RELATIONSHIP, rel.id,
        `Cardinality could not be determined for ${rel.fromTable}[${rel.fromColumn}] -> ${rel.toTable}[${rel.toColumn}] — created inactive`,
        'Neither table name structure, row counts, nor sample-data uniqueness resolved which side is "one". Review and activate manually if correct.',
      )
    }

    console.log(
      `[QlikToCanonicalMapper] Relationship: ${rel.fromTable}[${rel.fromColumn}] -> ${rel.toTable}[${rel.toColumn}] ` +
      `cardinality=${cardinality} method=${method} crossFilter=${rel.crossFilterDirection} active=${rel.isActive} name=${rel.id}`,
    )
  }

  // Detect cycles and DEACTIVATE (not remove) the edge that would close them.
  // Power BI supports multiple relationships between the same pair of tables
  // as long as at most one path is active at a time — deactivating preserves
  // the relationship (visible in Model view, usable via USERELATIONSHIP in
  // DAX) instead of silently discarding real Qlik association metadata.
  const safe = breakRelationshipCycles(result, diagnostics)

  diagnostics.incrementStat('qlikAssociationsDetected', rawRels.length)

  console.log('[QlikToCanonicalMapper] Relationship generation summary:')
  console.log(`  Relationships generated: ${safe.length}`)
  console.log(`  Relationships skipped: ${diagnostics.stats.relationshipsSkipped}`)
  console.log(`  Duplicate relationships removed: ${diagnostics.stats.relationshipsDuplicate}`)
  console.log(`  Relationships deactivated (cycle/ambiguity): ${diagnostics.stats.relationshipsDeactivated}`)
  console.log(`  Relationships with unresolved cardinality: ${diagnostics.stats.relationshipsCardinalityUnresolved}`)
  console.log(`  Synthetic keys detected: ${diagnostics.stats.syntheticKeysDetected}`)

  return safe
}

/** Exact-format skip log required for relationship auditing, alongside the diagnostics entry. */
function skipRelationship(diagnostics, id, source, target, reason) {
  console.log(`Relationship skipped:\nSource: ${source}\nTarget: ${target}\nReason: ${reason}`)
  diagnostics.incrementStat('relationshipsSkipped')
  diagnostics.warn(DiagnosticCategory.RELATIONSHIP, id, `Relationship skipped — ${reason}`, `Source: ${source}  Target: ${target}`)
}

/**
 * Resolve a Qlik synthetic/composite association field (e.g.
 * "BusinessEntityID-SalesPersonID") back to the two real, differently-named
 * columns it represents — one from each candidate table — instead of
 * blindly relating same-named fields or silently dropping the association.
 *
 * Only resolves when exactly one part is found in each table (an
 * unambiguous 1:1 split); anything else is skipped with a clear reason
 * rather than guessed.
 */
function resolveSyntheticKey(compositeField, fromEntry, toEntry, diagnostics, rel) {
  const parts = compositeField.split('-').map((p) => p.trim()).filter(Boolean)
  diagnostics.incrementStat('syntheticKeysDetected')

  if (parts.length < 2) {
    console.log('[QlikToCanonicalMapper] Synthetic key detected:')
    console.log(`  Tables: ${fromEntry.exactName}, ${toEntry.exactName}`)
    console.log(`  Fields: ${compositeField}`)
    console.log('  Action: skipped (field could not be split into candidate columns)')
    return null
  }

  const fromCandidates = parts.filter((p) => fromEntry.colMap.has(p.toLowerCase()))
  const toCandidates   = parts.filter((p) => toEntry.colMap.has(p.toLowerCase()))

  console.log('[QlikToCanonicalMapper] Synthetic key detected:')
  console.log(`  Tables: ${fromEntry.exactName}, ${toEntry.exactName}`)
  console.log(`  Fields: ${compositeField}`)

  if (fromCandidates.length === 1 && toCandidates.length === 1) {
    const fromCol = fromEntry.colMap.get(fromCandidates[0].toLowerCase())
    const toCol   = toEntry.colMap.get(toCandidates[0].toLowerCase())
    console.log(`  Action: created direct relationship via original shared fields (${fromEntry.exactName}.${fromCol} -> ${toEntry.exactName}.${toCol})`)
    diagnostics.info(
      DiagnosticCategory.RELATIONSHIP, rel.id ?? compositeField,
      `Synthetic key resolved — composite field "${compositeField}" mapped to ${fromEntry.exactName}.${fromCol} -> ${toEntry.exactName}.${toCol}`,
      `Composite association split into original fields: ${parts.join(', ')}`,
    )
    return { fromCol, toCol }
  }

  console.log('  Action: skipped (ambiguous — could not uniquely resolve original shared fields)')
  diagnostics.warn(
    DiagnosticCategory.RELATIONSHIP, rel.id ?? compositeField,
    `Synthetic key skipped — composite association field "${compositeField}" could not be unambiguously resolved`,
    `Candidates in ${fromEntry.exactName}: [${fromCandidates.join(', ') || 'none'}], in ${toEntry.exactName}: [${toCandidates.join(', ') || 'none'}]`,
  )
  return null
}

// ── Cardinality detection ───────────────────────────────────────────────────

// Qlik uses '-' as a null/missing-value placeholder in exported sample data.
const QLIK_NULL = new Set(['-', '–', '—', '<nil>', 'NULL', 'null'])

/** Deduplicate rows by whole-row key, then extract non-null values for one column. */
function dedupColVals(table, columnName) {
  if (!table?.rows?.length) return []
  const cols   = table.columns ?? []
  const colIdx = cols.findIndex((c) => c.name === columnName)
  if (colIdx < 0) return []

  const seenRows = new Set()
  const vals     = []
  for (const row of table.rows) {
    const rowKey = cols.map((_, i) => {
      const v = row?.[i]; return (v === null || v === undefined) ? '\0' : String(v)
    }).join('\x01')
    if (seenRows.has(rowKey)) continue
    seenRows.add(rowKey)
    const v = row?.[colIdx]
    const s = (v === null || v === undefined) ? null : String(v)
    if (s !== null && s !== '' && !QLIK_NULL.has(s)) vals.push(s)
  }
  return vals
}

/** true/false when uniqueness can be determined from sample rows, null when there's no evidence either way. */
function dedupIsUnique(table, columnName) {
  const vals = dedupColVals(table, columnName)
  if (vals.length === 0) return null
  return vals.length === new Set(vals).size
}

/**
 * Decide which side of a relationship is the "one" side.
 * Returns cardinality relative to fromTable: 'oneToMany' (fromTable is one),
 * 'manyToOne' (toTable is one), 'oneToOne', or 'manyToMany' (undetermined —
 * caller deactivates rather than guess).
 *
 * Priority order (highest-confidence signal first):
 *  1. Qlik's own qKeyType (GetTablesAndKeys) — computed by the Qlik engine
 *     over the FULL dataset. PERFECT_KEY = every value unique in that table.
 *     This is authoritative Qlik metadata, not an inference.
 *  2. Real full row count (also from GetTablesAndKeys) — smaller table is
 *     the "one"/dimension side. Falls back to sample-row length only when
 *     Qlik didn't report a real count for either table.
 *  3. Structural name-prefix match (e.g. "ProductID" belongs to "Product") —
 *     immune to sample-data quirks, used when Qlik key/row-count data is
 *     unavailable or tied.
 *  4. Dedup-aware distinct-value check on the (possibly capped/denormalized)
 *     sample rows — weakest signal, last resort before giving up.
 */
function detectCardinality(rel, tables) {
  const fromTable = tables.find((t) => t.name === rel.fromTable)
  const toTable   = tables.find((t) => t.name === rel.toTable)

  // 1. Qlik's own key-strength classification for these exact fields.
  const fromKeyType = fromTable?.columns.find((c) => c.name === rel.fromColumn)?.qlikKeyType ?? null
  const toKeyType   = toTable?.columns.find((c) => c.name === rel.toColumn)?.qlikKeyType ?? null
  const fromPerfect = fromKeyType === 'PERFECT_KEY'
  const toPerfect   = toKeyType === 'PERFECT_KEY'

  if (fromPerfect !== toPerfect) {
    return fromPerfect
      ? { cardinality: 'oneToMany', method: 'qlik-key-type' }
      : { cardinality: 'manyToOne', method: 'qlik-key-type' }
  }
  if (fromPerfect && toPerfect) {
    return { cardinality: 'oneToOne', method: 'qlik-key-type' }
  }

  // 2. Real full row counts from Qlik (GetTablesAndKeys), not a capped sample.
  const fromRC = fromTable?.rowCount ?? (fromTable?.rows?.length ?? null)
  const toRC    = toTable?.rowCount   ?? (toTable?.rows?.length   ?? null)
  if (fromRC !== null && toRC !== null && fromRC !== toRC) {
    return fromRC < toRC
      ? { cardinality: 'oneToMany', method: 'row-count' }
      : { cardinality: 'manyToOne', method: 'row-count' }
  }

  // 3. Structural name-prefix match.
  const fromNorm = rel.fromTable.toLowerCase().replace(/[^a-z0-9]/g, '')
  const toNorm    = rel.toTable.toLowerCase().replace(/[^a-z0-9]/g, '')
  const colNorm   = rel.fromColumn.toLowerCase().replace(/[^a-z0-9]/g, '')
  const fromPfxLen = colNorm.startsWith(fromNorm) ? fromNorm.length : 0
  const toPfxLen    = colNorm.startsWith(toNorm)   ? toNorm.length   : 0

  if (fromPfxLen !== toPfxLen) {
    return fromPfxLen > toPfxLen
      ? { cardinality: 'oneToMany', method: 'name-prefix' }
      : { cardinality: 'manyToOne', method: 'name-prefix' }
  }

  // 4. Last resort: dedup-aware uniqueness check on sample rows.
  const fromUnique = dedupIsUnique(fromTable, rel.fromColumn)
  const toUnique    = dedupIsUnique(toTable, rel.toColumn)

  if (fromUnique === true && toUnique === false) return { cardinality: 'oneToMany', method: 'uniqueness' }
  if (toUnique === true && fromUnique === false)  return { cardinality: 'manyToOne', method: 'uniqueness' }
  if (fromUnique === true && toUnique === true)   return { cardinality: 'oneToOne',  method: 'both-unique' }

  return { cardinality: 'manyToMany', method: 'undetermined' }
}

/**
 * Union-Find cycle detection. Returns the SAME relationships, with any edge
 * that would close a cycle marked isActive=false instead of removed — Power
 * BI allows multiple relationships between tables as long as only one path
 * is active, so deactivating preserves the real Qlik association instead of
 * discarding it (it can be turned on manually or used via USERELATIONSHIP).
 *
 * The graph is treated as undirected (Power BI cross-filters both ways
 * structurally even on single-direction relationships). For each edge we
 * check whether fromTable and toTable are already in the same connected
 * component; if so, this edge would close a cycle, so it is deactivated.
 */
function breakRelationshipCycles(relationships, diagnostics) {
  const parent = new Map()
  const rank   = new Map()

  function find(x) {
    if (!parent.has(x)) { parent.set(x, x); rank.set(x, 0) }
    // Iterative path compression to avoid call-stack overflow on wide graphs
    let root = x
    while (parent.get(root) !== root) root = parent.get(root)
    let cur = x
    while (cur !== root) { const next = parent.get(cur); parent.set(cur, root); cur = next }
    return root
  }

  function union(x, y) {
    const px = find(x)
    const py = find(y)
    if (px === py) return false   // same component → adding this edge creates a cycle
    if ((rank.get(px) ?? 0) < (rank.get(py) ?? 0)) {
      parent.set(px, py)
    } else if ((rank.get(px) ?? 0) > (rank.get(py) ?? 0)) {
      parent.set(py, px)
    } else {
      parent.set(py, px)
      rank.set(px, (rank.get(px) ?? 0) + 1)
    }
    return true
  }

  const kept        = []
  const deactivated = []

  for (const rel of relationships) {
    if (union(rel.fromTable, rel.toTable)) {
      kept.push(rel)
    } else {
      rel.isActive = false
      kept.push(rel)
      deactivated.push(rel)
      const chain = `${rel.fromTable}[${rel.fromColumn}] -> ${rel.toTable}[${rel.toColumn}]`
      console.log(`[QlikToCanonicalMapper] Cyclic dependency detected — relationship DEACTIVATED: ${chain}`)
      diagnostics?.warn(
        DiagnosticCategory.RELATIONSHIP,
        rel.id ?? `${rel.fromTable}-${rel.toTable}`,
        `Relationship deactivated to avoid ambiguous circular filter propagation: ${chain}`,
        'Relationship is preserved with isActive=false. Activate manually via USERELATIONSHIP() in DAX if this path is actually needed.',
      )
      diagnostics?.incrementStat('relationshipsDeactivated')
    }
  }

  if (deactivated.length > 0) {
    console.log(`[QlikToCanonicalMapper] Cycle handling summary: ${kept.length - deactivated.length} active, ${deactivated.length} deactivated`)
    console.log(`  Deactivated: ${deactivated.map((r) => `${r.fromTable}->${r.toTable}`).join(', ')}`)
  }

  return kept
}

/** Ensure a key column used in a relationship is never hidden. */
function markColumnAsKey(tables, tableName, colName) {
  const table = tables.find((t) => t.name === tableName)
  if (!table) return
  const col = table.columns.find((c) => c.name === colName)
  if (col) {
    col.isKey    = true
    col.isHidden = false  // key columns must be visible for relationships to work
  }
}

/**
 * If a relationship's two columns resolved to different Power BI data
 * types, align them onto one type so the relationship is valid in
 * model.bim. Power BI removes any relationship whose two endpoints do not
 * share an identical data type (this surfaces on data refresh/reload), so
 * every mismatch must be reconciled — never left as-is.
 *   1. One side is string, the other a real type → adopt the real type.
 *   2. Both sides are non-string but disagree (e.g. int64 vs datetime, the
 *      result of independent per-table sample inference guessing differently
 *      for the same key) → fall back to string, which every key value can
 *      hold and which keeps the join valid instead of letting Power BI drop
 *      the relationship silently.
 */
function reconcileRelationshipColumnTypes(tables, rel, diagnostics) {
  const fromTable = tables.find((t) => t.name === rel.fromTable)
  const toTable   = tables.find((t) => t.name === rel.toTable)
  const fromCol   = fromTable?.columns.find((c) => c.name === rel.fromColumn)
  const toCol     = toTable?.columns.find((c) => c.name === rel.toColumn)
  if (!fromCol || !toCol || fromCol.dataType === toCol.dataType) return

  const STRING = 'string'
  let resolvedType
  if (fromCol.dataType === STRING && toCol.dataType !== STRING) resolvedType = toCol.dataType
  else if (toCol.dataType === STRING && fromCol.dataType !== STRING) resolvedType = fromCol.dataType
  else resolvedType = STRING   // both non-string but disagree → safe common type

  diagnostics.info(
    DiagnosticCategory.RELATIONSHIP, rel.id,
    `Relationship column type mismatch reconciled — ` +
    `${rel.fromTable}.${rel.fromColumn} was ${fromCol.dataType}, ${rel.toTable}.${rel.toColumn} was ${toCol.dataType}, ` +
    `both set to ${resolvedType}`,
    resolvedType === STRING && fromCol.dataType !== STRING && toCol.dataType !== STRING
      ? 'Both sides had different non-string types; aligned to string so Power BI keeps the relationship after refresh.'
      : 'One side had fallen back to the sample-inference default; the other side\'s Qlik-tag-resolved type was adopted.',
  )
  fromCol.dataType = resolvedType
  toCol.dataType   = resolvedType
  fromCol.summarizeBy = isNumeric(resolvedType) && !looksLikeIdOrCode(fromCol.sourceField ?? fromCol.name) ? 'sum' : 'none'
  toCol.summarizeBy   = isNumeric(resolvedType) && !looksLikeIdOrCode(toCol.sourceField ?? toCol.name) ? 'sum' : 'none'
}

// ── Visuals ───────────────────────────────────────────────────────────────────

function mapVisuals(rawVisuals, diagnostics) {
  // Power BI canvas dimensions
  const PBI_W = 1280
  const PBI_H = 720
  
  // Visual area dimensions (accounting for left sidebar)
  const SIDEBAR_WIDTH = 130
  const VISUAL_AREA_X = 145      // Start of visual area (after sidebar + margin)
  const VISUAL_AREA_Y = 80       // Top margin for KPI cards
  const VISUAL_AREA_WIDTH = 1117 // Available width for visuals
  const VISUAL_AREA_HEIGHT = 630 // Available height for visuals

  const visuals     = []
  const pagesMeta   = new Map()   // rawPageId → { sheetId, title, ordinal }
  const pageVisIds  = new Map()   // rawPageId → string[]
  const seenVisualIds = new Map() // qlik visual id -> count, to detect duplicates in the source metadata itself

  console.log(`[QlikToCanonicalMapper] Qlik visual extraction: ${rawVisuals.length} visual(s) detected across all sheets`)
  console.log(`[QlikToCanonicalMapper] Power BI canvas: ${PBI_W}x${PBI_H}`)
  console.log(`[QlikToCanonicalMapper] Visual area: x=${VISUAL_AREA_X}, y=${VISUAL_AREA_Y}, width=${VISUAL_AREA_WIDTH}, height=${VISUAL_AREA_HEIGHT}`)

  for (const v of rawVisuals) {
    const dupCount = (seenVisualIds.get(v.id) ?? 0) + 1
    seenVisualIds.set(v.id, dupCount)
    if (dupCount > 1) {
      console.log('Duplicate visual generation detected.')
      console.log(`Qlik visual ID: ${v.id}`)
      console.log(`Generated visuals: (would be ${dupCount} — only the first is kept)`)
      console.log('Reason: The same Qlik visual ID appeared more than once in extracted metadata (duplicate sheet cell reference).')
      diagnostics.warn(
        DiagnosticCategory.VISUAL, v.id ?? 'unknown',
        `Duplicate Qlik visual ID "${v.id}" encountered — skipping the repeat so only one Power BI visual is generated`,
        `This is the ${dupCount}${dupCount === 2 ? 'nd' : dupCount === 3 ? 'rd' : 'th'} occurrence.`,
      )
      diagnostics.incrementStat('visualsDuplicate')
      continue
    }

    // Only migrate objects actually placed on a real Qlik sheet. Global/master
    // objects not placed on any sheet (e.g. a listbox that exists in the app
    // but was never dragged onto a sheet, or internal structural objects) were
    // previously collected onto a synthetic "Migrated from Qlik" page — that
    // produced pages/visuals with no counterpart in the actual Qlik report.
    // Logged (not silently dropped) so the omission is auditable.
    if (!v.sheetId) {
      console.log(`[QlikToCanonicalMapper] Skipped — not placed on any Qlik sheet: id=${v.id ?? 'unknown'} type=${v.type ?? 'unknown'} title="${v.title ?? ''}"`)
      diagnostics.warn(
        DiagnosticCategory.VISUAL, v.id ?? 'unknown',
        `Qlik object "${v.title || v.id}" (${v.type}) is not placed on any sheet — excluded from migration`,
        'Only visuals placed on a real Qlik sheet are migrated; this object exists in the app but was never added to a sheet.',
      )
      diagnostics.incrementStat('visualsSkipped')
      continue
    }

    // Register the page BEFORE checking visual type support so that Qlik sheets
    // whose every visual is unsupported (extension, actionbutton, video, etc.)
    // still appear in the Power BI report with a fallback visual instead of
    // silently disappearing from the page list entirely.
    const rawPageId  = v.sheetId
    const pageTitle  = v.sheetTitle ?? 'Migrated from Qlik'
    const pageOrd    = v.sheetOrdinal ?? 0

    if (!pagesMeta.has(rawPageId)) {
      pagesMeta.set(rawPageId, { sheetId: rawPageId, title: pageTitle, ordinal: pageOrd })
      console.log(`[QlikToCanonicalMapper] Sheet registered: "${pageTitle}" (id=${rawPageId}, ord=${pageOrd})`)
    }
    if (!pageVisIds.has(rawPageId)) pageVisIds.set(rawPageId, [])

    let spec = VisualTypeMapper.map(v.type ?? '')

    if (!spec) {
      // Per requirement: never skip unsupported visuals — create a tableEx fallback
      // so the user can still see the visual placeholder on the migrated page.
      diagnostics.warn(
        DiagnosticCategory.VISUAL,
        v.title ?? v.id ?? 'unknown',
        `Unsupported Qlik visual type: "${v.type ?? 'unknown'}" — created tableEx fallback`,
        VisualTypeMapper.unsupportedNote(v.type),
      )
      diagnostics.incrementStat('visualsUnsupported')
      spec = { pbiType: 'tableEx', dimensionSlots: 4, measureSlots: 4 }
    }

    const allFields  = Array.isArray(v.fields) ? v.fields : []
    const dimensions = Array.isArray(v.dimensions)
      ? v.dimensions.slice(0, spec.dimensionSlots)
      : allFields.slice(0, spec.dimensionSlots)
    const measures = Array.isArray(v.measures)
      ? v.measures.slice(0, spec.measureSlots)
      : allFields.slice(spec.dimensionSlots, spec.dimensionSlots + spec.measureSlots)

    // Raw Qlik field lineage, sliced to the same length/order as dimensions/measures
    // above, so index i in `dimensions` and `dimensionFieldDefs` refer to the same field.
    const dimensionFieldDefs = Array.isArray(v.dimensionFieldDefs)
      ? v.dimensionFieldDefs.slice(0, dimensions.length)
      : []
    const measureDefs = Array.isArray(v.measureDefs)
      ? v.measureDefs.slice(0, measures.length)
      : []

    // Map Qlik bounds to PBI pixels.
    // Qlik returns bounds in one of several formats depending on version/engine call:
    //   • Normalised  (0–1):   { x:0.1, y:0.2,  width:0.5,  height:0.3 }
    //   • Percentage (0–100):  { x:10,  y:20,   width:50,   height:30  }  ← qlik engine
    //     GetLayout `cells[].bounds` on classic sheets returns THIS format (a 100x100
    //     logical grid), and it is the common case, not a rare "older build" — confirmed
    //     against a live Qlik Sense app where every visual returned 0-100 scale bounds.
    // Previously only the 0-1 case was handled and the 0-100 case fell through to a
    // zeroed-out position, which sent every real visual on the sheet to the fallback
    // grid layout (see PbirVisualWriter.gridPosition), stacking rows past the page's
    // height and leaving the visible canvas mostly/entirely empty.
    const b = v.bounds
    const scale = b && b.width > 0 && b.height > 0
      ? (b.width <= 1 && b.height <= 1 ? 1 : (b.width <= 100 && b.height <= 100 ? 100 : null))
      : null
    const boundsNormalized = scale !== null

    let position = { x: 0, y: 0, width: 0, height: 0 }
    let layoutSource = 'fallback'
    
    if (!boundsNormalized) {
      console.log(`[QlikToCanonicalMapper] Qlik layout metadata missing for visual ${v.id ?? 'unknown'}. Using dashboard-style grid fallback.`)
    }
    
    if (boundsNormalized) {
      layoutSource = 'qlik'
      
      // Normalize bounds to 0-1 range
      const sn = (n) => (typeof n === 'number' && isFinite(n)) ? n / scale : 0
      const normalizedX = Math.max(0, sn(b.x))
      const normalizedY = Math.max(0, sn(b.y))
      const normalizedW = sn(b.width)
      const normalizedH = sn(b.height)
      
      // Scale to Power BI visual area (accounting for sidebar)
      // Map Qlik's 0-1 coordinates to the visual area, not the full canvas
      const scaledX = normalizedX * VISUAL_AREA_WIDTH
      const scaledY = normalizedY * VISUAL_AREA_HEIGHT
      const scaledW = Math.max(60, normalizedW * VISUAL_AREA_WIDTH)
      const scaledH = Math.max(40, normalizedH * VISUAL_AREA_HEIGHT)
      
      // Add visual area offset to position visuals correctly (after sidebar)
      const finalX = VISUAL_AREA_X + scaledX
      const finalY = VISUAL_AREA_Y + scaledY
      
      // Clamp to canvas boundaries
      const clampedW = Math.min(scaledW, PBI_W - finalX)
      const clampedH = Math.min(scaledH, PBI_H - finalY)
      
      position = {
        x:      Math.round(Math.min(finalX, PBI_W - clampedW)),
        y:      Math.round(Math.min(finalY, PBI_H - clampedH)),
        width:  Math.round(clampedW),
        height: Math.round(clampedH),
      }
      
      console.log(
        `[QlikToCanonicalMapper] Visual layout: id=${v.id ?? 'unknown'} title="${v.title ?? ''}" ` +
        `qlikBounds={x:${b.x.toFixed(2)}, y:${b.y.toFixed(2)}, w:${b.width.toFixed(2)}, h:${b.height.toFixed(2)}} (scale=${scale}) ` +
        `normalizedBounds={x:${normalizedX.toFixed(3)}, y:${normalizedY.toFixed(3)}, w:${normalizedW.toFixed(3)}, h:${normalizedH.toFixed(3)}} ` +
        `pbiPosition={x:${position.x}, y:${position.y}, w:${position.width}, h:${position.height}} ` +
        `layoutSource=${layoutSource}`,
      )
    }

    const visual = createVisualModel({
      id:         v.id ?? `visual_${visuals.length}`,
      qlikType:   v.type ?? '',
      pbiType:    spec.pbiType,
      title:      sanitize(v.title ?? ''),
      pageId:     rawPageId,
      dimensions,
      measures,
      dimensionFieldDefs,
      measureDefs,
      properties: v.properties ?? {},
      position,
      isMapped:   true,
      isFallback: !VisualTypeMapper.isSupported(v.type ?? ''),
      sourceSheetId: rawPageId,
      layoutSource,
      qlikBounds: b,
    })

    // Summary log for this visual
    if (!boundsNormalized) {
      console.log(
        `[QlikToCanonicalMapper] Visual mapped: [${v.type ?? '?'} -> ${spec.pbiType}] id=${v.id ?? '?'} title="${v.title ?? ''}" ` +
        `sheetId=${rawPageId} sheetName="${pageTitle}" qlikBounds=none ` +
        `pbiPosition={x:${position.x},y:${position.y},w:${position.width},h:${position.height}} layoutSource=fallback`,
      )
    }
    
    visuals.push(visual)
    pageVisIds.get(rawPageId).push(visual.id)
    diagnostics.incrementStat('visualsMapped')
  }

  // Per-sheet summary — required trace data: sheet count, id, name, visual
  // count per sheet, matched against the requirement that generated Power BI
  // visual count for a sheet must equal its Qlik visual count.
  console.log(`[QlikToCanonicalMapper] Qlik sheet count: ${pagesMeta.size}`)
  for (const [sheetId, meta] of pagesMeta) {
    console.log(`  Sheet: id=${sheetId} name="${meta.title}" qlikVisualCount=${pageVisIds.get(sheetId)?.length ?? 0}`)
  }

  // Build pages sorted by Qlik sheet ordinal
  const sortedMeta = [...pagesMeta.values()].sort((a, b) => a.ordinal - b.ordinal)

  const pages = sortedMeta.length > 0
    ? sortedMeta.map((p) =>
        createPageModel({
          id:        p.sheetId,
          name:      p.title,
          ordinal:   p.ordinal,
          visualIds: pageVisIds.get(p.sheetId) ?? [],
          width:     PBI_W,
          height:    PBI_H,
        }),
      )
    : [
        createPageModel({
          id:        'ReportSection',
          name:      'Migrated from Qlik',
          ordinal:   0,
          visualIds: pageVisIds.get('ReportSection') ?? [],
          width:     PBI_W,
          height:    PBI_H,
        }),
      ]

  return { pages, visuals }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Guess which table a Qlik expression refers to by matching table names
 * against the field references in the expression.
 */
function guessTable(expr, tableNames) {
  for (const name of tableNames) {
    if (new RegExp(`\\b${escapeRe(name)}\\.`, 'i').test(expr)) return name
  }
  return ''
}

function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }

/**
 * Strip a leading "<measureName> = " assignment prefix that the AI DAX
 * translator sometimes includes despite being told to return the expression
 * body only. Only strips when the prefix is an EXACT match on this measure's
 * own name (case-insensitive), so it can never accidentally cut into a
 * legitimate expression.
 */
function stripLeadingMeasureNameAssignment(dax, measureName) {
  if (!measureName) return dax
  const escaped = escapeRe(measureName)
  const re = new RegExp(`^\\s*${escaped}\\s*=\\s*`, 'i')
  return dax.replace(re, '').trim() || dax
}

function normalizeDataType(value) {
  const v = String(value ?? '').trim().toLowerCase()
  if (/^(int64|int|integer|long)$/.test(v))             return 'int64'
  if (/^(double|decimal|float|number)$/.test(v))        return 'double'
  if (/^(bool|boolean)$/.test(v))                       return 'boolean'
  if (/^(datetime|date|time|timestamp)$/.test(v))       return 'dateTime'
  return 'string'
}

/**
 * Qlik's own qTags (GetTablesAndKeys, scanned over the FULL column, not a
 * capped sample) are the authoritative type signal — $text/$ascii, $numeric,
 * $integer, $date, $timestamp. Returns null when tags are absent/unrecognised
 * so the caller can fall back to the (weaker) sample-value heuristic.
 * Qlik has no native boolean tag — SQL bit/boolean columns come through as
 * plain $numeric+$integer, so they cannot be distinguished from any other
 * whole-number field by tags alone.
 */
function mapQlikTagsToDataType(tags) {
  if (!Array.isArray(tags) || tags.length === 0) return null
  const has = (t) => tags.includes(t)
  if (has('$date') || has('$timestamp')) return 'dateTime'
  if (has('$numeric') && has('$integer')) return 'int64'
  if (has('$numeric'))                   return 'double'
  if (has('$text') || has('$ascii'))      return 'string'
  return null
}

/**
 * Resolve a column's Power BI data type: Qlik's own qTags first (authoritative,
 * full-column scan), falling back to the sample-value heuristic only when tags
 * are unavailable for this field (e.g. GetTablesAndKeys didn't cover it).
 */
function resolveColumnDataType(sampleInferredType, keyInfo, hasAlphaSample = false) {
  const tagType = mapQlikTagsToDataType(keyInfo?.tags)
  // Real extracted letters beat a numeric tag: the tag only reflects the
  // dual value's qNum side, but the column's actual data is now the qText
  // label — keeping the tag's numeric type here would type the column as a
  // number while every row holds text.
  if (hasAlphaSample && (tagType === 'int64' || tagType === 'double')) return 'string'
  return tagType ?? normalizeDataType(sampleInferredType)
}

/**
 * ID/key/code-like field names (CustomerID, ProductID, EmployeeCode,
 * AccountNumber, ZipCode, PostalCode, …) should never default to SUM in
 * Power BI even when their underlying data is genuinely numeric (Qlik's own
 * tags confirm that) — the data TYPE stays whatever Qlik/the source
 * confirms, only the default aggregation behavior is suppressed.
 */
function looksLikeIdOrCode(fieldName) {
  const f = String(fieldName ?? '')
  return /(ID|Id)$/.test(f) || /(Code|Number|GUID|Guid)$/.test(f) || /(Zip|Postal)/i.test(f)
}

function isNumeric(dt) { return dt === 'int64' || dt === 'double' }

function sanitize(value) {
  return String(value ?? '').replace(/[^\x20-\x7E]/g, '').trim()
}
