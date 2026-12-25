<div align="center">

<img src="client/public/icon.svg" width="88" alt="">

# Rift

**A 2D multiplayer modular layer canvas with sprints.**

Draw it, turn it into a module, dive in and keep going.<br>
What needs doing becomes a task right where you drew it.

[Live demo](https://v4rm4n.github.io/rift/) · [Run it](#run-it) · [What it does](#what-it-does) · [Guide](docs/guide.md) · [Server setup](docs/running.md) · [Develop](docs/developing.md)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/canvas-dark.webp">
  <img src="docs/images/canvas.webp" alt="A Rift canvas with notes, a picture, a page and seven modules joined by arrows. Two other people’s cursors are on it.">
</picture>

## Try it

**[Open the demo](https://v4rm4n.github.io/rift/)**. There is nothing to install and no account. It is all of Rift in one browser tab, with its server and database in there too, and what you make stays in your browser. Working together live, sharing, email and GitLab need a server, and the demo says so where they would be.

## Why Rift

Whiteboards get crowded, and the plan ends up in another tool. In Rift anything on a canvas can become a **module**, which is a canvas of its own, with more modules in it, as deep as you like. Notes, drawings, docs, tables and tasks all live in the same place, and everyone in a module sees the same thing live.

## What it does

**Canvases inside canvases.** Double-click a module or just zoom in to dive, press Esc to come back up. Shapes, connectors, freehand, notes, pictures and videos, all with a hand-drawn look. Move things between levels by dragging them there.

![A flow chart with an open module below it that shows its own canvas in miniature](docs/images/flow.webp)

**Pages next to the drawing.** A Riftdoc is a page on the canvas that opens beside it. Write it richly or as Markdown, and put live tables, charts and tasks from any canvas in it. All the docs of a module read like a book.

![A page open beside the canvas, with a picture, a list and a live checklist](docs/images/riftdoc.webp)

**Plans and sprints without the ceremony.** Select anything and press Shift T: it is a task, with a person, a date, steps and a conversation. Tasks add up to plans, plans run as sprints, and the record keeps what was given to whom and when.

![The list of tasks for a week, each with its date, its module and what it comes after](docs/images/sprints.webp)

**Tables and charts that follow each other.** Change a number and every chart of it changes, on the canvas and in docs. Six themes, three light and three dark.

![A launch checklist, a video, a table with an area chart, and a page, in a dark theme](docs/images/launch.webp)

And also:

- **Sharing you can reason about.** Four roles that carry down into nested modules, private modules, public links for guests, and nobody gets a module on their canvas without accepting it. Admins manage accounts and can't open other people's modules.
- **Live together.** Cursors, a laser pointer, comments on anything, and per-person undo.
- **Safe to experiment.** Saved versions, and snapshots: a private copy you work on alone and offer back.
- **GitLab, if you want it.** Branches and merge requests move the tasks they belong to.
- **Yours.** One server, one PostgreSQL database, `.rift` files to export and import.

## Run it

You need Docker with Compose.

```sh
cp .env.example .env      # then set POSTGRES_PASSWORD
docker compose up -d --build
docker compose logs app   # shows the first admin's password if you didn't set one
```

Open http://localhost:3000, sign in, and choose *Start with an example project*. It adds the one in the pictures above, for you to take apart.

Putting it on a server with https, Google sign-in, email invites, GitLab, limits, backups and updates are in [Running Rift](docs/running.md).

## Learn more

| | |
|---|---|
| [Using Rift](docs/guide.md) | Everything it does, part by part, and who can do what |
| [Running Rift](docs/running.md) | Servers, sign-in, invites, limits, updates and backups |
| [Working on Rift](docs/developing.md) | Setting up, tests, and what is where in the code |
| [Contributing](CONTRIBUTING.md) | Bugs, ideas and pull requests |

In the app, press `?` for every shortcut. Settings, Learn has short lessons to try things in.

## Built with

TypeScript from end to end: React and Vite around a canvas engine of our own, Yjs and Hocuspocus for working together, Fastify and PostgreSQL on the server, Better Auth for accounts. Drawing leans on Rough.js and perfect-freehand, and the handwriting is [Excalifont](client/public/fonts/NOTICE.txt).

## Licence

Rift is free software under the [GNU Affero General Public License, version 3](LICENSE). Use it, change it and share it. If you let others use a changed Rift, over a network too, offer them its source: `RIFT_SOURCE_URL` in `.env` sets the link that Rift shows them. The fonts and logos in it have [licences](client/public/fonts/NOTICE.txt) [of their own](client/public/logos.txt).

Version 1.1.0-beta.4.
