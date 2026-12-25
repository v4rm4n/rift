-- Shapes people made for themselves. Only their maker ever sees these; what is placed on a canvas carries its own drawing.
CREATE TABLE own_shape (
  id      text PRIMARY KEY,
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  art     jsonb NOT NULL,
  made_at timestamptz NOT NULL DEFAULT now(),
  -- Set while its maker's account is deactivated, and deleted 30 days later.
  gone_at timestamptz
);
CREATE INDEX own_shape_user ON own_shape(user_id, made_at DESC);
