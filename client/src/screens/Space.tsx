import { AnimatePresence } from 'motion/react'
import { lazy, Suspense, useEffect, useReducer, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { HUES, PLAN, TASK, type Obj } from '../../../shared/model.ts'
import type { Board, Tool } from '../engine/board.ts'
import { paint } from '../engine/theme.ts'
import { go } from '../lib/nav.ts'
import { oops } from '../lib/notes.ts'
import { addFiles, breadth, comment, enter, setOff, exportPng, exportRift, group, jump, newModuleHere, pickRift, recolour, remove, rename, setPrivate, space, start, step, takeSnapshot, wrap } from '../lib/session.ts'
import { addDoc, BESIDE, docs, openDoc, saveDoc } from '../lib/docs.ts'
import { look, savePrefs } from '../lib/look.ts'
import { copyLinkTo, followLink, leadsTo, setLink } from '../lib/links.ts'
import { moveUp } from '../lib/moves.ts'
import { boxFor, playing, viewer, viewObject } from '../lib/media.ts'
import { extras } from '../lib/site.ts'
import { useSource } from '../lib/source.ts'
import { useStore } from '../lib/store.ts'
import { chosenAt, planOf, runOf, makeTasks, newOnes, plan } from '../lib/tasks.ts'
import { stopOn, trail, walk } from '../lib/trail.ts'
import { mod, onPreview, pathTo, world } from '../lib/world.ts'
import { toWorld } from '../engine/geom.ts'
import { CommentsButton, CommentsPanel, Pins } from '../ui/Comments.tsx'
import { canComment, talk, toggleBubbles, topicOf } from '../lib/comments.ts'
import { ProjectBadge } from '../ui/Git.tsx'
import { git, toReview } from '../lib/git.ts'
import { GroupsPanel } from '../ui/GroupsPanel.tsx'
import { Icon, Logo, type IconName } from '../ui/icons.tsx'
import { LinkDialog } from '../ui/LinkDialog.tsx'
import { People } from '../ui/People.tsx'
import { Button, Dialog, IconButton, Menu, Panel, type MenuItem } from '../ui/kit.tsx'
import { lessonAt, practice } from '../lib/practice.ts'
import { QuickOpen } from '../ui/QuickOpen.tsx'
import { StylePanel } from '../ui/StylePanel.tsx'
import { Review, reviewing, TimelinePanel } from '../ui/Timeline.tsx'
import { TreePanel } from '../ui/TreePanel.tsx'

// Tables, checklists and charts bring their controls along when they are first used.
const AdvancedMenu = lazy(() => import('../ui/AdvancedMenu.tsx'))
const Edges = lazy(() => import('../ui/Edges.tsx'))
const ChartTip = lazy(() => import('../ui/ChartTip.tsx'))
const Coach = lazy(() => import('../ui/Coach.tsx'))
const TaskPins = lazy(() => import('../ui/TaskPins.tsx'))
const Playing = lazy(() => import('../ui/Playing.tsx'))
const Viewer = lazy(() => import('../ui/Viewer.tsx'))
const DocPane = lazy(() => import('../doc/DocPane.tsx'))
const DocsPanel = lazy(() => import('../ui/DocsPanel.tsx').then((m) => ({ default: m.DocsPanel })))
const PlanPanel = lazy(() => import('../ui/Plan.tsx').then((m) => ({ default: m.PlanPanel })))
const LinkBar = lazy(() => import('../ui/Plans.tsx').then((m) => ({ default: m.LinkBar })))
const StartSprint = lazy(() => import('../ui/Plans.tsx').then((m) => ({ default: m.StartSprint })))
const PlanFull = lazy(() => import('../ui/Plan.tsx').then((m) => ({ default: m.PlanFull })))
const Sheet = lazy(() => import('../ui/ChartPanel.tsx').then((m) => ({ default: m.Sheet })))

const TOOLS: ([Tool, IconName, string, string] | null)[] = [
  ['select', 'select', 'Select', 'V'], ['hand', 'hand', 'Move around', 'H'], ['laser', 'laser', 'Laser pointer', 'K'], null,
  ['pencil', 'pencil', 'Pencil', 'P'], ['rect', 'rect', 'Rectangle', 'R'], ['ellipse', 'ellipse', 'Ellipse', 'O'], ['diamond', 'diamond', 'Diamond', 'D'],
  ['link', 'link', 'Connector', 'A'], ['line', 'line', 'Line', 'L'], null,
  ['text', 'text', 'Text', 'T'], ['note', 'note', 'Note', 'N'], ['image', 'image', 'Picture, GIF or video', 'I'], ['eraser', 'eraser', 'Eraser', 'E'], null,
  ['module', 'module', 'Module', 'M'],
]

const onSize = (fn: () => void) => { addEventListener('resize', fn); return () => removeEventListener('resize', fn) }
const [NONE, SOME, BIG0, BIG] = [[false, false], [true, false], [false, true], [true, true]].map(([planned, full]) => ({ planned, full }))
export function Space() {
  const root = useRef<HTMLDivElement>(null)
  const { board, at, home, menu, panel, linking, sheet } = useStore(space, (v) => v)
  const { me, focus, link, tree, shares } = useStore(world, (v) => v)
  const now = useStore(reviewing, (v) => v.now)
  const { planned, full } = useStore(plan, (v) => (v.full ? v.tasks.length ? BIG : BIG0 : v.tasks.length ? SOME : NONE))
  const connected = useStore(git, (v) => Object.keys(v.projects).length > 0)
  const picking = useStore(plan, (v) => !!v.linking)
  const asking = useStore(plan, (v) => !!v.asking)
  const [quick, setQuick] = useState(false)
  const [help, setHelp] = useState(false)
  const [advanced, setAdvanced] = useState(false)
  const film = useStore(playing, (v) => (v.module === at ? v.object : ''))
  const looking = useStore(viewer, (v) => !!v.list)
  const lesson = lessonAt(useStore(practice, (v) => v.runs), at)
  useStore(look, (v) => v.theme)
  const { open: reading, wide, full: over } = useStore(docs, (v) => v)
  const width = useSyncExternalStore(onSize, () => innerWidth)
  const small = width < BESIDE
  const beside = !!board && !!reading && !over && !small
  const covered = !!reading && !beside
  const narrow = width * (beside ? 1 - wide : 1) <= BESIDE

  useEffect(() => start(root.current!), [])
  useEffect(() => {
    if (!board || !me) return
    board.calm = look.get().calm
    board.grid = me.prefs.grid
    board.snapping = me.prefs.snap
    board.redraw()
  }, [board, me])
  useEffect(() => { document.title = home ? 'Rift' : `${mod(at)?.title ?? 'Module'} · Rift` }, [at, home, tree])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement).closest?.('input, textarea, select, [role=dialog]')
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setQuick(true) }
      else if (typing) return
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'g') { e.preventDefault(); if (space.get().board?.canEdit) group() }
      else if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); walk(e.key === 'ArrowLeft' ? -1 : 1) }
      else if (e.shiftKey && e.key === 'C') toggleBubbles()
      else if (e.ctrlKey || e.metaKey || e.altKey) return
      else if (e.key === 's') savePrefs({ snap: !look.get().snap })
      else if (e.key === 'x' && space.get().board?.canEdit) setAdvanced((v) => !v)
      else if (e.key === 'b') toggle('docs')
      else if (e.key === 'w' && space.get().board?.canEdit) { e.preventDefault(); void addDoc() }
      else if (e.key === 'q') toggle('plan')
      else if (e.key === 'Q') plan.set((v) => ({ full: !v.full, open: null }))
      else if (e.key === '?') setHelp(true)
      else if (e.key === '\\') toggle('tree')
    }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  }, [])

  const m = mod(at)
  return (
    <>
    <div className="space" data-narrow={narrow || undefined} data-tight={width * (beside ? 1 - wide : 1) <= 1200 || undefined} style={beside ? { right: `${wide * 100}%` } : undefined} onDragOver={(e) => e.preventDefault()} onDrop={(e) => {
      e.preventDefault()
      if (board && e.dataTransfer.files.length) void addFiles([...e.dataTransfer.files], toWorld({ x: e.clientX, y: e.clientY }, board.cam)).catch(oops)
    }}>
      <div ref={root} className="board" />
      {board && (
        <>
          <div className="bar top">
            <Panel from="top" className="strip" label="Where you are">
              <button type="button" className="brand" aria-label="Home" data-tip="Home" data-level={me?.home || undefined} onClick={() => (me?.home ? void jump(me.home) : tree[0] && void jump(tree[0].id))}><Logo size={26} /></button>
              <Steps />
              <Crumbs at={at} home={home} />
            </Panel>
            {focus && (
              <Panel from="top" className="strip focus" label="Focus">
                <Icon name="focus" size={17} />
                <span>{focus.name}</span>
                {[...focus.modules].slice(0, 5).map((id) => <button type="button" key={id} className="tag" onClick={() => void jump(id)}><b style={{ background: paint(mod(id)?.color ?? 'gray') }} />{mod(id)?.title}</button>)}
                <IconButton icon="close" label="Leave focus" size={15} onClick={() => world.set({ focus: null })} />
              </Panel>
            )}
            <Chosen at={at} />
            <Rest board={board} />
            {!home && m?.off && !me?.guest && <Panel from="top" className="strip" label="Not on your canvas"><Button kind="quiet" icon="plus" onClick={() => void setOff([at], false)}>Put on my canvas</Button></Panel>}
            <span className="gap" />
            {link !== 'connected' && <Panel from="top" className="strip warn" label="Connection"><Icon name="sync" size={16} />Reconnecting. Your changes are kept.</Panel>}
            <Panel from="top" className="strip" label="People and options">
              {extras.badge && <Suspense><extras.badge /></Suspense>}
              <People board={board} />
              {!home && !m?.canEdit && <span className="badge">{m && m.rank >= 2 ? 'Work in a snapshot' : 'Looking only'}</span>}
              {!home && m && m.rank >= 2 && !me?.guest && <IconButton icon="clock" label="Timeline" on={panel === 'timeline'} onClick={() => toggle('timeline')} />}
              <CommentsButton board={board} on={panel === 'comments'} onClick={() => toggle('comments')} />
              <IconButton icon="groups" label="Groups" on={panel === 'groups'} onClick={() => toggle('groups')} />
              {!me?.guest && <IconButton icon="share" label={home ? 'Modules and sharing' : 'Share this module'} onClick={() => go(home ? '/settings/sharing' : `/settings/sharing/${at}`)} />}
              {shares.requests.length > 0 && <button type="button" className="waiting" data-tip="Someone wants to share a module with you" onClick={() => go('/settings/sharing')}>{shares.requests.length}<span> waiting</span></button>}
              {shares.knocks.length > 0 && <button type="button" className="waiting" data-tip="Someone would like to open one of your modules" onClick={() => go('/settings/sharing')}>{shares.knocks.length}<span> asking</span></button>}
              {shares.asks > 0 && <button type="button" className="waiting" data-tip="Someone would like to have people invited" onClick={() => go('/settings/people')}>{shares.asks}<span> to invite</span></button>}
              {!me?.guest && <IconButton icon="settings" label="Settings" onClick={() => go('/settings')} />}
              {me?.guest && <Button kind="main" onClick={() => go('/login')}>Sign in</Button>}
            </Panel>
          </div>

          <AnimatePresence>
            {panel === 'tree' && <TreePanel key="tree" close={() => space.set({ panel: null })} />}
            {panel === 'plan' && <Suspense key="plan"><PlanPanel close={() => space.set({ panel: null })} /></Suspense>}
            {panel === 'docs' && <Suspense key="docs"><DocsPanel board={board} close={() => space.set({ panel: null })} /></Suspense>}
            {panel === 'groups' && <GroupsPanel key="groups" board={board} close={() => space.set({ panel: null })} />}
            {panel === 'comments' && <CommentsPanel key="comments" board={board} close={() => space.set({ panel: null })} />}
            {panel === 'timeline' && !home && <TimelinePanel key="time" module={at} close={() => space.set({ panel: null })} />}
          </AnimatePresence>
          {(panel === null || panel === 'tree' || panel === 'plan' || panel === 'docs') && <StylePanel board={board} />}
          {(planned || connected) && <Suspense><TaskPins board={board} /></Suspense>}
          <Pins board={board} />
          {film && <Suspense><Playing board={board} id={film} /></Suspense>}
          {lesson && !covered && !looking && <Suspense><Coach key={lesson} id={lesson} /></Suspense>}
          <CardBar board={board} />
          <Extras board={board} />

          <div className="bar bottom">
            <Panel from="bottom" className="strip" label="View">
              <IconButton icon="tree" label="Module tree" keys="\" on={panel === 'tree'} onClick={() => toggle('tree')} />
              <PlanButton on={panel === 'plan'} onClick={() => toggle('plan')} />
              <IconButton icon="book" label="Docs" keys="B" on={panel === 'docs'} onClick={() => toggle('docs')} />
              <Zoom board={board} />
              {board.canEdit && <Magnet />}
            </Panel>
            <span className="gap" />
            {!picking && <Dock board={board} advanced={advanced} setAdvanced={setAdvanced} />}
            <span className="gap" />
            <Panel from="bottom" className="strip" label="History">
              {board.canEdit && <IconButton icon="undo" label="Undo" keys="Ctrl Z" onClick={() => step('undo')} />}
              {board.canEdit && <IconButton icon="redo" label="Redo" keys="Ctrl Shift Z" onClick={() => step('redo')} />}
              <IconButton icon="search" label="Go to anything" keys="Ctrl K" onClick={() => setQuick(true)} />
              <IconButton icon="help" label="Shortcuts" keys="?" onClick={() => setHelp(true)} />
            </Panel>
          </div>

          {menu && <Menu at={menu.at} items={menuFor(board, menu.target, home, at)} close={() => space.set({ menu: null })} />}
          <Hint board={board} home={home} />
        </>
      )}
      <AnimatePresence>
        {quick && <QuickOpen key="quick" close={() => setQuick(false)} />}
        {board && linking && <LinkDialog key="link" board={board} ids={linking} close={() => space.set({ linking: null })} />}
        {board && sheet && <Suspense key="sheet"><Sheet board={board} id={sheet} close={() => space.set({ sheet: null })} /></Suspense>}
        {full && <Suspense key="plan"><PlanFull /></Suspense>}
        {board && picking && <Suspense key="picking"><LinkBar board={board} /></Suspense>}
        {asking && <Suspense key="asking"><StartSprint /></Suspense>}
        {help && <Help key="help" close={() => setHelp(false)} />}
        {now && <Review key="review" />}
      </AnimatePresence>
    </div>
    <AnimatePresence>{board && reading && <Suspense key="doc"><DocPane at={reading} small={small} /></Suspense>}</AnimatePresence>
    <AnimatePresence>{looking && <Suspense key="viewer"><Viewer /></Suspense>}</AnimatePresence>
    {lesson && (covered || looking) && <div className="aloft"><Suspense><Coach key={lesson} id={lesson} /></Suspense></div>}
    </>
  )
}

