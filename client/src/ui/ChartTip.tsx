import { breadth } from '../lib/session.ts'
import type { Board } from '../engine/board.ts'
import { hue, readout } from '../engine/chart.ts'
import { useStore } from '../lib/store.ts'

/** The numbers under the pointer, for every series at once. */
export default function ChartTip({ board }: { board: Board }) {
  const spot = useStore(board.ui, (v) => v.chart)
  useStore(board.ui, (v) => v.tick)
  const o = spot && board.scene.get(spot.id)
  const r = o && !board.dragging && readout(o, board.scene.get, spot.q)
  if (!r) return null
  const { cam } = board
  const b = r.band
  const left = spot.at.x > breadth() - 240
  return (
    <>
      {b && !o.angle && (
        <i className={`band ${b.line ? 'line' : ''}`} style={{ left: (o.x + b.x + (b.line ? b.w / 2 : 0) - cam.x) * cam.z, top: (o.y + b.y - cam.y) * cam.z, width: b.line ? 1.5 : b.w * cam.z, height: b.h * cam.z }} />
      )}
      <output className="panel reading" style={{ left: spot.at.x + (left ? -16 : 16), top: spot.at.y + 14, translate: left ? '-100% 0' : undefined }}>
        {r.title && <b>{r.title}</b>}
        {r.rows.map((x) => <span key={x.slot + x.name}><i style={{ background: hue(x.slot) }} /><strong>{x.value}</strong>{x.name}</span>)}
      </output>
    </>
  )
}
