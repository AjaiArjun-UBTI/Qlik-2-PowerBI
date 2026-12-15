import { useAppState } from '../context/AppState'
import { normalizeParsedMetadata } from '../services/parsers/metadataNormalizer'
import { analyzeReportObjects } from '../services/parsers/reportObjectAnalyzer'
import { useMigrationWorkflow } from '../hooks/useMigrationWorkflow'

// This block calls the backend analyze API when available and falls back to local normalize

export default function AnalysisSummary() {
  const { state, dispatch } = useAppState()

  const parsed = state.parsedMetadata || []
  const workflow = useMigrationWorkflow()

  async function handleNormalize() {
    if (workflow.uploadId) {
      try {
        const result = await workflow.doAnalyze()
        // API returns normalized metadata and analysis
        dispatch({ type: 'SET_NORMALIZED_METADATA', payload: result.normalized })
        dispatch({ type: 'SET_PARSED_METADATA', payload: result.parsed || [] })
        dispatch({ type: 'SET_STEP', payload: 'mapping' })
        return
      } catch (e: any) {
        dispatch({ type: 'ADD_WARNING', payload: `Remote analysis failed: ${e?.message || e}` })
      }
    }

    // fallback local normalization
    const normalized = normalizeParsedMetadata(parsed)
    dispatch({ type: 'SET_NORMALIZED_METADATA', payload: normalized })
    dispatch({ type: 'SET_STEP', payload: 'mapping' })
  }

  const sample = parsed[0]
  const analysis = state.normalizedMetadata ? analyzeReportObjects(state.normalizedMetadata) : null

  return (
    <section className="analysis-summary">
      <h3>Analysis</h3>
      <p>Parsed files: {parsed.length}</p>

      {sample ? <div className="parsed-sample">Sample: {sample.name}</div> : <div>No parsed metadata yet.</div>}

      <button type="button" onClick={handleNormalize} disabled={parsed.length === 0}>Normalize & Analyze</button>

      {analysis ? (
        <div className="analysis-results">
          <h4>Detected visuals: {analysis.visuals.length}</h4>
          <h4>Detected measures: {analysis.measures.length}</h4>
        </div>
      ) : null}
    </section>
  )
}