const toggle = (p: 'docs' | 'tree' | 'plan' | 'groups' | 'timeline' | 'comments') => space.set((v) => ({ panel: v.panel === p ? null : p }))

/** While one plan is in view, the canvas shows only its tasks, and says so. */
function Chosen({ at }: { at: string }) {
  useStore(plan, (v) => v)
  const which = chosenAt(at)
  if (!which) return null
  const p = planOf(which)
  return (
    <Panel from="top" className="strip focus chosen" label="Plan in view">
      <Icon name="plan" size={16} />
      <button type="button" onClick={() => space.set({ panel: 'plan' })}>{p ? p.name : 'Not in a plan'}</button>
      {runOf(p) && <span className="badge">{runOf(p)!.name}</span>}
      <IconButton icon="close" label="Show all plans" size={15} onClick={() => plan.set({ chosen: null })} />
    </Panel>
  )
}

/** Opens the panel, and says how many new tasks wait to be taken in. */
function PlanButton({ on, onClick }: { on: boolean; onClick: () => void }) {
  const n = useStore(plan, (v) => newOnes(v.tasks) + toReview(v.tasks).length)
  return <span className="count"><IconButton icon="plan" label={n ? `${PLAN}, ${n} new for you` : PLAN} keys="Q" on={on} onClick={onClick} />{n > 0 && <i aria-hidden>{n > 99 ? '99+' : n}</i>}</span>
}

