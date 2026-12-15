import React, { createContext, useContext, useReducer } from 'react'

export type UploadedFile = {
  id: string
  name: string
  file: File
}

export type ExcelTable = {
  id: string
  name: string
  columns: string[]
  rows: any[][]
}

export type NormalizedMetadata = {
  app?: { source?: string; name?: string; title?: string }
  tables?: any[]
  measures?: any[]
  visuals?: any[]
  relationships?: any[]
}

export type MappedOutput = {
  visuals?: any[]
  pages?: any[]
}

export type AppState = {
  uploadedFiles: UploadedFile[]
  excelTables: ExcelTable[]
  parsedMetadata?: any[]
  normalizedMetadata?: NormalizedMetadata
  serverUploadId?: string | null
  mappedOutput?: MappedOutput
  warnings: string[]
  step: 'input' | 'analyze' | 'mapping' | 'output'
}

export const initialState: AppState = {
  uploadedFiles: [],
  excelTables: [],
  parsedMetadata: [],
  normalizedMetadata: undefined,
  serverUploadId: undefined,
  mappedOutput: undefined,
  warnings: [],
  step: 'input',
}

export type Action =
  | { type: 'ADD_UPLOADED_FILES'; payload: UploadedFile[] }
  | { type: 'SET_EXCEL_TABLES'; payload: ExcelTable[] }
  | { type: 'SET_PARSED_METADATA'; payload: any[] }
  | { type: 'SET_NORMALIZED_METADATA'; payload: NormalizedMetadata }
  | { type: 'SET_UPLOAD_ID'; payload: string }
  | { type: 'SET_MAPPED_OUTPUT'; payload: MappedOutput }
  | { type: 'ADD_WARNING'; payload: string }
  | { type: 'SET_STEP'; payload: AppState['step'] }
  | { type: 'RESET' }

function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'ADD_UPLOADED_FILES':
      return { ...state, uploadedFiles: [...state.uploadedFiles, ...action.payload] }
    case 'SET_EXCEL_TABLES':
      return { ...state, excelTables: action.payload }
    case 'SET_PARSED_METADATA':
      return { ...state, parsedMetadata: action.payload }
    case 'SET_NORMALIZED_METADATA':
      return { ...state, normalizedMetadata: action.payload }
    case 'SET_UPLOAD_ID':
      return { ...state, serverUploadId: action.payload }
    case 'SET_MAPPED_OUTPUT':
      return { ...state, mappedOutput: action.payload }
    case 'ADD_WARNING':
      return { ...state, warnings: [...state.warnings, action.payload] }
    case 'SET_STEP':
      return { ...state, step: action.payload }
    case 'RESET':
      return initialState
    default:
      return state
  }
}

const AppStateContext = createContext<{
  state: AppState
  dispatch: React.Dispatch<Action>
 } | null>(null)

export function AppStateProvider({ children }: { children: React.ReactNode }) {
  const [state, dispatch] = useReducer(reducer, initialState)

  return <AppStateContext.Provider value={{ state, dispatch }}>{children}</AppStateContext.Provider>
}

export function useAppState() {
  const ctx = useContext(AppStateContext)

  if (!ctx) {
    throw new Error('useAppState must be used within AppStateProvider')
  }

  return ctx
}

export default AppStateProvider
