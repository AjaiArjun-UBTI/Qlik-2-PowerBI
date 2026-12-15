import { useAppState } from '../context/AppState'

export default function TablePreview() {
  const { state } = useAppState()

  return (
    <section className="table-preview">
      <h4>Loaded Tables</h4>
      {state.excelTables.length === 0 ? <div>No tables loaded</div> : (
        <div className="tables-list">
          {state.excelTables.map((t) => (
            <div key={t.id} className="table-card">
              <strong>{t.name}</strong>
              <div>Columns: {t.columns.join(', ')}</div>
              <div>Rows: {t.rows.length}</div>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