/** Back and forward along the way you came, across modules and links. */
function Steps() {
  useStore(trail, (v) => v)
  useStore(world, (v) => v.tree)
  const [back, on] = [stopOn(-1) >= 0, stopOn(1) >= 0]
  if (!back && !on) return null
  return (
    <span className="steps">
      <IconButton icon="left" label="Back" keys="Alt ←" size={15} disabled={!back} onClick={() => walk(-1)} />
      <IconButton icon="right" label="Forward" keys="Alt →" size={15} disabled={!on} onClick={() => walk(1)} />
    </span>
  )
}

function Crumbs({ at, home }: { at: string; home: boolean }) {
  const { me } = useStore(world, (v) => v)
  const path = home ? [] : pathTo(at)
  const short = path.length > 4 ? [path[0], null, ...path.slice(-2)] : path
  return (
    <nav className="crumbs" aria-label="Path">
      {short.map((p, i) => (
        <span key={p?.id ?? 'gap'}>
          {(i > 0 || me?.home) && <Icon name="right" size={12} />}
          {!p ? <i>…</i> : p.id === at
            ? <input className="here" aria-label="Module title" key={p.title} defaultValue={p.title} readOnly={p.rank < 3} maxLength={120} style={{ width: `${Math.min(26, Math.max(4, p.title.length + 1))}ch` }} onBlur={(e) => void rename(p.id, e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur() }} />
            : <button type="button" data-level={p.id} onClick={() => void jump(p.id)}>{p.title}</button>}
        </span>
      ))}
      {!home && mod(at)?.private && <span className="badge"><Icon name="lock" size={13} />Private</span>}
      {!home && mod(at)?.linked && <span className="badge"><Icon name="globe" size={13} />Public link</span>}
      {!home && <ProjectBadge at={at} />}
    </nav>
  )
}

