/** Images by asset id, including frame-by-frame playback of GIFs on the canvas. */

type Frame = { at: number; bitmap: ImageBitmap }
export type Picture = { state: 'loading' | 'ready' | 'missing'; el: HTMLImageElement | null; w: number; h: number; frames: Frame[] | null; length: number }

const all = new Map<string, Picture>()
const watchers = new Set<() => void>()
export const onImage = (fn: () => void) => { watchers.add(fn); return () => { watchers.delete(fn) } }
/** Something every canvas may be showing has arrived. */
export const changed = () => { for (const w of watchers) w() }

export function picture(id: string): Picture {
  let p = all.get(id)
  if (!p) {
    p = { state: 'loading', el: null, w: 0, h: 0, frames: null, length: 0 }
    all.set(id, p)
    void load(id, p)
  }
  return p
}
/** Forget failures, so pictures come back once access or the network does. */
export function retryImages() { for (const [id, p] of all) if (p.state === 'missing') all.delete(id) }

async function load(id: string, p: Picture) {
  try {
    const r = await fetch(`/api/assets/${id}`)
    if (!r.ok) throw new Error(String(r.status))
    const blob = await r.blob()
    const el = await decode(blob)
    Object.assign(p, { state: 'ready', el, w: el.naturalWidth || 300, h: el.naturalHeight || 200 })
    changed()
    if (blob.type === 'image/gif') await animate(blob, p)
  } catch {
    if (p.state === 'loading') p.state = 'missing'
  }
  changed()
}

export async function decode(blob: Blob): Promise<HTMLImageElement> {
  const el = new Image()
  el.src = URL.createObjectURL(blob)
  await el.decode()
  return el
}

async function animate(blob: Blob, p: Picture) {
  const { parseGIF, decompressFrames } = await import('gifuct-js')
  const parts = decompressFrames(parseGIF(await blob.arrayBuffer()), true)
  if (parts.length < 2 || parts.length * p.w * p.h > 250_000_000) return
  const c = new OffscreenCanvas(p.w, p.h)
  const g = c.getContext('2d', { willReadFrequently: true })!
  const patch = new OffscreenCanvas(1, 1)
  const frames: Frame[] = []
  let at = 0
  for (const f of parts) {
    const before = f.disposalType === 3 ? g.getImageData(0, 0, p.w, p.h) : null
    patch.width = f.dims.width
    patch.height = f.dims.height
    patch.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(f.patch), f.dims.width, f.dims.height), 0, 0)
    g.drawImage(patch, f.dims.left, f.dims.top)
    frames.push({ at, bitmap: await createImageBitmap(c) })
    at += Math.max(f.delay || 100, 20)
    if (f.disposalType === 2) g.clearRect(f.dims.left, f.dims.top, f.dims.width, f.dims.height)
    if (before) g.putImageData(before, 0, 0)
  }
  p.frames = frames
  p.length = at
}

export function frameAt(p: Picture, now: number): CanvasImageSource | null {
  if (!p.frames) return p.el
  const t = now % p.length
  let i = p.frames.length - 1
  while (i > 0 && p.frames[i].at > t) i--
  return p.frames[i].bitmap
}
