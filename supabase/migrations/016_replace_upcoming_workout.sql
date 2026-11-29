-- Migration: 016_replace_upcoming_workout

BEGIN;

CREATE OR REPLACE FUNCTION public.replace_upcoming_workout(
  p_user_id uuid,
  p_date text,
  p_template_id uuid,
  p_notes text,
  p_exercises jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_workout_id uuid;
  v_exercise_ids uuid[];
  v_missing_ids text;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'A workout owner is required';
  END IF;
  IF jsonb_typeof(p_exercises) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Exercises must be an array';
  END IF;
  IF jsonb_array_length(p_exercises) = 0 THEN
    RAISE EXCEPTION 'At least one exercise required';
  END IF;

  SELECT array_agg((value ->> 'exercise_id')::uuid ORDER BY ordinality)
    INTO v_exercise_ids
    FROM jsonb_array_elements(p_exercises) WITH ORDINALITY;

  IF array_position(v_exercise_ids, NULL::uuid) IS NOT NULL THEN
    RAISE EXCEPTION 'Each exercise needs an ID';
  END IF;
  IF cardinality(v_exercise_ids) <> (SELECT count(DISTINCT id) FROM unnest(v_exercise_ids) AS ids(id)) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Each exercise ID can appear only once');
  END IF;

  -- Hold one lock per user through commit so overlapping replacements cannot both leave a plan.
  PERFORM pg_advisory_xact_lock(hashtextextended('lift-ai:upcoming-workout:' || p_user_id::text, 0));

  SELECT string_agg(requested.id::text, ', ' ORDER BY requested.position)
    INTO v_missing_ids
    FROM unnest(v_exercise_ids) WITH ORDINALITY AS requested(id, position)
    WHERE NOT EXISTS (
      SELECT 1 FROM public.exercises AS exercise
      WHERE exercise.id = requested.id
        AND (exercise.user_id IS NULL OR exercise.user_id = p_user_id)
      FOR SHARE
    );
  IF v_missing_ids IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Exercise(s) not found: ' || v_missing_ids);
  END IF;

  IF p_template_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.templates
    WHERE id = p_template_id AND user_id = p_user_id
    FOR SHARE
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Template not found: ' || p_template_id::text);
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_exercises) AS plan(exercise)
    WHERE CASE WHEN jsonb_typeof(exercise -> 'sets') = 'array'
      THEN jsonb_array_length(exercise -> 'sets') = 0
      ELSE true
    END
  ) THEN
    RAISE EXCEPTION 'Each exercise needs at least one set';
  END IF;

  DELETE FROM public.upcoming_workouts WHERE user_id = p_user_id;

  INSERT INTO public.upcoming_workouts (user_id, date, template_id, notes)
  VALUES (p_user_id, p_date, p_template_id, p_notes)
  RETURNING id INTO v_workout_id;

  WITH plan_exercises AS (
    SELECT exercise, (position - 1)::integer AS sort_order
    FROM jsonb_array_elements(p_exercises) WITH ORDINALITY AS plan(exercise, position)
  ), inserted_exercises AS (
    INSERT INTO public.upcoming_workout_exercises (upcoming_workout_id, exercise_id, sort_order, rest_seconds, notes)
    SELECT v_workout_id, (exercise ->> 'exercise_id')::uuid, sort_order,
      coalesce((exercise ->> 'rest_seconds')::integer, 90), exercise ->> 'notes'
    FROM plan_exercises
    RETURNING id, sort_order
  )
  INSERT INTO public.upcoming_workout_sets (upcoming_exercise_id, set_number, target_weight, target_reps, target_rpe, tag)
  SELECT inserted_exercises.id, sets.position::integer, (sets.target ->> 'weight')::real,
    (sets.target ->> 'reps')::integer,
    CASE WHEN sets.target ->> 'tag' IN ('warmup', 'failure') THEN NULL ELSE (sets.target ->> 'rpe')::real END,
    coalesce(sets.target ->> 'tag', 'working')
  FROM inserted_exercises
  JOIN plan_exercises USING (sort_order)
  CROSS JOIN LATERAL jsonb_array_elements(plan_exercises.exercise -> 'sets') WITH ORDINALITY AS sets(target, position);

  RETURN jsonb_build_object('success', true, 'id', v_workout_id);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.replace_upcoming_workout(uuid, text, uuid, text, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.replace_upcoming_workout(uuid, text, uuid, text, jsonb)
  TO service_role;

COMMIT;
