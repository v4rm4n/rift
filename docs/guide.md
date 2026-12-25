# Using Rift

Everything Rift does, part by part. The lessons under Settings, Learn cover the same ground by doing it.

## Tables, charts and checklists

They sit behind the last button of the toolbar, or X.

- A table starts from a small grid picker. Rest the pointer on it for the bars that add rows and columns. Select it for the grips: click one to make a row or column bold, move or delete it, and drag the lines to resize. Several people can fill in different cells at once. Cells pasted from a spreadsheet, and .csv files dropped on the canvas, become tables.
- Shift A arranges what is selected: connected things along their arrows, the rest in a grid. Groups, modules and frames move as one piece, nothing changes its size, and what isn't selected stays where it is and uncovered.
- A frame gives a table or checklist a fixed size. What doesn't fit scrolls while it is selected, and a bold first row or column stays in view. Without a frame it shows everything.
- A chart follows a table on the same canvas, or keeps numbers of its own. The first column names the points and every other column with numbers is a series; the panel changes that. If its table is deleted, or it goes to another module alone, it keeps the last numbers.
- Every checklist item keeps its own id for as long as it exists.

## Riftdoc

A Riftdoc is a page that lies on the canvas like any other object. W makes one, or the last button of the toolbar. A `.md` file dropped on the canvas becomes one too.

- Opening it puts it beside the canvas. Drag the line between them, cover the canvas with it, or press Esc to go back a step. On a phone it always covers the canvas. On the canvas itself it shows what is on the page.
- *Write* is the way it opens: it looks as it will be read. Type `/` for headings, lists, checklists, tables, charts, tasks, pictures, videos, columns, quotes, code, other docs and anything else from Rift. *Markdown* shows the same doc as CommonMark to edit, and *Read* only shows it. Several people can write at once, each in the way they like.
- Drag something from the canvas, or a module from the tree, into the text and it becomes a link to it. Hold Shift as you let go and the thing itself is shown. Rest the mouse on either to turn one into the other. A link never gives anybody access: it goes by the current name of what it leads to, and people who can't open that see “Something you can't open”. The name isn't stored in the doc.
- Type `@` to mention someone who can open the module. They get a notice that leads to that spot.
- Point at a block for its handles: the plus adds something below, the dots move it or open its menu.
- Tables, checklists, charts and tasks in a doc are the ones on the canvas, not copies: fill them in on either side. New ones are put beside the doc. A table or `- [ ]` list written or pasted as Markdown becomes one of these.
- Columns belong to Riftdoc. Pick them from the `/` menu, or drag a block by its dots to the side of another. The line between columns, and the edge of pictures and Rift elements, can be dragged. In Markdown, columns are comments and widths are in braces, so other programs just show the text.
- *Download as Markdown* writes tables and checklists out in full. Pictures and videos stay on this server and only open for people who can open the doc.
- *Docs*, or B, lists the docs of the module you are in, and those of nested modules as chapters. Drag them into order, and *Read as a book* goes through them one after another. Only docs in modules you can open are in it.

## Pictures and videos

Drop, paste or pick them, on the canvas or in a Riftdoc. Pictures, GIFs, MP4, WebM and MOV work.

- Double-click a picture to see it large: scroll or pinch to zoom, drag to move, arrow keys for the next one. C crops. Only a note of the visible part is stored, so *Uncrop* always brings back the rest.
- A video plays where it is, also while you move around the canvas, or large. Both go on from the same spot. Hovering over the bar shows what is there. Speed, single frames, picture in picture and full screen have keys, listed under `?`.
- A picture over the size limit is made smaller on its way in. A video isn't converted: Rift has no encoder, which keeps it light. MP4 with H.264 plays in every browser. One that yours can't play is refused before it is sent.
- Videos are kept in the database in pieces of 1 MB and sent piece by piece, so jumping ahead is quick and a large one takes no more memory than a small one. Uploads stop before the disk is full.
- If another web server stands in front of Rift, it has to let uploads of that size through. Caddy does. For nginx, set `client_max_body_size`.
- A `.rift` file takes videos along up to 100 MB in all, and says which ones it left out.

## Names

New modules, docs, plans, groups, focus groups and tasks without words start with a pet name such as *Plucky Otter*, one that nothing beside it has. Type to replace it.

## Rift Sprints

