import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { clean, type Change, type ChangeSet, type Choices, type Obj, type Timeline as Line } from '../../../shared/model.ts'
import { thumbnail } from '../engine/paint.ts'
import { api } from '../lib/api.ts'
import { ask, oops, say } from '../lib/notes.ts'
import { jump, takeSnapshot } from '../lib/session.ts'
import { Store, useStore } from '../lib/store.ts'
import { loadTree, mod, world } from '../lib/world.ts'
import { ago, Button, Dialog, IconButton, Panel } from './kit.tsx'

export type Reviewing =
  | { kind: 'sync'; module: string }
  | { kind: 'contribute'; module: string }
  | { kind: 'proposal'; id: string; module: string }
export const reviewing = new Store({ now: null as Reviewing | null, done: 0 })

/** Versions of this module, and for snapshots, how far they are from the original. */
export function TimelinePanel({ module, close }: { module: string; close: () => void }) {
  const [line, setLine] = useState<Line | null>(null)
  const tree = useStore(world, (v) => v.tree)
  const done = useStore(reviewing, (v) => v.done)
  const m = mod(module)
  const load = useCallback(() => { api.get<Line>(`/modules/${module}/timeline`).then(setLine).catch(oops) }, [module])
  useEffect(() => { load() }, [load, tree, done])
  // How far a snapshot has drifted depends on edits to either side.
  const touched = useStore(world, (v) => v.touched)
  const origin = line?.origin?.id
  useEffect(() => {
    if (!m?.snapshot || (touched.id !== module && touched.id !== origin)) return
    const t = setTimeout(load, 300)
    return () => clearTimeout(t)
  }, [touched]) // only when something was saved
  if (!m) return null

  const save = async () => {
    const name = await ask({ title: 'Save a version', yes: 'Save', input: { label: 'Name', value: `Version ${(line?.versions.filter((v) => !v.auto).length ?? 0) + 1}` } })
    if (name) { await api.post(`/modules/${module}/versions`, { name }); load() }
  }
  const restore = async (id: string, name: string) => {
    if ((await ask({ title: `Go back to “${name}”?`, body: 'The canvas returns to how it was then, for everyone. What you have now is saved as a version first. Nested modules keep their own timelines.', yes: 'Go back' })) === null) return
    await api.post(`/versions/${id}/restore`)
    say(`Back to “${name}”.`)
    load()
  }

  return (
    <Panel className="side right timeline" from="right" label="Timeline">
      <header><h2>Timeline</h2><IconButton icon="close" label="Close" size={16} onClick={close} /></header>
      {m.snapshot && (
        <div className="card-in">
          {line?.origin ? (
            <>
              <p>Snapshot of <button type="button" className="textlink" onClick={() => void jump(line.origin!.id)}>{line.origin.title}</button></p>
              <div className="row tight">
                <Button icon="sync" disabled={!line.incoming} onClick={() => reviewing.set({ now: { kind: 'sync', module } })}>{line.incoming ? `Sync ${line.incoming}` : 'In sync'}</Button>
                <Button icon="merge" kind={line.outgoing ? 'main' : 'plain'} disabled={!line.outgoing} onClick={() => reviewing.set({ now: { kind: 'contribute', module } })}>{line.outgoing ? `Contribute ${line.outgoing}` : 'Nothing to send'}</Button>
              </div>
            </>
          ) : line && <p>The original is gone or no longer shared with you. This snapshot is yours to keep.</p>}
        </div>
      )}
      {!!line?.proposals.length && (
        <>
          <h3>Waiting to be merged</h3>
          <ul className="list">
            {line.proposals.map((p) => (
              <li key={p.id} className="offer">
                <p><b>{p.mine ? 'You' : p.by}</b> <small>{ago(p.at)}</small><br />{p.note}</p>
                {m.rank >= 3 && !m.snapshot ? <Button kind="main" onClick={() => reviewing.set({ now: { kind: 'proposal', id: p.id, module } })}>Review</Button>
                  : p.mine && <Button kind="quiet" onClick={() => void api.post(`/proposals/${p.id}/decline`).then(load).catch(oops)}>Withdraw</Button>}
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="row tight">
        {m.canEdit && <Button icon="plus" onClick={() => void save().catch(oops)}>Save version</Button>}
        {m.canSnapshot && <Button icon="camera" onClick={() => void takeSnapshot(module).catch(oops)}>Take snapshot</Button>}
      </div>
      <ol className="line">
        <li className="nowdot"><span>Now</span></li>
        {line?.versions.map((v) => (
          <li key={v.id} className={v.auto ? 'auto' : ''}>
            <Thumb version={v.id} />
            <div><b>{v.name}</b><small>{ago(v.at)}{v.by && `, ${v.by}`}</small></div>
            {m.canEdit && <Button kind="quiet" onClick={() => void restore(v.id, v.name).catch(oops)}>Go back</Button>}
          </li>
        ))}
      </ol>
      {line && !line.versions.length && <p className="hint">Save a version before a big change, so you can come back to it.</p>}
    </Panel>
  )
}

const parse = (l: unknown[]) => l.map(clean).filter((o): o is Obj => !!o)

function Thumb({ version }: { version: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    let on = true
    api.get(`/versions/${version}`).then((v) => { if (on && ref.current) thumbnail(ref.current, parse(v.objects), v.background) }).catch(() => {})
    return () => { on = false }
  }, [version])
  return <canvas ref={ref} className="thumb" />
}

function Look({ o, background }: { o: Obj | null; background: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  // Drawn loose: what it was attached to may not be on this side.
  useEffect(() => { if (o && ref.current) thumbnail(ref.current, [{ ...o, from: null, to: null }], background) }, [o, background])
  return o ? <canvas ref={ref} className="look" /> : <div className="look empty">not there</div>
}

const WORDS: Record<Change['kind'], string> = { added: 'Added', changed: 'Changed', removed: 'Removed', conflict: 'Changed on both sides' }

/** Go through a set of changes before they land. */
export function Review() {
  const now = useStore(reviewing, (v) => v.now)
  const [sets, setSets] = useState<ChangeSet[] | null>(null)
  const [head, setHead] = useState({ by: '', note: '' })
  const [choices, setChoices] = useState<Choices>({})
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const close = () => reviewing.set((v) => ({ now: null, done: v.done + 1 }))

  useEffect(() => {
    if (!now) return
    setSets(null); setChoices({}); setNote('')
    const get = now.kind === 'proposal'
      ? api.get(`/proposals/${now.id}`).then((p) => { setHead({ by: p.by, note: p.note }); return p.sets })
      : api.get(`/modules/${now.module}/${now.kind}`)
    get.then((l: ChangeSet[]) => setSets(l.map((s) => ({ ...s, changes: s.changes.map((c) => ({ ...c, ours: c.ours && clean(c.ours), theirs: c.theirs && clean(c.theirs) })) }))))
      .catch((e: unknown) => { oops(e); close() })
  }, [now])
  const open = useMemo(() => (sets ?? []).flatMap((s) => s.changes.filter((c) => c.kind === 'conflict' && !choices[`${s.into}/${c.id}`])).length, [sets, choices])
  if (!now) return null

  const title = now.kind === 'sync' ? 'Sync from the original' : now.kind === 'contribute' ? 'Contribute your changes' : `Changes from ${head.by}`
  const [oursName, theirsName] = now.kind === 'sync' ? ['Your snapshot', 'Original'] : ['Original', now.kind === 'contribute' ? 'Yours' : head.by]
  const run = async () => {
    setBusy(true)
    try {
      if (now.kind === 'sync') { const r = await api.post(`/modules/${now.module}/sync`, { choices }); say(`Synced ${r.count} ${r.count === 1 ? 'change' : 'changes'}.`) }
      else if (now.kind === 'contribute') { await api.post(`/modules/${now.module}/contribute`, { note: note.trim() || 'No note' }); say('Sent. The owners will review it.') }
      else { const r = await api.post(`/proposals/${now.id}/merge`, { choices }); say(`Merged ${r.count} ${r.count === 1 ? 'change' : 'changes'}. The timeline has the version from before.`) }
      await loadTree()
      close()
    } catch (e) { oops(e) }
    setBusy(false)
  }

  return (
    <Dialog title={title} close={close} className="review">
      {now.kind === 'proposal' && head.note && <blockquote>{head.note}</blockquote>}
      {!sets && <p className="hint">Comparing…</p>}
      {sets && !sets.length && <p className="hint">Nothing here differs any more.</p>}
      <div className="sets">
        {sets?.map((s) => (
          <section key={s.into}>
            <h3>{s.title}</h3>
            {s.modules.map((x) => <p key={x.id} className="addmod">New module: <b>{x.title}</b></p>)}
            <ul>
              {s.changes.filter((c) => !(c.kind === 'added' && c.theirs?.module)).map((c) => {
                const key = `${s.into}/${c.id}`
                const conflict = c.kind === 'conflict'
                const pick = choices[key] ?? (conflict ? null : 'theirs')
                const set = (v: Choices[string]) => setChoices({ ...choices, [key]: v })
                const side = (v: 'ours' | 'theirs', o: Obj | null, label: string) => (
                  <button type="button" disabled={now.kind === 'contribute'} className={`choice ${pick === v || pick === 'both' ? 'on' : ''}`} aria-pressed={pick === v} onClick={() => set(v)}>
                    <Look o={o} background={s.background} /><span>{label}</span>
                  </button>
                )
                return (
                  <li key={c.id} className={conflict ? 'conflict' : ''}>
                    <em className={c.kind}>{WORDS[c.kind]}</em>
                    <div className="pair">
                      {side('ours', c.ours, oursName)}
                      {side('theirs', c.theirs, theirsName)}
                      {conflict && c.ours && c.theirs && now.kind !== 'contribute' && <Button kind="quiet" className={pick === 'both' ? 'on' : ''} onClick={() => set('both')}>Keep both</Button>}
                    </div>
                  </li>
                )
              })}
            </ul>
          </section>
        ))}
      </div>
      {now.kind === 'contribute' && !!sets?.length && <label className="field">What did you change, and why?<input data-first value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></label>}
      <div className="row end">
        {open > 0 && now.kind !== 'contribute' && <small>{open} still to choose. Anything you skip stays as it is in {oursName.toLowerCase()}.</small>}
        {now.kind === 'proposal' && <Button kind="danger" disabled={busy} onClick={() => void api.post(`/proposals/${now.id}/decline`).then(() => { say('Declined. They keep their snapshot.'); return loadTree() }).then(close).catch(oops)}>Decline</Button>}
        <Button kind="quiet" onClick={close}>Not now</Button>
        <Button kind="main" disabled={busy || !sets?.length} onClick={() => void run()}>{now.kind === 'sync' ? 'Sync' : now.kind === 'contribute' ? 'Send for review' : 'Merge'}</Button>
      </div>
    </Dialog>
  )
}
