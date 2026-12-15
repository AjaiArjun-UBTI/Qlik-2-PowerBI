/**
 * SemanticModelWriter
 *
 * Converts the canonical model into a Power BI TMSL (Tabular Model
 * Scripting Language) object that is written to model.bim.
 *
 * Each table's partition source is chosen per table:
 *  - If the Qlik load script names a real external connection
 *    (`LIB CONNECT TO` + `FROM db.schema.table`), the partition is a live
 *    M connection back to that system (see buildLiveSourceMQuery).
 *  - Otherwise the partition falls back to the real rows extracted live from
 *    Qlik via the Engine API (see buildInlineMQuery) — never fabricated data.
 * Either way the file opens in Power BI Desktop without needing credentials
 * up front; live-connection partitions still need Power BI Desktop or the
 * gateway to be pointed at the source system before Refresh will succeed.
 */

import crypto from 'node:crypto'
import { DiagnosticCategory } from '../validation/MigrationDiagnostics.mjs'

const uuid = () => crypto.randomUUID()

// ── Entry point ───────────────────────────────────────────────────────────────

/**
 * Build a map of table name → Set of column names that are used as key columns
 * in relationships. This ensures that live-source tables include all necessary
 * key columns in their Table.SelectColumns step, even if those columns weren't
 * in the original Qlik SELECT statement.
 */
function buildKeyColumnsIndex(relationships) {
  const index = new Map()
  
  for (const rel of relationships) {
    // Add fromColumn to fromTable's key columns
    const fromKey = String(rel.fromTable ?? '').toLowerCase()
    if (!index.has(fromKey)) {
      index.set(fromKey, new Set())
    }
    index.get(fromKey).add(rel.fromColumn)
    
    // Add toColumn to toTable's key columns
    const toKey = String(rel.toTable ?? '').toLowerCase()
    if (!index.has(toKey)) {
      index.set(toKey, new Set())
    }
    index.get(toKey).add(rel.toColumn)
  }
  
  return index
}

// ── Entry point (continued) ───────────────────────────────────────────────────

/**
 * @param {CanonicalModel}      canonicalModel
 * @param {MigrationDiagnostics} diagnostics
 * @returns {object}  model.bim TMSL object
 */
export function buildModelBim(canonicalModel, diagnostics) {
  // Collect all key columns from relationships before building tables
  // so live-source M queries can ensure they're included in Table.SelectColumns
  const keyColumnsByTable = buildKeyColumnsIndex(canonicalModel.relationships)

  const tables = [
    ...canonicalModel.tables.map((t) => buildTable(t, diagnostics, keyColumnsByTable)),
    ...buildMeasuresTable(canonicalModel.measures, diagnostics),
  ]

  // Build a lookup: exact table name → Set of exact column names
  // This is the ground truth we validate relationships against.
  const tableColIndex = buildTableColumnIndex(tables)

  const relationships = canonicalModel.relationships
    .map((rel) => validateAndBuildRelationship(rel, tableColIndex, diagnostics))
    .filter(Boolean)

  return {
    name: 'Model',
    compatibilityLevel: 1550,
    model: {
      culture: 'en-US',
      defaultPowerBIDataSourceVersion: 'powerBI_V3',
      tables,
      relationships,
      annotations: [
        { name: 'PBI_QueryOrder', value: JSON.stringify(tables.map((t) => t.name)) },
      ],
    },
  }
}

/**
 * Build a case-insensitive-capable index of the TMSL tables we actually wrote.
 * Returns Map<lowerTableName, { exactName, cols: Map<lowerColName, exactColName> }>
 */
function buildTableColumnIndex(tmslTables) {
  const index = new Map()
  for (const t of tmslTables) {
    const cols = new Map()
    for (const c of t.columns ?? []) {
      cols.set(c.name.toLowerCase(), c.name)
    }
    index.set(t.name.toLowerCase(), { exactName: t.name, cols })
  }
  return index
}