/** While everything but a selection is faded, say so and offer the way back. */
function Rest({ board }: { board: Board }) {
  useStore(board.ui, (v) => v.tick)
  const r = board.scene.rest
  return r && (
    <Panel from="top" className="strip focus" label="Faded rest">
      <Icon name="spot" size={17} /><span>Only {r.name}</span>
      <IconButton icon="close" label="Show the rest" keys="Esc" size={15} onClick={() => board.scene.fadeRest(null)} />
    </Panel>
  )
}

/** Controls that belong to a table, checklist or chart, once there is one to work on. */
function Extras({ board }: { board: Board }) {
  const edges = useStore(board.ui, (v) => !!v.near || (v.sel.length === 1 && ['table', 'list'].includes(board.scene.get(v.sel[0])?.type ?? '')))
  const tip = useStore(board.ui, (v) => !!v.chart)
  return <Suspense>{edges && <Edges board={board} />}{tip && <ChartTip board={board} />}</Suspense>
}

function Magnet() {
  const on = useStore(look, (v) => v.snap)
  return <IconButton icon="magnet" label={on ? 'Snapping is on' : 'Snapping is off'} keys="S" on={on} className="magnet" onClick={() => savePrefs({ snap: !on })} />
}

function Dock({ board, advanced, setAdvanced }: { board: Board; advanced: boolean; setAdvanced: (v: boolean) => void }) {
  const tool = useStore(board.ui, (v) => v.tool)
  const list = board.canEdit ? TOOLS : TOOLS.slice(0, 3)
  const more = <AnimatePresence>{advanced && board.canEdit && <Suspense key="advanced"><AdvancedMenu board={board} close={() => setAdvanced(false)} /></Suspense>}</AnimatePresence>
  // On a small screen the toolbar scrolls sideways, which would cut off anything above it.
  const small = !!document.querySelector('.space[data-narrow]')
  return (
    <Panel from="bottom" className="dock" label="Tools">
      {list.map((t, i) => t ? <IconButton key={t[0]} icon={t[1]} label={t[2]} keys={t[3]} on={tool === t[0]} size={22} className={`tool-${t[0]}`} onClick={() => board.tool(t[0])} /> : <hr key={i} />)}
      {board.canEdit && <IconButton icon="advanced" label="Tables, charts, checklists and docs" keys="X" on={advanced} size={22} className="tool-advanced" aria-haspopup="dialog" onClick={() => setAdvanced(!advanced)} />}
      {small ? createPortal(more, document.querySelector('.space')!) : more}
    </Panel>
  )
}

