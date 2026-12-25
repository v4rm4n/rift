-- How much room Rift took up each day, for the Monitoring page. Sizes in bytes, nothing about whose they are.
CREATE TABLE storage (
  day      date PRIMARY KEY,
  total    bigint NOT NULL,
  drawings bigint NOT NULL,
  pictures bigint NOT NULL,
  history  bigint NOT NULL
);