/**
 * Validate a relationship against the TMSL table/column inventory.
 * - Exact name match first (fast path)
 * - Case-insensitive fallback (Qlik associations are sometimes mis-cased)
 * - Returns null (and logs a diagnostic) if either side can't be resolved.
 */
function validateAndBuildRelationship(rel, tableColIndex, diagnostics) {
  const fromResolved = resolveTableCol(rel.fromTable, rel.fromColumn, tableColIndex)
  const toResolved   = resolveTableCol(rel.toTable,   rel.toColumn,   tableColIndex)

  if (!fromResolved) {
    diagnostics?.warn(
      DiagnosticCategory.RELATIONSHIP,
      rel.id ?? 'unknown',
      `Relationship skipped — "${rel.fromTable}"[${rel.fromColumn}] not found in model`,
      `Check that the Qlik table "${rel.fromTable}" was extracted and contains the field "${rel.fromColumn}"`,
    )
    return null
  }

  if (!toResolved) {
    diagnostics?.warn(
      DiagnosticCategory.RELATIONSHIP,
      rel.id ?? 'unknown',
      `Relationship skipped — "${rel.toTable}"[${rel.toColumn}] not found in model`,
      `Check that the Qlik table "${rel.toTable}" was extracted and contains the field "${rel.toColumn}"`,
    )
    return null
  }

  return buildRelationship({
    ...rel,
    fromTable:  fromResolved.tableName,
    fromColumn: fromResolved.colName,
    toTable:    toResolved.tableName,
    toColumn:   toResolved.colName,
  })
}

/**
 * Try to resolve tableName + colName against the index.
 * Returns { tableName, colName } using the exact casing stored in the model,
 * or null if neither table nor column can be found.
 */
function resolveTableCol(rawTable, rawCol, index) {
  const tKey = rawTable?.toLowerCase() ?? ''
  const cKey = rawCol?.toLowerCase()   ?? ''

  const tableEntry = index.get(tKey)
  if (!tableEntry) return null

  const exactCol = tableEntry.cols.get(cKey)
  if (!exactCol) return null

  return { tableName: tableEntry.exactName, colName: exactCol }
}

// ── Table ─────────────────────────────────────────────────────────────────────

