import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ComparisonPlayer } from './comparison-player.jsx'
import './style.css'

const defaults = { targetLufs: '-14', ceilingDbtp: '-1' }
const formatNumber = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 })

function useAudioURL(blob) {
  const [url, setURL] = useState('')
  useEffect(() => {
    const next = blob ? URL.createObjectURL(blob) : ''
    setURL(next)
    return () => { if (next) URL.revokeObjectURL(next) }
  }, [blob])
  return url
}

function App() {
  const [file, setFile] = useState(null)
  const [settings, setSettings] = useState(defaults)
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const beforeURL = useAudioURL(file)
  const afterURL = useAudioURL(result?.audio)
  const report = result?.report

  function selectFile(event) {
    setFile(event.target.files[0] ?? null)
    setResult(null)
    setError('')
  }

  async function processAudio(event) {
    event.preventDefault()
    if (!file || busy) return
    setResult(null)
    setError('')
    setBusy(true)
    const body = new FormData()
    body.append('file', file)
    try {
      const response = await fetch('/api/master?' + new URLSearchParams(settings), { method: 'POST', body })
      if (!response.ok) {
        const data = await response.json().catch(() => null)
        throw new Error(data?.error ?? 'O servidor retornou um erro.')
      }
      const report = JSON.parse(response.headers.get('X-Mastering-Report'))
      setResult({ audio: await response.blob(), report })
    } catch (error) {
      setError(error.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <main>
      <header><h1>Masterizador local</h1><p>Processe uma faixa e compare o resultado com o original.</p></header>
      <form className="panel" onSubmit={processAudio}>
        <label className="file">
          <strong>Arquivo de áudio</strong>
          <input type="file" accept=".wav,.mp3,.flac" onChange={selectFile} disabled={busy} required />
          <small>WAV, MP3 ou FLAC · até 100 MiB</small>
        </label>
        <details>
          <summary>Configurações avançadas</summary>
          <div className="settings">
            <label>Alvo de loudness (LUFS)
              <input type="number" min="-24" max="-9" step="0.1" required disabled={busy}
                value={settings.targetLufs} onChange={e => setSettings({ ...settings, targetLufs: e.target.value })} />
            </label>
            <label>Teto de pico real (dBTP)
              <input type="number" min="-3" max="-0.5" step="0.1" required disabled={busy}
                value={settings.ceilingDbtp} onChange={e => setSettings({ ...settings, ceilingDbtp: e.target.value })} />
            </label>
          </div>
          <button className="secondary" type="button" onClick={() => setSettings(defaults)} disabled={busy}>Restaurar padrões</button>
        </details>
        <button type="submit" disabled={busy || !file}>{busy ? 'Processando…' : 'Masterizar'}</button>
        {busy && <p role="status">Analisando o áudio e gerando o WAV.</p>}
        {error && <p role="alert" className="error">{error}</p>}
      </form>

      {file && <section className="panel" aria-labelledby="comparison">
        <h2 id="comparison">Comparação</h2>
        {result
          ? <ComparisonPlayer original={file} master={result.audio} report={report} />
          : <audio controls preload="metadata" aria-label="Faixa original" src={beforeURL || undefined} />}
        {report && <>
          <table>
            <thead><tr><th scope="col">Medição</th><th scope="col">Original</th><th scope="col">Masterizada</th></tr></thead>
            <tbody>
              <tr><th scope="row">Loudness (LUFS)</th><td>{formatNumber.format(report.before.lufs)}</td><td>{formatNumber.format(report.after.lufs)}</td></tr>
              <tr><th scope="row">Pico real (dBTP)</th><td>{formatNumber.format(report.before.dbtp)}</td><td>{formatNumber.format(report.after.dbtp)}</td></tr>
            </tbody>
          </table>
          <p>Ganho aplicado de {formatNumber.format(report.gainDb)} dB.{report.peakLimited && ' O teto de pico limitou o ganho.'}</p>
          {afterURL && <a className="download" href={afterURL} download={file.name.replace(/\.[^.]+$/, '') + ' - master.wav'}>Baixar WAV</a>}
        </>}
      </section>}
    </main>
  )
}

createRoot(document.getElementById('root')).render(<App />)
