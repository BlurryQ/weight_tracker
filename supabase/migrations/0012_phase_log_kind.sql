-- Tells a standing phase apart from a one-week tag in phase_log. Setup can log Maintain two ways:
-- the phase grid (a real Maintain phase, kind 'phase') and the "Log maintain week" pill (a
-- one-week tag, kind 'week'). Both used to write identical rows, so a Maintain phase read as a
-- single tagged week.
--
-- Every existing row gets the 'week' default, Cut/Bulk included. That is safe: the client treats
-- any Cut/Bulk row as a phase start whatever its kind (see isPhaseStart in src/lib/math.ts) — only
-- Maintain needs the column to say which it is. Deload is only ever a week tag.
--
-- Apply this BEFORE shipping a client that sends `kind`: an upsert naming an unknown column is
-- rejected (a 4xx the queue treats as permanent), and the pull's select would fail too.
-- Idempotent: safe to re-run.
alter table phase_log
  add column if not exists kind text not null default 'week'
    check (kind in ('phase', 'week'));
