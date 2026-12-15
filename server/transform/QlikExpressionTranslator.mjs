/**
 * QlikExpressionTranslator
 *
 * Rule-based Qlik expression → DAX translator.
 *
 * Strategy (in order):
 *   1. Empty expression            → return '0', status: 'empty'
 *   2. Set analysis detected       → flag for manual review (no DAX equivalent)
 *   3. Dollar-sign expansion $(…)  → flag for manual review
 *   4. Simple aggregation          → translate directly: Sum(X) → SUM('T'[X])
 *   5. Arithmetic of aggregations  → translate each agg and combine: Sum(A)/Sum(B)
 *   6. Nested IF                   → attempt partial translation
 *   7. Fallback                    → wrap in comment, status: 'manual-review'
 *
 * This layer runs BEFORE the AI translation call. If it produces a
 * 'translated' result, the AI call is skipped (cost saving). If it
 * produces 'manual-review', the AI call still attempts a better result.
 */

// ── Aggregation map ───────────────────────────────────────────────────────────

const AGG_FN = {
  sum:              (field)  => `SUM(${field})`,
  count:            (_, tbl) => `COUNTROWS(${tbl || "ALLSELECTED()"})`,
  avg:              (field)  => `AVERAGE(${field})`,
  min:              (field)  => `MIN(${field})`,
  max:              (field)  => `MAX(${field})`,
  median:           (field)  => `MEDIAN(${field})`,
  stdev:            (field)  => `STDEV.P(${field})`,
  only:             (field)  => `SELECTEDVALUE(${field})`,
  concat:           (field)  => `CONCATENATEX(ALLSELECTED(), ${field}, ", ")`,
  // No direct DAX equivalent
  firstsortedvalue: null,
  aggr:             null,
  rank:             null,
  fractile:         null,
}

// ── Detection patterns ────────────────────────────────────────────────────────

