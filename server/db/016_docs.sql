-- Which Riftdocs there are and where, so the Docs view can list them without opening every
-- module. Kept up to date from what is on each canvas; the text itself lives there.
CREATE TABLE doc_page (
  module_id  text NOT NULL REFERENCES module(id) ON DELETE CASCADE,
  object_id  text NOT NULL,
  title      text NOT NULL,
  -- How it starts, for the list.
  words      text NOT NULL,
  -- Where somebody dragged it to. Empty: in the order they were made.
  page       text NOT NULL DEFAULT '',
  made_at    timestamptz NOT NULL DEFAULT now(),
  changed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (module_id, object_id)
);
