import { plusDays, type RiftModule, type TaskState } from '../../../shared/model.ts'
import { api, ApiError } from '../lib/api.ts'
import { today } from '../lib/days.ts'
import { go } from '../lib/nav.ts'
import { bringIn, space } from '../lib/session.ts'
import { loadPlans, loadTasks } from '../lib/tasks.ts'
import { loadTree, world } from '../lib/world.ts'
import type { IconName } from '../ui/icons.tsx'
import { arrow, card, chart, file, list, mod, note, packed, table, words } from './draw.ts'
import { GOLDEN } from './golden.ts'

/** Modules to start from. Kept few on purpose. */
type Todo = {
  id: string
  /** The nested module it is in, by title; the template itself without one. */
  in?: string
  /** What on that canvas it is about. Without one it is about the module as a whole. */
  object?: string
  /** Days from today. */
  due?: number
  after?: string
  /** Simply related to this one. */
  with?: string
  /** Which of the plans it is in; the first one without. */
  plan?: number
  state?: TaskState
  /** Nobody's yet. Otherwise it goes to whoever adds the template. */
  open?: boolean
}
export type Template = {
  id: string; title: string; icon: IconName; about: string; make: () => RiftModule
  /** Uploads shown in it: where each is fetched from. */
  media?: Record<string, string>
  todo?: Todo[]
  /** With `days`, a sprint of that length starts today. */
  plans?: { name: string; days?: number }[]
  /** Comments, in the name of whoever adds it. */
  talk?: { in?: string; object?: string; text: string }[]
}

