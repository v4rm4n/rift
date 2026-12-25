-- Where objects went when they moved to another canvas, so links to them still arrive.
-- No reference to the old module: a link outlives it.
CREATE TABLE moved (
  module_id text NOT NULL,
  object_id text NOT NULL,
  to_module text NOT NULL REFERENCES module(id) ON DELETE CASCADE,
  to_object text NOT NULL,
  PRIMARY KEY (module_id, object_id)
);
CREATE INDEX moved_to ON moved(to_module);
