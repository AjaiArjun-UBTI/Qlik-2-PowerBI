export function translateExpressionToDax(expression: string) {
  if (!expression || typeof expression !== 'string') return { dax: '', warnings: ['Empty expression'] }

  const warnings: string[] = []
  let dax = expression

  // simple replacements
  // Sum(field) -> SUM(Table[field]) placeholder (best-effort)
  dax = dax.replace(/Sum\(([^)]+)\)/ig, 'SUM($1)')
  dax = dax.replace(/Count\(([^)]+)\)/ig, 'COUNT($1)')
  dax = dax.replace(/Avg\(([^)]+)\)/ig, 'AVERAGE($1)')
  dax = dax.replace(/Min\(([^)]+)\)/ig, 'MIN($1)')
  dax = dax.replace(/Max\(([^)]+)\)/ig, 'MAX($1)')

  // If() => IF()
  dax = dax.replace(/If\s*\(([^,]+),([^,]+),([^\)]+)\)/ig, 'IF($1,$2,$3)')

  // basic set-analysis: {<Field={...}>} -> comment and keep expression
  if (/{.*<.*>.*}/.test(expression)) {
    warnings.push('Contains Qlik set-analysis; preserved as comment in DAX fallback')
  }

  if (warnings.length === 0 && dax === expression) {
    // no change but return expression as-is
    return { dax: expression, warnings: [] }
  }

  return { dax, warnings }
}
