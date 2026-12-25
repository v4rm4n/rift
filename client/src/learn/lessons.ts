import { type Obj, type RiftModule, type Timeline } from '../../../shared/model.ts'
import { walk, wordsOf, type Block } from '../../../shared/body.ts'
import type { Board } from '../engine/board.ts'
import type { Scene } from '../engine/scene.ts'
import { api } from '../lib/api.ts'
import { talk } from '../lib/comments.ts'
import { docs } from '../lib/docs.ts'
import { playing, viewer } from '../lib/media.ts'
import { notes } from '../lib/notes.ts'
import { CANT } from '../lib/reach.ts'
import { space } from '../lib/session.ts'
import { plan } from '../lib/tasks.ts'
import { mod as moduleOf, world } from '../lib/world.ts'
import type { IconName } from '../ui/icons.tsx'
import film from './media/film.webm'
import still from './media/film.webp'
import scene from './media/picture.webp'
import { arrow, box, card, doc, head, image, list, mod, note, para, table, words } from './draw.ts'

/**
 * Lessons. Each is about one thing, stands alone, and happens on a real canvas of its own.
 * Rift only looks at what is on that canvas to see whether a step has been done.
 */
export type Look = {
  b: Board
  s: Scene
  /** The module being looked at, and the practice module itself. */
  at: string
  root: string
  /** Whether an earlier step was done. */
  did: (step: number) => boolean
}
export type Step = { say: string; done: (l: Look) => boolean | Promise<boolean> }
export type Lesson = { id: string; title: string; icon: IconName; about: string; make: () => RiftModule; /** Uploads shown in it: where each is fetched from. */ media?: Record<string, string>; steps: Step[]; /** Worth knowing once it is done. */ more: string; /** Only offered where Rift works with GitLab. */ gitlab?: boolean }

const inside = (l: Look, title: string) => l.at !== l.root && moduleOf(l.at)?.title === title
const has = (l: Look, fn: (o: Obj) => unknown) => l.s.all().some(fn)
const back = (l: Look) => l.at === l.root
const plans = (l: Look) => plan.get().plans.filter((p) => p.module === l.root)
const tasks = (l: Look) => plan.get().tasks.filter((t) => t.module === l.root)
const holds = (l: Look, fn: (n: Block) => boolean) => [...walk(l.s.saved('d')?.body)].some(fn)
const watched = () => document.querySelector<HTMLVideoElement>('.player > video')
/** Practice modules whose doc was looked at as Markdown. */
const seen = new Set<string>()
const versions = async (l: Look) => (await api.get<Timeline>(`/modules/${l.root}/timeline`)).versions.filter((v) => !v.auto).length