function buildTable(table, diagnostics, keyColumnsByTable = new Map()) {
  // Prefer a live connection back to the Qlik table's real source system
  // (parsed from the Qlik load script's `LIB CONNECT TO` + `FROM db.schema.table`)
  // over embedding a static snapshot. Only fall back to the inline snapshot when
  // no live source could be identified from the script.
  const liveSource = parseQlikSource(table.sourceScript)

  // Every TMSL data column must declare a `sourceColumn` binding it to the
  // name the partition's M query actually emits. When it is omitted, Power BI
  // defaults the binding to the column `name`; that works for inline/snapshot
  // partitions (which emit columns named after `col.name`) but BREAKS on
  // live-source partitions, whose `Table.SelectColumns` step emits the original
  // SQL field names (`col.sourceField`). A relationship key column whose
  // sanitized `name` differs from its `sourceField` then fails to bind on
  // refresh, and Power BI silently drops any relationship on that column —
  // which is why relationships disappeared after a data refresh. Bind each
  // column to the exact name its partition produces so the key columns survive.
  const columns = table.columns.map((col) => ({
    name:         col.name,
    dataType:     col.dataType,
    isHidden:     col.isHidden ? true : undefined,
    sourceColumn: liveSource ? (col.sourceField || col.name) : col.name,
    lineageTag:   uuid(),
    summarizeBy:  col.summarizeBy,
    // Dual-value text label columns (e.g. Month -> "Jan") pair with a hidden
    // numeric column so Power BI orders them naturally instead of A-Z — see
    // QlikToCanonicalMapper's sortColumnMap wiring.
    ...(col.sortByColumn ? { sortByColumn: col.sortByColumn } : {}),
    annotations:  [{ name: 'SummarizationSetBy', value: 'Automatic' }],
  }))

  let mExpression
  let sourceKind
  if (liveSource) {
    // Get key columns for this table from relationships
    const keyColumns = keyColumnsByTable.get(table.name.toLowerCase()) || new Set()
    mExpression = buildLiveSourceMQuery(table, liveSource, keyColumns)
    sourceKind  = 'live-source-connection'
    diagnostics?.incrementStat('tablesWithLiveSource')
    diagnostics?.info(
      DiagnosticCategory.SOURCE, table.name,
      `[SOURCE] Live connection detected — LIB CONNECT TO '${liveSource.connectionName}' → ${liveSource.database}.${liveSource.schema}.${liveSource.table}`,
      liveSource.server ? `Parsed server: ${liveSource.server}` : 'Server name could not be parsed from the connection name — Source step uses the raw Qlik connection name and will need the datasource path set in Power BI once opened.',
    )
  } else {
    mExpression = table.rows.length > 0
      ? buildInlineMQuery(table.name, table.columns, table.rows)
      : buildEmptyMQuery(table.name, table.columns)
    sourceKind = table.rows.length > 0 ? 'extracted-qlik-sample-data' : 'empty'
    diagnostics?.incrementStat('tablesWithSampleFallback')
    diagnostics?.warn(
      DiagnosticCategory.SOURCE, table.name,
      `[SOURCE] No external connection string found in the Qlik load script for "${table.name}" — partition uses ${table.rows.length} row(s) extracted live from Qlik via the Engine API`,
      'This is real data pulled from the Qlik app (not fabricated), but it is a snapshot, not a live connection. Replace the Source step with the original system once confirmed.',
    )
  }

  return {
    name:        table.name,
    lineageTag:  uuid(),
    columns,
    partitions: [
      {
        name:   'Partition',
        mode:   'import',
        source: { type: 'm', expression: mExpression },
      },
    ],
    annotations: [
      { name: 'PBI_ResultType',      value: 'Table' },
      { name: 'QlikSourceScript',    value: table.sourceScript.slice(0, 512) },
      { name: 'MigrationSourceKind', value: sourceKind },
    ],
  }
}

// ── Qlik source-script parsing ────────────────────────────────────────────────

/**
 * Extract a live external connection from a table's captured Qlik load-script
 * text, which (since server/index.mjs buildScriptLogicMap) begins with the
 * `LIB CONNECT TO '<name>'` statement that was active when the table's LOAD
 * block ran, followed by the LOAD/SELECT block itself.
 *
 * Only handles the common Qlik "LOAD ... ; SELECT ... FROM db.schema.table;"
 * ODBC/OLEDB passthrough pattern — the one unambiguous case where the real
 * source system (database + schema + table) can be read directly out of the
 * script without guessing. Anything else (INLINE data, RESIDENT loads,
 * calculated/derived tables, unrecognised script shapes) returns null so the
 * caller falls back to the real-extracted-sample-data partition instead of
 * emitting a connection string built on a guess.
 */
function parseQlikSource(sourceScript) {
  if (!sourceScript) return null

  const connectMatch = sourceScript.match(/LIB\s+CONNECT\s+TO\s+'([^']+)'/i)
  const fromMatch     = sourceScript.match(/FROM\s+([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)\.\[?([A-Za-z0-9_ ]+)\]?\s*;/i)

  if (!connectMatch || !fromMatch) return null

  const connectionName = connectMatch[1].trim()
  const [, database, schema, table] = fromMatch

  // Qlik Sense's ODBC/OLEDB connection wizard names auto-created SQL Server
  // connections "<Provider>_<server>" — e.g. "Microsoft_SQL_Server_MYHOST".
  // This is a naming convention, not a guarantee, so only strip a recognised
  // provider prefix; if none matches, `server` stays null and the caller
  // falls back rather than emitting a guessed hostname.
  const knownPrefixes = [
    /^Microsoft_SQL_Server_/i,
    /^SQL_Server_/i,
    /^MSSQL_/i,
    /^ODBC_SQL_Server_/i,
  ]
  let server = null
  for (const prefix of knownPrefixes) {
    if (prefix.test(connectionName)) {
      server = connectionName.replace(prefix, '').trim()
      break
    }
  }

  const selectColumns = parseSelectColumns(sourceScript)

  return { connectionName, database, schema, table, server, selectColumns }
}

