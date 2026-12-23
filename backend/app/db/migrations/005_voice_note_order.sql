-- The order the driver had when the note was saved: later the driver may already have the next one.
ALTER TABLE voice_notes ADD COLUMN order_id text REFERENCES orders(id);
