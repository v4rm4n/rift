# Running Rift

From a first try on your own machine to a server for a whole team.

## On your own machine

You need Docker with Compose.

```sh
cp .env.example .env      # then set POSTGRES_PASSWORD
docker compose up -d --build
docker compose logs app   # shows the first admin's password if you didn't set one
```

Open http://localhost:3000.

## On a server

The best path is a subdomain of its own, over https on 443. Which way depends on what already listens on ports 80 and 443 there.

**Nothing yet: use the Caddy that comes with Rift.** Point the subdomain at the machine, open ports 80 and 443, set `RIFT_DOMAIN` in `.env`, then:

```sh
docker compose --profile prod up -d --build
```

Caddy gets the certificate and renews it, serves https on 443 and sends port 80 there. Only Caddy is reachable from outside, not the app or the database.

**A Caddy of your own: put Rift behind it.** Set `RIFT_DOMAIN` in `.env` all the same, since that is how Rift knows its own address, and leave the profile out:

```sh
docker compose up -d --build
```

Then add this to your Caddyfile. Live connections and client addresses need nothing extra.

```
userift.example.com {
	reverse_proxy 127.0.0.1:3000
}
```

If your Caddy runs in Docker itself, `127.0.0.1` is its own container. Put both on one Docker network and use `reverse_proxy app:3000`.

**No domain yet:** leave `RIFT_DOMAIN` empty and use the first command. Rift is then on port 80 over plain http, for every machine that can reach this one. Nothing is encrypted on the way, so keep that to a network you trust.

When the address changes, people have to sign in once more.

## Sign in with Google

Optional, and off until you fill in its keys. `.env.example` has the template: where to click, the exact redirect address to register, and an example of every value.

1. Register Rift in Google Auth Platform, then copy `client_id` and `client_secret` from the `client_secret.json` it gives you into `.env`. Rift doesn't read the file itself.
2. Set `RIFT_GOOGLE_DOMAINS` to your Google Workspace domain to let everyone there join by themselves. Leave it empty and only people an admin has invited or added get in.
3. Run the same `up` command again.

With `RIFT_DOMAIN` set it works the same behind Rift's Caddy and behind your own. Google allows plain http only for localhost. So without a domain the button shows only when you open Rift at `http://localhost` on the machine itself. It appears for everyone once `RIFT_DOMAIN` is set.

- Someone who already has an account with that address gets into that same account.
- Joining is decided by the Workspace Google says the account belongs to, not by the ending of its address.
- Google is only asked who someone is, and Rift doesn't keep its tokens.
- When someone leaves, deactivate them under Settings, People.
- Email and password keep working next to it, so an admin can always get in.

## GitLab

Optional, and off until `.env` has a key. Once it is on, owners can connect GitLab projects to their modules, and tasks follow the code. It works with gitlab.com and with a GitLab of your own. [What it does](guide.md#gitlab).

Everything about it is under Settings, Integrations, GitLab. While it is off, admins find these same steps there, with a key ready to copy.

**1. Turn it on, once for the whole Rift.** You make the key for this yourself; it isn't something GitLab hands out. Make one with `openssl rand -hex 32` and put it in `.env`:

```
RIFT_GITLAB_KEY=5f0c8a1b7d3e4f2a9b6c1d8e7f0a3b2c5d4e6f7a8b9c0d1e2f3a4b5c6d7e8f90
RIFT_GITLAB_URL=https://gitlab.example.com
```

The first line is an example, so use the one you made. Leave `RIFT_GITLAB_URL` empty for gitlab.com. Then run the same `up` command again. The log says `GitLab is on`.

**2. Make an access token in GitLab, for each project.** Say the project is `acme/website`. Open it in GitLab, then Settings, Access tokens, Add new token:

| Field | Value |
|---|---|
| Name | `Rift` |
| Expiration date | up to a year from now |
| Role | Maintainer |
| Scope | `api` |

On the free plan of gitlab.com projects don't offer this. Make a personal token there instead, under your profile picture, Edit profile, Access tokens, with the scope `api`. It can do what you can do in every project, so an account used only for this, with the role Maintainer in only the projects you connect, is safer.

**3. Connect it in Rift.** Under Settings, Integrations, GitLab, choose *Connect a project*. Pick one of the modules you own, enter `acme/website` and the token, and confirm that everyone in the module may see what comes from it.

**4. Everyone says who they are in GitLab,** on that same page, such as `asha.rao`. Without it all works except that reviews don't reach their queue.

Good to know:

- With `RIFT_DOMAIN` set, Rift adds a webhook to the project by itself and news arrives within seconds. If GitLab can't reach Rift, as on localhost, or the token may only read (`read_api`, role Reporter), Rift asks once a minute instead. A read-only token can't make branches.
- A GitLab of your own refuses webhooks to addresses in its own network until an admin allows it, under Admin, Settings, Network, Outbound requests. Until then tasks are still brought up to date every ten minutes, and *Check now* does it at once.
- If its certificate comes from a company authority, Node has to know that one: mount the file into the `app` container and set `NODE_EXTRA_CA_CERTS` to where it is.
- Tokens are encrypted with `RIFT_GITLAB_KEY`, which is only in `.env`, and never leave the server again except to that GitLab. Keep the key with your backups. If it is lost or changed, connect the projects again; nothing else is affected.
- A token runs out on its date. Whoever connected the project gets a notice, and *New token* takes the next one.

## Invite people

Under Settings, People, an admin pastes one or many addresses. Each person gets a link of their own that works once and lasts 7 days, and joins with Google or by picking a password. An invite also lets in someone from outside `RIFT_GOOGLE_DOMAINS`.

To have Rift email the links, fill in the `RIFT_SMTP_` settings. `.env.example` shows them for Google Workspace, and any other mail server works too. **Send a test** in Settings, People tries them out and shows the mail server's own answer. Without them you copy the links and pass them on yourself.

Anyone else with an account asks under Settings, Invite people. Their requests wait for the admins under Settings, People, to approve or decline one by one or all at once. The invite then goes out in the name of whoever asked.

## Limits and accounts

Everything here is under Settings, for admins.

- **Limits**: space, modules, public links, and the size of one picture and one video, for everyone and then for single people where they differ. Until you set something, each person has 2 GB, a picture can be 10 MB and a video 50 MB, and modules and links aren't limited. A limit stops new pictures, videos, modules, copies, saved versions and links. It never stops drawing, and never deletes anything, so someone who is over it already keeps everything. To keep videos out, limit them to 0. No limit on videos means up to 2 GB each. There is also a limit on how many people can have an account.
- What people use is measured every hour. Admins see amounts, never which modules they are made of. Everyone sees their own under Profile. A picture or video taken off every canvas gives its room back after a week, unless a saved version still shows it.
- **Monitoring**: the activity log can keep everything or only accounts and sign-in trouble, for as many days as you like. Repeats are one line with a count. Compose keeps at most 30 MB of output for each container.
- **Teams** are there but asleep. `RIFT_TEAMS=on` adds an Accounts page with teams, seats, limits per team and one price per person for teams and individuals. Signing up without an invite and taking payments are not built.

Rift runs as one server process with one database. Give that machine more memory and cores before anything else; running several copies side by side isn't possible yet, because live documents are kept in one of them.

## Update, back up, restore

```sh
# Update: get the new code, then run the same "up" command again. The database updates itself on start.

# Everything lives in the database, pictures and videos included.
docker compose exec -T db pg_dump -U rift -Fc rift > rift.dump

# Restore, replacing what is there now.
docker compose stop app
docker compose exec -T db pg_restore -U rift -d rift --clean --if-exists < rift.dump
docker compose start app
```