/** Pull the literal column list out of the script's own `SELECT ... FROM` clause. */
function parseSelectColumns(sourceScript) {
  const match = sourceScript.match(/SELECT\s+([\s\S]*?)\s+FROM\s+/i)
  if (!match) return []

  const selectClause = match[1].trim()
  
  // If SELECT *, don't return columns - caller should skip SelectColumns step
  if (selectClause === '*' || /^\*\s*$/.test(selectClause)) {
    return []
  }

  return selectClause
    .split(',')
    .map((s) => {
      // Handle "ColumnName AS Alias" - we want the original column name
      const aliasMatch = s.match(/^(.+?)\s+AS\s+/i)
      if (aliasMatch) {
        return aliasMatch[1].trim().replace(/^"|"$/g, '').replace(/^\[|\]$/g, '')
      }
      return s.replace(/\r?\n/g, ' ').trim().replace(/^"|"$/g, '').replace(/^\[|\]$/g, '')
    })
    .filter(Boolean)
}

function buildLiveSourceMQuery(table, src, keyColumns = new Set()) {
  const step = (prefix) => mStepName(prefix, table.name)
  const lines = [
    `// Qlik source: LIB CONNECT TO '${src.connectionName}'`,
    `// Origin table: ${src.database}.${src.schema}.${src.table}`,
  ]
  
  // Log relationship key columns for this table
  if (keyColumns.size > 0) {
    console.log(`[buildLiveSourceMQuery] Table "${table.name}" has ${keyColumns.size} relationship key column(s): ${[...keyColumns].join(', ')}`)
  }

  if (src.server) {
    lines.push(
      '// Server name parsed from the Qlik connection name -- verify it matches your environment.',
      'let',
      `    ${step('Source')} = Sql.Database("${esc(src.server)}", "${esc(src.database)}"),`,
      `    ${step('Navigation')} = ${step('Source')}{[Schema="${esc(src.schema)}",Item="${esc(src.table)}"]}[Data],`,
    )
  } else {
    // Connection exists but the server host couldn't be safely parsed from the
    // Qlik connection name — surface the real connection name instead of
    // guessing a hostname, so the user can fill in the datasource path.
    lines.push(
      `// Server could not be determined automatically from connection name "${src.connectionName}".`,
      '// Replace <server> below with the real SQL Server host/instance for this Qlik connection.',
      'let',
      `    ${step('Source')} = Sql.Database("<server>", "${esc(src.database)}"),`,
      `    ${step('Navigation')} = ${step('Source')}{[Schema="${esc(src.schema)}",Item="${esc(src.table)}"]}[Data],`,
    )
  }

  // Merge SELECT columns with key columns used in relationships
  // This ensures key columns are always available after refresh, even if they
  // weren't in the original Qlik SELECT statement
  
  // If the original SELECT was "SELECT *" or no columns were detected,
  // don't use Table.SelectColumns at all - just use all columns from Navigation
  const hadExplicitSelect = src.selectColumns.length > 0
  
  console.log(`[buildLiveSourceMQuery] Table "${table.name}": hadExplicitSelect=${hadExplicitSelect}, selectColumns=[${src.selectColumns.join(', ')}]`)

  // Coerce relationship key columns to their declared (reconciled) model data
  // type so the refreshed live-source data matches the type on the OTHER side
  // of each relationship. Inline/snapshot tables already coerce via
  // Table.TransformColumnTypes; live-source tables otherwise keep the raw
  // native SQL types, so a live↔inline (or type-reconciled) relationship would
  // break on refresh when its two endpoints end up with different types (Power
  // BI drops any relationship whose endpoints don't share an identical type).
  // Mirroring the inline coercion here keeps both endpoints identical.
  const modelColByLower = new Map()
  for (const col of table.columns) modelColByLower.set(col.name.toLowerCase(), col)

  const keyCoercionEntries = []
  const seenKeyCoercion    = new Set()
  for (const keyCol of keyColumns) {
    const col = modelColByLower.get(String(keyCol).toLowerCase())
    if (!col) continue
    const sourceCol = col.sourceField || col.name
    const low = sourceCol.toLowerCase()
    if (seenKeyCoercion.has(low)) continue
    seenKeyCoercion.add(low)
    keyCoercionEntries.push(`{"${esc(sourceCol)}", ${mType(col.dataType)}}`)
  }

  // Emit a TransformColumnTypes step over `baseStep` for the relationship key
  // columns and point Final at it. Returns the step name Final should use.
  const pushKeyCoercion = (baseStep) => {
    if (keyCoercionEntries.length === 0) return baseStep
    lines.push(
      `    // Coerce relationship key columns so their types match the other side of each relationship after refresh`,
      `    ${step('TypedKeys')} = Table.TransformColumnTypes(${baseStep}, {${keyCoercionEntries.join(', ')}}),`,
    )
    return step('TypedKeys')
  }
  
  if (!hadExplicitSelect) {
    const finalBase = pushKeyCoercion(step('Navigation'))
    lines.push(`    ${step('Final')} = ${finalBase}`)
  } else {
    const columnsToSelect = new Set([...src.selectColumns])
    
    // Build a map from model column name to source field name (original SQL column name)
    // Use case-insensitive lookup to handle SQL Server's case-insensitive nature
    const modelToSourceMap = new Map()
    const sourceColLowerToActual = new Map()
    for (const col of table.columns) {
      // sourceField contains the original Qlik field name, which matches the SQL source column
      const sourceCol = col.sourceField || col.name
      // Key by lowercase model column name so relationship key columns resolve even
      // when their casing differs from the model column (otherwise the key column is
      // dropped from Table.SelectColumns and the relationship breaks on data refresh).
      modelToSourceMap.set(col.name.toLowerCase(), sourceCol)
      sourceColLowerToActual.set(sourceCol.toLowerCase(), sourceCol)
    }
    
    // Add key columns used in relationships, using their source field names
    let addedKeyColumns = []
    for (const keyCol of keyColumns) {
      const sourceCol = modelToSourceMap.get(String(keyCol).toLowerCase())
      if (sourceCol) {
        // Check if this column (or a case variant) is already in the select list
        const alreadySelected = Array.from(columnsToSelect).some(
          existing => existing.toLowerCase() === sourceCol.toLowerCase()
        )
        if (!alreadySelected) {
          columnsToSelect.add(sourceCol)
          addedKeyColumns.push(sourceCol)
        }
      }
    }
    
    // Log when we're adding columns for relationships
    if (addedKeyColumns.length > 0) {
      lines.push(`    // Added key columns for relationships: ${addedKeyColumns.join(', ')}`)
      console.log(`[buildLiveSourceMQuery] Table "${table.name}": Added ${addedKeyColumns.length} key column(s): ${addedKeyColumns.join(', ')}`)
    }

    const colList = [...columnsToSelect].map((c) => `"${esc(c)}"`).join(', ')
    console.log(`[buildLiveSourceMQuery] Table "${table.name}": Final column list (${columnsToSelect.size} columns): ${[...columnsToSelect].join(', ')}`)
    lines.push(
      `    ${step('Transform')} = Table.SelectColumns(${step('Navigation')}, {${colList}}, MissingField.UseNull),`,
    )
    const finalBase = pushKeyCoercion(step('Transform'))
    lines.push(`    ${step('Final')} = ${finalBase}`)
  }

  lines.push('in', `    ${step('Final')}`)
  return lines
}

