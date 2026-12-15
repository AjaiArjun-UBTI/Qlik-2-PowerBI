import React from 'react'
import { useAppState } from '../context/AppState'
import { loadExcelFiles } from '../services/loaders/excelDataLoader'
import { useMigrationWorkflow } from '../hooks/useMigrationWorkflow'

export default function InputPanel() {
  const { state, dispatch } = useAppState()
  const workflow = useMigrationWorkflow()

  async function handleFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files || [])

    if (files.length === 0) return

    // add to uploaded (local preview entries)
    const uploaded = files.map((f) => ({ id: `${Date.now()}-${f.name}`, name: f.name, file: f }))
    dispatch({ type: 'ADD_UPLOADED_FILES', payload: uploaded })

    // load excel sheets locally for preview
    const excelFiles = files.filter((f) => /\.xlsx?$|\.xls$/i.test(f.name))
    if (excelFiles.length > 0) {
      try {
        const loaded = await loadExcelFiles(excelFiles)
        const tables = [] as any[]
        for (const file of loaded) {
          for (const s of file.sheets) {
            tables.push({ id: `${file.name}-${s.name}`, name: `${file.name}__${s.name}`, columns: s.columns, rows: s.rows })
          }
        }
        dispatch({ type: 'SET_EXCEL_TABLES', payload: tables })
      } catch (err: any) {
        dispatch({ type: 'ADD_WARNING', payload: String(err?.message || err) })
      }
    }

    // upload all selected files to the backend for analysis (API-based)
    try {
      const res = await workflow.doUpload(files)
      if (res && res.uploadId) {
        dispatch({ type: 'ADD_WARNING', payload: 'Files uploaded to server for analysis.' })
        dispatch({ type: 'SET_STEP', payload: 'analyze' })
        if (Array.isArray(res.files)) {
          const serverFiles = res.files.map((f: any) => ({ id: f.id, name: f.name, file: new File([], f.name) }))
          dispatch({ type: 'ADD_UPLOADED_FILES', payload: serverFiles })
        }
      }
    } catch (err: any) {
      dispatch({ type: 'ADD_WARNING', payload: String(err?.message || err) })
    }
  }

  return (
    <section className="input-panel">
      <h3>Input</h3>
      <p>Upload Qlik metadata files (.json, .xml, .qvf) and Excel files. Each Excel sheet becomes a table.</p>
      <input type="file" multiple onChange={handleFiles} aria-label="Upload files for migration" />

      <div className="upload-summary">
        <div>Uploaded files: {state.uploadedFiles.length}</div>
        <div>Loaded tables: {state.excelTables.length}</div>
      </div>
    </section>
  )
}
