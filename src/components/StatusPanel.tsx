import { useAppState } from '../context/AppState'

export default function StatusPanel() {
  const { state } = useAppState()

  return (
    <aside className="status-panel">
      <h4>Flow</h4>
      <div>Step: {state.step}</div>
      <div>Files: {state.uploadedFiles.length}</div>
      <div>Tables: {state.excelTables.length}</div>
      <div>Warnings: {state.warnings.length}</div>
    </aside>
  )
}
