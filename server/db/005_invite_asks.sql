-- People someone would like to have here, waiting for an admin to invite them. Decided ones are
-- kept so whoever asked can see what became of it.
CREATE TABLE invite_ask (
  id         text PRIMARY KEY,
  email      text NOT NULL,
  by_id      text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  note       text NOT NULL DEFAULT '',
  at         timestamptz NOT NULL DEFAULT now(),
  state      text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'invited', 'declined')),
  decided_at timestamptz,
  UNIQUE (email, by_id)
);
CREATE INDEX invite_ask_open ON invite_ask(at) WHERE state = 'open';
-- Whose request an invite came from. The invite then speaks for them, not for the admin.
ALTER TABLE invite ADD COLUMN for_id text;
