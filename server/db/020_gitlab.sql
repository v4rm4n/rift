-- Every task has a number, so that a branch or a merge request can name it, as in rift-142.
-- Unfinished tasks of a sprint that is over go back into the plan as new rows with the number they had,
-- so a number is only unique among tasks that are still going.
ALTER TABLE task ADD COLUMN n integer;
UPDATE task t SET n = x.n FROM (SELECT id, row_number() OVER (ORDER BY at, id) AS n FROM task) x WHERE x.id = t.id;
CREATE SEQUENCE task_n OWNED BY task.n;
SELECT setval('task_n', (SELECT COALESCE(max(n), 0) + 1 FROM task), false);
ALTER TABLE task ALTER COLUMN n SET DEFAULT nextval('task_n'), ALTER COLUMN n SET NOT NULL;
CREATE UNIQUE INDEX task_number ON task(n) WHERE NOT past;

-- A GitLab project connected to a module, for the tasks in it and in what is nested in it.
CREATE TABLE git_link (
  id          text PRIMARY KEY,
  module_id   text NOT NULL REFERENCES module(id) ON DELETE CASCADE,
  -- The address of the GitLab it was made for. The token is never sent anywhere else.
  host        text NOT NULL,
  project_id  bigint NOT NULL,
  path        text NOT NULL,
  name        text NOT NULL,
  url         text NOT NULL,
  main        text NOT NULL,
  -- Both encrypted with RIFT_GITLAB_KEY, which isn't in the database.
  token       text NOT NULL,
  hook_key    text NOT NULL,
  token_until date,
  -- Empty where GitLab can't tell Rift about news, so Rift has to ask.
  hook_id     bigint,
  -- News has come signed, so nothing unsigned is taken any more.
  signed      boolean NOT NULL DEFAULT false,
  -- Leave a link to the task in each merge request.
  notes       boolean NOT NULL DEFAULT true,
  by_id       text NOT NULL,
  by_name     text NOT NULL,
  at          timestamptz NOT NULL DEFAULT now(),
  heard_at    timestamptz,
  tried_at    timestamptz,
  synced_at   timestamptz,
  problem     text,
  UNIQUE (module_id, project_id)
);

-- What is going on in GitLab for a task: a branch, and from then on its merge request.
CREATE TABLE git_work (
  id           text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  task_id      text NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  link_id      text NOT NULL REFERENCES git_link(id) ON DELETE CASCADE,
  branch       text NOT NULL,
  iid          integer,
  title        text,
  url          text NOT NULL,
  target       text,
  state        text NOT NULL CHECK (state IN ('branch', 'draft', 'open', 'merged', 'closed')),
  -- The last commit seen, and whether any of them is more than where the branch began.
  tip          text,
  worked       boolean NOT NULL DEFAULT false,
  pipeline     text,
  pipeline_id  bigint,
  pipeline_url text,
  -- The failed pipeline that whoever has the task was told about.
  told         bigint,
  author       jsonb,
  reviews      jsonb NOT NULL DEFAULT '[]',
  noted        boolean NOT NULL DEFAULT false,
  at           timestamptz NOT NULL DEFAULT now(),
  merged_at    timestamptz
);
CREATE UNIQUE INDEX git_work_one ON git_work(task_id, link_id, branch, COALESCE(iid, 0));
CREATE INDEX git_work_link ON git_work(link_id);

-- Who somebody says they are in GitLab. It only decides whose queue a review shows up in.
CREATE TABLE git_person (
  user_id  text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  username text NOT NULL
);
CREATE INDEX git_person_name ON git_person(username);
