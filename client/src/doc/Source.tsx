import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { updateYFragment } from 'y-prosemirror'
import type * as Y from 'yjs'
import { bodyOf } from '../../../shared/live.ts'
import type { Block } from '../../../shared/body.ts'
import type { Scene } from '../engine/scene.ts'
import { door } from '../lib/docs.ts'
import { oops } from '../lib/notes.ts'
import { onPreview } from '../lib/world.ts'
import { makeFound } from './files.ts'
import { adopt, holdsElements, parse, write } from './markdown.ts'
import { uploadTo, type Focus } from './Rich.tsx'
import { naming, nodeOf } from './schema.ts'

/** A doc as the Markdown it is. What is typed goes into the live text at once, and changes by others come back out of it. */
const MINE = {}
const put = (text: Y.XmlFragment, body: Block[]) => text.doc!.transact(() => updateYFragment(text.doc as never, text, nodeOf(body), { mapping: new Map(), isOMark: new Map() } as never), MINE)

export function Source({ s, doc, text, focus }: { s: Scene; doc: string; text: Y.XmlFragment; focus: Focus }) {
  const [value, setValue] = useState(() => write(bodyOf(text)))
  const el = useRef<HTMLTextAreaElement>(null)
  const now = useRef(value)
  const caret = useRef<[number, number] | null>(null)
  const change = (v: string) => { now.current = v; setValue(v); put(text, parse(v)) }
  /** Put words in where the caret is, or in place of what is selected. */
  const insert = (words: string) => {
    const e = el.current!
    const [a, b] = [e.selectionStart, e.selectionEnd]
    caret.current = [a + words.length, a + words.length]
    change(now.current.slice(0, a) + words + now.current.slice(b))
  }

  useEffect(() => {
    let soon: ReturnType<typeof setTimeout> | undefined
    const read = (renamed?: boolean) => {
      const body = write(bodyOf(text))
      // Two ways to write the same thing are left as they were typed.
      if (body === now.current || (!renamed && body === write(parse(now.current)))) return
      const was = now.current
      let a = 0
      while (a < was.length && was[a] === body[a]) a++
      let b = 0
      while (b < was.length - a && b < body.length - a && was.at(-1 - b) === body.at(-1 - b)) b++
      const e = el.current
      const by = body.length - was.length
      const keep = (p: number) => (p <= a ? p : p >= was.length - b ? p + by : Math.min(p, body.length - b))
      if (e && document.activeElement === e) caret.current = [keep(e.selectionStart), keep(e.selectionEnd)]
      now.current = body
      setValue(body)
    }
    const on = (_e: unknown, t: Y.Transaction) => { if (t.origin === MINE) return; clearTimeout(soon); soon = setTimeout(read, 60) }
    text.observeDeep(on)
    // What places are called can arrive a little later. While someone types, it waits.
    const off = onPreview(() => { if (document.activeElement !== el.current) read(true) })
    focus.current = () => el.current?.focus()
    s.writing({ doc, anchor: null, head: null })
    door.over = () => {}
    door.take = (list) => insert(list.map((l) => `[${naming.of(l.href).replace(/[[\]\\]/g, '\\$&')}](${l.href} "rift link")`).join(' '))
    return () => {
      clearTimeout(soon)
      text.unobserveDeep(on)
      off()
      focus.current = null
      door.over = door.take = undefined
      s.writing(null)
      // Tables and ticked lists are Rift's own, and become that on the way out.
      const body = parse(now.current, true)
      if (!s.gone && s.textOf(doc) === text && holdsElements(body)) put(text, adopt(body, (f) => makeFound(s, doc, f)))
    }
  }, [text, s, doc])
  useLayoutEffect(() => {
    if (!caret.current) return
    el.current!.setSelectionRange(...caret.current)
    caret.current = null
  }, [value])

  return (
    <textarea ref={el} className="doc-source" aria-label="Markdown of the doc" spellCheck={false} value={value} placeholder={'# Write Markdown here\n\nTables, columns and Rift links all work.'}
      onChange={(e) => change(e.target.value)}
      onKeyDown={(e) => { if (e.key === 'Tab' && !e.altKey && !e.ctrlKey && !e.metaKey) { e.preventDefault(); if (!e.shiftKey) insert('  ') } }}
      onPaste={(e) => {
        const files = [...e.clipboardData.files]
        if (!files.length) return
        e.preventDefault()
        void uploadTo(s.id, files).then((l) => { if (el.current && l.length) insert(write([{ type: 'paragraph', content: l.map((attrs) => ({ type: 'media', attrs: attrs as Block['attrs'] })) }]).trim()) }).catch(oops)
      }} />
  )
}
