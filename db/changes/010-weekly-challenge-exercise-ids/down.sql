-- Undo 010: drops the picked exercises of weekly challenges (the weekly challenges stay).
BEGIN;
ALTER TABLE weekly_challenges DROP COLUMN IF EXISTS exercise_ids;
COMMIT;
