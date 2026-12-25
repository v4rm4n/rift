import type { Block } from '../../../shared/body.ts'
import type { Group, RiftModule } from '../../../shared/model.ts'
import { arrow, box, card, chart, doc, head, image, ink, list, mod, note, para, table, words } from './draw.ts'
import film from './media/film.webm'
import still from './media/film.webp'
import scene from './media/picture.webp'
import type { Template } from './templates.ts'

/**
 * One small made-up project that uses every part of Rift, each where it would really be used.
 * People learn from it by poking at it, and start from it by throwing out what they don't need.
 */

// ── Words in docs ────────────────────────────────────────────────────────────

const t = (text: string, mark?: 'strong' | 'em' | 'code'): Block => ({ type: 'text', text, ...(mark && { marks: [{ type: mark }] }) })
const to = (href: string): Block => ({ type: 'place', attrs: { href } })
const line = (...content: Block[]): Block => ({ type: 'paragraph', content })
const items = (...rows: Block[][]): Block => ({ type: 'bullet_list', content: rows.map((r) => ({ type: 'list_item', content: [line(...r)] })) })
const show = (href: string, width?: number): Block => ({ type: 'embed', attrs: { href, ...(width && { width }) } })
const side = (...cols: Block[][]): Block => ({ type: 'columns', content: cols.map((content) => ({ type: 'column', attrs: { width: Math.round(100 / cols.length) }, content })) })

// ── Scribbles ────────────────────────────────────────────────────────────────

const wave = (w: number, h: number, times: number) => Array.from({ length: times * 10 + 1 }, (_, i): [number, number] => [(i / (times * 10)) * w, h / 2 + Math.sin((i / 10) * Math.PI * 2) * (h / 2)])
const ring = (r: number, from = 0.2, turns = 1.06) => Array.from({ length: 33 }, (_, i): [number, number] => { const a = from + (i / 32) * Math.PI * 2 * turns; return [r + Math.cos(a) * (r + i * 0.05), r + Math.sin(a) * (r - i * 0.06)] })
const star = (r: number) => Array.from({ length: 11 }, (_, i): [number, number] => { const a = -Math.PI / 2 + (i / 10) * Math.PI * 2; const k = i % 2 ? r * 0.45 : r; return [r + Math.cos(a) * k, r + Math.sin(a) * k] })

/** From corner to corner, the way a steady hand would. */
const straight = (...at: [number, number][]) => at.flatMap((p, i): [number, number][] => (i ? Array.from({ length: 6 }, (_, k): [number, number] => [at[i - 1][0] + ((p[0] - at[i - 1][0]) * (k + 1)) / 6, at[i - 1][1] + ((p[1] - at[i - 1][1]) * (k + 1)) / 6]) : [p]))

const group = (id: string, name: string, more: Partial<Group> = {}): Group => ({ id, name, hidden: false, locked: false, faded: false, ...more })
const soft = (hue: string) => ({ fill: `${hue}.soft`, fillStyle: 'solid' })