/** Valid-M-identifier-safe `<Prefix>_<TableName>` step name, quoted with #"..." when needed. */
function mStepName(prefix, tableName) {
  const raw = `${prefix}_${tableName}`
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(raw) ? raw : `#"${raw.replace(/"/g, '""')}"`
}

// ── Measures table ────────────────────────────────────────────────────────────

function buildMeasuresTable(measures, diagnostics) {
  if (measures.length === 0) return []

  const measureDefs = measures
    .map((m) => {
      if (!m.name) return null
      return {
        name:        m.name,
        expression:  m.daxExpression || '0',
        lineageTag:  uuid(),
        annotations: [
          { name: 'QlikExpression',    value: m.qlikExpression.slice(0, 512) },
          { name: 'TranslationStatus', value: m.translationStatus },
          ...(m.isImplicit
            ? [{ name: 'IsImplicitMeasure', value: 'true' }]
            : []),
          ...(m.translationNotes
            ? [{ name: 'TranslationNotes', value: m.translationNotes.slice(0, 256) }]
            : []),
        ],
      }
    })
    .filter(Boolean)

  return [
    {
      name:       '_Measures',
      lineageTag: uuid(),
      isHidden:   false,
      columns: [
        {
          name:         '_placeholder',
          dataType:     'string',
          isHidden:     true,
          sourceColumn: '_placeholder',
          lineageTag:   uuid(),
          summarizeBy:  'none',
          annotations:  [{ name: 'SummarizationSetBy', value: 'Automatic' }],
        },
      ],
      measures: measureDefs,
      partitions: [
        {
          name:   'Partition',
          mode:   'import',
          source: {
            type:       'm',
            expression: ['let', '    Source = #table({"_placeholder"}, {})', 'in', '    Source'],
          },
        },
      ],
      annotations: [{ name: 'PBI_ResultType', value: 'Table' }],
    },
  ]
}

