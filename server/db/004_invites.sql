-- People asked to join who don't have an account yet. Gone once they join or it is cancelled.
CREATE TABLE invite (
  id         text PRIMARY KEY,
  email      text NOT NULL UNIQUE,
  token      text NOT NULL UNIQUE,
  admin      boolean NOT NULL DEFAULT false,
  by_id      text NOT NULL,
  at         timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  -- When the email went out, or why it didn't. Both empty: the link was only made to be passed on by hand.
  sent_at    timestamptz,
  problem    text
);
