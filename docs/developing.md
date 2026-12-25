# Working on Rift

Node 22.18 or newer, and PostgreSQL. The server runs its TypeScript directly, without a build step.

```sh
npm install
export DATABASE_URL=postgres://rift:rift@localhost:5432/rift
npm run dev:server        # API and live sync on :3000
npm run dev               # client on :5173, reloads as you edit

npm run check             # types
npm test                  # server, uses the database in TEST_DATABASE_URL (rift_test)
npm run build && npm run test:e2e   # browser, uses TEST_E2E_DATABASE_URL (rift_e2e)
```

## The demo

```sh
npm run build:demo -- --base=/rift/   # into dist-demo, for a site that serves it under /rift/
npm run test:demo                     # browser, on what was just built. Needs no database
```

The demo is a static site. It has no version of its own of anything: `/server` runs unchanged in a worker, on PostgreSQL compiled for browsers ([PGlite](https://pglite.dev)), and `vite.demo.config.ts` swaps in what it can't have there. The page's `fetch` and `WebSocket` lead to that worker. Data is in the browser's IndexedDB. What makes no sense without other people is refused in `client/src/demo/server/refused.ts`, and marked with `NeedsServer` where it would be on the page.

`.github/workflows/demo.yml` puts it on GitHub Pages with every push to `main`. In a new repository, first choose *GitHub Actions* as the source under Settings, Pages.

## What is where

| Folder | What is in it |
|---|---|
| `shared/model.ts` | What an object, a module and a `.rift` file are. Both sides use it. |
| `client/src/engine` | The canvas: drawing, hit tests, text, pictures, the live document. No React. |
| `client/src/lib/media.ts`, `client/src/ui/Viewer.tsx`, `Player.tsx` | Uploads, the picture viewer and the video player. |
| `client/src/engine/table.ts`, `chart.ts` | Tables, checklists and charts. Charts load when one is first on screen. |
| `client/src/doc` | Riftdoc: the editor, Markdown, and Rift elements inside a doc. Fetched when first used. |
| `client/src/ui`, `screens` | Panels and pages in React. |
| `client/src/learn` | The lessons and templates, as data. Fetched when first used. `golden.ts` is the golden template. |
| `client/src/demo` | The demo: the server's stand-ins for Node, Fastify and `pg`, and how the page reaches it. |
| `client/src/lib` | Session, module tree, sync, preferences. |
| `server/oauth.ts` | Signing in with Google, and who may join that way. |
| `server/invites.ts`, `mail.ts` | Inviting people, and sending email. |
| `server/assets.ts` | Pictures and videos: taking them in, and sending them in pieces. |
| `server/access.ts` | Every rule about who may do what. |
| `server/shares.ts` | Share requests, trusted people, and what is off someone's canvas. |
| `server/comments.ts` | Comments, replies and who hears about them. |
| `server/tasks.ts`, `bins.ts` | Tasks, their record and how it is tidied, queues and reminders. |
| `server/gitlab.ts`, `client/src/lib/git.ts`, `client/src/ui/Git.tsx`, `client/src/screens/Integrations.tsx` | GitLab: connections, what it does to tasks, and how that shows. `test/gitlab.ts` stands in for it in tests. |
| `server/knocks.ts` | Links into places not everyone can open: who is left out, and asking to be let in. |
| `shared/shapes.ts` | Turns the custom shapes of beta 8 into ordinary objects. |
| `server/storage.ts`, `metrics.ts` | What the Monitoring page shows, and the activity log. |
| `server/limits.ts`, `controls.ts` | What people may use and do use, and other settings for admins. |
| `server/teams.ts` | Teams and seats, off unless `RIFT_TEAMS=on`. |
| `shared/body.ts`, `live.ts` | What the text of a Riftdoc may hold, and how it is written together. |
| `server/docs.ts` | Live sync. |
| `server/pages.ts` | The list behind the Docs view. |
| `server/db` | The database, one numbered file per change. |
| `server/history.ts` | Versions, snapshots, sync and merge. |

Third-party font: Excalifont, see [`client/public/fonts/NOTICE.txt`](../client/public/fonts/NOTICE.txt).
