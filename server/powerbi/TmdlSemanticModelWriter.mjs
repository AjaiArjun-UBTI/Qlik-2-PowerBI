/**
 * TmdlSemanticModelWriter
 *
 * Generates TMDL (Tabular Model Definition Language) files for the
 * SemanticModel/definition/ subfolder. TMDL (version 4.2) is required
 * by PBI Desktop when opening reports in PBIR format — model.bim (v1.0)
 * is not supported in that mode.
 *
 * Returns Record<string, string> — relative paths inside definition/ → file text.
 */

// ── Entry point ───────────────────────────────────────────────────────────────

/**
 * @param {CanonicalModel}       canonicalModel
 * @param {MigrationDiagnostics} diagnostics
 * @returns {Record<string, string>}  relPath → TMDL text
 */
export function buildTmdlFiles(canonicalModel, diagnostics) {
  const { tables, measures, relationships } = canonicalModel
  const hasMeasures = measures.length > 0

  const files = {}

  files['database.tmdl'] = buildDatabase()
  files['model.tmdl']    = buildModel(tables, hasMeasures, relationships)
  files['cultures/en-US.tmdl'] = 'cultureInfo en-US\n'

  for (const table of tables) {
    files[`tables/${safeFileName(table.name)}.tmdl`] = buildTable(table)
  }

  if (hasMeasures) {
    files['tables/_Measures.tmdl'] = buildMeasuresTable(measures)
  }

  return files
}

// ── File builders ─────────────────────────────────────────────────────────────

function buildDatabase() {
  return [
    'database',
    '\tcompatibilityLevel: 1600',
    '',
  ].join('\n')
}

