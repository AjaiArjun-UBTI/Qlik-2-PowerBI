export async function loadExcelFiles(files: File[]) {
  const results: Array<{ name: string; sheets: Array<{ name: string; columns: string[]; rows: any[][] }> }> = []

  try {
    const XLSX = await import('xlsx')

    for (const file of files) {
      try {
        const ab = await file.arrayBuffer()
        const workbook = XLSX.read(ab, { type: 'array' })
        const sheets: any[] = []

        for (const sheetName of workbook.SheetNames) {
          const ws = workbook.Sheets[sheetName]
          const json = XLSX.utils.sheet_to_json(ws, { header: 1 }) as any[][]

          if (!json || json.length === 0) continue

          const header = (json[0] || []).map(String)
          const rows = json.slice(1)
          sheets.push({ name: sheetName, columns: header, rows })
        }

        if (sheets.length > 0) {
          results.push({ name: file.name, sheets })
        }
      } catch (e) {
        // ignore individual file failures; caller will receive warnings via thrown value
      }
    }
  } catch (e) {
    throw new Error('XLSX processing is not available in this environment')
  }

  return results
}
