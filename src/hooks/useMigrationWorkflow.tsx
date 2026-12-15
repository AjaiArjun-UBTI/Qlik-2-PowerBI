import { useState } from 'react'
import { useAppState } from '../context/AppState'
import { uploadFiles } from '../services/api/fileUploadApi'
import { analyzeUploadedFiles, mapToPowerBI, translateExpressions } from '../services/api/migrationApi'
import { generatePbipPackage, downloadPackage } from '../services/api/exportApi'

export function useMigrationWorkflow() {
  const { state, dispatch } = useAppState()
  const uploadId = state.serverUploadId || null
  const [isUploading, setIsUploading] = useState(false)
  const [isAnalyzing, setIsAnalyzing] = useState(false)
  const [isMapping, setIsMapping] = useState(false)
  const [isGenerating, setIsGenerating] = useState(false)

  async function doUpload(files: File[]) {
    setIsUploading(true)
    try {
      const payload = await uploadFiles(files)
      if (payload?.uploadId) dispatch({ type: 'SET_UPLOAD_ID', payload: payload.uploadId })
      return payload
    } finally {
      setIsUploading(false)
    }
  }

  async function doAnalyze() {
    if (!uploadId) throw new Error('No uploadId')
    setIsAnalyzing(true)
    try {
      return await analyzeUploadedFiles(uploadId)
    } finally {
      setIsAnalyzing(false)
    }
  }

  async function doMap() {
    if (!uploadId) throw new Error('No uploadId')
    setIsMapping(true)
    try {
      return await mapToPowerBI(uploadId)
    } finally {
      setIsMapping(false)
    }
  }

  async function doTranslate() {
    if (!uploadId) throw new Error('No uploadId')
    return await translateExpressions(uploadId)
  }

  async function doGenerate() {
    if (!uploadId) throw new Error('No uploadId')
    setIsGenerating(true)
    try {
      return await generatePbipPackage(uploadId)
    } finally {
      setIsGenerating(false)
    }
  }

  async function doDownload(packageId: string) {
    return await downloadPackage(packageId)
  }

  return {
    uploadId,
    isUploading,
    isAnalyzing,
    isMapping,
    isGenerating,
    doUpload,
    doAnalyze,
    doMap,
    doTranslate,
    doGenerate,
    doDownload,
  }
}