// ── Relationship ──────────────────────────────────────────────────────────────

// fromTable's role relative to toTable → TMSL RelationshipEndCardinality ("one" | "many").
// TOM rejects fromCardinality:"one" outright unless the relationship is also
// one-to-one ("From end cardinality must always be set to Many, unless the
// relationship is One-To-One" — confirmed by Power BI Desktop at model load).
// 'oneToMany' is therefore never looked up directly: buildRelationship() swaps
// from/to first so the table already in the "from" position is always the
// many side by the time this map is consulted.
const CARDINALITY_MAP = {
  manyToOne:  { from: 'many', to: 'one'  },
  oneToOne:   { from: 'one',  to: 'one'  },
  manyToMany: { from: 'many', to: 'many' },
}

function buildRelationship(rel) {
  // Canonical model's fromTable/toTable reflect the original Qlik association
  // direction, which may or may not have the "many" side listed first. TOM
  // requires the many side to always be "from" (except one-to-one), so swap
  // here — at the TMSL boundary only — rather than mutate the canonical
  // relationship (whose fromTable/toTable meaning is still used for logging
  // and cycle detection elsewhere).
  let { fromTable, fromColumn, toTable, toColumn, cardinality } = rel
  if (cardinality === 'oneToMany') {
    ;[fromTable, toTable]   = [toTable, fromTable]
    ;[fromColumn, toColumn] = [toColumn, fromColumn]
    cardinality = 'manyToOne'
  }

  const card = CARDINALITY_MAP[cardinality] ?? CARDINALITY_MAP.manyToOne

  return {
    name:                   uuid(),
    fromTable,
    fromColumn,
    fromCardinality:        card.from,
    toTable,
    toColumn,
    toCardinality:          card.to,
    crossFilteringBehavior: rel.crossFilterDirection === 'both'
      ? 'bothDirections'
      : 'oneDirection',
    isActive: rel.isActive !== false,
    annotations: [
      { name: 'QlikCardinalityMethod', value: rel.cardinalityMethod ?? 'undetermined' },
    ],
  }
}

// ── M query builders ──────────────────────────────────────────────────────────

// Inline-fallback tables (no live Qlik source connection, e.g. a calculated
// Calendar table) embed real extracted rows directly. 200 was an arbitrary
// cap left over from an earlier fix and silently truncated tables like
// Calendar (1127 real distinct dates) to ~18% of their rows, breaking date
// continuity/relationship coverage. Raised with headroom for this kind of
// calculated reference table; live-connected tables never use this path at
// all (their M pulls directly from source), so this has no effect on them.
const MAX_INLINE_ROWS = 2000