export const TEMPLATES: Template[] = [
  GOLDEN,
  {
    id: 'sprint', title: 'Sprint', icon: 'task', about: 'Two weeks of work for one person or a team: a goal, what to build and fix, and a look back at the end. Its first sprint starts today.',
    make: () => {
      const ideas = mod('ideas', 'Ideas for later', 'gray', [words('t', 0, 0, 'Anything that can wait goes in here.', 22)])
      const back = mod('back', 'Look back', 'purple', [
        words('t', 0, 0, 'How did it go?', 28), note('a', 0, 70, 'What went well', 'green', 260, 180), note('b', 290, 70, 'What didn’t', 'red', 260, 180), note('c', 580, 70, 'What we change next time', 'blue', 260, 180),
      ])
      return mod('m', 'Sprint', 'red', [
        words('t', 0, -120, 'Sprint', 40), words('u', 0, -56, 'What will be true in two weeks, in one sentence.', 20, { stroke: 'gray' }),
        words('t1', 0, 10, 'To build', 24), note('b1', 0, 55, 'The first thing', 'yellow'), note('b2', 0, 230, 'The thing after that', 'yellow'),
        words('t2', 290, 10, 'To fix', 24), note('f1', 290, 55, 'Something that annoys people', 'red'),
        words('t3', 580, 10, 'Before it goes out', 24), list('l', 580, 55, ['Someone else has looked at it', 'It has been tried for real', 'We know how to go back']),
        card(ideas, 0, 410, 300, 180), card(back, 350, 410, 300, 180),
      ], [ideas, back])
    },
    plans: [{ name: 'What we ship', days: 15 }],
    todo: [
      { id: 'b1', object: 'b1', due: 4 }, { id: 'f1', object: 'f1', due: 6 }, { id: 'b2', object: 'b2', due: 9, after: 'b1' },
      { id: 'l', object: 'l', due: 12, after: 'b2' }, { id: 'back', in: 'Look back', due: 14, after: 'l' },
    ],
  },
  {
    id: 'project', title: 'Project', icon: 'plan', about: 'Three stages as modules of their own, tasks with dates that follow each other, and a place for decisions.',
    make: () => {
      const find = mod('find', 'Find out', 'yellow', [
        words('t', 0, 0, 'What do we need to know?', 28),
        note('a', 0, 70, 'Who is this for?', 'yellow'), note('b', 240, 70, 'What do they do today?', 'yellow'), note('c', 480, 70, 'What would make it a success?', 'yellow'),
        list('l', 0, 240, ['Talk to three people', 'Look at what exists', 'Write down what surprised us']),
      ])
      const first = mod('first', 'First version', 'teal', [words('t', 0, 0, 'The smallest thing that works', 28), note('a', 0, 70, 'In', 'green', 280, 200), note('b', 310, 70, 'Not yet', 'gray', 280, 200)])
      const make = mod('make', 'Make it', 'blue', [
        words('t', 0, 0, 'How it comes together', 28), card(first, 0, 80), note('a', 380, 80, 'Open questions', 'red'),
        table('d', 380, 240, [['Decision', 'Why', 'When'], ['', '', ''], ['', '', '']], [200, 220, 110]),
      ], [first])
      const show = mod('show', 'Send it out', 'red', [words('t', 0, 0, 'Before anyone sees it', 28), list('l', 0, 70, ['Someone else has tried it', 'The words are right', 'We know who to tell', 'We know how to go back'], 0, 320)])
      return mod('m', 'Project', 'blue', [
        words('t', 0, -110, 'Project name', 40), words('u', 0, -46, 'What it is for, in one sentence.', 20, { stroke: 'gray' }),
        arrow('x', 'p:find', 'p:make'), arrow('y', 'p:make', 'p:show'),
        card(find, 0, 30), card(make, 420, 30), card(show, 840, 30),
        note('g', 0, 300, 'The goal', 'green', 320, 130), note('r', 420, 300, 'What could go wrong', 'red', 320, 130), note('w', 840, 300, 'Who is in', 'purple', 320, 130),
      ], [find, make, show])
    },
    todo: [
      { id: 'find', in: 'Find out', due: 7 }, { id: 'l1', in: 'Find out', object: 'l', due: 5 },
      { id: 'make', in: 'Make it', due: 21, after: 'find' }, { id: 'show', in: 'Send it out', due: 28, after: 'make' },
    ],
  },
  {
    id: 'meetings', title: 'Meetings', icon: 'users', about: 'One page per meeting, with actions that become tasks, and earlier meetings one level down.',
    make: () => {
      const old = mod('old', 'Earlier meetings', 'gray', [words('t', 0, 0, 'Move a meeting in here when it is over.', 22)])
      const next = mod('next', 'Next meeting', 'orange', [
        words('t', 0, 0, 'Next meeting', 34), words('a1', 0, 70, 'Agenda', 24), list('a', 0, 110, ['What changed since last time', 'What is stuck', 'What we decide today']),
        words('n1', 360, 70, 'Notes', 24), note('n', 360, 110, '', 'yellow', 320, 200),
        words('d1', 720, 70, 'Decided', 24), note('d', 720, 110, '', 'green', 280, 200),
        words('c1', 0, 340, 'Actions', 24), list('c', 0, 380, ['Someone does something']),
      ])
      return mod('m', 'Meetings', 'orange', [card(next, 0, 0, 420, 270), card(old, 480, 0, 300, 200), note('h', 480, 230, 'Copy “Next meeting” for the one after, and drag the old one into “Earlier meetings”.', 'yellow', 300, 130)], [next, old])
    },
    todo: [{ id: 'c', in: 'Next meeting', object: 'c', due: 7 }],
  },
  {
    id: 'budget', title: 'Budget', icon: 'chart', about: 'A table of what was planned and spent, two charts that follow it, and receipts in a module.',
    make: () => {
      const paper = mod('paper', 'Receipts', 'green', [words('t', 0, 0, 'Drop pictures of receipts here.', 22)])
      return mod('m', 'Budget', 'green', [
        words('t', 0, -70, 'Budget', 36),
        table('t1', 0, 0, [['', 'Planned', 'Spent'], ['People', '12000', '11400'], ['Tools', '1800', '2100'], ['Travel', '2500', '900'], ['Print', '1200', '1350'], ['Other', '800', '300']], [150, 120, 120]),
        chart('c1', 450, 0, 't1', 'Planned and spent'), chart('c2', 960, 0, 't1', 'Where it goes', 'pie', { w: 360, skip: ['2'] }),
        card(paper, 0, 330, 300, 190), note('n', 450, 340, 'Change a number and both charts follow.', 'yellow', 250, 110),
      ], [paper])
    },
  },
  {
    id: 'handbook', title: 'Handbook', icon: 'tree', about: 'How a team works, on pages that link to each other.',
    make: () => {
      const link = (id: string, object?: string) => ({ href: `/m/${id}${object ? `/o/${object}` : ''}` })
      const who = mod('who', 'Who does what', 'purple', [words('t', 0, 0, 'Who does what', 34), table('t1', 0, 70, [['', 'Looks after', 'Ask about'], ['Name', '', ''], ['Name', '', ''], ['Name', '', '']], [150, 220, 220])])
      const how = mod('how', 'How we work', 'blue', [
        words('t', 0, 0, 'How we work', 34), note('a', 0, 70, 'When we meet', 'yellow'), note('b', 240, 70, 'How we decide', 'blue'), note('c', 480, 70, 'Where things are kept', 'green'),
        words('l', 0, 230, 'Not sure who to ask? Who does what', 20, { stroke: 'blue', ...link('who', 't1') }),
      ])
      const start = mod('start', 'Your first week', 'yellow', [
        words('t', 0, 0, 'Welcome', 34), list('l', 0, 70, ['Get your accounts', 'Meet everyone', 'Read how we work', 'Do one small thing']),
        words('k', 340, 80, 'How we work', 20, { stroke: 'blue', ...link('how') }), words('n', 340, 120, 'Who does what', 20, { stroke: 'blue', ...link('who') }),
      ])
      return mod('m', 'Handbook', 'purple', [words('t', 0, -80, 'Handbook', 40), arrow('x', 'p:start', 'p:how'), arrow('y', 'p:how', 'p:who'), card(start, 0, 0), card(how, 420, 0), card(who, 840, 0)], [start, how, who])
    },
  },
]

