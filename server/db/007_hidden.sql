-- Conversations someone has put out of their own sight. Guests can too, so there is no reference to an account.
CREATE TABLE comment_hidden (
  thread_id text NOT NULL REFERENCES comment(id) ON DELETE CASCADE,
  user_id   text NOT NULL,
  PRIMARY KEY (thread_id, user_id)
);
