import { useAppState } from '../context/AppState'
import { mapNormalizedToPowerBI } from '../services/mapping/mappingEngine'
import { useMigrationWorkflow } from '../hooks/useMigrationWorkflow'

// mapping now prefers server-side mapping when an uploadId exists

export default function MappingSummary() {
  const { state, dispatch } = useAppState()

  const normalized = state.normalizedMetadata
  const workflow = useMigrationWorkflow()

  function handleMap() {
    if (!normalized) return
    if (workflow.uploadId) {
      workflow.doMap().then((res) => {
        dispatch({ type: 'SET_MAPPED_OUTPUT', payload: res.mapped })
        dispatch({ type: 'SET_STEP', payload: 'output' })
      }).catch((e) => dispatch({ type: 'ADD_WARNING', payload: `Remote mapping failed: ${e?.message || e}` }))
      return
    }

    const mapped = mapNormalizedToPowerBI(normalized)
    dispatch({ type: 'SET_MAPPED_OUTPUT', payload: mapped })
    dispatch({ type: 'SET_STEP', payload: 'output' })
  }

  return (
    <section className="mapping-summary">
      <h3>Mapping</h3>
      <p>Mapped visuals and measures will be generated into a Power BI-friendly structure.</p>
      <button type="button" onClick={handleMap} disabled={!normalized}>Run Mapping</button>

      {state.mappedOutput ? (
        <div className="mapping-results">
          <div>Pages: {state.mappedOutput.pages?.length ?? 0}</div>
          <div>Visuals: {(state.mappedOutput.visuals ?? state.mappedOutput.pages?.flatMap((p) => p.visuals) ?? []).length}</div>
        </div>
      ) : null}
    </section>
  )
}
