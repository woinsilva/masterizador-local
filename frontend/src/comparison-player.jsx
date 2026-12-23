import React, { useEffect, useRef, useState } from 'react'

function formatTime(seconds) {
  const minutes = Math.floor(seconds / 60)
  return minutes + ':' + String(Math.floor(seconds % 60)).padStart(2, '0')
}

export function ComparisonPlayer({ original, master, report }) {
  const engine = useRef(null)
  const [duration, setDuration] = useState(0)
  const [position, setPosition] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [selected, setSelected] = useState(0)
  const [matched, setMatched] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    let context
    async function prepare() {
      context = new AudioContext()
      const buffers = await Promise.all([original, master].map(async blob =>
        context.decodeAudioData(await blob.arrayBuffer())))
      if (!active) return
      const gains = buffers.map(() => {
        const gain = context.createGain()
        gain.gain.value = 0
        gain.connect(context.destination)
        return gain
      })
      engine.current = { context, buffers, gains, sources: [], offset: 0, startedAt: 0 }
      setDuration(Math.min(...buffers.map(buffer => buffer.duration)))
    }
    prepare().catch(() => {
      if (active) setError('O navegador não conseguiu preparar a comparação sincronizada.')
    })
    return () => {
      active = false
      engine.current = null
      if (context) void context.close().catch(() => {})
    }
  }, [original, master])

  useEffect(() => {
    if (!duration) return
    const { context, gains } = engine.current
    const delta = matched ? report.after.lufs - report.before.lufs : 0
    const levels = [10 ** (Math.min(delta, 0) / 20), 10 ** (Math.min(-delta, 0) / 20)]
    const now = context.currentTime
    gains.forEach((node, index) => {
      const gain = node.gain
      const level = index === selected ? levels[index] : 0
      if (typeof gain.cancelAndHoldAtTime === 'function') {
        gain.cancelAndHoldAtTime(now)
        gain.linearRampToValueAtTime(level, now + 0.015)
      } else {
        gain.cancelScheduledValues(now)
        gain.setTargetAtTime(level, now, 0.005)
      }
    })
  }, [duration, matched, report, selected])

  useEffect(() => {
    if (!playing) return
    let frame
    function update() {
      const current = engine.current
      if (!current?.sources.length) return
      setPosition(Math.min(duration, current.offset + Math.max(0, current.context.currentTime - current.startedAt)))
      frame = requestAnimationFrame(update)
    }
    frame = requestAnimationFrame(update)
    return () => cancelAnimationFrame(frame)
  }, [duration, playing])

  function stop(current) {
    const sources = current.sources
    current.sources = []
    sources.forEach(source => { source.onended = null; source.stop(); source.disconnect() })
  }

  function start(current, offset) {
    const { context, buffers, gains } = current
    current.offset = offset
    current.startedAt = context.currentTime + 0.025
    const sources = buffers.map((buffer, index) => {
      const source = context.createBufferSource()
      source.buffer = buffer
      source.connect(gains[index])
      return source
    })
    current.sources = sources
    sources[0].onended = () => {
      if (engine.current !== current || current.sources !== sources) return
      sources.forEach(source => source.disconnect())
      current.sources = []
      setPosition(duration)
      setPlaying(false)
    }
    sources.forEach(source => source.start(current.startedAt, offset, duration - offset))
    setPlaying(true)
  }

  async function togglePlaying() {
    const current = engine.current
    if (!current) return
    if (current.sources.length) {
      current.offset = Math.min(duration, current.offset + Math.max(0, current.context.currentTime - current.startedAt))
      stop(current)
      setPosition(current.offset)
      setPlaying(false)
      return
    }
    try {
      await current.context.resume()
      if (engine.current !== current || current.sources.length) return
      const offset = current.offset >= duration ? 0 : current.offset
      setPosition(offset)
      setError('')
      start(current, offset)
    } catch {
      if (engine.current === current) setError('Não foi possível iniciar a reprodução.')
    }
  }

  function seek(event) {
    const current = engine.current
    const offset = Math.min(duration, Number(event.target.value))
    const resume = current.sources.length > 0
    stop(current)
    current.offset = offset
    setPosition(offset)
    if (resume && offset < duration) start(current, offset)
    else setPlaying(false)
  }

  return <>
    <div className="switch">
      <button className="secondary" aria-pressed={selected === 0} onClick={() => setSelected(0)} disabled={!duration}>Original</button>
      <button className="secondary" aria-pressed={selected === 1} onClick={() => setSelected(1)} disabled={!duration}>Masterizada</button>
    </div>
    <div className="transport">
      <button className="secondary" onClick={togglePlaying} disabled={!duration}>{playing ? 'Pausar' : 'Reproduzir'}</button>
      <input type="range" aria-label="Posição da reprodução" aria-valuetext={formatTime(position)}
        min="0" max={duration || 1} step="any" value={position} onChange={seek} disabled={!duration} />
      <span>{formatTime(position)} / {formatTime(duration)}</span>
    </div>
    <label className="match"><input type="checkbox" checked={matched} onChange={e => setMatched(e.target.checked)} /> Igualar volume na escuta</label>
    {!duration && !error && <p role="status">Preparando a comparação sincronizada…</p>}
    {error && <p role="alert" className="error">{error}</p>}
  </>
}