const RE_SET_ANALYSIS    = /\{[^}]*\}/
const RE_DOLLAR          = /\$\(/
const RE_SIMPLE_AGG      = /^(sum|count|avg|min|max|median|stdev|only|concat)\s*\(\s*([^,)]+?)\s*\)$/i
const RE_ANY_AGG         = /(sum|count|avg|min|max|median|stdev|only|concat)\s*\(\s*([^,)]+?)\s*\)/gi
// Count(DISTINCT Field) / Count(DISTINCT (Field)) — handled separately from
// RE_SIMPLE_AGG because the nested parens around Field break that regex's
// no-parens capture group, which previously caused this pattern to fall
// through to translateArithmetic() and produce malformed DAX with a
// dangling extra ")".
const RE_COUNT_DISTINCT  = /^count\s*\(\s*distinct\s+\(?\s*([^()]+)\s*\)?\s*\)$/i
const RE_IF              = /^if\s*\(/i
const RE_ALT_STATE       = /\{[A-Za-z_]\w*\}/
const RE_VARIABLE        = /\$[A-Za-z_]/

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * @param {string} qlikExpression
 * @param {string} [tableHint]  - canonical table name to use as prefix for bare field refs
 * @returns {{ dax: string, status: 'translated'|'partial'|'fallback'|'manual-review'|'empty', notes: string }}
 */
export function translateExpression(qlikExpression, tableHint = '') {
  const expr = String(qlikExpression ?? '').trim()

  if (!expr) {
    return result('0', 'empty', 'No expression provided.')
  }

  if (RE_ALT_STATE.test(expr)) {
    return result(
      `0 -- ALTERNATE STATE (manual review): ${trunc(expr)}`,
      'manual-review',
      'Qlik Alternate States have no DAX equivalent. Use bookmark-based measures instead.',
    )
  }

  if (RE_SET_ANALYSIS.test(expr)) {
    return result(
      `0 -- SET ANALYSIS (manual review): ${trunc(expr)}`,
      'manual-review',
      'Set analysis requires manual CALCULATE + FILTER translation. See migration-log.md.',
    )
  }

  if (RE_DOLLAR.test(expr)) {
    return result(
      `0 -- DOLLAR EXPANSION (manual review): ${trunc(expr)}`,
      'manual-review',
      'Dollar-sign expansion $() is a Qlik build-time concept with no DAX equivalent.',
    )
  }

  if (RE_VARIABLE.test(expr)) {
    return result(
      `0 -- QLIK VARIABLE (manual review): ${trunc(expr)}`,
      'manual-review',
      'Qlik variables should be converted to DAX measures or parameters.',
    )
  }

  // Count(DISTINCT Field) — must be checked before RE_SIMPLE_AGG/RE_ANY_AGG,
  // whose no-parens capture group can't span the nested "(Field)" form.
  const distinctMatch = expr.match(RE_COUNT_DISTINCT)
  if (distinctMatch) {
    const fieldRef = fmtField(distinctMatch[1].trim(), tableHint)
    return result(`DISTINCTCOUNT(${fieldRef})`, 'translated', 'Count(DISTINCT …) converted to DISTINCTCOUNT().')
  }

  // Simple single aggregation: Sum(Field) or Sum(Table.Field)
  const simpleMatch = expr.match(RE_SIMPLE_AGG)
  if (simpleMatch) {
    const [, fn, rawField] = simpleMatch
    return translateSingleAgg(fn, rawField.trim(), tableHint)
  }

  // IF expression: attempt partial translation
  if (RE_IF.test(expr)) {
    return translateIfExpression(expr, tableHint)
  }

  // Arithmetic over multiple aggregations: Sum(A) / Sum(B) * 100
  if (RE_ANY_AGG.test(expr)) {
    return translateArithmetic(expr, tableHint)
  }

  // Plain field reference (no aggregation) — wrap as SELECTEDVALUE
  if (/^[A-Za-z_][A-Za-z0-9_.[\] ]*$/.test(expr)) {
    const fieldRef = fmtField(expr, tableHint)
    return result(`SELECTEDVALUE(${fieldRef})`, 'translated', 'Plain field reference converted to SELECTEDVALUE().')
  }

  // Fallback
  return result(
    `0 -- REQUIRES MANUAL TRANSLATION: ${trunc(expr)}`,
    'manual-review',
    'Expression could not be auto-translated. Review the original Qlik expression in migration-log.md.',
  )
}

// ── Translators ───────────────────────────────────────────────────────────────

function translateSingleAgg(fn, rawField, tableHint) {
  const fnKey = fn.toLowerCase()
  const translator = AGG_FN[fnKey]

  if (!translator) {
    return result(
      `0 -- NO DAX EQUIVALENT for ${fn}(): ${trunc(rawField)}`,
      'fallback',
      `${fn}() has no direct DAX equivalent. Consider a CALCULATE-based approximation.`,
    )
  }

  const fieldRef = fmtField(rawField, tableHint)
  const tableRef = tableHint ? `'${tableHint}'` : 'ALLSELECTED()'
  const dax = translator(fieldRef, tableRef)

  return result(dax, 'translated', '')
}

function translateArithmetic(expr, tableHint) {
  let hadFailure = false
  let notes = []

  const translated = expr.replace(RE_ANY_AGG, (match, fn, rawField) => {
    const fnKey = fn.toLowerCase()
    const translator = AGG_FN[fnKey]
    if (!translator) {
      hadFailure = true
      notes.push(`${fn}() has no auto-translation`)
      return match
    }
    const fieldRef = fmtField(rawField.trim(), tableHint)
    const tableRef = tableHint ? `'${tableHint}'` : 'ALLSELECTED()'
    return translator(fieldRef, tableRef)
  })

  if (hadFailure) {
    return result(
      `0 -- PARTIAL: ${trunc(translated)}`,
      'partial',
      notes.join('; '),
    )
  }

  return result(translated, 'translated', 'Arithmetic expression auto-translated.')
}

function translateIfExpression(expr, tableHint) {
  // Attempt naive replacement of aggregations inside the IF
  let hadFailure = false
  const translated = expr.replace(RE_ANY_AGG, (match, fn, rawField) => {
    const fnKey = fn.toLowerCase()
    const translator = AGG_FN[fnKey]
    if (!translator) { hadFailure = true; return match }
    const fieldRef = fmtField(rawField.trim(), tableHint)
    const tableRef = tableHint ? `'${tableHint}'` : 'ALLSELECTED()'
    return translator(fieldRef, tableRef)
  })

  const status = hadFailure ? 'partial' : 'translated'
  const notes = hadFailure
    ? 'IF expression partially translated — some inner aggregations need manual review.'
    : 'IF expression auto-translated. Verify logic matches original Qlik behavior.'

  return result(translated, status, notes)
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Format a raw Qlik field reference as a DAX column reference.
 * Handles:  FieldName  →  'TableHint'[FieldName]
 *           Table.Field →  'Table'[Field]
 *           [Field]     →  'TableHint'[Field]
 */
function fmtField(rawField, tableHint) {
  const f = rawField.replace(/^\[|\]$/g, '').trim()

  const dot = f.lastIndexOf('.')
  if (dot >= 0) {
    const tbl = f.slice(0, dot).trim()
    const col = f.slice(dot + 1).trim()
    return `'${tbl}'[${col}]`
  }

  if (tableHint) return `'${tableHint}'[${f}]`
  return `[${f}]`
}

function trunc(s, n = 120) { return String(s).slice(0, n) + (String(s).length > n ? '…' : '') }

function result(dax, status, notes) {
  return { dax, status, notes }
}
