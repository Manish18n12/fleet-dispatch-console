-- CONTRACTS.md section 0, "Runs": lets the server refuse messages left over from an earlier run.
ALTER TABLE sim_clock ADD COLUMN run_id uuid NOT NULL DEFAULT gen_random_uuid();
