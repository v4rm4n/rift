CREATE TABLE module (
  id          text PRIMARY KEY,
  -- 'home' is a person's own modules space; it only ever has one member.
  kind        text NOT NULL DEFAULT 'module' CHECK (kind IN ('module', 'home')),
  parent_id   text REFERENCES module(id) ON DELETE CASCADE,
  title       text NOT NULL DEFAULT 'Untitled',
  color       text NOT NULL DEFAULT 'blue',
  -- Private: of the people above it, only the owners get in.
  private     boolean NOT NULL DEFAULT false,
  -- A private module's card, and the connectors attached to it, on its parent's
  -- canvas. Kept here instead of in the parent's document, because everything in
  -- that document reaches everyone who can open the parent.
  place       jsonb,
  -- Contributors work in snapshots and send changes for review.
  review_first boolean NOT NULL DEFAULT false,
  no_snapshots boolean NOT NULL DEFAULT false,
  -- For snapshots: the module this was taken from, and the original's content the
  -- last time the two were in step (the merge base).
  origin_id   text REFERENCES module(id) ON DELETE SET NULL,
  base        jsonb,
  -- A credit only. Ownership lives in `member`.
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  doc         bytea,
  objects     integer NOT NULL DEFAULT 0,
  link_token  text UNIQUE,
  link_rank   integer CHECK (link_rank BETWEEN 1 AND 2)
);
CREATE INDEX module_parent ON module(parent_id);
CREATE INDEX module_origin ON module(origin_id);

-- Named points on a module's timeline.
CREATE TABLE version (
  id        text PRIMARY KEY,
  module_id text NOT NULL REFERENCES module(id) ON DELETE CASCADE,
  name      text NOT NULL,
  auto      boolean NOT NULL DEFAULT false,
  by        text,
  at        timestamptz NOT NULL DEFAULT now(),
  content   jsonb NOT NULL
);
CREATE INDEX version_module ON version(module_id, at);

-- Changes from a snapshot, offered back to the module it came from.
CREATE TABLE proposal (
  id        text PRIMARY KEY,
  origin_id text NOT NULL REFERENCES module(id) ON DELETE CASCADE,
  source_id text REFERENCES module(id) ON DELETE SET NULL,
  by        text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  note      text NOT NULL,
  at        timestamptz NOT NULL DEFAULT now(),
  state     text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'merged', 'declined', 'withdrawn')),
  decided_by text,
  decided_at timestamptz,
  bundle    jsonb NOT NULL
);
CREATE INDEX proposal_origin ON proposal(origin_id) WHERE state = 'open';

CREATE TABLE member (
  module_id text NOT NULL REFERENCES module(id) ON DELETE CASCADE,
  user_id   text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  -- 1 spectator, 2 contributor, 3 maintainer, 4 owner. A nested module without
  -- owners of its own belongs to the owners of its parent.
  rank      integer NOT NULL CHECK (rank BETWEEN 1 AND 4),
  -- Extras an owner can hand to a maintainer.
  can_delete boolean NOT NULL DEFAULT false,
  can_manage boolean NOT NULL DEFAULT false,
  PRIMARY KEY (module_id, user_id)
);
CREATE INDEX member_user ON member(user_id);

CREATE TABLE guest (
  id          text PRIMARY KEY,
  secret_hash text NOT NULL,
  -- UNIQUE is what makes pet names collision-free.
  name        text NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  seen_at     timestamptz NOT NULL DEFAULT now()
);

-- Who has opened which link. Only counts while the module still has that token.
CREATE TABLE link_grant (
  subject   text NOT NULL,
  module_id text NOT NULL REFERENCES module(id) ON DELETE CASCADE,
  token     text NOT NULL,
  PRIMARY KEY (subject, module_id)
);

CREATE TABLE asset (
  id         text PRIMARY KEY,
  mime       text NOT NULL,
  size       integer NOT NULL,
  data       bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE asset ALTER COLUMN data SET STORAGE EXTERNAL;
CREATE TABLE asset_use (
  asset_id  text NOT NULL REFERENCES asset(id) ON DELETE CASCADE,
  module_id text NOT NULL REFERENCES module(id) ON DELETE CASCADE,
  PRIMARY KEY (asset_id, module_id)
);

-- Things a person should hear about, kept until they have seen them.
CREATE TABLE notice (
  id      bigserial PRIMARY KEY,
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  at      timestamptz NOT NULL DEFAULT now(),
  text    text NOT NULL,
  module_id text
);

CREATE TABLE prefs (
  user_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  data    jsonb NOT NULL
);

CREATE TABLE focus_group (
  id      text PRIMARY KEY,
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  name    text NOT NULL,
  modules text[] NOT NULL
);

CREATE TABLE event (
  id        bigserial PRIMARY KEY,
  at        timestamptz NOT NULL DEFAULT now(),
  kind      text NOT NULL,
  subject   text,
  module_id text,
  detail    text
);
CREATE INDEX event_at ON event(at);
