/**
 * MigrationDiagnostics
 *
 * Collects warnings, errors, and unsupported-item flags during the
 * Qlik → Power BI conversion pipeline. Emitted as migration-log.md
 * and migration-log.json inside the exported ZIP so the developer
 * knows exactly what to review manually.
 */

export const DiagnosticLevel = Object.freeze({
  INFO: 'INFO',
  WARNING: 'WARNING',
  ERROR: 'ERROR',
})

export const DiagnosticCategory = Object.freeze({
  EXPRESSION:   'EXPRESSION',
  VISUAL:       'VISUAL',
  RELATIONSHIP: 'RELATIONSHIP',
  SCHEMA:       'SCHEMA',
  TABLE:        'TABLE',
  MEASURE:      'MEASURE',
  REPORT:       'REPORT',
  SOURCE:       'SOURCE',
  GENERAL:      'GENERAL',
})

export class MigrationDiagnostics {
  constructor() {
    this._entries = []
    this._stats = {
      tablesProcessed:      0,
      measuresTranslated:   0,
      measuresFallback:     0,
      visualsMapped:        0,
      visualsUnsupported:   0,
      visualsSkipped:       0,
      visualsFallback:      0,
      relationshipsCreated: 0,
      pagesCreated:         0,
      validationErrors:     0,
      tablesWithLiveSource:    0,
      tablesWithSampleFallback: 0,
      qlikAssociationsDetected:    0,
      relationshipsSkipped:        0,
      relationshipsDuplicate:      0,
      relationshipsDeactivated:    0,
      relationshipsCardinalityUnresolved: 0,
      syntheticKeysDetected:       0,
      visualsDuplicate:            0,
    }
  }

  // ── Logging ────────────────────────────────────────────────────────────────

  log(level, category, itemName, message, detail = null) {
    this._entries.push({
      timestamp: new Date().toISOString(),
      level,
      category,
      item: String(itemName ?? ''),
      message: String(message ?? ''),
      detail: detail !== null ? String(detail) : null,
    })
    return this
  }

  info(category, item, message, detail)    { return this.log(DiagnosticLevel.INFO,    category, item, message, detail) }
  warn(category, item, message, detail)    { return this.log(DiagnosticLevel.WARNING, category, item, message, detail) }
  error(category, item, message, detail)   { return this.log(DiagnosticLevel.ERROR,   category, item, message, detail) }

  // ── Stats ──────────────────────────────────────────────────────────────────

  incrementStat(key, by = 1) {
    if (Object.prototype.hasOwnProperty.call(this._stats, key)) {
      this._stats[key] += by
    }
    return this
  }

  get entries() { return [...this._entries] }
  get stats()   { return { ...this._stats } }

  get hasErrors()   { return this._entries.some((e) => e.level === DiagnosticLevel.ERROR) }
  get hasWarnings() { return this._entries.some((e) => e.level === DiagnosticLevel.WARNING) }

  // ── Serialization ──────────────────────────────────────────────────────────

  toJson() {
    return JSON.stringify({ generatedAt: new Date().toISOString(), stats: this._stats, entries: this._entries }, null, 2)
  }

  toMarkdown() {
    const lines = [
      '# Qlik → Power BI Migration Report',
      `> Generated: ${new Date().toISOString()}`,
      '',
      '## Summary Statistics',
      '',
      '| Metric | Count |',
      '|--------|-------|',
      ...Object.entries(this._stats).map(([k, v]) => `| ${camelToLabel(k)} | ${v} |`),
      '',
    ]

    if (this._entries.length === 0) {
      lines.push('_No diagnostics recorded — migration completed cleanly._')
      return lines.join('\n')
    }

    const byLevel = groupBy(this._entries, 'level')

    for (const level of [DiagnosticLevel.ERROR, DiagnosticLevel.WARNING, DiagnosticLevel.INFO]) {
      const group = byLevel[level]
      if (!group?.length) continue

      lines.push(`## ${level}S (${group.length})`, '')
      const byCategory = groupBy(group, 'category')
      for (const [cat, entries] of Object.entries(byCategory)) {
        lines.push(`### ${cat}`, '')
        for (const e of entries) {
          lines.push(`- **\`${e.item}\`**: ${e.message}`)
          if (e.detail) lines.push(`  > _${e.detail}_`)
        }
        lines.push('')
      }
    }

    lines.push(
      '## Manual Review Queue',
      '',
      'Items below require human attention before the Power BI report is production-ready:',
      '',
    )

    const manualItems = this._entries.filter(
      (e) => e.category === DiagnosticCategory.EXPRESSION && e.level === DiagnosticLevel.WARNING,
    )
    if (manualItems.length === 0) {
      lines.push('_None — all expressions were translated successfully._')
    } else {
      for (const e of manualItems) {
        lines.push(`- [ ] Translate measure **\`${e.item}\`**: \`${e.detail ?? e.message}\``)
      }
    }

    return lines.join('\n')
  }
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function groupBy(arr, key) {
  const out = {}
  for (const item of arr) {
    const k = item[key] ?? 'UNKNOWN'
    if (!out[k]) out[k] = []
    out[k].push(item)
  }
  return out
}

function camelToLabel(str) {
  return str.replace(/([A-Z])/g, ' $1').replace(/^./, (s) => s.toUpperCase())
}
