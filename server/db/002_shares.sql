-- Sharing asks first: nothing lands on someone's canvas until they accept it.
CREATE TABLE share_request (
  module_id  text NOT NULL REFERENCES module(id) ON DELETE CASCADE,
  user_id    text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  rank       integer NOT NULL CHECK (rank BETWEEN 1 AND 4),
  can_delete boolean NOT NULL DEFAULT false,
  can_manage boolean NOT NULL DEFAULT false,
  by         text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (module_id, user_id)
);
CREATE INDEX share_request_user ON share_request(user_id);

-- People whose shares are accepted without asking, always or until a given time.
CREATE TABLE share_trust (
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  -- A person's id, or '*' for everyone.
  from_id text NOT NULL,
  until   timestamptz,
  PRIMARY KEY (user_id, from_id)
);

-- Top-level modules someone can open but doesn't want on their canvas.
CREATE TABLE shelf (
  user_id   text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  module_id text NOT NULL REFERENCES module(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, module_id)
);

-- A page in the app that a notice leads to.
ALTER TABLE notice ADD COLUMN link text;
