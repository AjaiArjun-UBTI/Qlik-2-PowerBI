/**
 * Canonical domain models.
 *
 * All data flows through these plain-object factories after extraction
 * from Qlik and before writing to Power BI files. Nothing in here
 * knows about Qlik or Power BI — that knowledge lives in the Transform
 * and PowerBI layers respectively.
 */

import crypto from 'node:crypto'

const uuid = () => crypto.randomUUID()

// ── App ───────────────────────────────────────────────────────────────────────

export function createAppModel({ id = uuid(), name = '', title = '', description = '' } = {}) {
  return { id, name, title, description }
}

// ── Column ────────────────────────────────────────────────────────────────────

/**
 * @param {object} opts
 * @param {string} opts.name          Power BI column name (sanitized)
 * @param {'string'|'int64'|'double'|'dateTime'|'boolean'} opts.dataType
 * @param {boolean} opts.isHidden
 * @param {boolean} opts.isKey        Whether this column participates in a relationship
 * @param {string}  opts.sourceField  Original Qlik field name (before sanitization)
 * @param {string}  opts.summarizeBy  'sum' | 'count' | 'none' | 'average' | 'min' | 'max'
 * @param {'PERFECT_KEY'|'ANY_KEY'|'NOT_KEY'|null} opts.qlikKeyType
 *   Qlik's own key classification for this field within this table, from
 *   GetTablesAndKeys — computed over the full dataset. PERFECT_KEY means
 *   every value is unique in this table (the "one" side of a relationship).
 * @param {number|null} opts.qlikCardinal  Qlik's reported distinct-value count for this field.
 */
export function createColumnModel({
  name = '',
  dataType = 'string',
  isHidden = false,
  isKey = false,
  sourceField = '',
  summarizeBy = 'none',
  qlikKeyType = null,
  qlikCardinal = null,
  sortByColumn = null,
} = {}) {
  return { name, dataType, isHidden, isKey, sourceField, summarizeBy, qlikKeyType, qlikCardinal, sortByColumn }
}

// ── Table ─────────────────────────────────────────────────────────────────────

/**
 * @param {object}         opts
 * @param {string}         opts.id
 * @param {string}         opts.name
 * @param {ColumnModel[]}  opts.columns
 * @param {string[][]}     opts.rows          Sample rows (up to 200)
 * @param {number}         opts.rowCount      Full row count from Qlik
 * @param {string}         opts.sourceScript  Qlik load-script fragment for reference
 */
export function createTableModel({
  id = uuid(),
  name = '',
  columns = [],
  rows = [],
  rowCount = 0,
  sourceScript = '',
} = {}) {
  return { id, name, columns, rows, rowCount, sourceScript }
}

// ── Measure ───────────────────────────────────────────────────────────────────

/**
 * @param {object} opts
 * @param {'translated'|'partial'|'fallback'|'manual-review'|'empty'} opts.translationStatus
 */
export function createMeasureModel({
  id = uuid(),
  name = '',
  qlikExpression = '',
  daxExpression = '',
  translationStatus = 'manual-review',
  translationNotes = '',
  tableName = '_Measures',
  formatString = '',
  isImplicit = false,
} = {}) {
  return {
    id,
    name,
    qlikExpression,
    daxExpression,
    isImplicit,
    translationStatus,
    translationNotes,
    tableName,
    formatString,
  }
}

// ── Relationship ──────────────────────────────────────────────────────────────

/**
 * @param {'manyToOne'|'oneToMany'|'oneToOne'|'manyToMany'} opts.cardinality
 *   Describes fromTable's role relative to toTable, e.g. 'manyToOne' means
 *   fromTable is the many side and toTable is the one side.
 * @param {string} opts.cardinalityMethod  How cardinality was determined
 *   (name-prefix | row-count | uniqueness | both-unique | undetermined),
 *   kept for traceability in migration-log.md and model.bim annotations.
 */
export function createRelationshipModel({
  id = uuid(),
  fromTable = '',
  fromColumn = '',
  toTable = '',
  toColumn = '',
  cardinality = 'manyToOne',
  cardinalityMethod = 'undetermined',
  crossFilterDirection = 'single',
  isActive = true,
} = {}) {
  return { id, fromTable, fromColumn, toTable, toColumn, cardinality, cardinalityMethod, crossFilterDirection, isActive }
}

// ── Visual ────────────────────────────────────────────────────────────────────

/**
 * @param {object}   opts
 * @param {string}   opts.qlikType   e.g. 'barchart', 'kpi', 'table'
 * @param {string}   opts.pbiType    e.g. 'barChart', 'card', 'tableEx'  (null if unsupported)
 * @param {string[]} opts.dimensions Field names used as categorical axes (display titles)
 * @param {string[]} opts.measures   Measure/aggregate names (display titles)
 * @param {string[]} opts.dimensionFieldDefs  Raw Qlik field reference per dimension
 *   (same order as `dimensions`) — used to resolve the correct source table when
 *   the same column name exists in more than one table.
 * @param {{title:string,qLibraryId:string|null,expression:string|null}[]} opts.measureDefs
 *   Per-measure Qlik lineage (same order as `measures`) — expression is only set
 *   for inline/ad-hoc measures not backed by a shared library measure.
 * @param {boolean}  opts.isMapped   False when qlikType has no PBI equivalent
 * @param {boolean}  opts.isFallback True when this visual is a fallback stand-in
 *   for a real Qlik visual that failed to convert exactly (still one-to-one with
 *   a real source Qlik visual — never a visual with no Qlik source at all).
 */
export function createVisualModel({
  id = uuid(),
  qlikType = '',
  pbiType = '',
  title = '',
  pageId = 'ReportSection',
  dimensions = [],
  measures = [],
  dimensionFieldDefs = [],
  measureDefs = [],
  properties = {},
  position = { x: 0, y: 0, width: 600, height: 320 },
  isMapped = false,
  isFallback = false,
  sourceSheetId = null,
  layoutSource = 'fallback',
  qlikBounds = null,
} = {}) {
  return {
    id, qlikType, pbiType, title, pageId, dimensions, measures,
    dimensionFieldDefs, measureDefs, properties, position, isMapped, isFallback, sourceSheetId,
    layoutSource, qlikBounds,
  }
}

// ── Page ──────────────────────────────────────────────────────────────────────

export function createPageModel({
  id = 'ReportSection',
  name = '',
  ordinal = 0,
  visualIds = [],
  width = 1280,
  height = 720,
} = {}) {
  return { id, name, ordinal, visualIds, width, height }
}

// ── Root model ────────────────────────────────────────────────────────────────

/**
 * @param {Record<string,string>} opts.fieldOwnership  Qlik field name -> table
 *   name, populated only for fields that unambiguously belong to exactly one
 *   table (per Qlik's own GetTablesAndKeys). Used to resolve visual field
 *   bindings when the same column name exists in more than one table.
 */
export function createCanonicalModel({
  app = createAppModel(),
  tables = [],
  measures = [],
  relationships = [],
  pages = [],
  visuals = [],
  fieldOwnership = {},
} = {}) {
  return { app, tables, measures, relationships, pages, visuals, fieldOwnership }
}
