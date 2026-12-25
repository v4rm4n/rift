-- Videos are kept in pieces, so that no part of Rift ever has to hold a whole one in memory.
CREATE TABLE asset_part (
  asset_id text    NOT NULL REFERENCES asset(id) ON DELETE CASCADE,
  n        integer NOT NULL,
  data     bytea   NOT NULL,
  PRIMARY KEY (asset_id, n)
);
-- Films are packed already. Left as they are, a piece of a piece can be read without the rest.
ALTER TABLE asset_part ALTER COLUMN data SET STORAGE EXTERNAL;
-- An asset has either `data` or parts. While it is still arriving, its size is 0.
ALTER TABLE asset ALTER COLUMN data DROP NOT NULL;