function buildModel(tables, hasMeasures, relationships) {
  const lines    = []
  const tableMap = new Map(tables.map(t => [t.name, t]))

  lines.push('model Model')
  lines.push('\tculture: en-US')
  lines.push('\tdefaultPowerBIDataSourceVersion: powerBI_V3')
  lines.push('')

  for (const t of tables) {
    lines.push(`ref table ${tmdlName(t.name)}`)
  }
  if (hasMeasures) {
    lines.push('ref table _Measures')
  }

  if (relationships.length > 0) {
    lines.push('')
    const relNames = new Set()

    for (const rel of relationships) {
      if (rel.fromTable === rel.toTable) continue

      const fromRaw = tableMap.get(rel.fromTable)
      const toRaw   = tableMap.get(rel.toTable)
      if (!fromRaw || !toRaw) continue

      let oneRef, manyRef

      // Step 1: Name-prefix (structural — immune to hypercube denormalization).
      // "ProductCategoryID".startsWith("ProductCategory") → ProductCategory is PK owner.
      // When this gives a clear winner (pfxLen > 0), it is authoritative — we do NOT
      // override it with sample-data checks (which can be wrong due to denormalization).
      const fromNorm   = rel.fromTable.toLowerCase().replace(/[^a-z0-9]/g, '')
      const toNorm     = rel.toTable.toLowerCase().replace(/[^a-z0-9]/g, '')
      const colNorm    = rel.fromColumn.toLowerCase().replace(/[^a-z0-9]/g, '')
      const fromPfxLen = colNorm.startsWith(fromNorm) ? fromNorm.length : 0
      const toPfxLen   = colNorm.startsWith(toNorm)   ? toNorm.length   : 0

      // prefixDecisive = true means Step 1 found a clear structural winner.
      // In that case Steps 2-3 are still run (to fill oneRef/manyRef) but Step 4
      // (data validation swap) is skipped so denormalized samples cannot override
      // the structural decision.
      const prefixDecisive = (fromPfxLen !== toPfxLen)

      if (fromPfxLen > toPfxLen) {
        oneRef  = tmdlColRef(rel.fromTable, rel.fromColumn)
        manyRef = tmdlColRef(rel.toTable,   rel.toColumn)
      } else if (toPfxLen > fromPfxLen) {
        oneRef  = tmdlColRef(rel.toTable,   rel.toColumn)
        manyRef = tmdlColRef(rel.fromTable, rel.fromColumn)
      } else {
        // Step 2: Declared row count (smaller table → one-side)
        const fromRC = (fromRaw?.rowCount ?? null) !== null
          ? fromRaw.rowCount
          : (fromRaw?.rows?.length < 200 ? fromRaw.rows.length : null)
        const toRC   = (toRaw?.rowCount ?? null) !== null
          ? toRaw.rowCount
          : (toRaw?.rows?.length   < 200 ? toRaw.rows.length   : null)

        const fromSmaller = (fromRC !== null && (toRC === null || fromRC < toRC))
        const toSmaller   = (toRC   !== null && (fromRC === null || toRC < fromRC))

        if (fromSmaller || toSmaller) {
          if (fromSmaller) {
            oneRef  = tmdlColRef(rel.fromTable, rel.fromColumn)
            manyRef = tmdlColRef(rel.toTable,   rel.toColumn)
          } else {
            oneRef  = tmdlColRef(rel.toTable,   rel.toColumn)
            manyRef = tmdlColRef(rel.fromTable, rel.fromColumn)
          }
        } else {
          // Step 3: Dedup-aware distinct ratio (last resort)
          const fromR = dedupDistinctRatio(fromRaw, rel.fromColumn)
          const toR   = dedupDistinctRatio(toRaw,   rel.toColumn)
          if (toR >= fromR) {
            oneRef  = tmdlColRef(rel.toTable,   rel.toColumn)
            manyRef = tmdlColRef(rel.fromTable, rel.fromColumn)
          } else {
            oneRef  = tmdlColRef(rel.fromTable, rel.fromColumn)
            manyRef = tmdlColRef(rel.toTable,   rel.toColumn)
          }
        }
      }

      // Step 4: Data validation swap — ONLY when prefix gave no signal.
      // When the column name structurally identifies the PK table (prefix > 0),
      // we trust that result over sample data. Qlik's hypercube denormalization
      // can make any dimension table look non-unique (e.g. Customer returning 200
      // denormalized rows, each with the same CustomerID), which would cause a
      // wrong swap even when Customer.CustomerID is clearly the one-side.
      if (!prefixDecisive) {
        const oneIsFrom  = (oneRef === tmdlColRef(rel.fromTable, rel.fromColumn))
        const oneRaw2    = oneIsFrom ? fromRaw  : toRaw
        const manyRaw2   = oneIsFrom ? toRaw    : fromRaw
        const oneColN    = oneIsFrom ? rel.fromColumn : rel.toColumn
        const manyColN   = oneIsFrom ? rel.toColumn   : rel.fromColumn

        const oneUnique  = dedupIsUnique(oneRaw2,  oneColN)
        const manyUnique = dedupIsUnique(manyRaw2, manyColN)

        if (!oneUnique && manyUnique) {
          ;[oneRef, manyRef] = [manyRef, oneRef]
          console.log(`[TMDL] SWAPPED ${rel.fromColumn}: data validation (no prefix signal, chosen one-side had duplicates)`)
        } else if (!oneUnique && !manyUnique) {
          console.warn(`[TMDL] M:M warning: ${rel.fromTable}.${rel.fromColumn} ↔ ${rel.toTable}.${rel.toColumn}`)
        }
      }

      const baseName = sanitizeRelName(`${rel.fromTable}_${rel.fromColumn}_${rel.toTable}`)
      let   relName  = baseName
      let   suffix   = 2
      while (relNames.has(relName)) relName = `${baseName}_${suffix++}`
      relNames.add(relName)

      console.log(`[TMDL] rel "${relName}" one=${oneRef} many=${manyRef} active=${rel.isActive !== false}`)

      lines.push(`relationship ${relName}`)
      lines.push(`\tfromColumn: ${oneRef}`)
      lines.push(`\ttoColumn: ${manyRef}`)
      if (rel.isActive === false) lines.push('\tisActive: false')
      lines.push('')
    }
  }

  lines.push('ref cultureInfo en-US')
  lines.push('')

  return lines.join('\n')
}

// Qlik uses '-' as a null/missing-value placeholder in exported data.
// Treat it (and similar sentinels) the same as null when checking uniqueness.
const QLIK_NULL = new Set(['-', '–', '—', '<nil>', 'NULL', 'null'])

