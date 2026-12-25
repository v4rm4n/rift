-- A module can have any number of plans. A plan groups tasks of its module and of what is
-- nested in it, and the same object can be a task in several of them. Tasks that were there
-- before stay as they are: they are simply not in a plan until someone puts them in one.
CREATE TABLE plan (
  id        text PRIMARY KEY,
  module_id text NOT NULL REFERENCES module(id) ON DELETE CASCADE,
  name      text NOT NULL,
  by_id     text NOT NULL,
  at        timestamptz NOT NULL DEFAULT now(),
  gone_at   timestamptz
);
CREATE INDEX plan_module ON plan(module_id);

-- A sprint is a plan being carried out over a stretch of time. At most one runs at a time.
-- Once it is over it stays as it was: running the plan again makes a new one.
CREATE TABLE sprint (
  id       text PRIMARY KEY,
  plan_id  text NOT NULL REFERENCES plan(id) ON DELETE CASCADE,
  n        integer NOT NULL,
  name     text NOT NULL,
  from_day date NOT NULL,
  to_day   date NOT NULL CHECK (to_day >= from_day),
  by_id    text NOT NULL,
  at       timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  -- Counted when it ended.
  done     integer,
  total    integer,
  UNIQUE (plan_id, n)
);
CREATE UNIQUE INDEX sprint_running ON sprint(plan_id) WHERE ended_at IS NULL;

-- Without foreign keys, so that a deleted module never takes along or trips over tasks elsewhere.
ALTER TABLE task ADD COLUMN plan_id text;
ALTER TABLE task ADD COLUMN sprint_id text;
-- Belongs to a sprint that is over. It is only kept for the record.
ALTER TABLE task ADD COLUMN past boolean NOT NULL DEFAULT false;
CREATE INDEX task_plan ON task(plan_id) WHERE plan_id IS NOT NULL;
CREATE INDEX task_sprint ON task(sprint_id) WHERE sprint_id IS NOT NULL;

-- One task for each object, in each plan.
DROP INDEX task_object;
DROP INDEX task_module;
CREATE UNIQUE INDEX task_object ON task(module_id, object_id, COALESCE(row_id, ''), COALESCE(plan_id, '')) WHERE object_id IS NOT NULL AND NOT past;
CREATE UNIQUE INDEX task_module ON task(module_id, COALESCE(plan_id, '')) WHERE object_id IS NULL AND parent_id IS NULL AND NOT past;
