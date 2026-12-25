-- Tasks that belong together without one having to come first. Kept once for both sides.
CREATE TABLE task_link (
  a text NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  b text NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  PRIMARY KEY (a, b),
  CHECK (a < b)
);
CREATE INDEX task_link_b ON task_link(b);
