-- Protein target for the Lab's Macros page, always stored in grams per lb (the app converts to
-- g/kg for display). Floor 0.70 g/lb; 3.0 is a DB-only sanity cap the client clamps to silently.
-- The client clamp (normaliseProteinTarget in src/lib/macros.ts) MUST match this check exactly:
-- a value the constraint rejects stalls the whole settings queue (see 0009).
-- Existing rows get the 1.0 default. Idempotent: safe to re-run.
alter table settings
  add column if not exists protein_target_per_lb numeric(4,2) not null default 1.0
    check (protein_target_per_lb >= 0.7 and protein_target_per_lb <= 3.0);