/** Pictures and videos larger than what is allowed here stay out, rather than the whole template. */
async function bring(t: Template, add: (assets: Record<string, string>) => Promise<string>): Promise<string> {
  const all = await packed(t.media)
  const still = Object.fromEntries(Object.entries(all).filter(([, url]) => !url.startsWith('data:video/')))
  for (const assets of [all, still]) {
    try { return await add(assets) } catch (e) { if (!t.media || !(e instanceof ApiError) || e.status !== 413) throw e }
  }
  return add({})
}

/** Add a copy: to the canvas that is open, or to your own space when none is. */
export async function addTemplate(t: Template) {
  const here = space.get().board
  const id = await bring(t, async (assets) => {
    if (here) return bringIn(file(t.make(), assets))
    const made = await api.post<{ id: string }>('/import', file(t.make(), assets))
    await loadTree()
    return made.id
  })
  const { me, tree } = world.get()
  if (!me?.guest) {
    const inside = new Set([id])
    for (const p of inside) for (const m of tree) if (m.parentId === p) inside.add(m.id)
    const at = (title?: string) => (title ? tree.find((m) => inside.has(m.id) && m.title === title)!.id : id)
    const made = new Map<string, string>()
    const plans: string[] = []
    for (const p of t.plans ?? []) plans.push((await api.post<{ id: string }>('/plans', { module: id, name: p.name })).id)
    for (const x of t.todo ?? []) {
      const { id: task } = await api.post<{ id: string }>('/tasks', { module: at(x.in), object: x.object, plan: plans[x.plan ?? 0], who: x.open ? undefined : me!.id, due: x.due === undefined ? undefined : plusDays(today(), x.due) })
      made.set(x.id, task)
      if (x.after) await api.patch(`/tasks/${task}`, { link: made.get(x.after), as: 'first' })
      if (x.with) await api.patch(`/tasks/${task}`, { link: made.get(x.with), as: 'link' })
      if (x.state) await api.patch(`/tasks/${task}`, { state: x.state })
    }
    for (const [i, p] of (t.plans ?? []).entries()) if (p.days) await api.post(`/plans/${plans[i]}/sprints`, { from: today(), to: plusDays(today(), p.days - 1) })
    for (const c of t.talk ?? []) await api.post(`/modules/${at(c.in)}/comments`, { object: c.object, text: c.text })
    if (t.todo) await Promise.all([loadTasks(), loadPlans()])
  }
  if (!here) go(`/m/${id}`)
}