function buildInlineMQuery(tableName, columns, rows) {
  const stepSource    = mStepName('Source',    tableName)
  const stepTransform  = mStepName('Transform', tableName)
  const stepFinal      = mStepName('Final',     tableName)

  const colNames  = columns.map((c) => `"${esc(c.name)}"`).join(', ')
  const typeSteps = columns
    .map((c) => `        {"${esc(c.name)}", ${mType(c.dataType)}}`)

  const rowLines = rows
    .slice(0, MAX_INLINE_ROWS)
    .map((row) => {
      const cells = columns.map((col, i) => {
        const v = row?.[i]
        if (v === null || v === undefined || String(v) === '') return 'null'
        const s = strip(String(v))
        // Qlik stores dates/timestamps internally as OLE Automation serial
        // numbers (same epoch as Excel), so a dateTime column's raw
        // extracted value is often a bare number like "40694", not a
        // recognisable date string. Table.TransformColumnTypes cannot parse
        // that into `type datetime` (every row would become a conversion
        // error) — convert it to an ISO-ish date string first.
        if (col.dataType === 'dateTime') {
          const iso = qlikSerialToIsoDateTime(s)
          if (iso) return `"${iso}"`
        }
        return `"${esc(s)}"`
      })
      return `        {${cells.join(', ')}}`
    })

  return [
    '// No external connection could be parsed from the Qlik load script for this',
    '// table -- this partition holds real rows extracted live from Qlik via the',
    '// Engine API (not fabricated demo data), kept only as a snapshot.',
    'let',
    `    ${stepSource} = Table.FromRows(`,
    '        {',
    ...rowLines.map((l, i) => i < rowLines.length - 1 ? l + ',' : l),
    '        },',
    `        {${colNames}}`,
    '    ),',
    `    ${stepTransform} = Table.TransformColumnTypes(`,
    `        ${stepSource},`,
    '        {',
    ...typeSteps.map((l, i) => i < typeSteps.length - 1 ? l + ',' : l),
    '        }',
    '    ),',
    `    ${stepFinal} = ${stepTransform}`,
    'in',
    `    ${stepFinal}`,
  ]
}

function buildEmptyMQuery(tableName, columns) {
  const stepFinal = mStepName('Final', tableName)
  if (columns.length === 0) return ['let', `    ${stepFinal} = #table({}, {})`, 'in', `    ${stepFinal}`]
  const cols = columns.map((c) => `"${esc(c.name)}"`).join(', ')
  return ['let', `    ${stepFinal} = Table.FromRows({}, {${cols}})`, 'in', `    ${stepFinal}`]
}

/**
 * Convert a Qlik date/timestamp serial number (text) to an M-parseable date
 * string. Qlik uses the same OLE Automation epoch as Excel (day 0 =
 * 1899-12-30); 25569 is the standard "days from that epoch to the Unix
 * epoch" constant. Returns null for anything that isn't a bare number or
 * doesn't produce a valid date, so the caller can fall back to the raw text.
 */
function qlikSerialToIsoDateTime(value) {
  if (!/^-?\d+(\.\d+)?$/.test(value)) return null
  const serial = Number(value)
  if (!Number.isFinite(serial)) return null
  const ms = (serial - 25569) * 86400 * 1000
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return null
  return d.toISOString().slice(0, 19).replace('T', ' ')
}

// ── Type helpers ──────────────────────────────────────────────────────────────

function mType(dt) {
  switch (dt) {
    case 'int64':    return 'Int64.Type'
    case 'double':   return 'type number'
    case 'dateTime': return 'type datetime'
    case 'boolean':  return 'type logical'
    default:         return 'type text'
  }
}

// ── String utilities ──────────────────────────────────────────────────────────

function esc(s)  { return String(s).replace(/"/g, '""') }
function strip(s){ return String(s).replace(/[^\x20-\x7E]/g, '') }