function Zoom({ board }: { board: Board }) {
  const zoom = useStore(board.ui, (v) => Math.round(v.zoom * 100))
  return (
    <>
      <IconButton icon="minus" label="Zoom out" keys="Ctrl -" onClick={() => board.zoomTo(board.cam.z / 1.3)} />
      <button type="button" className="zoom" data-tip="Back to 100%" onClick={() => board.zoomTo(1)}>{zoom}%</button>
      <IconButton icon="plus" label="Zoom in" keys="Ctrl +" onClick={() => board.zoomTo(board.cam.z * 1.3)} />
      <IconButton icon="fit" label="Fit everything" keys="Shift 1" onClick={board.fit} />
    </>
  )
}

/** Floating actions above a selected module card, or above things that could become one. */
function CardBar({ board }: { board: Board }) {
  const { sel, editing } = useStore(board.ui, (v) => v)
  const naming = useStore(space, (v) => v.naming)
  // A link's target may only get its name once that module's drawing has loaded.
  const [, again] = useReducer((n: number) => n + 1, 0)
  useEffect(() => onPreview(again), [])
  const ref = useRef<HTMLDivElement>(null)
  const list = sel.map((id) => board.scene.get(id)).filter((o): o is Obj => !!o)
  const card = list.length === 1 && list[0].module ? mod(list[0].module) : undefined
  const grid = list.length === 1 && (list[0].type === 'table' || list[0].type === 'list') ? list[0] : null
  const doc = list.length === 1 && list[0].type === 'doc' ? list[0] : null
  const shot = list.length === 1 && list[0].type === 'image' ? list[0] : null
  const last = list.at(-1)
  const talks = !!last && canComment(topicOf(last, board.scene.id).module)
  const inPlan = useStore(plan, (v) => (list.length === 1 ? v.tasks.find((t) => !t.parent && !t.row && (list[0].module ? t.module === list[0].module && !t.object : t.module === board.scene.id && t.object === list[0].id))?.id : undefined))
  // Its open card has everything this bar offers for it, and needs the room.
  const open = useStore(plan, (v) => !!v.open && v.open === inPlan)
  const guest = useStore(world, (v) => !!v.me?.guest)
  const show = !editing && !open && (!!card || ((board.canEdit || talks || !!last?.href || !!doc || !!shot) && list.length > 0))
  useEffect(() => {
    if (!show) return
    let raf = 0
    const follow = () => {
      const b = board.selectionBox()
      const el = ref.current
      if (el && board.diving) el.style.visibility = 'hidden'
      else if (b && el) {
        const [w, h] = [el.offsetWidth, el.offsetHeight]
        const above = b.y - h - (grid ? 58 : 44)
        const y = above > 70 ? above : Math.min(b.y + b.h + 18, innerHeight - h - 90)
        el.style.transform = `translate(${Math.round(Math.max(10, Math.min(b.x + b.w / 2 - w / 2, breadth() - w - 10)))}px, ${Math.round(Math.max(70, y))}px)`
        el.style.visibility = 'visible'
      }
      raf = requestAnimationFrame(follow)
    }
    follow()
    return () => cancelAnimationFrame(raf)
  }, [show, board, card?.id, grid?.id])
  // Only now is it in view, and what can't be seen can't be typed into.
  useEffect(() => {
    const el = card && naming === card.id && ref.current?.querySelector('input')
    if (!el) return
    el.focus({ preventScroll: true })
    el.select()
    space.set({ naming: null })
  }, [naming, card?.id, show])
  if (!show) return null
  const spot = <IconButton icon="spot" label={board.scene.rest ? 'Show the rest' : 'Fade the rest'} keys="F" on={!!board.scene.rest} onClick={board.fadeRest} />
  const href = list.length === 1 ? list[0].href : null
  const lead = href && <button type="button" className="lead" data-tip="Open link" onClick={() => followLink(href)}><Icon name="out" size={15} /><span>{leadsTo(href)}</span></button>
  const link = board.canEdit && <IconButton icon="chain" label={href ? 'Change link' : 'Add a link'} keys="U" onClick={() => space.set({ linking: list.map((o) => o.id) })} />
  const say = talks && <IconButton icon="comment" label="Comment" keys="C" onClick={() => comment(last)} />
  const todo = talks && !guest && last.type !== 'link' && <IconButton icon="task" label={inPlan ? `Open its ${TASK}` : `Make it a ${TASK}`} keys="Shift T" on={!!inPlan} onClick={() => void makeTasks(list)} />
  return (
    <div ref={ref} className="panel cardbar" style={{ visibility: 'hidden' }}>
      {card ? (
        <>
          <input
            key={card.id + card.title} aria-label="Module title" defaultValue={card.title} readOnly={card.rank < 3} maxLength={120}
            onBlur={(e) => void rename(card.id, e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.stopPropagation(); e.currentTarget.blur() } }}
          />
          {card.rank >= 3 && <span className="hues">{HUES.slice(1, 9).map((h) => <button type="button" key={h} className={`sw ${card.color === h ? 'on' : ''}`} style={{ background: paint(h) }} aria-label={h} onClick={() => void recolour(card.id, h)} />)}</span>}
          {lead}
          {spot}
          {link}
          {say}
          {todo}
          <Button kind="main" onClick={() => enter(list[0], 'click')}>Dive in</Button>
        </>
      ) : (
        <>
          {doc && <Button kind="main" icon="doc" onClick={() => openDoc({ module: board.scene.id, object: doc.id })}>Open</Button>}
          {shot && <IconButton icon={shot.film ? 'play' : 'grow'} label={shot.film ? 'Watch' : 'Look closer'} keys="Enter" onClick={() => viewObject(board.scene, shot, board.canEdit)} />}
          {shot && !shot.film && board.canEdit && <IconButton icon="crop" label="Crop" on={!!shot.crop} onClick={() => viewObject(board.scene, shot, true, true)} />}
          {board.canEdit && !doc && <Button kind="main" icon="module" onClick={() => void wrap(list).catch(oops)}>Make module</Button>}
          {board.canEdit && list.length > 1 && !list.every((o) => o.group && o.group === list[0].group) && <Button kind="quiet" icon="groups" onClick={group}>Group</Button>}
          {board.canEdit && list.length > 1 && <IconButton icon="arrange" label="Arrange" keys="Shift A" onClick={() => board.arrange()} />}
          {board.canEdit && grid?.type === 'table' && <IconButton icon="chart" label="Make a chart of this" onClick={() => board.addChart('bar')} />}
          {board.canEdit && grid && <IconButton icon="frame" label={grid.framed ? 'Take the frame off' : 'Put in a frame'} on={grid.framed} onClick={() => board.setFrame(grid)} />}
          {lead}
          {spot}
          {link}
          {say}
          {todo}
          {board.canEdit && <IconButton icon="trash" label="Delete" keys="Del" onClick={() => void remove(list)} />}
        </>
      )}
    </div>
  )
}

