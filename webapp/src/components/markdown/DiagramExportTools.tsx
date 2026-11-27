import { memo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { exportDiagramPdf, exportDiagramPng, saveOrShare } from '../../services/markdown/diagramExport.js'

/** Shared PNG/PDF actions for any SVG the app draws (Mermaid, infographic). */
export const DiagramExportTools = memo(function DiagramExportTools({
  getSvg,
}: {
  getSvg: () => SVGSVGElement | null
}) {
  const t = useTranslate()
  const [busy, setBusy] = useState<'' | 'png' | 'pdf'>('')
  const [failed, setFailed] = useState(false)

  const run = async (kind: 'png' | 'pdf') => {
    const svg = getSvg()
    if (!svg || busy) return
    setBusy(kind)
    setFailed(false)
    try {
      const blob = kind === 'png' ? await exportDiagramPng(svg) : await exportDiagramPdf(svg)
      await saveOrShare(blob, kind === 'png' ? 'diagram.png' : 'diagram.pdf')
    } catch {
      setFailed(true)
    } finally {
      setBusy('')
    }
  }

  return (
    <div className="md-diagram-tools" role="group" aria-label={t('diagramExportLabel')}>
      <button type="button" disabled={Boolean(busy)} onClick={() => void run('png')}>
        {busy === 'png' ? '…' : t('diagramExportPng')}
      </button>
      <button type="button" disabled={Boolean(busy)} onClick={() => void run('pdf')}>
        {busy === 'pdf' ? '…' : t('diagramExportPdf')}
      </button>
      {failed ? <span className="md-diagram-export-error">{t('diagramExportFail')}</span> : null}
    </div>
  )
})