Rift Sprints are a modern general purpose workflow for individuals and teams: tasks on the canvas, the plan they add up to, the talk about them and the record of it all, in one place.

Anything on a canvas can be a task: select it and press Shift T, or use *Make it a task* in its menu. That works for shapes, notes, tables, single checklist items and whole modules. The tasks of a module and everything nested in it are what is planned there. There is nothing to set up.

- A *plan* groups tasks under a name, and a module can have as many as you like. The same note can be a task in several plans, each with its own person, date and state, so a drawing can be planned again later. While one plan is in view, the canvas shows only its tasks and new ones go into it. A plan reaches its own module and everything nested in it. Tasks can also be in no plan, and *Plans* offers to make a plan of those.
- A *sprint* is a plan carried out from one day to another. A plan has one running sprint at a time, and what is added to the plan joins it. When it is finished its tasks stay in the record as they were. What wasn't done goes back into the plan, if you want. *Run it again* starts a new sprint with everything an earlier one had: nothing done yet, the same people, the dates moved along.

- A task has one person, an optional date, a state (not started, in progress, done) and steps. Give it to several people and each gets a step of their own. A checklist that is a task has its items as steps, and ticking one finishes that step.
- Tasks can be linked. *Pick tasks to link* lets you move through the canvas and its levels and click them, until you press Done; *Find by name* does the same from a list. Linked tasks have to be inside the same top module, because that is as far as sharing carries. A link may say that one *comes first*: then the other shows what it follows, its person hears when their turn comes, and moving a date offers to move what comes after it along, showing the new dates first.
- A task's card holds the conversation about it, the same one as the comment pin on the canvas. Whoever has the task and whoever follows it hears about new comments.
- Q opens your queue and this module's plan beside the canvas, Shift Q all of it: your queue, the tasks with filters and saved views, the plans with their sprints, every conversation, and the record. Drag a task onto a day to set its date, or within your queue to order it. That order is only yours, and what others give you waits on top until you take it in.
- The calendar shows a day, a week, a month, a year or ten years. Click its title to look wider, click something in it to look closer. The plan and the record share it.
- The record keeps what was given to whom, when and by whom, and every change after that. Entries are added and never changed, the database refuses that. Under *Record* any past period or sprint shows what was planned, how it ended up, and what happened.
- *Tidy up* in the record deletes finished sprints, tasks that are over and single lines, one or many at a time. That takes the right to delete in their module, so its owners and the maintainers they allow. Tasks, plans and the canvas stay as they are. What was deleted waits under Settings, Trash until someone restores it or deletes it for good.
- Contributors and up make, give and move tasks. Everyone else who can open the module can look. You only ever see plans of modules you can open.
- Rift tells you when you are given something, when it is your turn, a day before a date and once it has passed. *Your day by email* under Settings, Profile sends the day's list in the morning. It is off until you switch it on, and needs email to be set up.
- Snapshots, copies and `.rift` files carry the drawing and leave the plan behind.

## GitLab

Where a project is connected, its tasks say where their code is. Everywhere else nothing changes.

- A connection counts for the module it was made in and everything nested there. A nested module can have connections of its own, and then only those count in it. One module can have several projects.
- Every task has a number. Whatever has it in its name belongs to the task: a branch such as `rift-142-login-page`, a merge request with `rift-142` in its title or branch, or a commit straight on the main branch with `rift-142` in its message. *Create branch* in the task's card makes one that fits. Rift leaves a link to the task in each merge request, unless you switch that off when connecting.
- The first push, or a merge request, puts a task that wasn't started in progress. Merging finishes it once no other merge request is open for it. If it has steps that aren't done, the merge finishes the step of whoever wrote it, if they have exactly one, and otherwise only shows.
- What a person sets later than something happened in GitLab stays. Closing a merge request changes no state, and neither does anything from a fork.
- The mark under a task on the canvas says *Being written*, *Draft*, *In review*, *Changes asked*, *Approved*, *Checks failed* or *Merged*. The card of a connected module sums up what is in review and what failed. The path at the top shows which project counts where you are.
- When someone asks you to review, you get a notice, and the task is on top of your queue under *To review* until you have looked at it. The one that has waited longest comes first.
- When a pipeline fails, only whoever has the task gets a notice, once for each pipeline.
- What GitLab did is in the task's history under its own name. The record of a finished sprint lists what was merged. Unfinished tasks that go on after a sprint keep their number and their branch.
- Everyone who can open the module sees all this. Guests with a public link see none of it. Your username in GitLab only decides whose queue a review goes to: it gives nobody access or a task.
- Issues in GitLab are left alone: Rift neither reads nor changes them.

