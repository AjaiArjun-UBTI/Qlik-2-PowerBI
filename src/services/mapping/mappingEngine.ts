import { translateExpressionToDax } from '../translators/expressionTranslator'

export function mapNormalizedToPowerBI(normalized: any) {
  const visuals = (normalized.visuals || []).map((v: any) => {
    const mappedType = mapVisualType(v.type)
    return {
      id: v.id || `v-${Math.random().toString(36).slice(2, 8)}`,
      title: v.title || v.name || null,
      type: mappedType,
      fields: v.fields || [],
      layout: v.layout || {},
      raw: v,
    }
  })

  const measures = (normalized.measures || []).map((m: any) => {
    const expr = m.expression || m.def || ''
    const { dax, warnings } = translateExpressionToDax(expr || '')
    return {
      id: m.id || `m-${Math.random().toString(36).slice(2, 8)}`,
      title: m.title || m.name || null,
      expression: expr,
      dax,
      warnings,
      raw: m,
    }
  })

  return { visuals, measures, pages: [{ id: 'page-1', visuals }] }
}

function mapVisualType(type: string) {
  const t = (type || '').toLowerCase()

  if (t.includes('kpi') || t.includes('indicator')) return 'Card'
  if (t.includes('bar')) return 'ClusteredBar'
  if (t.includes('column')) return 'ClusteredColumn'
  if (t.includes('line')) return 'Line'
  if (t.includes('pie')) return 'Pie'
  if (t.includes('table')) return 'Table'
  if (t.includes('filter') || t.includes('list')) return 'Slicer'

  return 'Unknown'
}
