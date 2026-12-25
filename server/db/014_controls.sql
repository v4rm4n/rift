-- Limits. A rule for one person beats one for their team, which beats the one for everyone.
-- No row means "as the level above"; a row with an empty value means "no limit".
CREATE TABLE limit_rule (
  scope   text NOT NULL CHECK (scope IN ('all', 'team', 'person')),
  subject text NOT NULL DEFAULT '',
  key     text NOT NULL,
  value   bigint CHECK (value >= 0),
  PRIMARY KEY (scope, subject, key)
);

-- What each person takes up, measured every hour. Amounts only.
CREATE TABLE usage (
  user_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  bytes   bigint NOT NULL,
  modules integer NOT NULL,
  links   integer NOT NULL,
  at      timestamptz NOT NULL DEFAULT now(),
  -- Told that their space is nearly full.
  warned  boolean NOT NULL DEFAULT false
);

-- Since when a picture isn't on its canvas or in a saved version any more.
ALTER TABLE asset_use ADD COLUMN idle_since timestamptz;
CREATE INDEX asset_use_module ON asset_use(module_id);
CREATE INDEX link_grant_module ON link_grant(module_id);

-- The same thing happening over and over is one line with a count.
ALTER TABLE event ADD COLUMN n integer NOT NULL DEFAULT 1;
-- What the charts need, kept apart so the lines themselves can be few and short-lived.
CREATE TABLE day_count (
  day  date NOT NULL,
  kind text NOT NULL,
  n    integer NOT NULL,
  PRIMARY KEY (day, kind)
);
CREATE TABLE active (
  day     date NOT NULL,
  subject text NOT NULL,
  PRIMARY KEY (day, subject)
);
CREATE TABLE seen (
  subject text PRIMARY KEY,
  at      timestamptz NOT NULL
);
INSERT INTO day_count SELECT at::date, kind, count(*) FROM event GROUP BY 1, 2;
INSERT INTO active SELECT DISTINCT at::date, subject FROM event WHERE subject IS NOT NULL AND kind IN ('sign-in', 'edit', 'module', 'guest');
INSERT INTO seen SELECT subject, max(at) FROM event WHERE subject IS NOT NULL GROUP BY 1;

-- Teams. Nothing uses these until RIFT_TEAMS=on. Someone in no team is an individual; both
-- pay the same for each person. `slug` is the team's name in addresses.
CREATE TABLE team (
  id    text PRIMARY KEY,
  slug  text NOT NULL UNIQUE,
  name  text NOT NULL,
  seats integer CHECK (seats > 0),
  at    timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE team_person (
  user_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  team_id text NOT NULL REFERENCES team(id) ON DELETE CASCADE,
  -- Looks after the team: sees who is in it and what they use.
  lead    boolean NOT NULL DEFAULT false
);
CREATE INDEX team_person_team ON team_person(team_id);
ALTER TABLE invite ADD COLUMN team_id text REFERENCES team(id) ON DELETE SET NULL;
-- How many people each account had, day by day. What a bill would be made from. `team_id` is
-- empty for individuals together, and stays after a team is gone.
CREATE TABLE seat_day (
  day     date NOT NULL,
  team_id text NOT NULL DEFAULT '',
  people  integer NOT NULL,
  PRIMARY KEY (day, team_id)
);
