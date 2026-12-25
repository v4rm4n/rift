-- Someone met a link to a place they can't open and would like to be let in.
CREATE TABLE knock (
  user_id     text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  -- What they saw: the address of the link, or the id of a linked task. It is all they are ever told back.
  ref         text NOT NULL,
  -- Where it leads. Empty when there is no such place, which looks no different to whoever asks.
  module_id   text,
  -- The module they met it in, if it wasn't their own home.
  from_id     text,
  note        text NOT NULL DEFAULT '',
  at          timestamptz NOT NULL DEFAULT now(),
  declined_at timestamptz,
  PRIMARY KEY (user_id, ref)
);
CREATE INDEX knock_module ON knock(module_id);