function make(): RiftModule {
  // ── Find out ───────────────────────────────────────────────────────────────
  const said = { group: 'said' }
  const find: RiftModule = {
    ...mod('find', 'Find out', 'yellow', [
      words('t', 0, 0, 'What do people need?', 36),
      words('s', 0, 78, 'What people said', 22, { stroke: 'gray' }),
      { ...note('n1', 0, 120, '“My phone has no signal out there.”', 'yellow', 220, 130), ...said },
      { ...note('n2', 240, 120, '“I only want to know how far it is.”', 'yellow', 220, 130), ...said },
      { ...note('n3', 0, 270, '“The names on the map mean nothing to me.”', 'yellow', 220, 130), ...said },
      { ...note('n4', 240, 270, '“It has to work with cold hands.”', 'yellow', 220, 130), ...said },
      note('do', 0, 450, 'Talk to five people', 'blue', 220, 110),
      doc('heard', 540, 78, 'What we heard', [
        para('Five walks along the coast with five people who do it often.'),
        head('Three things came up every time'),
        items([t('No signal. ', 'strong'), t('The map has to be on the phone already.')], [t('Too much on the screen. ', 'strong'), t('One light, one distance, one direction.')], [t('Cold hands. ', 'strong'), t('Large buttons, and few of them.')]),
        { type: 'blockquote', content: [para('I don’t want a map. I want to know which light that is.')] },
        head('What we do with it'),
        line(t('It became the drawing in '), to('/m/design'), t(' and the first tasks in '), to('/m/build'), t('.')),
      ], { page: 'a1', h: 482 }),
      table('t1', 940, 78, [['How do you find your way?', 'People'], ['Phone', '14'], ['Paper map', '6'], ['By heart', '9'], ['Asking', '3']], [270, 100]),
      chart('c1', 940, 320, 't1', 'How people find their way', 'pie', { w: 370, h: 240 }),
    ]),
    groups: [group('said', 'What people said')],
  }

  // ── Design, with modules in modules ────────────────────────────────────────
  const icons = mod('icons', 'Signs', 'pink', [
    words('t', 0, 0, 'Drawn by hand with P', 26),
    ink('a', 0, 70, star(46), { stroke: 'yellow', ...soft('yellow'), width: 4, closed: true }),
    ink('b', 150, 72, ring(44), { stroke: 'blue', width: 4 }), ink('b2', 175, 104, wave(42, 22, 1), { stroke: 'blue', width: 4 }),
    ink('c', 300, 70, straight([0, 66], [92, 66], [72, 92], [18, 92], [0, 66]), { stroke: 'red', ...soft('red'), width: 4, closed: true }), ink('c2', 300, 70, straight([46, 64], [46, 0], [84, 50], [46, 50]), { stroke: 'red', width: 4 }),
    words('w1', 24, 186, 'Light', 20), words('w2', 172, 186, 'Water', 20), words('w3', 322, 186, 'Boat', 20),
    note('n', 0, 250, 'You are four levels deep. Press Esc to go back up, one level at a time.', 'yellow', 390, 100),
  ])
  const phone = (id: string, x: number, title: string) => [
    box(id, x, 60, 220, 420, '', { width: 3, ...soft('gray') }),
    words(`${id}h`, x + 18, 76, title, 20),
  ]
  const screens = mod('screens', 'Screens', 'purple', [
    words('t', 0, -10, 'Three screens, no more', 32),
    ...phone('p1', 0, 'Map'), image('p1i', 16, 116, 188, 236, 'Lighthouse', 'scene', { crop: [0.62, 0.05, 0.36, 0.72] }), box('p1b', 16, 372, 188, 46, '2.4 km', { ...soft('blue'), size: 22 }), words('p1w', 34, 436, 'North, along the path', 15, { stroke: 'gray' }),
    ...phone('p2', 290, 'Lights'), box('p2a', 306, 116, 188, 56, 'Gull Point', { ...soft('yellow'), size: 19 }), box('p2b', 306, 184, 188, 56, 'Old Harbour', { size: 19 }), box('p2c', 306, 252, 188, 56, 'Seal Rock', { size: 19 }), box('p2d', 306, 320, 188, 56, 'Long Sands', { size: 19 }),
    ...phone('p3', 580, 'No signal'), ink('p3w', 624, 170, wave(130, 34, 2), { stroke: 'gray', width: 4 }), words('p3t', 602, 240, 'You were here\nten minutes ago', 19), box('p3b', 596, 330, 188, 46, 'Still go north', { ...soft('blue'), size: 19 }),
    arrow('x1', 'p1', 'p2', { bend: [0, -46] }), arrow('x2', 'p2', 'p3', { dash: 'dashed' }),
    card(icons, 880, 60, 280, 190), note('n', 880, 300, 'Drawings, pictures and words are all objects, so a screen is quickly sketched.', 'yellow', 280, 130),
  ], [icons])
  const design = mod('design', 'Design', 'blue', [
    words('t', 0, 0, 'What happens when you open it', 36),
    { ...box('open', 0, 120, 190, 80, 'Open the app', soft('green')), type: 'ellipse' },
    { ...box('sig', 290, 80, 200, 160, 'Signal?', soft('yellow')), type: 'diamond' },
    box('near', 610, 60, 220, 80, 'Show the nearest light', soft('blue')),
    box('last', 610, 220, 220, 80, 'Go by the last place', soft('red')),
    box('way', 950, 140, 200, 80, 'Point the way', { fill: 'purple.soft', fillStyle: 'hachure' }),
    arrow('a1', 'open', 'sig'), arrow('a2', 'sig', 'near', { route: 'elbow' }), arrow('a3', 'sig', 'last', { route: 'elbow', dash: 'dashed' }), arrow('a4', 'near', 'way', { bend: [10, -24] }), arrow('a5', 'last', 'way', { bend: [10, 24] }),
    words('yes', 562, 66, 'yes', 18, { stroke: 'gray' }), words('no', 562, 270, 'no', 18, { stroke: 'gray' }),
    card(screens, 0, 370, 330, 220),
    note('col', 390, 370, 'Pick the colours', 'blue', 220, 100),
    words('l', 390, 520, 'Why so few screens? What we heard', 20, { stroke: 'blue', href: '/m/find/o/heard' }),
    words('l2', 390, 558, 'Ctrl and a click follows a link.', 17, { stroke: 'gray' }),
  ], [screens])

  // ── Build ──────────────────────────────────────────────────────────────────
  const build = mod('build', 'Build', 'red', [
    words('t', 0, 0, 'First version', 36),
    words('t1', 0, 78, 'To build', 22, { stroke: 'gray' }), note('map', 0, 120, 'A map that works without signal', 'yellow', 230, 120), note('lights', 0, 290, 'The list of lights', 'yellow', 230, 120), note('lost', 0, 460, 'What to show when signal is lost', 'yellow', 230, 120),
    words('t2', 280, 78, 'To fix', 22, { stroke: 'gray' }), note('bug', 280, 120, 'The map flickers while zooming', 'red', 230, 120),
    words('t3', 280, 290, 'Later', 22, { stroke: 'gray' }), note('later', 280, 332, 'Tides and opening hours', 'gray', 230, 120),
    doc('how', 580, 78, 'How it fits together', [
      para('Short enough to read before the first line of code.'),
      side([head('On the phone'), items([t('The map, cut into tiles')], [t('Every light, with its height and blink')], [t('The last known place')])], [head('On the server'), items([t('New tiles, once a week')], [t('Nothing about who is walking where')])]),
      head('Telling lights apart'),
      line(t('Each has a rhythm of its own. '), t('blink', 'code'), t(' is how many seconds pass between flashes.')),
      { type: 'code_block', attrs: { params: 'ts' }, content: [t('const nearest = (me: Place) =>\n  lights.sort((a, b) => far(me, a) - far(me, b))[0]')] },
      head('The first thing to build'),
      para('This is the task itself, not a copy. Its ring works here too.'),
      show('/m/build/o/map'),
    ], { page: 'a2', h: 502 }),
    table('all', 960, 120, [['Light', 'Height (m)', 'Blink (s)'], ['Gull Point', '31', '5'], ['Old Harbour', '12', '3'], ['Seal Rock', '44', '10'], ['Long Sands', '22', '6'], ['Mill Bay', '18', '4'], ['North Head', '52', '15'], ['Three Sisters', '27', '9'], ['Pilot’s Rest', '15', '2'], ['Far Skerry', '61', '20']], [160, 120, 120], { framed: true, w: 400, h: 230 }),
    words('t4', 960, 78, 'Lights so far (select it and scroll)', 20, { stroke: 'gray' }),
    chart('c1', 960, 380, 'all', 'Height and blink', 'scatter', { w: 400, h: 230, labels: '1' }),
  ])

  // ── Launch ─────────────────────────────────────────────────────────────────
  const launch = mod('launch', 'Launch', 'green', [
    words('t', 0, 0, 'Launch day', 36),
    words('t1', 0, 78, 'Before it goes out', 22, { stroke: 'gray' }),
    list('l', 0, 116, ['Someone else has tried it', 'The words are right', 'It works without signal', 'We know how to go back'], 1, 320),
    note('say', 0, 320, 'Write the news', 'green', 150, 110), note('cut', 170, 320, 'Cut the trailer', 'green', 150, 110),
    image('film', 390, 78, 480, 270, 'Trailer', 'still', { film: 'film' }),
    words('f', 390, 360, 'Click the mark to play it here, or double-click to see it large.', 17, { stroke: 'gray' }),
    doc('words', 940, 78, 'What we say', [
      line(t('Lighthouse tells you which light that is, how far it is, and how to get there. ', 'strong'), t('Without signal, without an account.')),
      { type: 'paragraph', content: [{ type: 'media', attrs: { src: '/api/assets/scene', alt: 'A lighthouse by the sea' } }] },
      head('Who hears it first'),
      items([t('The five people from the first walks')], [t('Everyone on the waiting list')], [t('The harbour offices')]),
      line(t('Before that, everything in this list has to be ticked:')),
      show('/m/launch/o/l'),
    ], { page: 'a3', h: 632 }),
    table('t2', 0, 480, [['Week', 'Waiting'], ['1', '40'], ['2', '95'], ['3', '130'], ['4', '260'], ['5', '410']], [110, 120]),
    chart('c1', 390, 430, 't2', 'People waiting for it', 'area', { w: 480, h: 280 }),
  ])

  // ── What keeps it going ────────────────────────────────────────────────────
  const budget = mod('budget', 'Budget', 'teal', [
    words('t', 0, 0, 'Budget', 36),
    table('t1', 0, 80, [['', 'Planned', 'Spent'], ['Design', '4000', '3600'], ['Building', '9000', '5200'], ['Maps', '1500', '1500'], ['Launch', '2500', '400']], [140, 120, 120]),
    chart('c1', 440, 80, 't1', 'Planned and spent'),
    note('n', 0, 330, 'Change a number, and the chart follows. So does the one in “Start here”.', 'yellow', 380, 90),
  ])
  const team = mod('team', 'Team', 'purple', [
    words('t', 0, 0, 'Who does what', 36),
    table('t1', 0, 80, [['', 'Looks after', 'Ask about'], ['Name', 'Design', 'Screens, words'], ['Name', 'Building', 'The map, the lights'], ['Name', 'Launch', 'Dates, money']], [130, 160, 220]),
    note('n', 0, 290, 'Bring them in with the share button at the top right. They see changes as you make them, and tasks can be given to them.', 'green', 510, 100),
    doc('work', 580, 0, 'How we work', [
      items([t('What needs doing is a task, right where it is drawn.')], [t('We talk about it in its comments, not somewhere else.')], [t('What we decide goes into the list below.')]),
      head('Decided'), show('/m/team/o/dec'),
      line(t('Type '), t('@', 'code'), t(' in a doc to mention someone. They get a notice that leads there.')),
    ], { page: 'a4', h: 390 }),
    table('dec', 940, 80, [['Decision', 'Why'], ['No accounts', 'Nobody asked for one'], ['Three screens', 'Cold hands'], ['Maps on the phone', 'No signal out there']], [190, 230]),
  ])
  const own = { ...mod('own', 'Only for you', 'gray', [
    words('t', 0, 0, 'Not for everyone', 32),
    note('n', 0, 70, 'This module is private. When you share the project, only its owners see this card.', 'gray', 330, 130),
  ]), private: true }

  // ── The canvas it all sits on ──────────────────────────────────────────────
  const start = doc('start', 0, 190, 'Start here', [
    line(t('Lighthouse is a made-up app, planned from the first idea to launch day. '), t('Nothing in here is precious: ', 'strong'), t('change it, break it, or delete what you don’t need and put your own project in its place.')),
    head('Where things are'),
    items(
      [to('/m/find'), t(' has notes in a group, a survey and a pie.')], [to('/m/design'), t(' has a flow, and screens within it, and signs within those.')],
      [to('/m/build'), t(' has the work, and how it fits together.')], [to('/m/launch'), t(' has a checklist, a trailer and the words.')],
      [to('/m/budget'), t(' and '), to('/m/team'), t(' keep it all going.')]),
    head('The plan'),
    line(t('Some things on these canvases are tasks. They are in two plans: '), t('First version', 'strong'), t(', whose sprint started the day you added this, and '), t('Launch week', 'strong'), t(', which waits for its turn. Three of the tasks are yours and the rest belong to nobody yet. Press '), t('Q', 'code'), t(' to see them.')),
    head('Read it like a book'),
    line(t('Press '), t('B', 'code'), t(' for every doc of the project, this one first.')),
    head('What it costs'),
    para('This chart lives in the budget. Here it is only shown, and always up to date.'),
    show('/m/budget/o/c1'),
    head('Make it yours'),
    line(t('Rename it in the path at the top. For the lessons behind each of these, open Settings, Learn.')),
  ], { w: 360, h: 620, page: 'a0' })

  return mod('m', 'Golden template', 'yellow', [
    words('t', 0, -10, 'Lighthouse', 60), ink('u', 4, 70, wave(300, 12, 5), { stroke: 'yellow', width: 5 }),
    words('u1', 0, 104, 'A pocket app for finding your way along the coast. Double-click the page below to begin.', 20, { stroke: 'gray', wrap: true, w: 360, h: 56 }),
    start,
    image('pic', 440, 0, 416, 260, 'Where the idea came from', 'scene'),
    note('goal', 920, 0, 'The goal: nobody gets lost between two lights', 'green', 260, 120), note('risk', 1210, 0, 'The risk: it has to work without signal', 'red', 260, 120), note('idea', 1500, 0, 'Ideas go here', 'yellow', 260, 120),
    list('try', 920, 146, ['Dive into Design with a double-click', 'Press Q for the plan, B for the docs', 'Drag an arrow’s end somewhere else'], 0, 460),
    ink('star', 1580, 160, star(42), { stroke: 'yellow', ...soft('yellow'), width: 3, closed: true }),
    words('r1', 440, 308, 'The way there', 24, { stroke: 'gray' }),
    arrow('x1', 'p:find', 'p:design'), arrow('x2', 'p:design', 'p:build'), arrow('x3', 'p:build', 'p:launch'),
    card(find, 440, 350, 270, 180), card(design, 790, 350, 270, 180), card(build, 1140, 350, 270, 180), card(launch, 1490, 350, 270, 180),
    words('r2', 440, 586, 'What keeps it going', 24, { stroke: 'gray' }),
    card(budget, 440, 630, 270, 180), card(team, 790, 630, 270, 180), card(own, 1140, 630, 270, 180),
    note('n', 1490, 630, 'Everything here is an example. Keep what helps, delete the rest.', 'blue', 270, 180),
  ], [find, design, build, launch, budget, team, own])
}