export const LESSONS: Lesson[] = [
  {
    id: 'inside', title: 'Modules inside modules', icon: 'module', about: 'Every module is a canvas of its own, and can hold more of them, as deep as you like.',
    make: () => {
      const page = mod('page', 'Front page', 'red', [note('c', 0, 0, 'You are two levels down. The path at the top shows the way.', 'blue', 280, 150)])
      const site = mod('site', 'Website', 'blue', [note('b', 0, 20, 'This canvas belongs to the Website module.', 'green', 230, 130), card(page, 290, 0)], [page])
      return mod('m', 'Practice: Modules inside modules', 'blue', [card(site, 0, 0), note('a', 390, 40, 'Newsletter', 'yellow')], [site])
    },
    steps: [
      { say: 'Double-click “Website” to dive in.', done: (l) => inside(l, 'Website') },
      { say: 'Go one deeper, into “Front page”. Zooming in on it works too.', done: (l) => inside(l, 'Front page') },
      { say: 'Press Esc until you are back at the top. Zooming out works too.', done: (l) => l.did(1) && back(l) },
      { say: 'Click the note “Newsletter” and choose Make module above it.', done: (l) => back(l) && l.s.all().filter((o) => o.type === 'module').length > 1 },
    ],
    more: 'M draws an empty module anywhere. What you select together becomes one module together.',
  },
  {
    id: 'draw', title: 'Draw and write', icon: 'pencil', about: 'Shapes, scribbles, words and colours.',
    make: () => mod('m', 'Practice: Draw and write', 'yellow', [words('t', 0, 0, 'Room to draw', 26, { stroke: 'gray' })]),
    steps: [
      { say: 'Press R and drag out a rectangle.', done: (l) => has(l, (o) => o.type === 'rect') },
      { say: 'Press Enter and write something in it.', done: (l) => !l.b.ui.get().editing && has(l, (o) => o.type === 'rect' && o.text) },
      { say: 'Give it a fill in the panel on the right.', done: (l) => has(l, (o) => o.type === 'rect' && o.fill !== 'none') },
      { say: 'Press P and scribble. V brings the pointer back.', done: (l) => has(l, (o) => o.type === 'draw') },
    ],
    more: 'Press ? on any canvas for every shortcut. How sketchy lines are is under Doodle in the same panel.',
  },
  {
    id: 'connect', title: 'Connect things', icon: 'link', about: 'Arrows that hold on to what they connect.',
    make: () => mod('m', 'Practice: Connect things', 'red', [box('a', 0, 0, 180, 90, 'Idea', { fill: 'yellow.soft' }), box('b', 380, 0, 180, 90, 'Draft', { fill: 'blue.soft' }), box('c', 380, 220, 180, 90, 'Review', { fill: 'red.soft' })]),
    steps: [
      { say: 'Press A and drag from “Idea” to “Draft”.', done: (l) => has(l, (o) => o.type === 'link' && o.from && o.to) },
      { say: 'Drag “Draft” somewhere else. The arrow comes along.', done: (l) => { const o = l.s.saved('b'); return l.did(0) && !!o && Math.hypot(o.x - 380, o.y) > 20 } },
      { say: 'Click the arrow and drag its middle to bend it.', done: (l) => has(l, (o) => o.type === 'link' && Math.hypot(...o.bend) > 5) },
    ],
    more: 'The panel on the right changes the ends, and turns a curve into a line with corners.',
  },
  {
    id: 'arrange', title: 'Arrange a mess', icon: 'arrange', about: 'Scattered things lined up along their arrows, or in a tidy grid.',
    make: () => mod('m', 'Practice: Arrange a mess', 'green', [
      box('a', 40, 190, 170, 80, 'Sketch', { fill: 'yellow.soft' }), box('b', 330, -20, 170, 80, 'Build', { fill: 'blue.soft' }), box('c', 250, 330, 170, 80, 'Write', { fill: 'blue.soft' }),
      box('d', 560, 230, 170, 80, 'Check', { fill: 'red.soft' }), box('e', 700, 40, 170, 80, 'Launch', { fill: 'green.soft' }),
      arrow('1', 'a', 'b'), arrow('2', 'a', 'c'), arrow('3', 'c', 'd'), arrow('4', 'b', 'd'), arrow('5', 'd', 'e'),
      ...['Colours', 'Names', 'Prices', 'Dates'].map((t, i) => note(`n${i}`, [30, 210, 420, 640][i], [520, 600, 490, 570][i], t, 'yellow', 150, 90)),
    ]),
    steps: [
      { say: 'Drag around the boxes and their arrows, and press Shift A.', done: (l) => back(l) && l.s.all().filter((o) => o.type === 'link' && o.from && o.to).length > 4 && l.s.all().every((o) => { if (o.type !== 'link' || !o.from || !o.to) return true; const [f, t] = [l.s.saved(o.from.id), l.s.saved(o.to.id)]; return !!f && !!t && (f.x + f.w < t.x || f.y + f.h < t.y) }) && l.s.saved('b')?.x !== 330 },
      { say: 'Press Ctrl Z. It is one step, so everything is back where it was.', done: (l) => l.did(0) && l.s.saved('b')?.x === 330 },
      { say: 'Drag around the four notes and press Shift A. Without arrows, things become a grid.', done: (l) => { const n = l.s.all().filter((o) => o.type === 'note'); return n.length > 1 && new Set(n.map((o) => o.x)).size < n.length && new Set(n.map((o) => o.y)).size < n.length } },
    ],
    more: 'Groups, modules and frames move as one piece, and what you didn’t select stays where it is.',
  },
  {
    id: 'links', title: 'Links between places', icon: 'chain', about: 'Let anything lead to a module, an object or a web page, and find your way back.',
    make: () => {
      const more = mod('figures', 'Figures', 'green', [table('t', 0, 0, [['', 'Cost'], ['Print', '1200'], ['Venue', '3400'], ['Food', '900']])])
      return mod('m', 'Practice: Links between places', 'green', [note('a', 0, 40, 'The budget is fine, see the figures', 'yellow', 230, 130), card(more, 330, 0)], [more])
    },
    steps: [
      { say: 'Click the note, press U and choose “Figures”.', done: (l) => has(l, (o) => o.id === 'a' && o.href) },
      { say: 'Hold Ctrl and click the note to follow its link.', done: (l) => inside(l, 'Figures') },
      { say: 'Press Alt and ← to go back the way you came.', done: (l) => l.did(1) && back(l) },
    ],
    more: 'A link never gives anybody access. Rift tells you who can’t open what you link to, and they can ask its owners to let them in.',
  },
  {
    id: 'carry', title: 'Move things between levels', icon: 'up', about: 'Carry objects into modules and back up without cutting and pasting.',
    make: () => {
      const later = mod('later', 'Later', 'purple', [])
      return mod('m', 'Practice: Move between levels', 'purple', [note('a', 0, 40, 'Translate the site', 'yellow'), card(later, 330, 0)], [later])
    },
    steps: [
      { say: 'Drag the note onto “Later” and hold still. You go in with it, then let go.', done: (l) => inside(l, 'Later') && !l.b.dragging && has(l, (o) => o.text === 'Translate the site') },
      { say: 'Drag it onto “Practice” in the path at the top to take it back up.', done: async (l) => l.did(0) && (back(l) ? has(l, (o) => o.text === 'Translate the site') : !l.b.dragging && !has(l, (o) => o.text === 'Translate the site')) },
      { say: 'Press \\ for the tree of all your modules. Rows can be dragged there too.', done: () => space.get().panel === 'tree' },
    ],
    more: 'When a move changes who can see something, Rift says so first.',
  },
  {
    id: 'tables', title: 'Tables and charts', icon: 'table', about: 'Numbers in a table, and a chart that follows them.',
    make: () => mod('m', 'Practice: Tables and charts', 'teal', [table('t', 0, 0, [['', 'Visitors'], ['Mon', '40'], ['Tue', '65'], ['Wed', '52'], ['Thu', '80']])]),
    steps: [
      { say: 'Double-click a number and change it.', done: (l) => { const o = l.s.saved('t'); return !!o && !l.b.ui.get().editing && ['40', '65', '52', '80'].some((n, i) => o[`x:${i + 1}:1`] !== n) } },
      { say: 'With the table selected, press X and pick a chart.', done: (l) => has(l, (o) => o.type === 'chart' && o.source === 't') },
      { say: 'Change another number and watch the chart.', done: (l) => { const o = l.s.saved('t'); return l.did(1) && !!o && ['40', '65', '52', '80'].filter((n, i) => o[`x:${i + 1}:1`] !== n).length > 1 } },
      { say: 'Press X once more and add a checklist.', done: (l) => has(l, (o) => o.type === 'list') },
    ],
    more: 'Cells copied from a spreadsheet, or a .csv file dropped on the canvas, become a table.',
  },
  {
    id: 'doc', title: 'Riftdoc: write a page', icon: 'doc', about: 'A page beside the canvas, with tables, columns, links and anything else from Rift in it.',
    make: () => mod('m', 'Practice: Riftdoc', 'blue', [
      note('a', 0, 0, 'Buy soil', 'yellow'), note('b', 0, 200, 'Ask the neighbours', 'green'),
      doc('d', 280, 0, 'Garden plan', [para('What has to happen this spring.')]),
      doc('e', 660, 0, 'Who can open what', [
        para('Access flows down. Whoever can open a module can open what is nested in it, unless that is private.'),
        para('It never flows up. Someone you share only a nested module with can’t see the module around it, even if a doc or task in there leads to it. All they get is this:'),
        { type: 'paragraph', content: [{ type: 'place', attrs: { href: '/m/practice' } }] },
        head('When you add such a link'),
        para('Rift tells you who can’t open it. The link still works for everyone else. You can leave it, share that place with them, or choose Put a copy here. A copy is only that one thing, and it no longer changes with the original.'),
        head('When you meet one'),
        para('Click it and ask for access. The owners see who asks and where the link is, and let you in with a role or decline. Until then nobody tells you what it leads to.'),
      ]),
    ]),
    steps: [
      { say: 'Double-click “Garden plan”. It opens beside the canvas.', done: () => docs.get().open?.object === 'd' },
      { say: 'Click below the text, type / and pick Table. The arrow keys move, and typing narrows the list.', done: (l) => holds(l, (n) => n.type === 'embed') },
      { say: 'Drag the note “Buy soil” from the canvas into the text. It becomes a link to the note.', done: (l) => holds(l, (n) => n.type === 'place' && String(n.attrs?.href).endsWith('/o/a')) },
      { say: 'Drag “Ask the neighbours” in too, and hold Shift as you let go. Now the note itself is shown.', done: (l) => holds(l, (n) => n.type === 'embed' && String(n.attrs?.href).endsWith('/o/b')) },
      { say: 'Type / and pick Two columns, then write in both.', done: (l) => holds(l, (n) => n.type === 'columns' && !!n.content?.every((c) => wordsOf(c.content ?? [], 9))) },
      { say: 'At the top of the doc, look at it as Markdown, then switch to Read.', done: (l) => { if (docs.get().mode === 'edit') seen.add(l.root); return docs.get().mode === 'view' && seen.has(l.root) } },
      { say: 'Some links lead where not everyone can go. Close this doc, double-click “Who can open what” and read it, then click “Something you can’t open”.', done: () => docs.get().open?.object === 'e' && notes.get().ask?.title === CANT },
    ],
    more: 'Point at a block and grab the dots beside it to move it, or drop it at another one’s side to make columns. Type @ to mention someone who can open the module. W starts a new doc, and a .md file dropped on the canvas becomes one.',
  },
  {
    id: 'book', title: 'Docs: read it like a book', icon: 'book', about: 'Every doc of a module in one list, nested modules as chapters.',
    make: () => {
      const beds = mod('beds', 'Beds', 'green', [doc('n', 0, 0, 'North bed', [para('Beans, peas and a lot of patience.')]), doc('s', 400, 0, 'South bed', [para('Tomatoes, if the sun plays along.')])])
      return mod('m', 'Practice: Docs', 'green', [doc('w', 0, 0, 'Who waters when', [para('Whoever is up first.')]), doc('i', 400, 0, 'Introduction', [para('Read this one first.')]), card(beds, 800, 0)], [beds])
    },
    steps: [
      { say: 'Press B. On the left are the docs of this module, and Beds as a chapter.', done: () => space.get().panel === 'docs' },
      { say: 'Drag “Introduction” above “Who waters when”.', done: (l) => { const [i, w] = [l.s.saved('i'), l.s.saved('w')]; return !!i?.page && !!w?.page && i.page < w.page } },
      { say: 'Choose Read as a book.', done: () => !!docs.get().book && docs.get().full },
      { say: 'Go on to the end with Next, or with the → key.', done: (l) => !!docs.get().book && docs.get().open?.module !== l.root && docs.get().open?.object === 's' },
      { say: 'Press Esc to have the canvas beside it again, and once more to close it.', done: async (l) => l.did(3) && !docs.get().open },
    ],
    more: 'Only docs in modules you can open are in the book. Everyone sees the same order.',
  },
  {
    id: 'pictures', title: 'Pictures up close', icon: 'image', about: 'Look closer at pictures and GIFs, show only a part of one, and get the rest back.',
    make: () => mod('m', 'Practice: Pictures', 'blue', [image('a', 0, 0, 480, 300, 'By the sea', 'scene'), words('t', 0, -46, 'What is in the lighthouse?', 22, { stroke: 'gray' })]),
    media: { scene },
    steps: [
      { say: 'Double-click the picture to look at it up close. Scroll to zoom in, drag to move around.', done: () => !!viewer.get().list },
      { say: 'Press C and pull the corners in until only the lighthouse is left. Then choose Apply.', done: (l) => has(l, (o) => o.crop) },
      { say: 'Nothing is lost. Choose Uncrop at the top right.', done: (l) => l.did(1) && has(l, (o) => o.type === 'image') && !has(l, (o) => o.crop) },
      { say: 'Press Esc. Then bring a picture or GIF of your own: drop it on the canvas, paste it, or press I and click.', done: (l) => !viewer.get().list && l.s.all().filter((o) => o.type === 'image' && !o.film).length > 1 },
    ],
    more: 'It works the same in a Riftdoc. A picture that is larger than allowed here is made smaller on its way in.',
  },
  {
    id: 'films', title: 'Videos', icon: 'film', about: 'Play a video right on the canvas, find the moment you want, and watch it large.',
    make: () => mod('m', 'Practice: Videos', 'purple', [image('a', 0, 0, 560, 315, 'Rifts in rifts', 'still', { film: 'film' }), note('n', 610, 60, 'It plays where it is, so everything around it stays in view.', 'yellow', 230, 140)]),
    media: { film, still },
    steps: [
      { say: 'Click the mark in the middle of the video to play it here.', done: () => !!playing.get().object },
      { say: 'Point at the line below it to see what comes when. Drag along it until you see the 4.', done: () => { const v = watched(); return !!v && v.currentTime > 6 && v.currentTime < 7.3 } },
      { say: 'Press > to make it faster. Space stops and goes on, and , and . go frame by frame.', done: () => (watched()?.playbackRate ?? 1) > 1 },
      { say: 'Choose Watch it large, below the video. F fills the whole screen.', done: () => !!viewer.get().list?.some((x) => x.film) },
      { say: 'Press Esc to come back to the canvas, and once more to put the video away.', done: (l) => l.did(3) && !viewer.get().list && !playing.get().object },
    ],
    more: 'Your own come in like pictures: drop them, or press I. MP4 with H.264 plays everywhere. How large they may be is up to an admin.',
  },
  {
    id: 'plan', title: 'Sprint: plan and do', icon: 'plan', about: 'Turn what is on the canvas into tasks and a plan: who does what, and when.',
    make: () => mod('m', 'Practice: Sprint', 'orange', [note('a', 0, 0, 'Pick a date', 'yellow'), note('b', 280, 0, 'Send the invitation', 'blue'), note('c', 560, 0, 'Order food', 'green')]),
    steps: [
      { say: 'Click “Pick a date” and press Shift T. It is a task now.', done: (l) => tasks(l).length > 0 },
      { say: 'Choose Tomorrow in its card.', done: (l) => tasks(l).some((t) => t.due) },
      { say: 'Make “Send the invitation” a task too. In its card, choose Pick tasks to link, click the mark under “Pick a date”, then Done. Set it to “Comes first”.', done: (l) => tasks(l).some((t) => t.waits.length) },
      { say: 'Press Q to see the plan beside the canvas.', done: () => space.get().panel === 'plan' },
      { say: 'Click the ring in front of “Pick a date” twice: started, then done.', done: (l) => tasks(l).some((t) => t.state === 'done') },
    ],
    more: 'When the one that comes first is done, Rift tells whoever has the next one.',
  },
  {
    id: 'sprint', title: 'Sprint: look around in time', icon: 'clock', about: 'The plan from one day to ten years, talking about tasks, and the record.',
    make: () => mod('m', 'Practice: Time', 'red', [note('a', 0, 0, 'Book the room', 'yellow')]),
    steps: [
      { say: 'Click the note and press Shift T, then choose Next week in its card.', done: (l) => tasks(l).some((t) => t.due) },
      { say: 'Write a comment at the end of the card.', done: (l) => tasks(l).some((t) => t.said > 0) },
      { say: 'Press Shift Q, choose Tasks, and look at a whole Month.', done: () => plan.get().full && plan.get().scope === 'plan' && plan.get().view.span === 'month' },
      { say: 'Click the name of the month to look at the year, and any month to come closer again.', done: async (l) => l.did(2) && plan.get().view.span === 'year' },
      { say: 'Open Record. It keeps who was given what, when, and every change since.', done: () => plan.get().full && plan.get().scope === 'record' },
    ],
    more: 'Comments, next to Record, has every conversation of a module in one list.',
  },
  {
    id: 'plans', title: 'Sprint: plan it again', icon: 'groups', about: 'Several plans on one drawing, and carrying a plan out as a sprint, more than once.',
    make: () => mod('m', 'Practice: Plans', 'green', [note('a', 0, 0, 'Try it for real', 'yellow'), note('b', 280, 0, 'Tell everyone', 'blue')]),
    steps: [
      { say: 'Press Q, choose This module, and make a plan with the plus.', done: (l) => plans(l).length > 0 },
      { say: 'Make both notes tasks with Shift T. They go into the plan you are looking at.', done: (l) => tasks(l).filter((t) => t.plan).length > 1 },
      { say: 'Press Start a sprint, and keep the two weeks.', done: (l) => plans(l).some((p) => p.sprints.length) },
      { say: 'Finish one task with its ring, then finish the sprint and put the rest back.', done: (l) => plans(l).some((p) => p.sprints.some((s) => s.ended)) },
      { say: 'Start another sprint, with everything from Sprint 1 again.', done: (l) => plans(l).some((p) => p.sprints.length > 1) },
    ],
    more: 'Shift Q and Plans shows every plan with the sprints it had. Click an earlier one to see how it went.',
  },
  {
    id: 'gitlab', title: 'Sprint: follow the code', icon: 'branch', about: 'How tasks and GitLab keep up with each other, also if you never open GitLab.', gitlab: true,
    make: () => mod('m', 'Practice: GitLab', 'purple', [
      note('a', 0, 0, 'Login page', 'yellow'),
      doc('d', 280, 0, 'How it goes', [
        para('An owner connects a GitLab project to a module once, under Settings, Integrations. From then on the tasks in there, and in what is nested in it, follow the code.'),
        head('Begin'),
        para('Press Create branch in a task’s card. The branch carries the number of the task, as in rift-142-login-page. A branch or merge request made any other way works too, as long as it has rift-142 in its name.'),
        head('Work'),
        para('The first push puts the task in progress. Below it on the canvas you see where it is: Being written, In review, Checks failed, Approved, Merged.'),
        head('Review'),
        para('Whoever is asked to review it finds it on top of their queue, the one that has waited longest first.'),
        head('Done'),
        para('Merging finishes the task. If it has steps left, it only finishes the one of whoever wrote it, and the rest stays open.'),
        head('You decide'),
        para('What a person sets by hand later stays, whatever GitLab says about earlier. Rift never gives anybody a task because of GitLab.'),
      ]),
    ]),
    steps: [
      { say: 'Double-click “How it goes” and read it.', done: () => docs.get().open?.object === 'd' },
      { say: 'Close the doc, click “Login page” and press Shift T. In a connected module its card has a GitLab part with its number.', done: (l) => tasks(l).length > 0 },
      { say: 'Under Settings, Integrations, open GitLab and write your username there. Then reviews you are asked for find their way to your queue. Come back here with Continue.', done: () => !!world.get().me?.gitlab?.username },
    ],
    more: 'Projects are connected under Settings, Integrations, GitLab, by whoever owns the module. The form there says which access token GitLab has to give you.',
  },
  {
    id: 'find', title: 'Keep your bearings', icon: 'search', about: 'Jump anywhere, group things, and quiet everything you aren’t working on.',
    make: () => {
      const quiet = mod('quiet', 'Quiet corner', 'pink', [note('q', 0, 0, 'Found it. Alt and ← takes you back.', 'red', 230, 130)])
      const shelf = mod('shelf', 'Shelf', 'gray', [card(quiet, 0, 0)], [quiet])
      return mod('m', 'Practice: Keep your bearings', 'pink', [card(shelf, 0, 0), note('a', 390, 0, 'One', 'yellow', 150, 90), note('b', 570, 0, 'Two', 'blue', 150, 90), note('c', 390, 120, 'Three', 'green', 150, 90), note('d', 570, 120, 'Four', 'red', 150, 90)], [shelf])
    },
    steps: [
      { say: 'Press Ctrl K, type “quiet” and press Enter.', done: (l) => inside(l, 'Quiet corner') },
      { say: 'Go back with Alt and ←. Click a note and press F to fade the rest.', done: (l) => back(l) && !!l.s.rest },
      { say: 'Press Esc to bring it all back. Drag around two notes and press Ctrl G to group them.', done: (l) => back(l) && has(l, (o) => o.group) },
    ],
    more: 'The Groups panel hides, locks or fades whole groups. In the tree, tick modules to see only those.',
  },
  {
    id: 'talk', title: 'Comment and point', icon: 'comment', about: 'Talk about something right where it is.',
    make: () => mod('m', 'Practice: Comment and point', 'yellow', [box('a', 0, 0, 260, 140, 'Is this blue enough?', { fill: 'blue.soft', fillStyle: 'solid' })]),
    steps: [
      { say: 'Click the box, press C and write a comment.', done: (l) => talk.get().threads.some((t) => t.module === l.root) },
      { say: 'Mark it as resolved.', done: (l) => talk.get().threads.some((t) => t.module === l.root && t.resolved) },
      { say: 'Press K for the laser and draw with it. It fades by itself.', done: (l) => l.b.ui.get().tool === 'laser' },
    ],
    more: 'The share button at the top brings others in. Everyone sees the same canvas, live.',
  },
  {
    id: 'versions', title: 'Versions and snapshots', icon: 'clock', about: 'Save a moment, break everything, and go back.',
    make: () => mod('m', 'Practice: Versions', 'blue', [note('a', 0, 0, 'Months of work', 'yellow'), note('b', 260, 40, 'Really important', 'red'), list('l', 540, 0, ['Save a version', 'Break it', 'Go back'])]),
    steps: [
      { say: 'Open the timeline with the clock at the top right, and save a version.', done: async (l) => (await versions(l)) > 0 },
      { say: 'Select everything with Ctrl A and press Delete.', done: (l) => back(l) && l.s.synced && l.did(0) && !l.s.all().length },
      { say: 'In the timeline, go back to your version.', done: (l) => back(l) && l.did(1) && l.s.all().length >= 3 },
    ],
    more: 'A snapshot is a private copy of someone’s module. Work in it alone, take in what changed, and offer yours back.',
  },
]
