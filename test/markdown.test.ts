import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as Y from 'yjs'
import { cleanBody, followObjects, type Block } from '../shared/body.ts'
import { bodyOf, fragmentOf } from '../shared/live.ts'
import { adopt, holdsElements, parse, write } from '../client/src/doc/markdown.ts'

/** Everything there is, as Markdown Rift itself writes. */
const ALL = `# Trip to the *coast*

Some **bold**, ~~struck~~ and \`code\` words, a [link](https://example.com/a?b=1 "Tip"), <https://example.com> and [Harbour](/m/abc/o/x1).

Two lines\\
in one, and 2 \\* 3.

- one
- two
  1. deeper
  2. still

> Quoted
>
> twice

\`\`\`js
let a = '<b>'
\`\`\`

---

![Map](/api/assets/pic1){width=60%}

![](/api/assets/film1){.video}

See [Something in Rift](/m/abc/o/t2 "rift link"), and ask [@Asha](rift:person/u1/k1).

[Something in Rift](/m/abc/o/t1 "rift"){width=50%}

<!-- columns 60 40 -->

Left

## With a heading

<!-- column -->

Right

<!-- /columns -->

3. three
4. four
`

test('Markdown goes into a doc and comes back the same', () => {
  const body = parse(ALL)
  assert.equal(write(body), ALL)
  assert.deepEqual(body.map((n) => n.type), ['heading', 'paragraph', 'paragraph', 'bullet_list', 'blockquote', 'code_block', 'horizontal_rule', 'paragraph', 'paragraph', 'paragraph', 'embed', 'columns', 'ordered_list'])
  assert.deepEqual(body[10].attrs, { href: '/m/abc/o/t1', width: 50 })
  assert.deepEqual(body[11].content!.map((c) => c.attrs!.width), [60, 40])
})

test('a doc survives being live, and what does not belong in one is left out', () => {
  const body = parse(ALL)
  const doc = new Y.Doc()
  doc.getMap('o').set('body', fragmentOf(body))
  const other = new Y.Doc()
  Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
  assert.deepEqual(cleanBody(bodyOf(other.getMap('o').get('body') as Y.XmlFragment)), body)
  assert.deepEqual(cleanBody('no'), [])
  assert.deepEqual(cleanBody([
    { type: 'script', content: [] }, { type: 'embed', attrs: { href: 'javascript:alert(1)' } },
    { type: 'paragraph', content: [{ type: 'media', attrs: { src: 'data:text/html,x' } }, { type: 'text', text: 'ok', marks: [{ type: 'link', attrs: { href: 'javascript:x' } }] }] },
    { type: 'columns', content: [{ type: 'column', content: [{ type: 'paragraph' }] }] },
  ]), [{ type: 'paragraph', content: [{ type: 'text', text: 'ok' }] }, { type: 'paragraph' }])
})

test('HTML stays words, odd Markdown does no harm, and loose ends are closed', () => {
  for (const s of ['<div onclick="x">\nhi <b>there</b>\n</div>', '<!-- columns 50 50 -->\n\na', '<!-- /columns -->', '<!-- columns -->\n\na\n\n<!-- column -->\n\n- b\n  <!-- /columns -->\n- c', '> <!-- columns -->\n> a\n> <!-- column -->\n> b\n\nafter', '![x](javascript:1)', '*a **b* c**', '\u0000']) {
    const once = write(parse(s))
    assert.equal(write(parse(once)), once, s)
  }
  assert.equal(write(parse('<div>hi</div>')), '<div>hi</div>\n')
  assert.deepEqual(parse('text \\<!-- columns -->').length, 1)
})

test('tables and checklists written in Markdown become Rift ones', () => {
  const body = parse('| a | b |\n|---|:-:|\n| 1 | 2 \\| 3 |\n\n- [x] done\n- [ ] not yet\n\n* [ ] only\n* some', true)
  assert.ok(holdsElements(body))
  const made: unknown[] = []
  const out = adopt(body, (f) => { made.push(f); return `/o/n${made.length}` })
  assert.deepEqual(made, [{ type: 'table', cells: [['a', 'b'], ['1', '2 | 3']] }, { type: 'list', items: [{ done: true, text: 'done' }, { done: false, text: 'not yet' }] }])
  assert.deepEqual(out.slice(0, 2), [{ type: 'embed', attrs: { href: '/o/n1' } }, { type: 'embed', attrs: { href: '/o/n2' } }])
  assert.equal(out[2].type, 'bullet_list')
})

test('a doc copied with what it shows leads to the copies', () => {
  const body: Block[] = parse('[a](/m/one/o/x) [b](/m/two/o/x)\n\n[c](/m/one/o/y "rift")')
  assert.equal(write(followObjects(body, 'one', 'three', new Map([['x', 'x2'], ['y', 'y2']]))), '[a](/m/three/o/x2) [b](/m/two/o/x)\n\n[Something in Rift](/m/three/o/y2 "rift")\n')
})
