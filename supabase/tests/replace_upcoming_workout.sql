BEGIN;
SELECT '1..1';

DO $test$
DECLARE
  owner_id uuid := gen_random_uuid();
  lift_id uuid := gen_random_uuid();
  plan_id uuid;
  exercise jsonb;
  target jsonb := '{"weight":75,"reps":8,"tag":"working","rpe":8}';
BEGIN
  INSERT INTO auth.users (id) VALUES (owner_id);
  INSERT INTO public.exercises (id, user_id, name) VALUES (lift_id, owner_id, 'Rollback test lift');
  exercise := jsonb_build_object('exercise_id', lift_id, 'sets', jsonb_build_array(target));
  plan_id := (public.replace_upcoming_workout(owner_id, '2026-01-01', NULL, 'Original', jsonb_build_array(exercise)) ->> 'id')::uuid;

  -- A bad child value fails after the replacement has deleted the original parent.
  BEGIN
    PERFORM public.replace_upcoming_workout(owner_id, '2026-01-02', NULL, 'Replacement',
      jsonb_build_array(jsonb_set(exercise, '{sets,0,reps}', '"invalid"')));
    RAISE EXCEPTION 'Expected an invalid rep count to reject the replacement';
  EXCEPTION WHEN invalid_text_representation THEN
    NULL;
  END;

  IF (SELECT count(*) FROM public.upcoming_workouts WHERE user_id = owner_id) <> 1 OR NOT EXISTS (
    SELECT 1 FROM public.upcoming_workouts w
    JOIN public.upcoming_workout_exercises e ON e.upcoming_workout_id = w.id
    JOIN public.upcoming_workout_sets s ON s.upcoming_exercise_id = e.id
    WHERE w.id = plan_id AND w.user_id = owner_id AND w.notes = 'Original'
      AND e.exercise_id = lift_id AND s.set_number = 1 AND s.target_weight = 75 AND s.target_reps = 8 AND s.target_rpe = 8
  ) THEN
    RAISE EXCEPTION 'Plan replacement failed to preserve the original plan and its sets';
  END IF;
END;
$test$;

SELECT 'ok 1 - a failed replacement preserves the previous plan and its sets';
ROLLBACK;