function menuFor(b: Board, target: Obj | null, home: boolean, at: string): MenuItem[] {
  const list = b.chosen()
  const m = target?.module ? mod(target.module) : undefined
  const e = b.canEdit
  const guest = world.get().me?.guest
  if (target && list.length) {
    const g = list[0].group && list.every((o) => o.group === list[0].group) ? list[0].group : null
    return [
      m && { label: 'Dive in', icon: 'module', keys: 'Enter', run: () => enter(target, 'click') },
      m && !guest && { label: 'Share', icon: 'share', run: () => go(`/settings/sharing/${m.id}`) },
      m && m.rank === 4 && m.parentId && !guest && { label: m.private ? 'Stop being private' : 'Make private', icon: m.private ? 'unlock' : 'lock', run: () => void setPrivate(m.id, !m.private).catch(oops) },
      m?.canSnapshot && { label: 'Take snapshot', icon: 'camera', run: () => void takeSnapshot(m.id).catch(oops) },
      m && { label: 'Export .rift', icon: 'download', run: () => void exportRift(m.id).catch(oops) },
      m && home && !guest && { label: 'Take off my canvas', icon: 'eyeOff', run: () => void setOff([m.id], true) },
      { label: b.scene.rest ? 'Show the rest' : 'Fade the rest', icon: 'spot', keys: 'F', run: b.fadeRest },
      canComment(topicOf(target, at).module) && { label: 'Comment', icon: 'comment', keys: 'C', run: () => comment(target) },
      !guest && target.type !== 'link' && canComment(topicOf(target, at).module) && { label: list.length > 1 ? `Make them ${TASK}s` : `Make it a ${TASK}`, icon: 'task', keys: 'Shift T', run: () => void makeTasks(list) },
      target.type === 'doc' && { label: 'Open', icon: 'doc', keys: 'Enter', run: () => openDoc({ module: at, object: target.id }) },
      target.type === 'doc' && { label: 'Cover the canvas with it', icon: 'fit', run: () => openDoc({ module: at, object: target.id }, { full: true }) },
      target.type === 'doc' && { label: 'Download as Markdown', icon: 'download', run: () => void saveDoc({ module: at, object: target.id }) },
      target.type === 'image' && { label: target.film ? 'Watch' : 'Look closer', icon: target.film ? 'play' : 'grow', keys: 'Enter', run: () => viewObject(b.scene, target, e) },
      target.type === 'image' && !target.film && e && { label: 'Crop', icon: 'crop', run: () => viewObject(b.scene, target, true, true) },
      target.crop && e && { label: 'Uncrop', icon: 'image', run: () => b.scene.patch({ [target.id]: { crop: null, ...boxFor(target, null) } }) },
      (m || target.type === 'doc' || target.type === 'image') && 'line',
      target.href && { label: `Open ${leadsTo(target.href)}`, icon: 'out', keys: 'Ctrl click', run: () => followLink(target.href!) },
      { label: m ? 'Copy link to module' : 'Copy link to object', icon: 'copy', run: () => copyLinkTo(target) },
      e && { label: list.some((o) => o.href) ? 'Change link' : 'Add a link', icon: 'chain', keys: 'U', run: () => space.set({ linking: list.map((o) => o.id) }) },
      e && list.some((o) => o.href) && { label: 'Remove link', icon: 'close', run: () => setLink(list.map((o) => o.id), null) },
      e && 'line',
      e && { label: list.length > 1 ? 'Wrap in a module' : m ? 'Put inside a new module' : 'Make module', icon: 'module', run: () => void wrap(list).catch(oops) },
      e && !home && (mod(at)?.parentId || !guest) && { label: `Move up to ${mod(at)?.parentId ? `“${mod(mod(at)!.parentId)?.title}”` : 'home'}`, icon: 'up', run: () => void moveUp(list) },
      e && list.length > 1 && { label: 'Arrange', icon: 'arrange', keys: 'Shift A', run: () => b.arrange() },
      e && !g && { label: 'Group', icon: 'groups', keys: 'Ctrl G', run: group },
      e && g && { label: 'Ungroup', icon: 'groups', run: () => b.scene.ungroup(g) },
      e && 'line',
      e && { label: 'Bring to front', icon: 'front', keys: 'Shift ]', run: () => b.restack('front') },
      e && { label: 'One level forward', icon: 'up', keys: ']', run: () => b.restack('up') },
      e && { label: 'One level back', icon: 'down', keys: '[', run: () => b.restack('down') },
      e && { label: 'Send to back', icon: 'back', keys: 'Shift [', run: () => b.restack('back') },
      e && 'line',
      { label: 'Copy', icon: 'copy', keys: 'Ctrl C', run: () => void document.execCommand('copy') },
      e && { label: 'Delete', icon: 'trash', keys: 'Del', danger: true, run: () => void remove(list) },
    ]
  }
  const here = mod(at)
  const spot = space.get().menu?.at ?? null
  return [
    e && { label: 'New module here', icon: 'module', keys: 'M', run: () => void newModuleHere() },
    e && { label: 'New Riftdoc here', icon: 'doc', keys: 'W', run: () => void addDoc(spot && toWorld(spot, b.cam)) },
    e && { label: 'Import .rift', icon: 'upload', run: pickRift },
    !home && { label: 'Export this module', icon: 'download', run: () => void exportRift(at).catch(oops) },
    { label: 'Export as PNG', icon: 'image', run: () => void exportPng() },
    talk.get().threads.length > 0 && { label: look.get().bubbles ? 'Hide all comments' : 'Show all comments', icon: look.get().bubbles ? 'eyeOff' : 'eye', keys: 'Shift C', run: toggleBubbles },
    !home && here?.canSnapshot && { label: 'Take snapshot', icon: 'camera', run: () => void takeSnapshot(at).catch(oops) },
    e && 'line',
    ...(e ? ['paper', 'yellow.soft', 'blue.soft', 'red.soft', 'green.soft', 'purple.soft'].map((c): MenuItem => ({ label: c === 'paper' ? 'Plain background' : `${c[0].toUpperCase()}${c.split('.')[0].slice(1)} background`, run: () => b.scene.setBackground(c), icon: b.scene.background === c ? 'check' : undefined })) : []),
  ]
}

