-- CONTRACTS.md section 2.1: names people can read next to the coordinates, and the orders an incident delayed.
ALTER TABLE orders ADD COLUMN pickup_label text NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN dropoff_label text NOT NULL DEFAULT '';
ALTER TABLE incidents ADD COLUMN affected_order_ids text[] NOT NULL DEFAULT '{}';
