-- Who gets someone's modules if their account is deactivated. Their own choice, and optional.
CREATE TABLE heir (
  user_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  to_id   text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE
);
-- Modules that went to someone else that way. If the person comes back soon, they are an owner again.
CREATE TABLE passed_on (
  module_id text NOT NULL REFERENCES module(id) ON DELETE CASCADE,
  user_id   text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (module_id, user_id)
);
-- Modules that went nowhere are gone together with this person, first out of sight and later for good.
ALTER TABLE module ADD COLUMN gone_with text;
ALTER TABLE module ADD COLUMN gone_at timestamptz;
CREATE INDEX module_gone ON module(gone_with) WHERE gone_with IS NOT NULL;

-- Links to choose a new password. Only a hash is kept, so nobody can take one from here.
CREATE TABLE password_reset (
  hash       text PRIMARY KEY,
  user_id    text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
-- People whose password was made by an admin. They choose their own before anything else.
CREATE TABLE temp_password (
  user_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE
);
