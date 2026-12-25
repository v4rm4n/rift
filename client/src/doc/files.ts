import type { Obj } from '../../../shared/model.ts'
import { walk, type Block } from '../../../shared/body.ts'
import type { Pt } from '../engine/geom.ts'
import type { Scene } from '../engine/scene.ts'
import { makeCells } from '../engine/table.ts'
import { addDoc, hrefOf, putBeside, spotAt, type Spot } from '../lib/docs.ts'
import { callPlace } from '../lib/links.ts'
import { say } from '../lib/notes.ts'
import { download, ready, sceneOf, space } from '../lib/session.ts'
import { SITE } from '../lib/site.ts'
import { adopt, parse, write, type Found } from './markdown.ts'
import { naming } from './schema.ts'

/** Markdown files in and out of Rift. */
naming.of = (href) => callPlace(href).name

/** Make the Rift table or checklist that was written in Markdown, and say where it is. */
export function makeFound(s: Scene, doc: string, f: Found): string {
  const list = f.type === 'list'
  const cells = list ? f.items.map((i) => [i.text]) : f.cells
  const p = makeCells(cells.length, list ? 1 : cells[0].length, cells, !list)
  // Rows are made in order, so the ticks can go by position.
  if (list) for (const [i, k] of Object.keys(p).filter((x) => x[0] === 'r').entries()) { const t = p[k as `r:${string}`]!; p[k as `r:${string}`] = [t[0], t[1], f.items[i].done] }
  if (list) for (const k of Object.keys(p)) if (k[0] === 'c') p[k as `c:${string}`] = ['a0', 290, false]
  return hrefOf(s.id, putBeside(s, doc, { type: f.type, size: list ? 20 : 18, ...p } as Partial<Obj> & { type: 'list' | 'table' }).id)
}

/** The first heading names the doc, if it opens with one. */
export async function fromMarkdown(text: string, file: string, at: Pt) {
  if (text.length > 1_000_000) throw new Error(`“${file}” is too long for one doc.`)
  let body: Block[] = parse(text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, ''), true)
  let title = file.replace(/\.\w+$/, '')
  const [first] = body
  if (first?.type === 'heading' && first.attrs!.level === 1 && first.content?.every((c) => c.type === 'text')) { title = first.content.map((c) => c.text).join(''); body = body.slice(1) }
  const s = space.get().board!.scene
  await addDoc(at, { text: title.slice(0, 200), body: [] }, false)
  const id = space.get().board!.ui.get().sel[0]
  s.patch({ [id]: { body: adopt(body, (f) => makeFound(s, id, f)) } })
}

export async function toMarkdown(at: Spot) {
  const s = sceneOf(at.module)
  await ready(s, 4000)
  const o = s.get(at.object)
  if (!o) return
  // What it leads to may be on canvases that haven't been looked at yet.
  const places = [...walk(o.body)].flatMap((n) => (n.type === 'place' || n.type === 'embed' ? [n.attrs!.href as string] : []))
  for (let i = 0; i < 20 && places.some((h) => callPlace(h).state === 'wait'); i++) await new Promise((r) => setTimeout(r, 100))
  const look = (href: string) => { const p = spotAt(href); return p ? sceneOf(p.module).get(p.object) : undefined }
  const text = `# ${o.text.trim() || 'Untitled'}\n\n${write(o.body ?? [], { origin: SITE, look })}`
  download(new Blob([text], { type: 'text/markdown' }), `${o.text.trim() || 'Untitled'}.md`)
  if ([...(text.matchAll(/\]\([^)]*\/api\/assets\//g))].length) say('Saved. Its pictures stay in Rift: they only show for people who can open this doc.')
}
