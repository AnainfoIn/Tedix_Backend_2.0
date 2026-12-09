SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'weekly_challenges' AND column_name = 'exercise_ids') AS column_exists;
