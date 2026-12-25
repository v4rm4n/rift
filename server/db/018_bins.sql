-- Parts of the record that somebody took out. They wait in the trash, and coming back only
-- takes deleting the row here. Tasks themselves are never touched.
CREATE TABLE bin (
  id        text PRIMARY KEY,
  module_id text NOT NULL REFERENCES module(id) ON DELETE CASCADE,
  name      text NOT NULL,
  by_name   text NOT NULL,
  at        timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- Deleted for good. The row stays only to keep tasks that are still there out of the old record.
  purged_at timestamptz
);
CREATE INDEX bin_module ON bin(module_id);

-- Either a whole sprint, or everything about a task up to then, or a single line.
CREATE TABLE binned (
  bin_id    text NOT NULL REFERENCES bin(id) ON DELETE CASCADE,
  sprint_id text REFERENCES sprint(id) ON DELETE CASCADE,
  task_id   text REFERENCES task(id) ON DELETE CASCADE,
  log_id    bigint REFERENCES task_log(id) ON DELETE CASCADE,
  CHECK (num_nonnulls(sprint_id, task_id, log_id) = 1)
);
CREATE INDEX binned_bin ON binned(bin_id);
CREATE INDEX binned_sprint ON binned(sprint_id) WHERE sprint_id IS NOT NULL;
CREATE INDEX binned_task ON binned(task_id) WHERE task_id IS NOT NULL;
CREATE INDEX binned_log ON binned(log_id) WHERE log_id IS NOT NULL;
