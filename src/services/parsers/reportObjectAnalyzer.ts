export function analyzeReportObjects(normalized: any) {
  const visuals = (normalized.visuals || []).map((v: any, i: number) => ({
    id: v.id ?? `visual-${i}`,
    type: v.type ?? v.visualization ?? 'unknown',
    title: v.title ?? v.name ?? null,
    fields: v.fields ?? [],
    raw: v,
  }))

  const measures = (normalized.measures || []).map((m: any, i: number) => ({
    id: m.id ?? `measure-${i}`,
    title: m.title ?? m.name ?? `Measure ${i}`,
    expression: m.expression ?? m.def ?? null,
    raw: m,
  }))

  return { visuals, measures }
}
