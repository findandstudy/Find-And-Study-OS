-- Personal Inbox reminders. Existing conversations and participants keep their state.
SET LOCAL lock_timeout = '3s';
CREATE TABLE inbox_staff_snoozes (
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id integer NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  snoozed_until timestamptz NOT NULL,
  last_inbound_id integer NOT NULL CHECK (last_inbound_id >= 0),
  PRIMARY KEY (user_id, conversation_id)
);
CREATE INDEX inbox_staff_snoozes_conversation_idx ON inbox_staff_snoozes (conversation_id);
CREATE INDEX inbox_staff_snoozes_wake_idx ON inbox_staff_snoozes (user_id, snoozed_until);
