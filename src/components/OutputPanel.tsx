import { useAppState } from '../context/AppState'
import { buildPbipPackage } from '../services/generators/pbipGenerator'
import { useMigrationWorkflow } from '../hooks/useMigrationWorkflow'

export default function OutputPanel() {
  const { state } = useAppState()
  const workflow = useMigrationWorkflow()

  async function handleExport() {
    if (workflow.uploadId) {
      try {
        const gen = await workflow.doGenerate()
        const pkgId = gen.packageId
        const blob = await workflow.doDownload(pkgId)
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = gen.fileName || 'pbip-package.zip'
        a.click()
        return
      } catch (e) {
        console.error('Export failed', e)
      }
    }

    // fallback local generation
    try {
      const { blob, filename } = await buildPbipPackage({ mappedOutput: state.mappedOutput, normalizedMetadata: state.normalizedMetadata, excelTables: state.excelTables })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      a.click()
      URL.revokeObjectURL(url)
    } catch (err) {
      console.error(err)
    }
  }

  return (
    <section className="output-panel">
      <h3>Output</h3>
      <p>Build a PBIP-style package from mapped output and downloaded Excel tables.</p>
      <button type="button" onClick={handleExport} disabled={!state.mappedOutput}>Export PBIP</button>
      {state.warnings.length > 0 && (
        <div className="warnings">
          <h4>Warnings</h4>
          <ul>
            {state.warnings.map((w, i) => <li key={i}>{w}</li>)}
          </ul>
        </div>
      )}
    </section>
  )
}
