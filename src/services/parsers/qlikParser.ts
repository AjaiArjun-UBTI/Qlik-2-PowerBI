export async function parseQlikFile(file: File) {
  const name = file.name || 'unknown'
  const lower = name.toLowerCase()

  try {
    const text = await file.text()

    if (lower.endsWith('.json') || lower.endsWith('.qvf') || text.trim().startsWith('{')) {
      try {
        const json = JSON.parse(text)
        return { type: 'json', name, payload: json }
      } catch (e) {
        // fallback: return raw text
        return { type: 'json', name, payload: text }
      }
    }

    if (lower.endsWith('.xml')) {
      // simple XML parse
      try {
        const parser = new DOMParser()
        const doc = parser.parseFromString(text, 'application/xml')
        return { type: 'xml', name, payload: doc }
      } catch (e) {
        return { type: 'xml', name, payload: text }
      }
    }

    return { type: 'unknown', name, payload: text }
  } catch (err) {
    return { type: 'error', name, payload: String(err) }
  }
}
