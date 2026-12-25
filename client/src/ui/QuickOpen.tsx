import { useMemo } from 'react'
import { THEMES } from '../engine/theme.ts'
import { addDoc, docs, nameAt, openDoc } from '../lib/docs.ts'
import { applyTheme, savePrefs } from '../lib/look.ts'
import { go } from '../lib/nav.ts'
import { exportPng, jump, newModuleHere, pickRift, space } from '../lib/session.ts'
import { useStore } from '../lib/store.ts'
import { goTo, plan, whereIs } from '../lib/tasks.ts'
import { pathTo, world } from '../lib/world.ts'
import { Finder, type Hit } from './Finder.tsx'
import { byName } from './Picker.tsx'

type Go = Hit & { peek?: string }

/** Ctrl K: jump to a module, run a command, or try themes live as you move over them. */
export function QuickOpen({ close }: { close: () => void }) {
  const { tree, me } = useStore(world, (v) => v)
  const all = useMemo<Go[]>(() => {
    const b = space.get().board!
    return [
      ...[...tree].sort(byName((t) => t.title)).map((t): Go => ({ key: t.id, icon: 'module', label: t.title, hint: pathTo(t.id).slice(0, -1).map((p) => p.title).join(' / '), run: () => void jump(t.id) })),
      ...(b.canEdit ? [{ key: 'new', icon: 'plus', label: 'New module', run: () => void newModuleHere() }, { key: 'doc', icon: 'doc', label: 'New Riftdoc', run: () => void addDoc() }, { key: 'imp', icon: 'upload', label: 'Import a .rift file', run: pickRift }] as Go[] : []),
      { key: 'plan', icon: 'plan', label: 'Sprints: queue, tasks, plans, comments, record', run: () => plan.set({ full: true, open: null }) },
      ...plan.get().tasks.filter((t) => t.title && t.state !== 'done').sort(byName((t) => t.title)).map((t): Go => ({ key: t.id, icon: 'task', label: t.title, hint: whereIs(t), run: () => void goTo(t) })),
      ...docs.get().pages.filter((p) => p.title).sort(byName((p) => p.title)).map((p): Go => ({ key: p.object, icon: 'doc', label: p.title, hint: nameAt(p.module, null), run: () => openDoc({ module: p.module, object: p.object }) })),
      { key: 'docs', icon: 'book', label: 'Docs: this module as a book', run: () => space.set({ panel: 'docs' }) },
      { key: 'png', icon: 'image', label: 'Export as PNG', run: () => void exportPng() },
      { key: 'fit', icon: 'fit', label: 'Fit everything on screen', run: b.fit },
      { key: 'tree', icon: 'tree', label: 'Module tree', run: () => space.set({ panel: 'tree' }) },
      ...(me!.guest ? [] : [{ key: 'set', icon: 'settings', label: 'Settings', run: () => go('/settings') }, { key: 'with', icon: 'chain', label: 'Integrations: GitLab and more', run: () => go('/settings/integrations') }] as Go[]),
      ...THEMES.map((t): Go => ({ key: `t-${t.id}`, icon: 'palette', label: `Theme: ${t.name}`, peek: t.id, run: () => savePrefs({ theme: t.id }) })),
    ]
  }, [tree, me])
  const theme = () => world.get().me!.prefs.theme
  return (
    <Finder title="Go to" placeholder="Module, command or theme" empty="Nothing matches that." close={() => { applyTheme(theme()); close() }}
      over={(h?: Go) => applyTheme(h?.peek ?? theme())} hits={(q) => matching(all, q)} />
  )
}
/** Every word typed has to be in the name. */
export function matching<H extends Hit>(all: H[], q: string): H[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  return all.filter((h) => words.every((w) => h.label.toLowerCase().includes(w))).slice(0, 60)
}
