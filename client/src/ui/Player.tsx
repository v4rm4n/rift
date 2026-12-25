import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { keepTaste, places, taste } from '../lib/media.ts'
import { IconButton } from './kit.tsx'

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 3]
const clock = (t: number, long = false) => {
  const s = Math.max(0, Math.floor(t || 0))
  const [h, m] = [Math.floor(s / 3600), Math.floor(s / 60) % 60]
  return `${h || long ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(s % 60).padStart(2, '0')}`
}
type Full = HTMLVideoElement & { webkitEnterFullscreen?: () => void }
/** One video speaks at a time. */
let speaking: HTMLVideoElement | null = null

/**
 * The video player. What moves with every frame, the time and the bar, is written straight to
 * the page; React only hears about what changes now and then.
 *
 * `far`: keys work wherever the focus is, as in the viewer.
 */
export function Player({ src, poster, name, auto = false, far = false, extra, onEmpty }: { src: string; poster?: string; name: string; auto?: boolean; far?: boolean; extra?: ReactNode; onEmpty?: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const line = useRef<HTMLDivElement>(null)
  const told = useRef<HTMLSpanElement>(null)
  const peek = useRef<HTMLDivElement>(null)
  const [s, setS] = useState({ on: false, wait: auto, bad: false, idle: false, full: false, pip: false, loop: false, menu: false, started: auto, length: 0, ...taste() })
  const put = useCallback((more: Partial<typeof s>) => setS((v) => ({ ...v, ...more })), [])
  const [parts, setParts] = useState<[number, number][]>([])
  const [bump, setBump] = useState<{ n: number; text: string; side: string } | null>(null)
  const [near, setNear] = useState(false)
  /** What is going on that no part of the page shows. `to`: where a drag along the bar wants to be, `sent`: where the video was last told to go for it. `frame`: how long one lasts. */
  const live = useRef({ drag: false, was: false, to: null as number | null, sent: null as number | null, go: false, frame: 1 / 30, last: 0, tap: 0, hide: 0, endless: false, mouse: false, x: 0 }).current

  // ── Time ───────────────────────────────────────────────────────────────────
  const length = () => { const d = video.current?.duration ?? 0; return Number.isFinite(d) ? d : 0 }
  const draw = useCallback(() => {
    const v = video.current
    if (!v || !line.current) return
    const all = length()
    const t = live.to ?? v.currentTime
    line.current.style.setProperty('--at', String(all ? Math.min(1, t / all) : 0))
    line.current.setAttribute('aria-valuenow', String(Math.round(t)))
    line.current.setAttribute('aria-valuetext', `${clock(t)} of ${clock(all)}`)
    if (told.current) told.current.textContent = `${clock(live.endless ? 0 : t, all >= 3600)} / ${clock(all)}`
  }, [live])
  useEffect(() => {
    if (!s.on) return
    let raf = requestAnimationFrame(function go() { draw(); raf = requestAnimationFrame(go) })
    return () => cancelAnimationFrame(raf)
  }, [s.on, draw])
  /** While dragging, one jump follows the other as soon as the picture is there. That keeps it moving along, however far apart the frames are. */
  const chase = useCallback(() => {
    const v = video.current
    if (!v || live.to === null || v.seeking) return
    // What counts is where it was sent, since a playing video has moved on by the time it says so.
    if (live.sent === live.to) { if (!live.drag) live.to = live.sent = null; return }
    v.currentTime = live.sent = live.to
  }, [live])
  const seek = useCallback((t: number) => {
    live.to = Math.max(0, Math.min(length() - 0.001, t))
    if (!live.endless) places.set(src, live.to)
    draw()
    chase()
  }, [chase, draw, live, src])
  const now = () => live.to ?? video.current!.currentTime

  // ── What one can do ────────────────────────────────────────────────────────
  const note = (text: string, side = '') => setBump((b) => ({ n: (b?.n ?? 0) + 1, text, side }))
  const play = useCallback(() => {
    const v = video.current!
    if (v.ended) v.currentTime = 0
    put({ started: true })
    void v.play().catch((e: DOMException) => {
      // Browsers may only start by themselves without sound.
      if (e.name === 'NotAllowedError' && !v.muted) { v.muted = true; void v.play().catch(() => {}) }
    })
  }, [put])
  const toggle = () => { const v = video.current!; if (v.paused) play(); else v.pause() }
  const by = (d: number) => { seek(now() + d); note(`${d > 0 ? '+' : '−'}${Math.abs(d)} s`, d > 0 ? 'right' : 'left') }
  const loud = (to: number, muted = to === 0) => {
    const v = video.current!
    v.volume = Math.max(0, Math.min(1, to))
    v.muted = muted
    keepTaste({ volume: v.volume || taste().volume, muted })
  }
  const speed = (to: number) => { const v = video.current!; v.playbackRate = v.defaultPlaybackRate = to; keepTaste({ speed: to }); note(`${to}×`) }
  const faster = (d: 1 | -1) => { const v = video.current!; const i = SPEEDS.findIndex((x) => x >= v.playbackRate); speed(SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, i + d))]) }
  const full = () => {
    if (document.fullscreenElement) return void document.exitFullscreen()
    if ('requestFullscreen' in HTMLElement.prototype) void box.current!.requestFullscreen().catch(() => {})
    else (video.current as Full).webkitEnterFullscreen?.()
  }
  const pip = () => void (document.pictureInPictureElement ? document.exitPictureInPicture() : video.current!.requestPictureInPicture()).catch(() => {})
  const loop = () => { const v = video.current!; v.loop = !v.loop; put({ loop: v.loop }); note(v.loop ? 'Plays over and over' : 'Plays once') }

  // ── Set up, and go on where it was left ────────────────────────────────────
  useEffect(() => {
    const v = video.current!
    const { volume, muted, speed } = taste()
    Object.assign(v, { volume, muted, defaultPlaybackRate: speed, playbackRate: speed })
    // A cached video can be loaded before it is on the page, and then nobody hears about it.
    if (v.readyState) loaded()
    if (auto) { play(); if (!far) box.current!.focus({ preventScroll: true }) }
    // Frames tell how long one lasts, for stepping through them.
    let handle = 0
    const frame = (_: number, m: VideoFrameCallbackMetadata) => {
      const d = m.mediaTime - live.last
      if (d > 0.004 && d < 0.11 && !v.paused) live.frame = live.frame * 0.8 + d * 0.2
      live.last = m.mediaTime
      handle = v.requestVideoFrameCallback(frame)
    }
    if ('requestVideoFrameCallback' in v) handle = v.requestVideoFrameCallback(frame)
    const whole = () => put({ full: document.fullscreenElement === box.current })
    document.addEventListener('fullscreenchange', whole)
    v.addEventListener('enterpictureinpicture', () => put({ pip: true }))
    v.addEventListener('leavepictureinpicture', () => put({ pip: false }))
    return () => {
      document.removeEventListener('fullscreenchange', whole)
      if (handle) v.cancelVideoFrameCallback(handle)
      const at = live.to ?? v.currentTime
      if (!live.endless && at > 1) places.set(src, v.ended ? 0 : at)
      if (speaking === v) { speaking = null; if ('mediaSession' in navigator) navigator.mediaSession.metadata = null }
      clearTimeout(live.hide)
      v.pause()
    }
  }, [src])
  const loaded = () => {
    const v = video.current!
    // Recordings often don't say how long they are. Going to the very end finds out.
    if (v.duration === Infinity) { live.endless = true; v.currentTime = 1e7; return }
    put({ length: length() })
    const at = places.get(src)
    if (at && at < length() - 2) v.currentTime = at
    draw()
  }
  const known = () => {
    const v = video.current!
    if (!live.endless || !Number.isFinite(v.duration)) return
    live.endless = false
    put({ length: v.duration })
    const at = places.get(src) ?? 0
    v.currentTime = at < v.duration - 2 ? at : 0
    // It counts as over until it has arrived there, and playing something that is over starts from the top.
    live.go = auto || s.on
  }
  const started = () => {
    const v = video.current!
    if (speaking !== v) speaking?.pause()
    speaking = v
    put({ on: true, bad: false, started: true })
    if (!('mediaSession' in navigator)) return
    navigator.mediaSession.metadata = new MediaMetadata({ title: name || 'Video', artist: 'Rift', artwork: poster ? [{ src: poster }] : [] })
    const to: [MediaSessionAction, MediaSessionActionHandler][] = [['play', play], ['pause', () => v.pause()], ['seekbackward', (d) => seek(v.currentTime - (d.seekOffset ?? 10))], ['seekforward', (d) => seek(v.currentTime + (d.seekOffset ?? 10))], ['seekto', (d) => seek(d.seekTime ?? 0)]]
    for (const [what, run] of to) try { navigator.mediaSession.setActionHandler(what, run) } catch { /* Not every browser knows all of them. */ }
  }
  const buffered = () => {
    const b = video.current!.buffered
    const all = length()
    if (all) setParts(Array.from({ length: b.length }, (_, i) => [b.start(i) / all, b.end(i) / all]))
  }

  // ── Showing and hiding the controls ────────────────────────────────────────
  const wake = () => {
    if (s.idle) put({ idle: false })
    clearTimeout(live.hide)
    live.hide = window.setTimeout(() => { if (!video.current?.paused && !live.drag && !box.current?.querySelector('.reel :focus-visible, .speeds')) put({ idle: true }) }, 2400)
  }
  useEffect(() => { if (s.on) wake(); else { clearTimeout(live.hide); put({ idle: false }) } }, [s.on])

  const key = (e: KeyboardEvent | React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || s.bad) return
    const t = e.target as HTMLElement
    if (t.matches?.('input:not([type=range]), textarea, select')) return
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key
    const v = video.current!
    if ((k === ' ' || k === 'Enter') && t.closest?.('button')) return
    if (k === 'Escape') { if (!s.menu) return; put({ menu: false }) }
    else if (k === ' ' || k === 'k') toggle()
    else if (k === 'ArrowLeft' && !e.shiftKey) by(-5)
    else if (k === 'ArrowRight' && !e.shiftKey) by(5)
    else if (k === 'j') by(-10)
    else if (k === 'l') by(10)
    else if (k === 'ArrowUp' || k === 'ArrowDown') { loud(Math.round((v.muted ? 0 : v.volume) * 10 + (k === 'ArrowUp' ? 1 : -1)) / 10); note(`Volume ${Math.round((v.muted ? 0 : v.volume) * 100)}%`) }
    else if (k === ',' || k === '.') { v.pause(); seek(now() + (k === '.' ? live.frame : -live.frame)); note(k === '.' ? 'Next frame' : 'Previous frame') }
    else if (k === '<' || k === '>') faster(k === '>' ? 1 : -1)
    else if (k === 'm') { loud(v.volume || 1, !v.muted); note(v.muted ? 'Muted' : 'Sound on') }
    else if (k === 'f') full()
    else if (k === 'p' && document.pictureInPictureEnabled) pip()
    else if (k === 'r') loop()
    else if (/^\d$/.test(k)) seek((length() * +k) / 10)
    else if (k === 'Home') seek(0)
    else if (k === 'End') seek(length())
    else return
    e.preventDefault()
    e.stopPropagation()
    wake()
  }
  const keys = useRef(key)
  keys.current = key
  useEffect(() => {
    if (!far) return
    const on = (e: KeyboardEvent) => keys.current(e)
    addEventListener('keydown', on, true)
    return () => removeEventListener('keydown', on, true)
  }, [far])

  // ── The bar: hover to see what is there, drag to go there ──────────────────
  const spot = (x: number) => { const r = line.current!.getBoundingClientRect(); return Math.max(0, Math.min(1, (x - r.left) / r.width)) }
  const glance = (x: number) => {
    live.x = x
    const el = peek.current
    const all = length()
    if (!el || !all) return
    const at = spot(x)
    const r = line.current!.getBoundingClientRect()
    el.style.left = `${Math.max(el.offsetWidth / 2, Math.min(r.width - el.offsetWidth / 2, at * r.width))}px`
    el.querySelector('small')!.textContent = clock(at * all)
    const v = el.querySelector('video')
    if (!v) return
    v.dataset.to = String(at * all)
    if (!v.seeking && v.readyState) v.currentTime = at * all
  }
  useEffect(() => { if (near) glance(live.x) }, [near])
  const again = (e: React.SyntheticEvent<HTMLVideoElement>) => { const v = e.currentTarget; const to = Number(v.dataset.to); if (Number.isFinite(to) && Math.abs(v.currentTime - to) > 0.05) v.currentTime = to }

  const tap = (e: React.MouseEvent) => {
    if (s.bad) return
    if (s.menu) return put({ menu: false })
    // A finger first brings the controls back. Twice at a side jumps.
    if (!live.mouse && s.started) {
      const r = box.current!.getBoundingClientRect()
      const side = (e.clientX - r.left) / r.width
      const twice = performance.now() - live.tap < 320
      live.tap = performance.now()
      if (twice && side < 0.35) return by(-10)
      if (twice && side > 0.65) return by(10)
      if (s.idle) return wake()
      if (s.on && (side < 0.35 || side > 0.65)) return put({ idle: true })
    }
    toggle()
  }

  return (
    <div ref={box} className={`player ${s.idle ? 'idle' : ''} ${s.started ? '' : 'fresh'}`} tabIndex={-1} role="group" aria-label={name ? `Video: ${name}` : 'Video'} onKeyDown={far ? undefined : key}
      onPointerMove={(e) => { if (e.pointerType === 'mouse') wake() }} onPointerDown={(e) => { live.mouse = e.pointerType !== 'touch' }} onPointerLeave={() => { if (s.on && !live.drag && !s.menu) put({ idle: true }) }} onFocus={() => wake()}>
      <video ref={video} src={src} poster={poster} preload={auto ? 'auto' : 'metadata'} playsInline draggable={false}
        onClick={tap} onDoubleClick={() => { if (live.mouse) full() }}
        onLoadedMetadata={loaded} onDurationChange={() => { known(); draw() }} onSeeked={() => { chase(); draw(); if (live.go && !video.current!.ended) { live.go = false; play() } }} onProgress={buffered} onTimeUpdate={() => { buffered(); draw() }}
        onPlay={started} onPause={() => { put({ on: false }); if (!live.endless) places.set(src, now()) }} onEnded={() => put({ on: false })}
        onWaiting={() => put({ wait: true })} onPlaying={() => put({ wait: false })} onCanPlay={() => put({ wait: false })}
        onVolumeChange={() => { const v = video.current!; put({ volume: v.volume, muted: v.muted }) }} onRateChange={() => put({ speed: video.current!.playbackRate })}
        onError={() => { put({ bad: true, wait: false }); onEmpty?.() }} />
      {s.wait && !s.bad && <i className="spin" role="status" aria-label="Loading" />}
      {bump && <b key={bump.n} className={`bump ${bump.side}`} role="status">{bump.text}</b>}
      {!s.started && !s.bad && <button type="button" className="begin" aria-label={`Play${name ? ` ${name}` : ''}`} onClick={play}><svg viewBox="0 0 24 24" aria-hidden><path d="M8 5.5L18.5 12L8 18.5Z" /></svg></button>}
      {s.bad && <div className="broken"><p>This browser can’t play this video.</p><a className="btn" href={src} download={name || 'Video'}>Download it</a></div>}
      {!s.bad && <div className="reel">
        <div ref={line} className="seek" role="slider" tabIndex={0} aria-label="Position" aria-valuemin={0} aria-valuemax={Math.round(s.length)}
          onPointerEnter={(e) => { live.x = e.clientX; if (e.pointerType === 'mouse') setNear(true) }} onPointerLeave={() => { if (!live.drag) setNear(false) }}
          onPointerDown={(e) => {
            if (e.button) return
            e.preventDefault()
            e.currentTarget.setPointerCapture(e.pointerId)
            // The keys go on working from here.
            e.currentTarget.focus({ preventScroll: true })
            const v = video.current!
            Object.assign(live, { drag: true, was: !v.paused })
            v.pause()
            setNear(true)
            seek(spot(e.clientX) * length())
          }}
          onPointerMove={(e) => { glance(e.clientX); if (live.drag) seek(spot(e.clientX) * length()) }}
          onLostPointerCapture={(e) => { live.drag = false; chase(); if (live.was) play(); if (e.pointerType !== 'mouse') setNear(false) }}>
          <span className="track">{parts.map(([a, b], i) => <i key={i} style={{ left: `${a * 100}%`, width: `${(b - a) * 100}%` }} />)}<b /></span>
          <span className="knob" />
          {near && s.length > 0 && <div ref={peek} className="peek"><video src={src} muted preload="auto" playsInline onLoadedMetadata={again} onSeeked={again} /><small /></div>}
        </div>
        <div className="keys">
          <IconButton icon={s.on ? 'pause' : 'play'} label={s.on ? 'Pause' : 'Play'} keys="Space" onClick={toggle} />
          <span className="sound">
            <IconButton icon={s.muted || !s.volume ? 'mute' : 'volume'} label={s.muted ? 'Sound on' : 'Mute'} keys="M" onClick={() => loud(video.current!.volume || 1, !s.muted)} />
            <input type="range" aria-label="Volume" min={0} max={1} step={0.02} value={s.muted ? 0 : s.volume} style={{ '--v': s.muted ? 0 : s.volume } as React.CSSProperties} onChange={(e) => loud(+e.target.value)} />
          </span>
          <span ref={told} className="clock">0:00</span>
          <span className="gap" />
          <button type="button" className="pace" aria-label={`Speed, now ${s.speed}×`} aria-expanded={s.menu} data-tip="Speed  < >" onClick={() => put({ menu: !s.menu })}>{s.speed}×</button>
          <IconButton icon="loop" label="Play over and over" keys="R" on={s.loop} className="more" onClick={loop} />
          {document.pictureInPictureEnabled && <IconButton icon="floating" label="Keep it on top of everything" keys="P" on={s.pip} className="more" onClick={pip} />}
          {extra}
          <IconButton icon="full" label={s.full ? 'Leave full screen' : 'Full screen'} keys="F" on={s.full} onClick={full} />
        </div>
        {s.menu && <div className="speeds" role="radiogroup" aria-label="Speed">{SPEEDS.map((x) => <button type="button" role="radio" aria-checked={x === s.speed} key={x} onClick={() => { speed(x); put({ menu: false }) }}>{x}×</button>)}</div>}
      </div>}
    </div>
  )
}