/**
 * Deduplicate rows in tableObj (by whole row), then check whether the named
 * column has all-distinct non-null values.  Deduplication is essential because
 * Qlik's hypercube session objects can return a 4-row dimension table as 200
 * denormalized rows — the same physical row repeated many times.
 */
function dedupIsUnique(tableObj, columnName) {
  const vals = dedupColVals(tableObj, columnName)
  if (vals.length === 0) return true   // no data → assume unique (safe default)
  return vals.length === new Set(vals).size
}

/**
 * Same as dedupIsUnique but returns the ratio of distinct values to total
 * (1.0 = perfectly unique). Used as a last-resort tiebreaker.
 */
function dedupDistinctRatio(tableObj, columnName) {
  const vals = dedupColVals(tableObj, columnName)
  if (vals.length === 0) return 1
  return new Set(vals).size / vals.length
}

/**
 * Deduplicate rows by whole-row key, then extract non-null values for one column.
 */
function dedupColVals(tableObj, columnName) {
  if (!tableObj?.rows?.length) return []
  const cols   = tableObj.columns ?? []
  const colIdx = cols.findIndex(c => c.name === columnName)
  if (colIdx < 0) return []

  const seenRows = new Set()
  const vals     = []
  for (const row of tableObj.rows) {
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

/** @deprecated — kept for compatibility; prefer dedupIsUnique */
function isColumnUnique(tableObj, columnName) {
  return dedupIsUnique(tableObj, columnName)
}

/** @deprecated — kept for compatibility; prefer dedupDistinctRatio */
function distinctRatio(tableObj, columnName) {
  return dedupDistinctRatio(tableObj, columnName)
}

function buildTable(table) {
  const lines = []

  lines.push(`table ${tmdlName(table.name)}`)
  lines.push('')

  for (const col of table.columns) {
    lines.push(`\tcolumn ${tmdlName(col.name)}`)
    lines.push(`\t\tdataType: ${col.dataType}`)
    if (col.isHidden) lines.push('\t\tisHidden: true')
    lines.push(`\t\tsummarizeBy: ${col.summarizeBy || 'none'}`)
    lines.push(`\t\tsourceColumn: ${col.name}`)
    lines.push('')
    lines.push('\t\tannotation SummarizationSetBy = Automatic')
    lines.push('')
  }

  const mLines = table.rows.length > 0
    ? buildInlineMQuery(table.columns, table.rows)
    : buildEmptyMQuery(table.columns)

  lines.push(`\tpartition ${tmdlName(table.name)} = m`)
  lines.push('\t\tmode: import')
  lines.push('\t\tsource =')
  for (const l of mLines) {
    lines.push(`\t\t\t${l}`)
  }
  lines.push('')

  lines.push('\tannotation PBI_ResultType = Table')
  lines.push('')

  return lines.join('\n')
}

function buildMeasuresTable(measures) {
  const lines = []

  lines.push('table _Measures')
  lines.push('\tisHidden: true')
  lines.push('')

  for (const m of measures) {
    if (!m.name) continue
    const dax  = (m.daxExpression || '0').replace(/\r?\n/g, '\r\n\t\t')
    lines.push(`\tmeasure ${tmdlName(m.name)} = ${dax}`)
    lines.push('')
  }

  lines.push('\tcolumn _placeholder')
  lines.push('\t\tdataType: int64')
  lines.push('\t\tisHidden: true')
  lines.push('\t\tsummarizeBy: none')
  lines.push('\t\tsourceColumn: _placeholder')
  lines.push('')
  lines.push('\t\tannotation SummarizationSetBy = Automatic')
  lines.push('')

  lines.push('\tpartition _Measures = m')
  lines.push('\t\tmode: import')
  lines.push('\t\tsource =')
  lines.push('\t\t\tlet')
  lines.push('\t\t\t    Source = #table(type table [#"_placeholder" = Int64.Type], {{0}})')
  lines.push('\t\t\tin')
  lines.push('\t\t\t    Source')
  lines.push('')

  lines.push('\tannotation PBI_ResultType = Table')
  lines.push('')

  return lines.join('\n')
}

// ── M expression builders (same logic as SemanticModelWriter, TMDL-safe) ──────

function buildInlineMQuery(columns, rows) {
  const colNames  = columns.map((c) => `"${esc(c.name)}"`).join(', ')
  const typeSteps = columns
    .map((c) => `        {"${esc(c.name)}", ${mType(c.dataType)}}`)

  // Deduplicate rows before writing. Qlik's hypercube session objects operate
  // across the full associative model, so a 4-row dimension table (e.g.
  // ProductCategory) can be returned as 200 denormalized rows — one per joined
  // fact row. Duplicate rows on the one-side of a relationship cause Power BI
  // to report "duplicate value … is not allowed for columns on the one side".
  const seen       = new Set()
  const uniqueRows = rows.filter((row) => {
    const key = columns.map((_, i) => {
      const v = row?.[i]
      return (v === null || v === undefined) ? '\0' : String(v)
    }).join('\x01')
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }).slice(0, 200)

  const rowLines = uniqueRows
    .map((row) => {
      const cells = columns.map((col, i) => {
        const v = row?.[i]
        if (v === null || v === undefined) return 'null'
        const s = strip(String(v))
        if (s === '') return 'null'
        // Non-string columns: replace values that can't be converted by M's
        // Table.TransformColumnTypes with null to avoid 0x80040E4E errors.
        // Common source: Qlik's '-' null placeholder in numeric/date columns.
        if (!isValidForMType(s, col.dataType)) return 'null'
        return `"${esc(s)}"`
      })
      return `        {${cells.join(', ')}}`
    })

  return [
    'let',
    '    Raw = Table.FromRows(',
    '        {',
    ...rowLines.map((l, i) => i < rowLines.length - 1 ? l + ',' : l),
    '        },',
    `        {${colNames}}`,
    '    ),',
    '    Source = Table.TransformColumnTypes(',
    '        Raw,',
    '        {',
    ...typeSteps.map((l, i) => i < typeSteps.length - 1 ? l + ',' : l),
    '        }',
    '    )',
    'in',
    '    Source',
  ]
}

function buildEmptyMQuery(columns) {
  if (columns.length === 0) return ['let', '    Source = #table({}, {})', 'in', '    Source']
  const cols = columns.map((c) => `"${esc(c.name)}"`).join(', ')
  return ['let', `    Source = Table.FromRows({}, {${cols}})`, 'in', '    Source']
}

/**
 * Returns true if the string value `s` can be safely cast to the given TMDL
 * data type by M's Table.TransformColumnTypes. Returns false for values that
 * would trigger a 0x80040E4E (DB_E_CANTCONVERTVALUE) error, so callers can
 * substitute null instead.
 */
function isValidForMType(s, dataType) {
  switch (dataType) {
    case 'int64':
    case 'double':
      // Must look like a number (with optional thousands commas).
      // Qlik null '-' and other non-numeric strings return false.
      return Number.isFinite(Number(s.replace(/,/g, '').trim()))
    case 'dateTime':
      // Must parse as a recognisable date.
      return Number.isFinite(Date.parse(s.trim().replace(/\//g, '-')))
    case 'boolean':
      return /^(true|false|0|1)$/i.test(s.trim())
    default:
      // string / unknown — all values are safe as text
      return true
  }
}

// ── TMDL name helpers ─────────────────────────────────────────────────────────

/** Wrap a name in single quotes if it needs quoting in TMDL */
function tmdlName(name) {
  const s = String(name ?? '')
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(s)) return s
  return `'${s.replace(/'/g, "''")}'`
}

/** Table.Column dot reference used in relationships */
function tmdlColRef(table, column) {
  return `${tmdlName(table)}.${tmdlName(column)}`
}

/** Safe relationship name: strip non-word chars */
function sanitizeRelName(s) {
  return String(s).replace(/[^\w]/g, '_').replace(/_+/g, '_').slice(0, 60)
}

/** Safe file name for the .tmdl file */
function safeFileName(name) {
  return String(name).replace(/[^\w\- ]/g, '_').slice(0, 80)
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

function esc(s)  { return String(s).replace(/"/g, '""') }
function strip(s){ return String(s).replace(/[^\x20-\x7E]/g, '') }