export const GOLDEN: Template = {
  id: 'golden', title: 'Golden template', icon: 'star', about: 'A whole example project with everything Rift can do in it: modules in modules, docs, tasks, two plans, tables, charts, a picture and a video. To look around in, or to start from.',
  make, media: { scene, still, film },
  plans: [{ name: 'First version', days: 14 }, { name: 'Launch week' }],
  todo: [
    { id: 'talk', in: 'Find out', object: 'do', state: 'done' },
    { id: 'bug', in: 'Build', object: 'bug', due: 2 },
    { id: 'map', in: 'Build', object: 'map', due: 4, after: 'talk', state: 'doing' },
    { id: 'colours', in: 'Design', object: 'col', due: 5, open: true },
    { id: 'lights', in: 'Build', object: 'lights', due: 7, after: 'map', open: true },
    { id: 'lost', in: 'Build', object: 'lost', due: 9, with: 'colours', open: true },
    { id: 'ready', in: 'Launch', object: 'l', due: 12, after: 'lights', open: true },
    { id: 'cut', in: 'Launch', object: 'cut', plan: 1, due: 16, open: true },
    { id: 'say', in: 'Launch', object: 'say', plan: 1, due: 17, after: 'cut', open: true },
    { id: 'launch', in: 'Launch', plan: 1, due: 20, after: 'say', open: true },
  ],
  talk: [{ in: 'Design', object: 'sig', text: 'An example of a comment. Anyone in the module can answer it right here, and Resolve puts it away.' }],
}