## Learn and templates

- *Learn*, under Settings, holds seventeen short lessons, and one more where GitLab is on. Each covers one ability in three to seven steps, in any order. Rift never opens one by itself.
- A lesson happens on a practice module: a real module, visible to you alone and kept off your canvas. It ticks steps off by looking at what is on the canvas. Delete the practice when you are done, or keep it as any other module.
- Six templates, *Golden template*, *Sprint*, *Project*, *Meetings*, *Budget* and *Handbook*, are in the same place and behind the last button of the toolbar. Adding one makes a copy of your own. *Sprint*, *Project* and *Meetings* come with tasks, dated from the day you add them, and *Sprint* with a plan whose first sprint starts that day.
- *Golden template* is a whole example project with every part of Rift in it: modules four levels deep, docs, tables, charts, a picture, a video, comments, a private module, and tasks in two plans, one with a sprint that has begun. Three of its tasks are yours and the rest are nobody's, so it doesn't fill anyone's queue. An empty home offers it too, as *Start with an example project*. Where videos are switched off or limited to less, it comes without its video.

## Who can do what

| Role | Can |
|---|---|
| Owner | Everything. A module can have several owners, and none can remove another. |
| Maintainer | Edit, rename, restyle. Deleting and managing people are extras an owner can add. |
| Contributor | Draw, add modules inside, take snapshots. |
| Spectator | Look around. |

- Roles carry down into nested modules, never up. Whoever makes a module inside someone else's owns that module and what is below it.
- Sharing asks first. A module you share waits as a request until the other person accepts, and only then reaches their canvas. When accepting, they can let you add modules without asking, for a day, a week, a month or always.
- Being able to open a module and having it on your canvas are separate. Take any top-level module off your canvas and nobody else notices; it stays under Settings, Modules and sharing, and comes back to the same spot. Modules opened through a public link start off the canvas.
- Nested modules are as visible as their parent, unless marked private.
- A public link lets guests in without an account. They get a pet name each and can look, or draw if you allow it.
- A snapshot is a personal, linked copy. Sync brings in the latest, Contribute offers your changes back. It stays yours if the original is deleted.
- Contributors and above can comment on any object or module, reply and resolve, even where they can't edit the drawing. Everyone who can open the module can read along. A comment on a module's card belongs to that module, so it shows wherever the card is.
- Anyone can hide a conversation, or all of them at once (Shift C), for themselves. A hidden one no longer notifies them, and stays in the Comments list under Hidden.
- An object can hold one link: to a web address, a module, or an object. Links never grant access. One to an object that has moved still finds it; one to something the reader can't open says only that.
- When you link to something that people here can't open, from a doc, an object or a task, Rift says who. That doesn't stop you. *Put a copy here* copies that one thing beside the link and leads there instead; the copy no longer follows the original. Whole modules are never copied this way. The bar on a link in a doc, and the link window of an object, show who is left out later on too.
- Whoever meets such a link can ask for access. The owners of the place find the request under Settings, Modules and sharing: who asks, and which module the link is in if they can open that one too. They pick a role or decline. The person asking gets the same answer whether or not there is anything behind the link, and hears no name until they are let in. After a no, asking for the same place again has to wait a week. Requests nobody answers go away after 30 days.
- Moving a module keeps its owners, and everyone else's access follows the new place. If that lets someone in or shuts someone out, Rift names them before anything moves.
- Admins manage accounts, not modules. They can't open, list, take or hand over anyone's modules. To hand one over yourself, add a co-owner and step down.
- When an account is deactivated, modules with another active owner stay with them, and ones nested in other people's space go to the owners of that space. The rest goes to the person chosen under Settings, Profile. With nobody chosen it disappears for everyone, comes back if the account does within 30 days, and is deleted after that. Someone who returns also becomes an owner again of what others took over.
- Resetting a password emails the person a link that the admin never sees. Without email the admin gets a temporary password to pass on, and until the person has used it, so could the admin. Set up email if that matters to you.
