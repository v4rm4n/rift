-- Conversations about an object, or about a whole module when object_id is null.
-- The first comment is the conversation; replies point at it.
CREATE TABLE comment (
  id        text PRIMARY KEY,
  module_id text NOT NULL REFERENCES module(id) ON DELETE CASCADE,
  object_id text,
  thread_id text REFERENCES comment(id) ON DELETE CASCADE,
  -- A person or a guest. Guests are forgotten after a while, so their name is kept here.
  by_id     text NOT NULL,
  by_name   text NOT NULL,
  text      text NOT NULL,
  at        timestamptz NOT NULL DEFAULT now(),
  edited_at timestamptz,
  -- Only on the first comment.
  resolved_at timestamptz,
  resolved_by text
);
CREATE INDEX comment_module ON comment(module_id) WHERE thread_id IS NULL;
CREATE INDEX comment_thread ON comment(thread_id);