/** A nudge on an empty canvas, gone as soon as there is anything on it. */
function Hint({ board, home }: { board: Board; home: boolean }) {
  useStore(board.ui, (v) => v.tick)
  const { loaded } = useStore(world, (v) => ({ loaded: v.treeLoaded }).loaded ? LOADED : WAITING)
  const live = useStore(board.ui, (v) => v.editing)
  if (!loaded || !board.scene.synced || board.scene.all().length || live || !board.canEdit) return null
  return (
    <div className="empty">
      <p>{home ? 'Your modules live here.' : 'Nothing in here yet.'}</p>
      <small>{home ? 'Press M and drag to make your first one, or just start drawing.' : 'Pick up the pencil with P, drop a note with N, or go deeper with M.'}</small>
      {home && <Golden />}
    </div>
  )
}
/** For whoever would rather see a finished one first. Fetched when asked for. */
function Golden() {
  const [busy, setBusy] = useState(false)
  const add = async () => {
    setBusy(true)
    try { const { addTemplate, TEMPLATES } = await import('../learn/templates.ts'); await addTemplate(TEMPLATES.find((t) => t.id === 'golden')!) } catch (e) { oops(e) }
    setBusy(false)
  }
  return <Button icon="star" disabled={busy} onClick={() => void add()}>{busy ? 'Setting it up…' : 'Start with an example project'}</Button>
}
const [LOADED, WAITING] = [{ loaded: true }, { loaded: false }]

