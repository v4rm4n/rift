-- A task is something on a canvas that somebody has to finish: an object, one item of a
-- checklist, or a whole module (object_id null). Steps hang under a task and may, but
-- need not, have an object of their own.
CREATE TABLE task (
  id        text PRIMARY KEY,
  module_id text NOT NULL REFERENCES module(id) ON DELETE CASCADE,
  object_id text,
  row_id    text,
  parent_id text REFERENCES task(id) ON DELETE CASCADE,
  sort      integer NOT NULL DEFAULT 0,
  -- Follows the words on the canvas until someone types a title. Empty for a part of a split task.
  title     text NOT NULL,
  named     boolean NOT NULL DEFAULT false,
  state     text NOT NULL DEFAULT 'todo' CHECK (state IN ('todo', 'doing', 'done')),
  who_id    text REFERENCES "user"(id) ON DELETE SET NULL,
  given_by  text,
  -- Whoever has it can't open it any more. Undone by itself when they can.
  lost      boolean NOT NULL DEFAULT false,
  due       date,
  -- The first date it ever had.
  due_first date,
  -- The last reminder sent and the date it was about, such as 'soon:2026-01-31'.
  told      text,
  by_id     text NOT NULL,
  at        timestamptz NOT NULL DEFAULT clock_timestamp(),
  done_at   timestamptz,
  -- Its object was deleted, or it was taken out of the plan. The row stays for the record,
  -- and is used again when the object comes back or becomes a task again.
  gone_at   timestamptz,
  dropped   boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX task_object ON task(module_id, object_id, COALESCE(row_id, '')) WHERE object_id IS NOT NULL;
CREATE UNIQUE INDEX task_module ON task(module_id) WHERE object_id IS NULL AND parent_id IS NULL;
CREATE INDEX task_in ON task(module_id);
CREATE INDEX task_parent ON task(parent_id);
CREATE INDEX task_open ON task(who_id) WHERE state <> 'done';

CREATE TABLE task_wait (
  task_id text NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  on_id   text NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, on_id)
);
CREATE INDEX task_wait_on ON task_wait(on_id);

-- The record: who was given what, when and by whom, and every change of date, state or
-- person. Rows are only ever added. Names are kept as they were at the time.
CREATE TABLE task_log (
  id       bigserial PRIMARY KEY,
  task_id  text NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  at       timestamptz NOT NULL DEFAULT now(),
  by_id    text,
  by_name  text,
  what     text NOT NULL,
  -- A state, a date, a title, a person's id or a task's id.
  was      text,
  now      text,
  was_name text,
  now_name text,
  note     text
);
CREATE INDEX task_log_task ON task_log(task_id, id);
CREATE INDEX task_log_at ON task_log(at);
CREATE FUNCTION task_log_stays() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'The record is only added to.'; END $$;
CREATE TRIGGER task_log_stays BEFORE UPDATE ON task_log FOR EACH ROW EXECUTE FUNCTION task_log_stays();

CREATE TABLE task_follow (
  task_id text NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, user_id)
);

-- How somebody arranged their own queue. Nobody else gets to see this.
CREATE TABLE task_mine (
  task_id text NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  place   integer,
  -- Given by someone else and not taken in yet.
  fresh   boolean NOT NULL DEFAULT false,
  PRIMARY KEY (task_id, user_id)
);

CREATE TABLE task_view (
  id      text PRIMARY KEY,
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  name    text NOT NULL,
  filter  jsonb NOT NULL
);
CREATE INDEX task_view_user ON task_view(user_id);

-- Who wants a morning email, and the address Rift had when they asked for it.
CREATE TABLE task_mail (
  user_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  site    text NOT NULL,
  sent    date
);
