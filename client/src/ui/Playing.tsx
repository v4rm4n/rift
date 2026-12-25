import { useEffect, useLayoutEffect, useRef } from 'react'
import { assetSrc } from '../../../shared/body.ts'
import type { Board } from '../engine/board.ts'
import { toScreen } from '../engine/geom.ts'
import { playing, viewObject } from '../lib/media.ts'
import { useStore } from '../lib/store.ts'
import { IconButton } from './kit.tsx'
import { Player } from './Player.tsx'

/** A video playing where it is on the canvas. It follows its object frame by frame, turned and all. */
export default function Playing({ board, id }: { board: Board; id: string }) {
  const el = useRef<HTMLDivElement>(null)
  useStore(board.ui, (v) => v.tick)
  const o = board.scene.get(id)
  const stop = () => playing.set({ module: '', object: '' })
  const place = () => {
    const box = el.current
    const now = board.scene.drawn(id) ?? board.scene.get(id)
    if (!box || !now) return
    const { z } = board.cam
    const at = toScreen({ x: now.x, y: now.y }, board.cam)
    box.style.visibility = board.diving ? 'hidden' : ''
    box.style.width = `${now.w * z}px`
    box.style.height = `${now.h * z}px`
    box.style.transform = `translate(${at.x}px, ${at.y}px) rotate(${now.angle}rad)`
    box.style.borderRadius = now.round ? `${Math.min(14, Math.min(now.w, now.h) * 0.1) * z}px` : '0'
  }
  useLayoutEffect(() => { board.frames.add(place); place(); return () => { board.frames.delete(place) } })
  const gone = !o?.film || !board.scene.presence(o)
  useEffect(() => { if (gone) stop() }, [gone])
  useEffect(() => {
    const box = el.current
    // Over the video, too, the wheel moves the canvas.
    const wheel = (e: WheelEvent) => board.wheel(e)
    box?.addEventListener('wheel', wheel, { passive: false })
    return () => box?.removeEventListener('wheel', wheel)
  }, [board, gone])
  if (gone) return null
  return (
    <div className="onsite">
      <div ref={el} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); stop() } }}>
        <Player key={o.film} auto src={assetSrc(o.film!)} poster={assetSrc(o.asset!)} name={o.text} extra={<>
          <IconButton icon="grow" label="Watch it large" onClick={() => viewObject(board.scene, o, board.canEdit)} />
          <IconButton icon="close" label="Stop" keys="Esc" onClick={stop} />
        </>} />
      </div>
    </div>
  )
}