const KEYS: [string, [string, string][]][] = [
  ['Tools', TOOLS.filter((t) => !!t).map((t): [string, string] => [t[3], t[2]]).concat([['X', 'Tables, charts and checklists'], ['W', 'Riftdoc']])],
  ['Modules', [['Double-click', 'Dive into a module'], ['Enter', 'Dive into the selected one'], ['Esc', 'Back out one level'], ['Zoom in or out', 'Keep going to pass through'], ['Drag, hold still on a module', 'Dive in with what you hold'], ['Drag onto the path or tree', 'Move to that level'], ['Alt ←  →', 'Back, forward'], ['\\', 'Module tree'], ['Ctrl K', 'Go to anything']]],
  ['Objects', [['Ctrl G', 'Group'], ['Shift A', 'Arrange what is selected'], ['Ctrl D', 'Duplicate'], ['Alt drag', 'Drag a copy'], [']  [', 'One level forward, back'], ['Shift ]  [', 'To front, to back'], ['Arrows', 'Nudge'], ['S', 'Snapping on or off'], ['Ctrl while dragging', 'The opposite, just this once'], ['Double-click', 'Edit text'], ['U', 'Add a link'], ['Ctrl click', 'Open its link'], ['F', 'Fade everything else'], ['C', 'Comment on it'], ['Shift C', 'Hide or show all comments']]],
  ['Sprints', [['Shift T', `Make a ${TASK} of what is selected`], ['Q', 'My queue and the plan here'], ['Shift Q', 'Sprints: plan, comments and record'], ['Drag onto a day', 'Set its date']]],
  ['Docs', [['B', 'Docs of this module, as a book'], ['/', 'Add anything to a doc'], ['Drag onto the doc', 'Link to it'], ['Shift, dragging there', 'Show it in the doc'], ['Alt Shift ↑  ↓', 'Move a block'], ['Ctrl K', 'Link the selected text']]],
  ['Pictures and videos', [['Double-click', 'See it large, or play it'], ['C', 'Crop, when seen large'], ['Space', 'Play or pause'], ['←  →', 'Five seconds back, forward'], [',  .', 'One frame back, forward'], ['<  >', 'Slower, faster'], ['F', 'Full screen']]],
  ['View', [['Space drag', 'Move around'], ['Ctrl scroll', 'Zoom'], ['Ctrl 0', '100%'], ['Shift 1', 'Fit everything'], ['Shift 2', 'Fit selection']]],
]
function Help({ close }: { close: () => void }) {
  const source = useSource()
  return (
    <Dialog title="Shortcuts" close={close} className="help">
      <div className="cols">{KEYS.map(([t, l]) => <section key={t}><h3>{t}</h3><dl>{l.map(([k, v]) => <div key={k + v}><dt><kbd>{k}</kbd></dt><dd>{v}</dd></div>)}</dl></section>)}</div>
      {source && <p className="hint">Rift is free software under the GNU AGPL. <a className="textlink" href={source} target="_blank" rel="noreferrer">Get its source code</a></p>}
    </Dialog>
  )
}

