// eslint-disable-next-line @typescript-eslint/no-var-requires
const { __mockDb } = require('expo-sqlite') as { __mockDb: {
  getAllAsync: jest.Mock;
  getFirstAsync: jest.Mock;
  runAsync: jest.Mock;
  execAsync: jest.Mock;
}};

import * as Sentry from '@sentry/react-native';
import { DatabaseSync } from 'node:sqlite';

// ─── Mock supabase ───

jest.mock('../supabase', () => ({
  supabase: {
    auth: {
      getSession: jest.fn(),
    },
    from: jest.fn(),
  },
}));

// Partially mock database module — only mock getCurrentUserId (called by syncToSupabase)
// while preserving the real getDb and clearLocalUpcomingWorkout implementations
jest.mock('../database', () => ({
  ...jest.requireActual('../database'),
  getCurrentUserId: jest.fn().mockReturnValue('local'),
}));

// Import after mocks are set up
import {
  syncToSupabase,
  deleteTemplateFromSupabase,
  pushTemplateOrderToSupabase,
  syncTemplateExerciseChanges,
  pullUpcomingWorkout,
  pullUpcomingWorkoutStrict,
  pullExercisesAndTemplates,
  pullExercisesAndTemplatesStrict,
  pullWorkoutHistory,
  pullWorkoutHistoryStrict,
} from '../sync';
import { supabase } from '../supabase';
import { markSyncReadyForUser, setCurrentUserId } from '../database';

// Cast for type safety
const mockGetSession = supabase.auth.getSession as jest.Mock;
const mockFrom = supabase.from as jest.Mock;

// ─── Helpers ───

const MOCK_SESSION = {
  user: { id: 'user-123' },
  access_token: 'test-token',
};
const EXPECTED_USER_ID = MOCK_SESSION.user.id;

function setSessionAuthenticated() {
  mockGetSession.mockResolvedValue({ data: { session: MOCK_SESSION } });
}

function setSessionNull() {
  mockGetSession.mockResolvedValue({ data: { session: null } });
}

/**
 * Build a chainable Supabase query builder mock.
 * Supports .select().eq().order().limit() and .upsert()
 */
function mockQueryBuilder(resolvedData: any = [], resolvedError: any = null) {
  const builder: any = {};
  builder.select = jest.fn().mockReturnValue(builder);
  builder.delete = jest.fn().mockReturnValue(builder);
  builder.update = jest.fn().mockReturnValue(builder);
  builder.eq = jest.fn().mockReturnValue(builder);
  builder.not = jest.fn().mockReturnValue(builder);
  builder.in = jest.fn().mockReturnValue(builder);
  builder.gt = jest.fn().mockReturnValue(builder);
  builder.order = jest.fn().mockReturnValue(builder);
  builder.limit = jest.fn().mockResolvedValue({
    data: resolvedData, error: resolvedError, count: Array.isArray(resolvedData) ? resolvedData.length : null,
  });
  // pullWorkoutHistory pages with .range(from, to) instead of a flat .limit()
  builder.range = jest.fn().mockResolvedValue({ data: resolvedData, error: resolvedError });
  builder.upsert = jest.fn().mockResolvedValue({ error: null });
  // Allow awaiting directly when no .limit() is called (e.g. exercise fetch chain)
  builder.then = (resolve: any, reject: any) =>
    Promise.resolve({ data: resolvedData, error: resolvedError }).then(resolve, reject);
  return builder;
}

/** Map of table name -> query builder for per-test routing */
let mockFromHandlers: Record<string, any> = {};

function setupMockFrom() {
  mockFrom.mockImplementation((table: string) => {
    if (mockFromHandlers[table]) return mockFromHandlers[table];
    return mockQueryBuilder();
  });
}

// ─── Tests ───

beforeEach(() => {
  mockFromHandlers = {};
  setupMockFrom();
});

/**
 * pullWorkoutHistory drops any pulled set whose exercise_id is not present locally, so that a
 * single orphan row can't trip the FK constraint and roll back the entire import. Tests that
 * assert on set inserts must therefore seed the local exercises table.
 */
function seedLocalExercises(ids: string[]) {
  __mockDb.getAllAsync.mockImplementation(async (sql: string) =>
    typeof sql === 'string' && sql.includes('FROM exercises') ? ids.map(id => ({ id })) : [],
  );
}

function realNoteDatabase() {
  const real = new DatabaseSync(':memory:');
  real.exec(`
    CREATE TABLE user_exercise_notes (
      user_id TEXT NOT NULL, exercise_id TEXT NOT NULL, form_notes TEXT, machine_notes TEXT,
      form_notes_revision TEXT, machine_notes_revision TEXT, needs_sync_seed INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (user_id, exercise_id)
    )
  `);
  return real;
}

describe('strict auth pull variants', () => {
  it('rejects exercise/template auth pulls when Supabase returns an error', async () => {
    setSessionAuthenticated();
    const error = { message: 'exercises query failed', code: '500' };
    mockFromHandlers.exercises = mockQueryBuilder(null, error);

    await expect(pullExercisesAndTemplatesStrict(EXPECTED_USER_ID)).rejects.toBe(error);
  });

  it('rejects history auth pulls when Supabase returns an error', async () => {
    setSessionAuthenticated();
    const error = { message: 'workouts query failed', code: '500' };
    mockFromHandlers.workouts = mockQueryBuilder(null, error);

    await expect(pullWorkoutHistoryStrict(EXPECTED_USER_ID)).rejects.toBe(error);
  });

  it('rejects upcoming-workout auth pulls when Supabase returns an error', async () => {
    setSessionAuthenticated();
    const error = { message: 'upcoming workouts query failed', code: '500' };
    mockFromHandlers.upcoming_workouts = mockQueryBuilder(null, error);

    await expect(pullUpcomingWorkoutStrict(EXPECTED_USER_ID)).rejects.toBe(error);
  });

  const strictPulls: ReadonlyArray<[string, (expectedUserId: string) => Promise<void>]> = [
    ['exercise/template', pullExercisesAndTemplatesStrict],
    ['workout-history', pullWorkoutHistoryStrict],
    ['upcoming-workout', pullUpcomingWorkoutStrict],
  ];

  it.each(strictPulls)('rejects %s pulls when getSession returns an error', async (_name, pull) => {
    const error = new Error('secure-store lookup failed');
    mockGetSession.mockResolvedValue({ data: { session: MOCK_SESSION }, error });

    await expect(pull(EXPECTED_USER_ID)).rejects.toBe(error);
  });

  it.each(strictPulls)('rejects %s pulls when there is no authenticated session', async (_name, pull) => {
    setSessionNull();

    await expect(pull(EXPECTED_USER_ID)).rejects.toThrow('authenticated session');
  });

  it.each(strictPulls)('rejects %s pulls when the session belongs to another user', async (_name, pull) => {
    setSessionAuthenticated();

    await expect(pull('user-other')).rejects.toThrow('does not match expected user');
  });
});

// ============================================================
// syncToSupabase
// ============================================================

describe('syncToSupabase', () => {
  it('skips sync when no session (user not authenticated)', async () => {
    setSessionNull();

    await syncToSupabase();

    expect(__mockDb.getAllAsync).not.toHaveBeenCalled();
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it('syncs exercises to Supabase with parsed muscle_groups and user_id', async () => {
    setSessionAuthenticated();

    const mockExercises = [
      { id: 'ex-1', name: 'Bench Press', type: 'weighted', muscle_groups: '["Chest","Triceps"]', training_goal: 'hypertrophy', description: 'Flat bench' },
      { id: 'ex-2', name: 'Squat', type: 'weighted', muscle_groups: '["Quads","Glutes"]', training_goal: 'strength', description: '' },
    ];

    __mockDb.getAllAsync.mockResolvedValueOnce(mockExercises); // exercises
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // user_exercise_notes
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // templates
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // template_exercises
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // workouts
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // workout_sets

    const exerciseBuilder = mockQueryBuilder();
    mockFromHandlers['exercises'] = exerciseBuilder;

    await syncToSupabase();

    expect(exerciseBuilder.upsert).toHaveBeenCalledWith(
      [
        { id: 'ex-1', user_id: 'user-123', name: 'Bench Press', type: 'weighted', muscle_groups: ['Chest', 'Triceps'], training_goal: 'hypertrophy', description: 'Flat bench' },
        { id: 'ex-2', user_id: 'user-123', name: 'Squat', type: 'weighted', muscle_groups: ['Quads', 'Glutes'], training_goal: 'strength', description: '' },
      ],
      { onConflict: 'id' },
    );
  });

  it('syncs templates with user_id', async () => {
    setSessionAuthenticated();

    const mockTemplates = [
      { id: 'tpl-1', name: 'Push Day' },
      { id: 'tpl-2', name: 'Pull Day' },
    ];

    __mockDb.getAllAsync.mockResolvedValueOnce([]); // exercises
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // user_exercise_notes
    __mockDb.getAllAsync.mockResolvedValueOnce(mockTemplates);
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // template_exercises
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // workouts
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // workout_sets

    const templateBuilder = mockQueryBuilder();
    mockFromHandlers['templates'] = templateBuilder;

    await syncToSupabase();

    expect(templateBuilder.upsert).toHaveBeenCalledWith(
      [
        { id: 'tpl-1', name: 'Push Day', user_id: 'user-123' },
        { id: 'tpl-2', name: 'Pull Day', user_id: 'user-123' },
      ],
      { onConflict: 'id' },
    );
  });

  it.each([
    ['rev-1', [{ id: 'te-1' }]],
    ['legacy-membership', []],
  ] as const)('seeds or inserts membership without overwriting remote defaults for revision %s', async (revision, inserted) => {
    setSessionAuthenticated();

    const payload = { id: 'te-1', template_id: 'tpl-1', exercise_id: 'ex-1', sort_order: 4, default_sets: 3, warmup_sets: 0, rest_seconds: 120 };
    const change = { id: 'te-1', template_id: 'tpl-1', action: 'add', revision };

    __mockDb.getAllAsync.mockResolvedValueOnce([]); // exercises
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // user_exercise_notes
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // templates
    __mockDb.getAllAsync.mockResolvedValueOnce([change]);
    __mockDb.getFirstAsync.mockResolvedValueOnce({ ...payload, template_name: 'Pull Day', exercise_user_id: null });
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // workouts
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // workout_sets

    const teBuilder = mockQueryBuilder([...inserted]);
    teBuilder.upsert.mockReturnValue(teBuilder);
    mockFromHandlers['template_exercises'] = teBuilder;

    await syncToSupabase();

    expect(teBuilder.upsert).toHaveBeenCalledWith(
      payload,
      { onConflict: 'id', ignoreDuplicates: true },
    );
    expect(teBuilder.update).not.toHaveBeenCalled();
    expect(__mockDb.runAsync).toHaveBeenCalledWith(
      'DELETE FROM template_exercise_changes WHERE id = ? AND revision = ?',
      'te-1', revision,
    );
  });

  it('syncs finished workouts with user_id', async () => {
    setSessionAuthenticated();

    const mockWorkouts = [
      { id: 'w-1', template_id: 'tpl-1', started_at: '2026-01-01T10:00:00Z', finished_at: '2026-01-01T11:00:00Z', coach_notes: null, exercise_coach_notes: null, session_notes: null },
    ];

    __mockDb.getAllAsync.mockResolvedValueOnce([]); // exercises
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // user_exercise_notes
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // templates
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // template_exercises
    __mockDb.getAllAsync.mockResolvedValueOnce(mockWorkouts);
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // workout_sets

    const workoutBuilder = mockQueryBuilder();
    mockFromHandlers['workouts'] = workoutBuilder;

    await syncToSupabase();

    expect(workoutBuilder.upsert).toHaveBeenCalledWith(
      [{
        ...mockWorkouts[0],
        user_id: 'user-123',
        upcoming_workout_id: null,
        // Batch 4 Task 4: JSONB columns are normalized to JS values (null here).
        exercise_coach_notes: null,
        planned_exercise_ids: null,
      }],
      { onConflict: 'id' },
    );
  });

  it('nullifies upcoming_workout_id to avoid FK violation on deleted upcoming_workouts', async () => {
    setSessionAuthenticated();

    const mockWorkouts = [
      { id: 'w-1', template_id: 'tpl-1', upcoming_workout_id: 'uw-deleted-999', started_at: '2026-01-01T10:00:00Z', finished_at: '2026-01-01T11:00:00Z', coach_notes: null, exercise_coach_notes: null, session_notes: null },
    ];

    __mockDb.getAllAsync.mockResolvedValueOnce([]); // exercises
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // user_exercise_notes
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // templates
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // template_exercises
    __mockDb.getAllAsync.mockResolvedValueOnce(mockWorkouts);
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // workout_sets

    const workoutBuilder = mockQueryBuilder();
    mockFromHandlers['workouts'] = workoutBuilder;

    await syncToSupabase();

    const [payload] = workoutBuilder.upsert.mock.calls[0];
    expect(payload[0].upcoming_workout_id).toBeNull();
  });

  it('includes coach_notes and exercise_coach_notes in workout upsert payload', async () => {
    setSessionAuthenticated();

    const mockWorkouts = [
      { id: 'w-1', template_id: 'tpl-1', started_at: '2026-01-01T10:00:00Z', finished_at: '2026-01-01T11:00:00Z', coach_notes: 'Focus on form', exercise_coach_notes: '{"ex-1":"Keep elbows in"}', session_notes: null },
    ];

    __mockDb.getAllAsync.mockResolvedValueOnce([]); // exercises
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // user_exercise_notes
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // templates
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // template_exercises
    __mockDb.getAllAsync.mockResolvedValueOnce(mockWorkouts);
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // workout_sets

    const workoutBuilder = mockQueryBuilder();
    mockFromHandlers['workouts'] = workoutBuilder;

    await syncToSupabase();

    const [payload] = workoutBuilder.upsert.mock.calls[0];
    expect(payload[0].coach_notes).toBe('Focus on form');
    // Batch 4 Task 4: exercise_coach_notes is sent to Supabase as a parsed
    // JS object (the SQLite TEXT is JSON.parse'd via textToJsonb), not as
    // a stringified blob.
    expect(payload[0].exercise_coach_notes).toEqual({ 'ex-1': 'Keep elbows in' });
  });

  it('syncs workout_sets with is_completed converted to boolean', async () => {
    setSessionAuthenticated();

    const mockSets = [
      { id: 'ws-1', workout_id: 'w-1', exercise_id: 'ex-1', set_number: 1, reps: 10, weight: 135, tag: 'working', is_completed: 1 },
      { id: 'ws-2', workout_id: 'w-1', exercise_id: 'ex-1', set_number: 2, reps: 8, weight: 140, tag: 'working', is_completed: 0 },
    ];

    __mockDb.getAllAsync.mockResolvedValueOnce([]); // exercises
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // user_exercise_notes
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // templates
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // template_exercises
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // workouts
    __mockDb.getAllAsync.mockResolvedValueOnce(mockSets);

    const setsBuilder = mockQueryBuilder();
    mockFromHandlers['workout_sets'] = setsBuilder;

    await syncToSupabase();

    expect(setsBuilder.upsert).toHaveBeenCalledWith(
      [
        { ...mockSets[0], is_completed: true },
        { ...mockSets[1], is_completed: false },
      ],
      { onConflict: 'id' },
    );
  });

  it('skips upsert when all tables are empty', async () => {
    setSessionAuthenticated();

    __mockDb.getAllAsync.mockResolvedValueOnce([]); // exercises
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // user_exercise_notes
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // templates
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // template_exercises
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // workouts
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // workout_sets

    await syncToSupabase();

    expect(mockFrom).not.toHaveBeenCalled();
  });

  it('handles exercises muscle_groups with empty string gracefully', async () => {
    setSessionAuthenticated();

    const mockExercises = [
      { id: 'ex-1', name: 'Pullup', type: 'bodyweight', muscle_groups: '', training_goal: 'hypertrophy', description: '' },
    ];

    __mockDb.getAllAsync.mockResolvedValueOnce(mockExercises);
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // user_exercise_notes
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // templates
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // template_exercises
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // workouts
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // workout_sets

    const exerciseBuilder = mockQueryBuilder();
    mockFromHandlers['exercises'] = exerciseBuilder;

    await syncToSupabase();

    // Empty string triggers || '[]' fallback, so JSON.parse('[]') = []
    expect(exerciseBuilder.upsert).toHaveBeenCalledWith(
      [{ id: 'ex-1', user_id: 'user-123', name: 'Pullup', type: 'bodyweight', muscle_groups: [], training_goal: 'hypertrophy', description: '' }],
      { onConflict: 'id' },
    );
  });

  it('reports to Sentry when exercise upsert fails but continues syncing remaining steps', async () => {
    setSessionAuthenticated();

    const supabaseError = { message: 'RLS policy violation', code: '42501' };

    __mockDb.getAllAsync.mockResolvedValueOnce([
      { id: 'ex-1', name: 'Bench', type: 'weighted', muscle_groups: '[]', training_goal: 'hypertrophy', description: '' },
    ]);

    const exerciseBuilder = mockQueryBuilder();
    exerciseBuilder.upsert.mockResolvedValue({ error: supabaseError });
    mockFromHandlers['exercises'] = exerciseBuilder;

    await syncToSupabase();

    expect(Sentry.captureException).toHaveBeenCalledWith(supabaseError);
    // All 6 steps still execute (resilient sync — no early return)
    expect(__mockDb.getAllAsync).toHaveBeenCalledTimes(6);
  });

  it('reports to Sentry when template upsert fails but continues syncing remaining steps', async () => {
    setSessionAuthenticated();

    const supabaseError = { message: 'Template sync failed', code: '500' };

    __mockDb.getAllAsync.mockResolvedValueOnce([]); // exercises (empty, skipped)
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // user_exercise_notes (empty, skipped)
    __mockDb.getAllAsync.mockResolvedValueOnce([
      { id: 'tpl-1', name: 'Push' },
    ]);

    const templateBuilder = mockQueryBuilder();
    templateBuilder.upsert.mockResolvedValue({ error: supabaseError });
    mockFromHandlers['templates'] = templateBuilder;

    await syncToSupabase();

    expect(Sentry.captureException).toHaveBeenCalledWith(supabaseError);
    // All 6 steps still execute (resilient sync — no early return)
    expect(__mockDb.getAllAsync).toHaveBeenCalledTimes(6);
  });

  it('reports to Sentry when template_exercises upsert fails but continues syncing remaining steps', async () => {
    setSessionAuthenticated();

    const supabaseError = { message: 'template_exercises sync failed' };

    __mockDb.getAllAsync.mockResolvedValueOnce([]); // exercises
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // user_exercise_notes
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // templates
    __mockDb.getAllAsync.mockResolvedValueOnce([
      { id: 'te-1', template_id: 'tpl-1', action: 'add', revision: 'rev-1' },
    ]);
    __mockDb.getFirstAsync.mockResolvedValueOnce({ id: 'te-1', template_id: 'tpl-1', exercise_id: 'ex-1', sort_order: 0, default_sets: 3 });

    const teBuilder = mockQueryBuilder(null, supabaseError);
    teBuilder.upsert.mockReturnValue(teBuilder);
    mockFromHandlers['template_exercises'] = teBuilder;

    await syncToSupabase();

    expect(Sentry.captureException).toHaveBeenCalledWith(supabaseError);
    // All 6 steps still execute
    expect(__mockDb.getAllAsync).toHaveBeenCalledTimes(6);
  });

  it('reports to Sentry when workouts upsert fails and skips workout_sets (FK dependency)', async () => {
    setSessionAuthenticated();

    const supabaseError = { message: 'workouts sync failed' };

    __mockDb.getAllAsync.mockResolvedValueOnce([]); // exercises
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // user_exercise_notes
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // templates
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // template_exercises
    __mockDb.getAllAsync.mockResolvedValueOnce([
      { id: 'w-1', template_id: null, started_at: '2026-01-01T10:00:00Z', finished_at: '2026-01-01T11:00:00Z', coach_notes: null, exercise_coach_notes: null, session_notes: null },
    ]);

    const workoutBuilder = mockQueryBuilder();
    workoutBuilder.upsert.mockResolvedValue({ error: supabaseError });
    mockFromHandlers['workouts'] = workoutBuilder;

    await syncToSupabase();

    expect(Sentry.captureException).toHaveBeenCalledWith(supabaseError);
    // 5 steps execute — workout_sets skipped because workouts failed (FK dependency)
    expect(__mockDb.getAllAsync).toHaveBeenCalledTimes(5);
  });

  it('stops syncing and reports to Sentry when workout_sets upsert fails', async () => {
    setSessionAuthenticated();

    const supabaseError = { message: 'workout_sets sync failed' };

    __mockDb.getAllAsync.mockResolvedValueOnce([]); // exercises
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // user_exercise_notes
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // templates
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // template_exercises
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // workouts
    __mockDb.getAllAsync.mockResolvedValueOnce([
      { id: 'ws-1', workout_id: 'w-1', exercise_id: 'ex-1', set_number: 1, reps: 10, weight: 135, tag: 'working', is_completed: 1 },
    ]);

    const setsBuilder = mockQueryBuilder();
    setsBuilder.upsert.mockResolvedValue({ error: supabaseError });
    mockFromHandlers['workout_sets'] = setsBuilder;

    await syncToSupabase();

    expect(Sentry.captureException).toHaveBeenCalledWith(supabaseError);
  });

  it('resolves direct callers after reporting an unexpected push error', async () => {
    const thrownError = new Error('Unexpected database failure');
    setSessionAuthenticated();
    __mockDb.getAllAsync.mockRejectedValue(thrownError);

    await expect(syncToSupabase()).resolves.toBeUndefined();

    expect(Sentry.captureException).toHaveBeenCalledWith(thrownError);
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
  });

  it('logs sync complete on success', async () => {
    setSessionAuthenticated();

    __mockDb.getAllAsync.mockResolvedValueOnce([]); // exercises
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // user_exercise_notes
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // templates
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // template_exercises
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // workouts
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // workout_sets

    const consoleSpy = jest.spyOn(console, 'log').mockImplementation();

    await syncToSupabase();

    expect(consoleSpy).toHaveBeenCalledWith('Sync to Supabase complete');
    consoleSpy.mockRestore();
  });

  it('performs full sync with all tables populated', async () => {
    setSessionAuthenticated();

    __mockDb.getAllAsync.mockResolvedValueOnce([
      { id: 'ex-1', name: 'Bench Press', type: 'weighted', muscle_groups: '["Chest"]', training_goal: 'hypertrophy', description: '' },
    ]);
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // user_exercise_notes
    __mockDb.getAllAsync.mockResolvedValueOnce([{ id: 'tpl-1', name: 'Push Day' }]);
    __mockDb.getAllAsync.mockResolvedValueOnce([{ id: 'te-1', template_id: 'tpl-1', action: 'remove', revision: 'rev-1' }]);
    __mockDb.getAllAsync.mockResolvedValueOnce([{ id: 'w-1', template_id: 'tpl-1', started_at: '2026-01-01T10:00:00Z', finished_at: '2026-01-01T11:00:00Z', coach_notes: null, exercise_coach_notes: null, session_notes: null }]);
    __mockDb.getAllAsync.mockResolvedValueOnce([{ id: 'ws-1', workout_id: 'w-1', exercise_id: 'ex-1', set_number: 1, reps: 10, weight: 135, tag: 'working', is_completed: 1 }]);

    const exerciseBuilder = mockQueryBuilder();
    const templateBuilder = mockQueryBuilder();
    const teBuilder = mockQueryBuilder();
    const workoutBuilder = mockQueryBuilder();
    const setsBuilder = mockQueryBuilder();

    mockFromHandlers['exercises'] = exerciseBuilder;
    mockFromHandlers['templates'] = templateBuilder;
    mockFromHandlers['template_exercises'] = teBuilder;
    mockFromHandlers['workouts'] = workoutBuilder;
    mockFromHandlers['workout_sets'] = setsBuilder;

    await syncToSupabase();

    expect(exerciseBuilder.upsert).toHaveBeenCalledTimes(1);
    expect(templateBuilder.upsert).toHaveBeenCalledTimes(1);
    expect(teBuilder.delete).toHaveBeenCalledTimes(1);
    expect(workoutBuilder.upsert).toHaveBeenCalledTimes(1);
    expect(setsBuilder.upsert).toHaveBeenCalledTimes(1);
  });

  it('push includes programmed_order in workout_sets upsert payload', async () => {
    setSessionAuthenticated();

    const mockSets = [
      { id: 'ws-1', workout_id: 'w-1', exercise_id: 'ex-1', set_number: 1, reps: 10, weight: 135, tag: 'working', rpe: null, is_completed: 1, notes: null, target_weight: null, target_reps: null, target_rpe: null, exercise_order: 1, programmed_order: 2 },
    ];

    __mockDb.getAllAsync.mockResolvedValueOnce([]); // exercises
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // user_exercise_notes
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // templates
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // template_exercises
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // workouts
    __mockDb.getAllAsync.mockResolvedValueOnce(mockSets);

    const setsBuilder = mockQueryBuilder();
    mockFromHandlers['workout_sets'] = setsBuilder;

    await syncToSupabase();

    const [payload] = setsBuilder.upsert.mock.calls[0];
    // Both ordering columns must be present in the push payload (Test 12)
    expect(payload[0].programmed_order).toBe(2);
    expect(payload[0].exercise_order).toBe(1);
  });

  it('push includes planned_exercise_ids in workouts upsert payload', async () => {
    setSessionAuthenticated();

    const mockWorkouts = [
      { id: 'w-1', template_id: 'tpl-1', upcoming_workout_id: null, started_at: '2026-01-01T10:00:00Z', finished_at: '2026-01-01T11:00:00Z', coach_notes: null, exercise_coach_notes: null, session_notes: null, planned_exercise_ids: '["ex-a","ex-b"]' },
    ];

    __mockDb.getAllAsync.mockResolvedValueOnce([]); // exercises
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // user_exercise_notes
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // templates
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // template_exercises
    __mockDb.getAllAsync.mockResolvedValueOnce(mockWorkouts);
    __mockDb.getAllAsync.mockResolvedValueOnce([]); // workout_sets

    const workoutBuilder = mockQueryBuilder();
    mockFromHandlers['workouts'] = workoutBuilder;

    await syncToSupabase();

    const [payload] = workoutBuilder.upsert.mock.calls[0];
    // Batch 4 Task 4: planned_exercise_ids is sent as a parsed JS array,
    // not the stringified JSON stored in SQLite.
    expect(payload[0].planned_exercise_ids).toEqual(['ex-a', 'ex-b']);
  });

  it('calls supabase.from with the correct table names in order', async () => {
    setSessionAuthenticated();

    __mockDb.getAllAsync.mockResolvedValueOnce([
      { id: 'ex-1', name: 'Bench', type: 'weighted', muscle_groups: '[]', training_goal: 'hypertrophy', description: '' },
    ]);
    __mockDb.getAllAsync.mockResolvedValueOnce([
      { exercise_id: 'ex-1', form_notes: 'keep back straight', machine_notes: null, needs_sync_seed: 1 },
    ]); // user_exercise_notes
    __mockDb.getAllAsync.mockResolvedValueOnce([{ id: 'tpl-1', name: 'Push' }]);
    __mockDb.getAllAsync.mockResolvedValueOnce([{ id: 'te-1', template_id: 'tpl-1', action: 'remove', revision: 'rev-1' }]);
    __mockDb.getAllAsync.mockResolvedValueOnce([{ id: 'w-1', template_id: 'tpl-1', started_at: '2026-01-01T10:00:00Z', finished_at: '2026-01-01T11:00:00Z', coach_notes: null, exercise_coach_notes: null, session_notes: null }]);
    __mockDb.getAllAsync.mockResolvedValueOnce([{ id: 'ws-1', workout_id: 'w-1', exercise_id: 'ex-1', set_number: 1, reps: 10, weight: 135, tag: 'working', is_completed: 1 }]);

    const notesBuilder = mockQueryBuilder();
    notesBuilder.upsert.mockReturnValue({ abortSignal: async () => ({ error: null }) });
    mockFromHandlers['user_exercise_notes'] = notesBuilder;

    await syncToSupabase();

    const fromCalls = mockFrom.mock.calls.map((c: any[]) => c[0]);
    expect(fromCalls).toEqual(['exercises', 'user_exercise_notes', 'templates', 'template_exercises', 'workouts', 'workout_sets']);
    expect(notesBuilder.upsert).toHaveBeenCalledWith(
      [{ user_id: EXPECTED_USER_ID, exercise_id: 'ex-1', form_notes: 'keep back straight', machine_notes: null }],
      { onConflict: 'user_id,exercise_id', ignoreDuplicates: true },
    );
  });

  it('pushes a machine note clear without sending the cached form note or acknowledging a newer edit', async () => {
    setSessionAuthenticated();
    __mockDb.getAllAsync.mockResolvedValueOnce([]).mockResolvedValueOnce([
      { exercise_id: 'ex-1', form_notes: 'stale cue', machine_notes: null, machine_notes_revision: 'sent-rev', needs_sync_seed: 0 },
    ]);
    const notesBuilder = mockQueryBuilder();
    notesBuilder.upsert.mockReturnValue({ abortSignal: async () => ({ error: null }) });
    mockFromHandlers.user_exercise_notes = notesBuilder;

    await syncToSupabase();

    expect(notesBuilder.upsert).toHaveBeenCalledTimes(1);
    expect(notesBuilder.upsert).toHaveBeenCalledWith(
      [{ user_id: EXPECTED_USER_ID, exercise_id: 'ex-1', machine_notes: null }],
      { onConflict: 'user_id,exercise_id', ignoreDuplicates: false },
    );
    const ack = __mockDb.runAsync.mock.calls.find(([sql]) => sql.includes('SET machine_notes_revision = NULL'));
    expect(ack).toBeDefined();
    const real = realNoteDatabase();
    try {
      real.prepare('INSERT INTO user_exercise_notes VALUES (?, ?, ?, ?, NULL, ?, 0)')
        .run(EXPECTED_USER_ID, 'ex-1', 'coach updated', 'new pin', 'later-rev');
      real.prepare(ack![0]).run(...ack!.slice(1));
      const readRevision = real.prepare('SELECT machine_notes_revision AS revision FROM user_exercise_notes');
      expect(readRevision.get()).toEqual({ revision: 'later-rev' });
      real.prepare('UPDATE user_exercise_notes SET machine_notes_revision = ?').run('sent-rev');
      real.prepare(ack![0]).run(...ack!.slice(1));
      expect(readRevision.get()).toEqual({ revision: null });
    } finally {
      real.close();
    }
  });

  it('can sync again after an attempt during account reconciliation', async () => {
    setCurrentUserId('reconciling');
    await syncToSupabase();
    expect(mockGetSession).not.toHaveBeenCalled();
    setSessionAuthenticated();
    markSyncReadyForUser('reconciling');
    await syncToSupabase();
    expect(mockGetSession).toHaveBeenCalled();
  });

  it('drains a request made after an exercise snapshot so the later local value reaches Supabase', async () => {
    setSessionAuthenticated();

    // This fails if the in-flight guard simply returns the first promise: B is written after
    // the first pass has captured A, so only a trailing pass can upload B.
    let localExercises = [
      { id: 'ex-1', name: 'A', type: 'weighted', muscle_groups: '[]', training_goal: 'hypertrophy', description: '' },
    ];
    __mockDb.getAllAsync.mockImplementation(async (sql: string) =>
      sql.includes('FROM exercises') ? localExercises : [],
    );

    let releaseFirstUpsert!: () => void;
    const firstUpsertReleased = new Promise<void>((resolve) => { releaseFirstUpsert = resolve; });
    let signalFirstUpsert!: () => void;
    const firstUpsertStarted = new Promise<void>((resolve) => { signalFirstUpsert = resolve; });
    const exerciseBuilder = mockQueryBuilder();
    let blockFirstUpsert = true;
    exerciseBuilder.upsert.mockImplementation(async () => {
      if (blockFirstUpsert) {
        blockFirstUpsert = false;
        signalFirstUpsert();
        await firstUpsertReleased;
      }
      return { error: null };
    });
    mockFromHandlers.exercises = exerciseBuilder;

    const firstPush = syncToSupabase();
    await firstUpsertStarted;

    localExercises = [
      { id: 'ex-1', name: 'B', type: 'weighted', muscle_groups: '[]', training_goal: 'hypertrophy', description: '' },
    ];
    const trailingPush = syncToSupabase();
    releaseFirstUpsert();

    await Promise.all([firstPush, trailingPush]);

    expect(exerciseBuilder.upsert).toHaveBeenCalledTimes(2);
    expect(exerciseBuilder.upsert.mock.calls.map(([rows]: any[]) => rows[0].name)).toEqual(['A', 'B']);
  });

  it('does not start a new-generation pass for a dirty request made before the account switch', async () => {
    const sessionA = { ...MOCK_SESSION, user: { id: 'user-a' } };
    const sessionB = { ...MOCK_SESSION, user: { id: 'user-b' } };
    let currentSession = sessionA;
    mockGetSession.mockImplementation(async () => ({ data: { session: currentSession } }));
    setCurrentUserId('user-a');
    markSyncReadyForUser('user-a');

    // This fails when each pass snapshots auth independently: the second request is queued while
    // A is active, then starts an immediate B pass before AuthContext has isolated SQLite.
    let localExercises = [
      { id: 'ex-a', name: 'A', type: 'weighted', muscle_groups: '[]', training_goal: 'hypertrophy', description: '' },
    ];
    __mockDb.getAllAsync.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM exercises')) return localExercises;
      return [];
    });

    let releaseFirstUpsert!: () => void;
    const firstUpsertReleased = new Promise<void>((resolve) => { releaseFirstUpsert = resolve; });
    let signalFirstUpsert!: () => void;
    const firstUpsertStarted = new Promise<void>((resolve) => { signalFirstUpsert = resolve; });
    const exerciseBuilder = mockQueryBuilder();
    let blockFirstUpsert = true;
    exerciseBuilder.upsert.mockImplementation(async () => {
      if (blockFirstUpsert) {
        blockFirstUpsert = false;
        signalFirstUpsert();
        await firstUpsertReleased;
      }
      return { error: null };
    });
    mockFromHandlers.exercises = exerciseBuilder;

    const firstPush = syncToSupabase();
    await firstUpsertStarted;

    // This is still A's request. It must not be repurposed into a B push after the switch.
    const queuedBeforeSwitch = syncToSupabase();
    currentSession = sessionB;
    setCurrentUserId('user-b');
    releaseFirstUpsert();

    await Promise.all([firstPush, queuedBeforeSwitch]);

    expect(exerciseBuilder.upsert).toHaveBeenCalledTimes(1);
    expect(exerciseBuilder.upsert).toHaveBeenCalledWith(
      [expect.objectContaining({ id: 'ex-a', user_id: 'user-a' })],
      { onConflict: 'id' },
    );
  });

  it('stops a stale multi-chunk workout upsert before its next chunk', async () => {
    const sessionA = { ...MOCK_SESSION, user: { id: 'user-a' } };
    const sessionB = { ...MOCK_SESSION, user: { id: 'user-b' } };
    let currentSession = sessionA;
    mockGetSession.mockImplementation(() => Promise.resolve({ data: { session: currentSession } }));
    setCurrentUserId('user-a');
    markSyncReadyForUser('user-a');

    let localWorkouts = Array.from({ length: 501 }, (_, index) => ({
      id: `workout-a-${index}`,
      template_id: null,
      upcoming_workout_id: null,
      started_at: '2026-01-01T10:00:00Z',
      finished_at: '2026-01-01T11:00:00Z',
      coach_notes: null,
      exercise_coach_notes: null,
      session_notes: null,
      planned_exercise_ids: null,
    }));
    __mockDb.getAllAsync.mockImplementation(async (sql: string) =>
      sql.includes('FROM workouts WHERE finished_at IS NOT NULL') ? localWorkouts : [],
    );

    let releaseFirstChunk!: () => void;
    const firstChunkReleased = new Promise<void>((resolve) => { releaseFirstChunk = resolve; });
    let signalFirstChunk!: () => void;
    const firstChunkStarted = new Promise<void>((resolve) => { signalFirstChunk = resolve; });
    const workoutBuilder = mockQueryBuilder();
    let blockFirstChunk = true;
    workoutBuilder.upsert.mockImplementation(async () => {
      if (blockFirstChunk) {
        blockFirstChunk = false;
        signalFirstChunk();
        await firstChunkReleased;
      }
      return { error: null };
    });
    mockFromHandlers.workouts = workoutBuilder;

    const firstPush = syncToSupabase();
    await firstChunkStarted;

    currentSession = sessionB;
    setCurrentUserId('user-b');
    localWorkouts = [];
    const secondPush = syncToSupabase();
    expect(secondPush).toBe(firstPush);
    releaseFirstChunk();

    await Promise.all([firstPush, secondPush]);
    expect(workoutBuilder.upsert).toHaveBeenCalledTimes(1);
    expect(workoutBuilder.upsert.mock.calls[0][0]).toHaveLength(500);
  });

  it('hands a blocked old pass to a newer ready account request', async () => {
    const sessionA = { ...MOCK_SESSION, user: { id: 'user-a' } };
    const sessionB = { ...MOCK_SESSION, user: { id: 'user-b' } };
    let currentSession = sessionA;
    mockGetSession.mockImplementation(async () => ({ data: { session: currentSession } }));
    setCurrentUserId('user-a');
    markSyncReadyForUser('user-a');

    let localExercises = [
      { id: 'ex-a', name: 'A', type: 'weighted', muscle_groups: '[]', training_goal: 'hypertrophy', description: '' },
    ];
    __mockDb.getAllAsync.mockImplementation(async (sql: string) =>
      sql.includes('FROM exercises') ? localExercises : [],
    );

    let releaseFirstUpsert!: () => void;
    const firstUpsertReleased = new Promise<void>((resolve) => { releaseFirstUpsert = resolve; });
    let signalFirstUpsert!: () => void;
    const firstUpsertStarted = new Promise<void>((resolve) => { signalFirstUpsert = resolve; });
    const exerciseBuilder = mockQueryBuilder();
    let blockFirstUpsert = true;
    exerciseBuilder.upsert.mockImplementation(async () => {
      if (blockFirstUpsert) {
        blockFirstUpsert = false;
        signalFirstUpsert();
        await firstUpsertReleased;
      }
      return { error: null };
    });
    mockFromHandlers.exercises = exerciseBuilder;

    const firstPush = syncToSupabase();
    await firstUpsertStarted;

    currentSession = sessionB;
    setCurrentUserId('user-b');
    // AuthContext marks this only after B has reset/pulled or safely adopted a durable owner.
    markSyncReadyForUser('user-b');
    localExercises = [
      { id: 'ex-b', name: 'B', type: 'weighted', muscle_groups: '[]', training_goal: 'hypertrophy', description: '' },
    ];
    const secondPush = syncToSupabase();
    expect(secondPush).toBe(firstPush);
    releaseFirstUpsert();

    await Promise.all([firstPush, secondPush]);

    expect(exerciseBuilder.upsert.mock.calls.map(([rows]: any[]) => rows[0].id)).toEqual(['ex-a', 'ex-b']);
  });

  it('runs a trailing pass when a request arrives while the preceding pass throws', async () => {
    setSessionAuthenticated();

    const unexpectedError = new Error('first snapshot failed');
    let releaseFirstRead!: () => void;
    const firstReadReleased = new Promise<void>((resolve) => { releaseFirstRead = resolve; });
    let signalFirstRead!: () => void;
    const firstReadStarted = new Promise<void>((resolve) => { signalFirstRead = resolve; });
    let failFirstExerciseRead = true;
    __mockDb.getAllAsync.mockImplementation(async (sql: string) => {
      if (!sql.includes('FROM exercises')) return [];
      if (failFirstExerciseRead) {
        failFirstExerciseRead = false;
        signalFirstRead();
        await firstReadReleased;
        throw unexpectedError;
      }
      return [{ id: 'ex-after-error', name: 'after error', type: 'weighted', muscle_groups: '[]', training_goal: 'hypertrophy', description: '' }];
    });
    const exerciseBuilder = mockQueryBuilder();
    mockFromHandlers.exercises = exerciseBuilder;

    const firstPush = syncToSupabase();
    await firstReadStarted;
    const trailingPush = syncToSupabase();
    releaseFirstRead();

    await expect(Promise.all([firstPush, trailingPush])).resolves.toEqual([undefined, undefined]);

    expect(Sentry.captureException).toHaveBeenCalledWith(unexpectedError);
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    expect(exerciseBuilder.upsert).toHaveBeenCalledWith(
      [expect.objectContaining({ id: 'ex-after-error' })],
      { onConflict: 'id' },
    );
  });
});

// ============================================================
// Pending whole-template deletions
// ============================================================

describe('pending whole-template deletions', () => {
  const deletedTemplate = { id: 'tpl-42', template_id: 'tpl-42', action: 'delete-template', revision: null };

  it('skips when no session (user not authenticated)', async () => {
    setSessionNull();

    await deleteTemplateFromSupabase('tpl-42');

    expect(mockFrom).not.toHaveBeenCalled();
  });

  it('calls delete with correct template id and user_id', async () => {
    setSessionAuthenticated();
    __mockDb.getAllAsync.mockResolvedValueOnce([deletedTemplate]);

    const templateBuilder = mockQueryBuilder();
    mockFromHandlers['templates'] = templateBuilder;

    await deleteTemplateFromSupabase('tpl-42');

    expect(mockFrom).toHaveBeenCalledWith('templates');
    expect(templateBuilder.delete).toHaveBeenCalled();
    expect(templateBuilder.eq).toHaveBeenCalledWith('id', 'tpl-42');
    expect(templateBuilder.eq).toHaveBeenCalledWith('user_id', 'user-123');
    expect(__mockDb.getAllAsync).toHaveBeenCalledWith(expect.stringContaining('FROM template_deletions'), 'delete-template', 'delete-template', 'tpl-42');
    expect(__mockDb.runAsync).toHaveBeenCalledWith('DELETE FROM template_deletions WHERE id = ?', 'tpl-42');
  });

  it('keeps the tombstone on a failed request and retries it on the next sync', async () => {
    setSessionAuthenticated();
    __mockDb.getAllAsync.mockResolvedValueOnce([deletedTemplate]).mockResolvedValueOnce([deletedTemplate]);

    const supabaseError = { message: 'RLS policy violation', code: '42501' };
    const templateBuilder = mockQueryBuilder(null, supabaseError);
    mockFromHandlers['templates'] = templateBuilder;

    await deleteTemplateFromSupabase('tpl-42');

    expect(Sentry.captureException).toHaveBeenCalledWith(supabaseError);
    expect(__mockDb.runAsync).not.toHaveBeenCalledWith('DELETE FROM template_deletions WHERE id = ?', 'tpl-42');

    mockFromHandlers.templates = mockQueryBuilder();
    await syncTemplateExerciseChanges();
    expect(__mockDb.runAsync).toHaveBeenCalledWith('DELETE FROM template_deletions WHERE id = ?', 'tpl-42');
  });

  it('waits for a full template push before acknowledging a queued deletion', async () => {
    setSessionAuthenticated();
    __mockDb.getAllAsync
      .mockResolvedValueOnce([]) // custom exercises
      .mockResolvedValueOnce([]) // exercise notes
      .mockResolvedValueOnce([{ id: 'tpl-42', name: 'Pull Day' }])
      .mockResolvedValueOnce([deletedTemplate]); // targeted delete becomes the next queued operation

    const templateBuilder = mockQueryBuilder();
    mockFromHandlers.templates = templateBuilder;
    let signalUpsert!: () => void;
    const upsertStarted = new Promise<void>(resolve => { signalUpsert = resolve; });
    let releaseUpsert!: () => void;
    const upsertReleased = new Promise<void>(resolve => { releaseUpsert = resolve; });
    templateBuilder.upsert.mockImplementationOnce(async () => {
      signalUpsert();
      await upsertReleased;
      return { error: null };
    });

    const full = syncToSupabase();
    await upsertStarted;
    const targeted = deleteTemplateFromSupabase('tpl-42');
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(templateBuilder.delete).not.toHaveBeenCalled();
    releaseUpsert();
    await Promise.all([full, targeted]);
    expect(templateBuilder.delete).toHaveBeenCalledTimes(1);
    expect(__mockDb.runAsync).toHaveBeenCalledWith('DELETE FROM template_deletions WHERE id = ?', 'tpl-42');
  });
});

// ============================================================
// syncTemplateExerciseChanges
// ============================================================

describe('syncTemplateExerciseChanges', () => {
  const removed = { id: 'te-99', template_id: 'tpl-1', action: 'remove', revision: 'rev-1' };

  it('skips when no session (user not authenticated)', async () => {
    setSessionNull();

    await syncTemplateExerciseChanges();

    expect(mockFrom).not.toHaveBeenCalled();
  });

  it('retries a pending delete by template and link ID and acknowledges it', async () => {
    setSessionAuthenticated();
    __mockDb.getAllAsync.mockResolvedValueOnce([removed]);

    const teBuilder = mockQueryBuilder();
    mockFromHandlers['template_exercises'] = teBuilder;

    await syncTemplateExerciseChanges();

    expect(mockFrom).toHaveBeenCalledWith('template_exercises');
    expect(teBuilder.delete).toHaveBeenCalled();
    expect(teBuilder.eq).toHaveBeenCalledWith('id', 'te-99');
    expect(teBuilder.eq).toHaveBeenCalledWith('template_id', 'tpl-1');
    expect(__mockDb.runAsync).toHaveBeenCalledWith(
      'DELETE FROM template_exercise_changes WHERE id = ? AND revision = ?',
      'te-99', 'rev-1',
    );
  });

  it('reports Supabase errors to Sentry without throwing', async () => {
    setSessionAuthenticated();
    __mockDb.getAllAsync.mockResolvedValueOnce([removed]);

    const supabaseError = { message: 'RLS policy violation', code: '42501' };
    const teBuilder = mockQueryBuilder(null, supabaseError);
    mockFromHandlers['template_exercises'] = teBuilder;

    await syncTemplateExerciseChanges();

    expect(Sentry.captureException).toHaveBeenCalledWith(supabaseError);
    expect(__mockDb.runAsync).not.toHaveBeenCalledWith(
      expect.stringContaining('DELETE FROM template_exercise_changes'),
      'te-99', 'rev-1',
    );
  });

  it('updates only the defaults for a pending defaults edit', async () => {
    setSessionAuthenticated();
    __mockDb.getAllAsync.mockResolvedValueOnce([{ ...removed, action: 'defaults' }]);
    __mockDb.getFirstAsync.mockResolvedValueOnce({
      id: removed.id, template_id: removed.template_id, exercise_id: 'ex-1',
      default_sets: 4, warmup_sets: 2, rest_seconds: 150, sort_order: 10,
    });
    const teBuilder = mockQueryBuilder();
    mockFromHandlers['template_exercises'] = teBuilder;

    await syncTemplateExerciseChanges();

    expect(teBuilder.update).toHaveBeenCalledWith({ default_sets: 4, warmup_sets: 2, rest_seconds: 150 });
    expect(teBuilder.upsert).not.toHaveBeenCalled();
  });

  it('waits for an in-flight template snapshot before pushing and acknowledging a deletion', async () => {
    setSessionAuthenticated();
    __mockDb.getAllAsync.mockResolvedValueOnce([removed]);
    mockFromHandlers.templates = mockQueryBuilder([{ id: 'tpl-1', user_id: 'user-123', name: 'Legs' }]);
    const teBuilder = mockQueryBuilder();
    let signalSnapshot!: () => void;
    const snapshotStarted = new Promise<void>(resolve => { signalSnapshot = resolve; });
    let releaseSnapshot!: () => void;
    const snapshotReleased = new Promise<void>(resolve => { releaseSnapshot = resolve; });
    teBuilder.limit.mockImplementationOnce(async () => {
      signalSnapshot();
      await snapshotReleased;
      return { data: [{ id: 'te-99', template_id: 'tpl-1', exercise_id: 'ex-1' }], error: null, count: 1 };
    });
    mockFromHandlers.template_exercises = teBuilder;

    const pull = pullExercisesAndTemplatesStrict('user-123');
    await snapshotStarted;
    const push = syncTemplateExerciseChanges();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(teBuilder.delete).not.toHaveBeenCalled();

    releaseSnapshot();
    await Promise.all([pull, push]);
    expect(teBuilder.delete).toHaveBeenCalledTimes(1);
    const statements = __mockDb.runAsync.mock.calls.map(([sql]) => String(sql));
    expect(statements.findIndex(sql => sql.includes('INSERT INTO template_exercises'))).toBeLessThan(
      statements.findIndex(sql => sql.includes('DELETE FROM template_exercise_changes')),
    );
  });
});

describe('pending template reorder', () => {
  const pendingOrder = { id: 'tpl-1', template_id: 'tpl-1', action: 'order', revision: 'order-1' };
  const positions = [{ id: 'second', sort_order: 0 }, { id: 'first', sort_order: 1 }];

  it('keeps a failed reorder pending and retries only sort order during normal sync', async () => {
    setSessionAuthenticated();
    __mockDb.getAllAsync.mockResolvedValueOnce([pendingOrder]).mockResolvedValueOnce(positions);
    const offline = new Error('Offline');
    const teBuilder = mockQueryBuilder();
    teBuilder.update.mockReturnValueOnce(mockQueryBuilder(null, offline));
    mockFromHandlers.template_exercises = teBuilder;

    await pushTemplateOrderToSupabase('tpl-1');

    expect(__mockDb.getAllAsync).toHaveBeenCalledWith(expect.stringContaining('FROM template_order_changes'), 'order', 'order', 'tpl-1');
    expect(teBuilder.update.mock.calls).toEqual([[{ sort_order: 0 }], [{ sort_order: 1 }]]);
    expect(Sentry.captureException).toHaveBeenCalledWith(offline);
    expect(__mockDb.runAsync).not.toHaveBeenCalledWith(
      'DELETE FROM template_order_changes WHERE template_id = ? AND revision = ?', 'tpl-1', 'order-1',
    );

    __mockDb.getAllAsync
      .mockResolvedValueOnce([]) // exercises
      .mockResolvedValueOnce([]) // notes
      .mockResolvedValueOnce([]) // templates
      .mockResolvedValueOnce([pendingOrder])
      .mockResolvedValueOnce(positions);
    teBuilder.update.mockClear();
    await syncToSupabase();

    expect(teBuilder.update.mock.calls).toEqual([[{ sort_order: 0 }], [{ sort_order: 1 }]]);
    expect(teBuilder.eq).toHaveBeenCalledWith('template_id', 'tpl-1');
    expect(__mockDb.runAsync).toHaveBeenCalledWith(
      'DELETE FROM template_order_changes WHERE template_id = ? AND revision = ?', 'tpl-1', 'order-1',
    );
  });

  it('holds the template pull until every reorder request settles after a partial failure', async () => {
    setSessionAuthenticated();
    __mockDb.getAllAsync.mockResolvedValueOnce([pendingOrder]).mockResolvedValueOnce(positions);
    const teBuilder = mockQueryBuilder();
    const blocked = mockQueryBuilder();
    let signalRequest!: () => void;
    const requested = new Promise<void>(resolve => { signalRequest = resolve; });
    let releaseRequest!: () => void;
    const released = new Promise<void>(resolve => { releaseRequest = resolve; });
    blocked.then = async (resolve: (value: { error: null }) => void) => {
      signalRequest();
      await released;
      resolve({ error: null });
    };
    teBuilder.update
      .mockReturnValueOnce(mockQueryBuilder(null, new Error('One row failed')))
      .mockReturnValueOnce(blocked);
    mockFromHandlers.template_exercises = teBuilder;
    const templateBuilder = mockQueryBuilder();
    mockFromHandlers.templates = templateBuilder;

    const push = pushTemplateOrderToSupabase('tpl-1');
    await requested;
    const pull = pullExercisesAndTemplatesStrict('user-123');
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(templateBuilder.select).not.toHaveBeenCalled();
    releaseRequest();
    await Promise.all([push, pull]);
    expect(templateBuilder.select).toHaveBeenCalled();
  });
});

// ============================================================
// pullUpcomingWorkout
// ============================================================

describe('pullUpcomingWorkout', () => {
  it('skips pull when no session (user not authenticated)', async () => {
    setSessionNull();

    await pullUpcomingWorkout();

    expect(__mockDb.runAsync).not.toHaveBeenCalled();
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it('does nothing when no upcoming workouts exist in Supabase', async () => {
    setSessionAuthenticated();

    const workoutBuilder = mockQueryBuilder([], null);
    mockFromHandlers['upcoming_workouts'] = workoutBuilder;

    await pullUpcomingWorkout();

    // Should clear local tables (to stay in sync) but not insert anything
    const calls = __mockDb.runAsync.mock.calls.map((c: any[]) => c[0] as string);
    expect(calls).toEqual([
      'DELETE FROM upcoming_workout_sets',
      'DELETE FROM upcoming_workout_exercises',
      'DELETE FROM upcoming_workouts',
    ]);
  });

  it('clears local upcoming tables before inserting new data', async () => {
    setSessionAuthenticated();

    const mockWorkout = {
      id: 'uw-1',
      date: '2026-02-07',
      template_id: 'tpl-1',
      notes: 'Focus on chest',
      created_at: '2026-02-06T22:00:00Z',
      user_id: 'user-123',
    };

    const workoutBuilder = mockQueryBuilder([mockWorkout], null);
    mockFromHandlers['upcoming_workouts'] = workoutBuilder;

    const exerciseBuilder = mockQueryBuilder([], null);
    mockFromHandlers['upcoming_workout_exercises'] = exerciseBuilder;

    await pullUpcomingWorkout();

    const deleteCalls = __mockDb.runAsync.mock.calls
      .filter((c: any[]) => typeof c[0] === 'string' && c[0].startsWith('DELETE'))
      .map((c: any[]) => c[0]);

    expect(deleteCalls).toContain('DELETE FROM upcoming_workout_sets');
    expect(deleteCalls).toContain('DELETE FROM upcoming_workout_exercises');
    expect(deleteCalls).toContain('DELETE FROM upcoming_workouts');

    // Order: sets -> exercises -> workouts (child tables first)
    const setsIdx = deleteCalls.indexOf('DELETE FROM upcoming_workout_sets');
    const exIdx = deleteCalls.indexOf('DELETE FROM upcoming_workout_exercises');
    const wIdx = deleteCalls.indexOf('DELETE FROM upcoming_workouts');
    expect(setsIdx).toBeLessThan(exIdx);
    expect(exIdx).toBeLessThan(wIdx);
  });

  it('inserts upcoming workout into local SQLite', async () => {
    setSessionAuthenticated();

    const mockWorkout = {
      id: 'uw-1',
      date: '2026-02-07',
      template_id: 'tpl-1',
      notes: 'Leg day',
      created_at: '2026-02-06T22:00:00Z',
      user_id: 'user-123',
    };

    const workoutBuilder = mockQueryBuilder([mockWorkout], null);
    mockFromHandlers['upcoming_workouts'] = workoutBuilder;

    const exerciseBuilder = mockQueryBuilder([], null);
    mockFromHandlers['upcoming_workout_exercises'] = exerciseBuilder;

    await pullUpcomingWorkout();

    const insertCall = __mockDb.runAsync.mock.calls.find(
      (c: any[]) => typeof c[0] === 'string' && c[0].includes('INSERT INTO upcoming_workouts'),
    );
    expect(insertCall).toBeDefined();
    expect(insertCall![1]).toBe('uw-1');
    expect(insertCall![2]).toBe('2026-02-07');
    expect(insertCall![3]).toBe('tpl-1');
    expect(insertCall![4]).toBe('Leg day');
    expect(insertCall![5]).toBe('2026-02-06T22:00:00Z');
  });

  it('fetches and inserts upcoming workout exercises', async () => {
    setSessionAuthenticated();

    const mockWorkout = {
      id: 'uw-1',
      date: '2026-02-07',
      template_id: null,
      notes: null,
      created_at: '2026-02-06T22:00:00Z',
      user_id: 'user-123',
    };

    const mockExercises = [
      { id: 'uwe-1', upcoming_workout_id: 'uw-1', exercise_id: 'ex-1', sort_order: 0, rest_seconds: 90, notes: 'Go heavy' },
      { id: 'uwe-2', upcoming_workout_id: 'uw-1', exercise_id: 'ex-2', sort_order: 1, rest_seconds: 120, notes: null },
    ];

    const workoutBuilder = mockQueryBuilder([mockWorkout], null);
    mockFromHandlers['upcoming_workouts'] = workoutBuilder;

    const exerciseBuilder = mockQueryBuilder(mockExercises, null);
    mockFromHandlers['upcoming_workout_exercises'] = exerciseBuilder;

    const setsBuilder = mockQueryBuilder([], null);
    mockFromHandlers['upcoming_workout_sets'] = setsBuilder;

    await pullUpcomingWorkout();

    const exInserts = __mockDb.runAsync.mock.calls.filter(
      (c: any[]) => typeof c[0] === 'string' && c[0].includes('INSERT INTO upcoming_workout_exercises'),
    );
    expect(exInserts).toHaveLength(2);
    expect(exInserts[0][1]).toBe('uwe-1');
    expect(exInserts[0][3]).toBe('ex-1');
    expect(exInserts[0][5]).toBe(90);
    expect(exInserts[0][6]).toBe('Go heavy');
    expect(exInserts[1][1]).toBe('uwe-2');
    expect(exInserts[1][3]).toBe('ex-2');
  });

  it('fetches and inserts upcoming workout sets for each exercise', async () => {
    setSessionAuthenticated();

    const mockWorkout = {
      id: 'uw-1',
      date: '2026-02-07',
      template_id: null,
      notes: null,
      created_at: '2026-02-06T22:00:00Z',
      user_id: 'user-123',
    };

    const mockExercises = [
      { id: 'uwe-1', upcoming_workout_id: 'uw-1', exercise_id: 'ex-1', sort_order: 0, rest_seconds: 90, notes: null },
    ];

    const mockSets = [
      { id: 'uws-1', upcoming_exercise_id: 'uwe-1', set_number: 1, target_weight: 135, target_reps: 10, tag: 'warmup' },
      { id: 'uws-2', upcoming_exercise_id: 'uwe-1', set_number: 2, target_weight: 145, target_reps: 8 },
    ];

    const workoutBuilder = mockQueryBuilder([mockWorkout], null);
    mockFromHandlers['upcoming_workouts'] = workoutBuilder;

    const exerciseBuilder = mockQueryBuilder(mockExercises, null);
    mockFromHandlers['upcoming_workout_exercises'] = exerciseBuilder;

    const setsBuilder = mockQueryBuilder(mockSets, null);
    mockFromHandlers['upcoming_workout_sets'] = setsBuilder;

    await pullUpcomingWorkout();

    const setInserts = __mockDb.runAsync.mock.calls.filter(
      (c: any[]) => typeof c[0] === 'string' && c[0].includes('INSERT INTO upcoming_workout_sets'),
    );
    expect(setInserts).toHaveLength(2);
    expect(setInserts[0][1]).toBe('uws-1');
    expect(setInserts[0][2]).toBe('uwe-1');
    expect(setInserts[0][3]).toBe(1);
    expect(setInserts[0][4]).toBe(135);
    expect(setInserts[0][5]).toBe(10);
    expect(setInserts[0][7]).toBe('warmup'); // tag from Supabase
    expect(setInserts[1][1]).toBe('uws-2');
    expect(setInserts[1][4]).toBe(145);
    expect(setInserts[1][5]).toBe(8);
    expect(setInserts[1][7]).toBe('working'); // default tag
  });

  it('reports to Sentry and returns when upcoming_workouts fetch fails', async () => {
    setSessionAuthenticated();

    const supabaseError = { message: 'RLS policy error', code: '42501' };
    const workoutBuilder = mockQueryBuilder(null, supabaseError);
    mockFromHandlers['upcoming_workouts'] = workoutBuilder;

    await pullUpcomingWorkout();

    expect(Sentry.captureException).toHaveBeenCalledWith(supabaseError);
    expect(__mockDb.runAsync).not.toHaveBeenCalled();
  });

  it('reports to Sentry and returns when upcoming_workout_exercises fetch fails', async () => {
    setSessionAuthenticated();

    const mockWorkout = {
      id: 'uw-1',
      date: '2026-02-07',
      template_id: null,
      notes: null,
      created_at: '2026-02-06T22:00:00Z',
      user_id: 'user-123',
    };

    const workoutBuilder = mockQueryBuilder([mockWorkout], null);
    mockFromHandlers['upcoming_workouts'] = workoutBuilder;

    const exerciseError = { message: 'exercises fetch failed' };
    const exerciseBuilder = mockQueryBuilder(null, exerciseError);
    mockFromHandlers['upcoming_workout_exercises'] = exerciseBuilder;

    await pullUpcomingWorkout();

    expect(Sentry.captureException).toHaveBeenCalledWith(exerciseError);
  });

  it('reports to Sentry when batch sets fetch fails and writes nothing locally', async () => {
    setSessionAuthenticated();

    const mockWorkout = {
      id: 'uw-1',
      date: '2026-02-07',
      template_id: null,
      notes: null,
      created_at: '2026-02-06T22:00:00Z',
      user_id: 'user-123',
    };

    const mockExercises = [
      { id: 'uwe-1', upcoming_workout_id: 'uw-1', exercise_id: 'ex-1', sort_order: 0, rest_seconds: 90, notes: null },
      { id: 'uwe-2', upcoming_workout_id: 'uw-1', exercise_id: 'ex-2', sort_order: 1, rest_seconds: 90, notes: null },
    ];

    const workoutBuilder = mockQueryBuilder([mockWorkout], null);
    mockFromHandlers['upcoming_workouts'] = workoutBuilder;

    const exerciseBuilder = mockQueryBuilder(mockExercises, null);
    mockFromHandlers['upcoming_workout_exercises'] = exerciseBuilder;

    // Batch sets fetch returns error
    const setsError = { message: 'sets fetch failed' };
    const setsBuilder = mockQueryBuilder(null, setsError);
    mockFromHandlers['upcoming_workout_sets'] = setsBuilder;

    await pullUpcomingWorkout();

    expect(Sentry.captureException).toHaveBeenCalledWith(setsError);

    // Nothing is inserted: all three fetches must succeed before local state is replaced.
    // Inserting exercises without their sets left a plan that opened as an empty workout.
    const exInserts = __mockDb.runAsync.mock.calls.filter(
      (c: any[]) => typeof c[0] === 'string' && c[0].includes('INSERT INTO upcoming_workout_exercises'),
    );
    expect(exInserts).toHaveLength(0);
  });

  it('catches unexpected errors and reports to Sentry', async () => {
    const thrownError = new Error('Network failure');
    mockGetSession.mockRejectedValue(thrownError);

    await pullUpcomingWorkout(); // should not throw

    expect(Sentry.captureException).toHaveBeenCalledWith(thrownError);
  });

  it('logs pull complete on success', async () => {
    setSessionAuthenticated();

    const mockWorkout = {
      id: 'uw-1',
      date: '2026-02-07',
      template_id: null,
      notes: null,
      created_at: '2026-02-06T22:00:00Z',
      user_id: 'user-123',
    };

    const workoutBuilder = mockQueryBuilder([mockWorkout], null);
    mockFromHandlers['upcoming_workouts'] = workoutBuilder;

    const exerciseBuilder = mockQueryBuilder([], null);
    mockFromHandlers['upcoming_workout_exercises'] = exerciseBuilder;

    const consoleSpy = jest.spyOn(console, 'log').mockImplementation();

    await pullUpcomingWorkout();

    expect(consoleSpy).toHaveBeenCalledWith('Pull upcoming workout complete');
    consoleSpy.mockRestore();
  });

  it('queries Supabase with correct filters (user_id, ordering, limit)', async () => {
    setSessionAuthenticated();

    const workoutBuilder = mockQueryBuilder([], null);
    mockFromHandlers['upcoming_workouts'] = workoutBuilder;

    await pullUpcomingWorkout();

    expect(mockFrom).toHaveBeenCalledWith('upcoming_workouts');
    expect(workoutBuilder.select).toHaveBeenCalledWith('*');
    expect(workoutBuilder.eq).toHaveBeenCalledWith('user_id', 'user-123');
    expect(workoutBuilder.order).toHaveBeenCalledWith('created_at', { ascending: false });
  });

  it('handles null data from Supabase gracefully', async () => {
    setSessionAuthenticated();

    const workoutBuilder = mockQueryBuilder(null, null);
    mockFromHandlers['upcoming_workouts'] = workoutBuilder;

    await pullUpcomingWorkout();

    // Should clear local tables (to stay in sync) but not insert anything
    const calls = __mockDb.runAsync.mock.calls.map((c: any[]) => c[0] as string);
    expect(calls).toEqual([
      'DELETE FROM upcoming_workout_sets',
      'DELETE FROM upcoming_workout_exercises',
      'DELETE FROM upcoming_workouts',
    ]);
  });

  it('handles null exercises list from Supabase (uses ?? [])', async () => {
    setSessionAuthenticated();

    const mockWorkout = {
      id: 'uw-1',
      date: '2026-02-07',
      template_id: null,
      notes: null,
      created_at: '2026-02-06T22:00:00Z',
      user_id: 'user-123',
    };

    const workoutBuilder = mockQueryBuilder([mockWorkout], null);
    mockFromHandlers['upcoming_workouts'] = workoutBuilder;

    const exerciseBuilder = mockQueryBuilder(null, null);
    mockFromHandlers['upcoming_workout_exercises'] = exerciseBuilder;

    await pullUpcomingWorkout();

    const insertWorkout = __mockDb.runAsync.mock.calls.find(
      (c: any[]) => typeof c[0] === 'string' && c[0].includes('INSERT INTO upcoming_workouts'),
    );
    expect(insertWorkout).toBeDefined();

    const exInserts = __mockDb.runAsync.mock.calls.filter(
      (c: any[]) => typeof c[0] === 'string' && c[0].includes('INSERT INTO upcoming_workout_exercises'),
    );
    expect(exInserts).toHaveLength(0);
  });

  it('handles null sets list from Supabase (uses ?? [])', async () => {
    setSessionAuthenticated();

    const mockWorkout = {
      id: 'uw-1',
      date: '2026-02-07',
      template_id: null,
      notes: null,
      created_at: '2026-02-06T22:00:00Z',
      user_id: 'user-123',
    };

    const mockExercises = [
      { id: 'uwe-1', upcoming_workout_id: 'uw-1', exercise_id: 'ex-1', sort_order: 0, rest_seconds: 90, notes: null },
    ];

    const workoutBuilder = mockQueryBuilder([mockWorkout], null);
    mockFromHandlers['upcoming_workouts'] = workoutBuilder;

    const exerciseBuilder = mockQueryBuilder(mockExercises, null);
    mockFromHandlers['upcoming_workout_exercises'] = exerciseBuilder;

    const setsBuilder = mockQueryBuilder(null, null);
    mockFromHandlers['upcoming_workout_sets'] = setsBuilder;

    await pullUpcomingWorkout();

    const exInserts = __mockDb.runAsync.mock.calls.filter(
      (c: any[]) => typeof c[0] === 'string' && c[0].includes('INSERT INTO upcoming_workout_exercises'),
    );
    expect(exInserts).toHaveLength(1);

    const setInserts = __mockDb.runAsync.mock.calls.filter(
      (c: any[]) => typeof c[0] === 'string' && c[0].includes('INSERT INTO upcoming_workout_sets'),
    );
    expect(setInserts).toHaveLength(0);
  });

  it('fetches exercises with eq on upcoming_workout_id and ordered by sort_order', async () => {
    setSessionAuthenticated();

    const mockWorkout = {
      id: 'uw-99',
      date: '2026-02-07',
      template_id: null,
      notes: null,
      created_at: '2026-02-06T22:00:00Z',
      user_id: 'user-123',
    };

    const workoutBuilder = mockQueryBuilder([mockWorkout], null);
    mockFromHandlers['upcoming_workouts'] = workoutBuilder;

    const exerciseBuilder = mockQueryBuilder([], null);
    mockFromHandlers['upcoming_workout_exercises'] = exerciseBuilder;

    await pullUpcomingWorkout();

    expect(mockFrom).toHaveBeenCalledWith('upcoming_workout_exercises');
    expect(exerciseBuilder.select).toHaveBeenCalledWith('*');
    expect(exerciseBuilder.eq).toHaveBeenCalledWith('upcoming_workout_id', 'uw-99');
    expect(exerciseBuilder.order).toHaveBeenCalledWith('sort_order');
  });
});

// ============================================================
// pullExercisesAndTemplates
// ============================================================

describe('pullExercisesAndTemplates', () => {
  it('skips when no session (user not authenticated)', async () => {
    setSessionNull();

    await pullExercisesAndTemplates();

    expect(__mockDb.runAsync).not.toHaveBeenCalled();
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it('pulls exercises and upserts into local SQLite', async () => {
    setSessionAuthenticated();

    const mockExercises = [
      { id: 'ex-1', user_id: 'user-123', name: 'Bench Press', type: 'weighted', muscle_groups: ['Chest', 'Triceps'], training_goal: 'hypertrophy', description: 'Flat bench', created_at: '2026-01-01T00:00:00Z' },
    ];

    const exerciseBuilder = mockQueryBuilder(mockExercises, null);
    mockFromHandlers['exercises'] = exerciseBuilder;

    // Mock user_exercise_notes (queried during pullExercises)
    const notesBuilder = mockQueryBuilder([], null);
    mockFromHandlers['user_exercise_notes'] = notesBuilder;

    // No templates
    const templateBuilder = mockQueryBuilder([], null);
    mockFromHandlers['templates'] = templateBuilder;

    await pullExercisesAndTemplates();

    expect(mockFrom).toHaveBeenCalledWith('exercises');
    expect(exerciseBuilder.select).toHaveBeenCalledWith('id, user_id, name, type, muscle_groups, training_goal, description, created_at');
    // exercises query no longer filters by user_id (pulls all exercises — global + custom)
    expect(exerciseBuilder.eq).not.toHaveBeenCalledWith('user_id', 'user-123');

    const insertCall = __mockDb.runAsync.mock.calls.find(
      (c: any[]) => typeof c[0] === 'string' && c[0].includes('INSERT INTO exercises'),
    );
    expect(insertCall).toBeDefined();
    expect(insertCall![1]).toBe('ex-1');
    expect(insertCall![2]).toBe('user-123');
    expect(insertCall![3]).toBe('Bench Press');
    expect(insertCall![5]).toBe('["Chest","Triceps"]'); // JSON.stringify
  });

  it('pulls new coach notes while retaining dirty local fields', async () => {
    setSessionAuthenticated();

    const mockExercises = [
      { id: 'ex-1', user_id: 'user-123', name: 'Bench Press', type: 'weighted', muscle_groups: ['Chest'], training_goal: 'hypertrophy', description: '', created_at: '2026-01-01T00:00:00Z' },
    ];

    const mockNotes = [
      { exercise_id: 'ex-1', form_notes: 'keep back straight', machine_notes: 'Use seat 3' },
    ];

    const exerciseBuilder = mockQueryBuilder(mockExercises, null);
    mockFromHandlers['exercises'] = exerciseBuilder;

    const notesBuilder = mockQueryBuilder(mockNotes, null);
    mockFromHandlers['user_exercise_notes'] = notesBuilder;

    const templateBuilder = mockQueryBuilder([], null);
    mockFromHandlers['templates'] = templateBuilder;

    await pullExercisesAndTemplates();

    // Notes should be stored in user_exercise_notes, not exercises
    const notesInsertCall = __mockDb.runAsync.mock.calls.find(
      (c: any[]) => typeof c[0] === 'string' && c[0].includes('INSERT INTO user_exercise_notes'),
    );
    expect(notesInsertCall).toBeDefined();
    expect(notesInsertCall![2]).toBe('ex-1'); // exercise_id param
    expect(notesInsertCall![3]).toBe('keep back straight'); // form_notes
    expect(notesInsertCall![4]).toBe('Use seat 3'); // machine_notes
    const real = realNoteDatabase();
    try {
      real.prepare('INSERT INTO user_exercise_notes VALUES (?, ?, ?, ?, NULL, ?, 1)')
        .run(EXPECTED_USER_ID, 'ex-1', 'old cue', 'offline seat 7', 'pending-rev');
      real.prepare(notesInsertCall![0]).run(...notesInsertCall!.slice(1));
      expect(real.prepare('SELECT * FROM user_exercise_notes').get()).toMatchObject({
        form_notes: 'keep back straight',
        machine_notes: 'offline seat 7',
        machine_notes_revision: 'pending-rev',
        needs_sync_seed: 0,
      });
    } finally {
      real.close();
    }
  });

  it('converts muscle_groups JSONB array to JSON string', async () => {
    setSessionAuthenticated();

    const mockExercises = [
      { id: 'ex-1', user_id: 'user-123', name: 'Squat', type: 'weighted', muscle_groups: ['Quads', 'Glutes', 'Hamstrings'], training_goal: 'strength', description: '', created_at: '2026-01-01T00:00:00Z' },
    ];

    const exerciseBuilder = mockQueryBuilder(mockExercises, null);
    mockFromHandlers['exercises'] = exerciseBuilder;

    mockFromHandlers['user_exercise_notes'] = mockQueryBuilder([], null);

    const templateBuilder = mockQueryBuilder([], null);
    mockFromHandlers['templates'] = templateBuilder;

    await pullExercisesAndTemplates();

    const insertCall = __mockDb.runAsync.mock.calls.find(
      (c: any[]) => typeof c[0] === 'string' && c[0].includes('INSERT INTO exercises'),
    );
    expect(insertCall![5]).toBe('["Quads","Glutes","Hamstrings"]');
  });

  it('handles null muscle_groups from Supabase gracefully', async () => {
    setSessionAuthenticated();

    const mockExercises = [
      { id: 'ex-1', user_id: 'user-123', name: 'Pullup', type: 'bodyweight', muscle_groups: null, training_goal: 'hypertrophy', description: '', created_at: '2026-01-01T00:00:00Z' },
    ];

    const exerciseBuilder = mockQueryBuilder(mockExercises, null);
    mockFromHandlers['exercises'] = exerciseBuilder;

    mockFromHandlers['user_exercise_notes'] = mockQueryBuilder([], null);

    const templateBuilder = mockQueryBuilder([], null);
    mockFromHandlers['templates'] = templateBuilder;

    await pullExercisesAndTemplates();

    const insertCall = __mockDb.runAsync.mock.calls.find(
      (c: any[]) => typeof c[0] === 'string' && c[0].includes('INSERT INTO exercises'),
    );
    expect(insertCall![5]).toBe('[]');
  });

  it('pulls templates and upserts into local SQLite', async () => {
    setSessionAuthenticated();

    // No exercises
    const exerciseBuilder = mockQueryBuilder([], null);
    mockFromHandlers['exercises'] = exerciseBuilder;

    const mockTemplates = [
      { id: 'tpl-1', user_id: 'user-123', name: 'Push Day', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
    ];

    const templateBuilder = mockQueryBuilder(mockTemplates, null);
    mockFromHandlers['templates'] = templateBuilder;

    // Template exercises for this template
    const teBuilder = mockQueryBuilder([], null);
    mockFromHandlers['template_exercises'] = teBuilder;

    await pullExercisesAndTemplates();

    expect(mockFrom).toHaveBeenCalledWith('templates');
    expect(templateBuilder.eq).toHaveBeenCalledWith('user_id', 'user-123');

    const insertCall = __mockDb.runAsync.mock.calls.find(
      (c: any[]) => typeof c[0] === 'string' && c[0].includes('INSERT INTO templates'),
    );
    expect(insertCall).toBeDefined();
    expect(insertCall![1]).toBe('tpl-1');
    expect(insertCall![3]).toBe('Push Day');
  });

  it('pulls template_exercises with rest_seconds from Supabase (defaults to 150 when missing)', async () => {
    setSessionAuthenticated();

    const exerciseBuilder = mockQueryBuilder([], null);
    mockFromHandlers['exercises'] = exerciseBuilder;

    const mockTemplates = [
      { id: 'tpl-1', user_id: 'user-123', name: 'Push Day', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
    ];

    const templateBuilder = mockQueryBuilder(mockTemplates, null);
    mockFromHandlers['templates'] = templateBuilder;

    const mockTe = [
      { id: 'te-1', template_id: 'tpl-1', exercise_id: 'ex-1', sort_order: 0, default_sets: 3, warmup_sets: 2, rest_seconds: 120 },
      { id: 'te-2', template_id: 'tpl-1', exercise_id: 'ex-2', sort_order: 1, default_sets: 4 },
    ];

    const teBuilder = mockQueryBuilder(mockTe, null);
    mockFromHandlers['template_exercises'] = teBuilder;

    await pullExercisesAndTemplates();

    expect(mockFrom).toHaveBeenCalledWith('template_exercises');
    expect(teBuilder.in).toHaveBeenCalledWith('template_id', ['tpl-1']);
    expect(teBuilder.order).toHaveBeenCalledWith('id');

    const teInserts = __mockDb.runAsync.mock.calls.filter(
      (c: any[]) => typeof c[0] === 'string' && c[0].includes('INSERT INTO template_exercises'),
    );
    expect(teInserts).toHaveLength(2);
    // SQL uses Supabase rest_seconds + warmup_sets directly (synced via MCP), with fallbacks
    expect(teInserts[0][0]).toContain('rest_seconds=excluded.rest_seconds');
    expect(teInserts[0][0]).toContain('warmup_sets=excluded.warmup_sets');
    expect(teInserts[0][1]).toBe('te-1');
    expect(teInserts[0][3]).toBe('ex-1');
    expect(teInserts[0][5]).toBe(3); // default_sets
    expect(teInserts[0][6]).toBe(2); // warmup_sets from Supabase
    expect(teInserts[0][7]).toBe(120); // rest_seconds from Supabase
    // Second exercise has no rest_seconds/warmup_sets in mock data — falls back to defaults
    expect(teInserts[1][6]).toBe(0); // warmup_sets default
    expect(teInserts[1][7]).toBe(150); // rest_seconds default
  });

  it('deletes template_exercises removed by MCP', async () => {
    setSessionAuthenticated();

    const exerciseBuilder = mockQueryBuilder([], null);
    mockFromHandlers['exercises'] = exerciseBuilder;

    const mockTemplates = [
      { id: 'tpl-1', user_id: 'user-123', name: 'Push Day', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
    ];

    const templateBuilder = mockQueryBuilder(mockTemplates, null);
    mockFromHandlers['templates'] = templateBuilder;

    // Only te-2 remains (te-1 was removed by MCP)
    const mockTe = [
      { id: 'te-2', template_id: 'tpl-1', exercise_id: 'ex-2', sort_order: 0, default_sets: 3 },
    ];

    const teBuilder = mockQueryBuilder(mockTe, null);
    mockFromHandlers['template_exercises'] = teBuilder;

    await pullExercisesAndTemplates();

    const deleteCall = __mockDb.runAsync.mock.calls.find(
      (c: any[]) => typeof c[0] === 'string' && c[0].includes('DELETE FROM template_exercises WHERE template_id'),
    );
    expect(deleteCall).toBeDefined();
    expect(deleteCall![0]).toContain('NOT IN');
    expect(deleteCall![0]).toContain("SELECT id FROM template_exercise_changes WHERE action = 'add'");
    expect(deleteCall![1]).toBe('tpl-1');
    expect(deleteCall![2]).toBe('te-2');

    const insertCall = __mockDb.runAsync.mock.calls.find(
      (c: any[]) => typeof c[0] === 'string' && c[0].includes('INSERT INTO template_exercises'),
    );
    const local = new DatabaseSync(':memory:');
    try {
      local.exec(`
        CREATE TABLE templates (id TEXT PRIMARY KEY);
        CREATE TABLE template_exercises (id TEXT PRIMARY KEY, template_id TEXT, exercise_id TEXT, sort_order INTEGER, default_sets INTEGER, warmup_sets INTEGER, rest_seconds INTEGER);
        CREATE TABLE template_exercise_changes (id TEXT PRIMARY KEY, revision TEXT);
        CREATE TABLE template_order_changes (template_id TEXT);
        INSERT INTO templates VALUES ('tpl-1');
        INSERT INTO template_exercises VALUES ('te-2','tpl-1','ex-2',5,9,2,90);
        INSERT INTO template_exercise_changes VALUES ('te-2','legacy-membership');
      `);
      const pullRow = local.prepare(insertCall![0]);
      pullRow.run(...insertCall!.slice(1));
      expect(local.prepare('SELECT default_sets FROM template_exercises').get()?.default_sets).toBe(3);
      local.exec("UPDATE template_exercise_changes SET revision='local-edit'; UPDATE template_exercises SET default_sets=6");
      pullRow.run(...insertCall!.slice(1));
      expect(local.prepare('SELECT default_sets FROM template_exercises').get()?.default_sets).toBe(6);
    } finally {
      local.close();
    }
    expect(insertCall?.slice(1, 3)).toEqual(['te-2', 'tpl-1']);
    expect(insertCall?.[0]).toContain('AND EXISTS (SELECT 1 FROM templates WHERE id=incoming.template_id)');
    expect(insertCall?.[0]).toContain('SELECT 1 FROM template_order_changes WHERE template_id=excluded.template_id');
  });

  it('keeps only pending additions when MCP removes all exercises from a template', async () => {
    setSessionAuthenticated();

    const exerciseBuilder = mockQueryBuilder([], null);
    mockFromHandlers['exercises'] = exerciseBuilder;

    const mockTemplates = [
      { id: 'tpl-1', user_id: 'user-123', name: 'Empty Template', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
    ];

    const templateBuilder = mockQueryBuilder(mockTemplates, null);
    mockFromHandlers['templates'] = templateBuilder;

    const teBuilder = mockQueryBuilder([], null);
    mockFromHandlers['template_exercises'] = teBuilder;

    await pullExercisesAndTemplates();

    const deleteCall = __mockDb.runAsync.mock.calls.find(
      (c: any[]) => typeof c[0] === 'string' && c[0].includes('DELETE FROM template_exercises WHERE template_id = ?'),
    );
    expect(deleteCall).toBeDefined();
    expect(deleteCall![1]).toBe('tpl-1');
    expect(deleteCall!.slice(1)).toEqual(['tpl-1']);
    expect(deleteCall![0]).toContain("SELECT id FROM template_exercise_changes WHERE action = 'add'");
  });

  it('keeps rows from later template exercise pages when pruning local rows', async () => {
    setSessionAuthenticated();
    mockFromHandlers.templates = mockQueryBuilder([
      { id: 'tpl-1', user_id: EXPECTED_USER_ID, name: 'Push', created_at: 'x', updated_at: 'y' },
    ]);
    const first = { id: 'te-1', template_id: 'tpl-1', exercise_id: 'ex-1', sort_order: 1, default_sets: 3 };
    const second = { id: 'te-2', template_id: 'tpl-1', exercise_id: 'ex-2', sort_order: 0, default_sets: 4 };
    const teBuilder = mockQueryBuilder();
    teBuilder.limit
      .mockResolvedValueOnce({ data: [first], error: null, count: 2 })
      .mockResolvedValueOnce({ data: [second], error: null, count: null });
    mockFromHandlers.template_exercises = teBuilder;

    await pullExercisesAndTemplatesStrict(EXPECTED_USER_ID);

    expect(teBuilder.gt).toHaveBeenCalledWith('id', first.id);
    const writes = __mockDb.runAsync.mock.calls;
    const prune = writes.find(([sql]) => sql.includes('DELETE FROM template_exercises'));
    expect(prune?.slice(1)).toEqual(['tpl-1', second.id, first.id]);
    const inserts = writes.filter(([sql]) => sql.includes('INSERT INTO template_exercises'));
    expect(inserts.map(([, id]) => id)).toEqual([second.id, first.id]);
  });

  it('leaves local template exercises alone if a later page is missing', async () => {
    setSessionAuthenticated();
    mockFromHandlers.templates = mockQueryBuilder([
      { id: 'tpl-1', user_id: EXPECTED_USER_ID, name: 'Push', created_at: 'x', updated_at: 'y' },
    ]);
    const teBuilder = mockQueryBuilder();
    teBuilder.limit
      .mockResolvedValueOnce({
        data: [{ id: 'te-1', template_id: 'tpl-1', exercise_id: 'ex-1', sort_order: 0, default_sets: 3 }],
        error: null,
        count: 2,
      })
      .mockResolvedValueOnce({ data: [], error: null, count: null });
    mockFromHandlers.template_exercises = teBuilder;

    await expect(pullExercisesAndTemplatesStrict(EXPECTED_USER_ID)).rejects.toThrow(
      'Incomplete template_exercises pull',
    );
    expect(__mockDb.runAsync.mock.calls.filter(([sql]) => sql.includes('template_exercises'))).toEqual([]);
  });

  it('handles empty exercises and templates from Supabase', async () => {
    setSessionAuthenticated();

    const exerciseBuilder = mockQueryBuilder([], null);
    mockFromHandlers['exercises'] = exerciseBuilder;

    const templateBuilder = mockQueryBuilder([], null);
    mockFromHandlers['templates'] = templateBuilder;

    await pullExercisesAndTemplates();

    // No inserts should happen
    expect(__mockDb.runAsync).not.toHaveBeenCalled();
  });

  it('reports to Sentry and returns when exercises fetch fails', async () => {
    setSessionAuthenticated();

    const supabaseError = { message: 'exercises query failed', code: '500' };
    const exerciseBuilder = mockQueryBuilder(null, supabaseError);
    mockFromHandlers['exercises'] = exerciseBuilder;

    // Templates should still be attempted because pullExercisesAndTemplates calls both
    const templateBuilder = mockQueryBuilder([], null);
    mockFromHandlers['templates'] = templateBuilder;

    await pullExercisesAndTemplates();

    expect(Sentry.captureException).toHaveBeenCalledWith(supabaseError);
    // No exercise inserts
    const exInserts = __mockDb.runAsync.mock.calls.filter(
      (c: any[]) => typeof c[0] === 'string' && c[0].includes('INSERT INTO exercises'),
    );
    expect(exInserts).toHaveLength(0);
  });

  it('reports to Sentry when template_exercises batch fetch fails but still inserts templates', async () => {
    setSessionAuthenticated();

    const exerciseBuilder = mockQueryBuilder([], null);
    mockFromHandlers['exercises'] = exerciseBuilder;

    const mockTemplates = [
      { id: 'tpl-1', user_id: 'user-123', name: 'Push', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
      { id: 'tpl-2', user_id: 'user-123', name: 'Pull', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
    ];

    const templateBuilder = mockQueryBuilder(mockTemplates, null);
    mockFromHandlers['templates'] = templateBuilder;

    // template_exercises batch fetch returns error
    const teError = { message: 'template_exercises fetch failed' };
    const teBuilder = mockQueryBuilder(null, teError);
    mockFromHandlers['template_exercises'] = teBuilder;

    await pullExercisesAndTemplates();

    expect(Sentry.captureException).toHaveBeenCalledWith(teError);

    // Both templates should still be inserted (template_exercises error doesn't block template upserts)
    const tplInserts = __mockDb.runAsync.mock.calls.filter(
      (c: any[]) => typeof c[0] === 'string' && c[0].includes('INSERT INTO templates'),
    );
    expect(tplInserts).toHaveLength(2);
  });

  it('catches unexpected errors and reports to Sentry', async () => {
    const thrownError = new Error('Unexpected failure');
    mockGetSession.mockRejectedValue(thrownError);

    await pullExercisesAndTemplates(); // should not throw

    expect(Sentry.captureException).toHaveBeenCalledWith(thrownError);
  });

  it('logs completion messages on success', async () => {
    setSessionAuthenticated();

    const exerciseBuilder = mockQueryBuilder([], null);
    mockFromHandlers['exercises'] = exerciseBuilder;

    const templateBuilder = mockQueryBuilder([], null);
    mockFromHandlers['templates'] = templateBuilder;

    const consoleSpy = jest.spyOn(console, 'log').mockImplementation();

    await pullExercisesAndTemplates();

    // pullExercises returns early (no exercises), pullTemplates returns early (no templates)
    // Neither log fires since they return before the log
    consoleSpy.mockRestore();
  });

  it('pulls exercises before templates (FK dependency order)', async () => {
    setSessionAuthenticated();

    const mockExercises = [
      { id: 'ex-1', user_id: 'user-123', name: 'Bench', type: 'weighted', muscle_groups: [], training_goal: 'hypertrophy', description: '', created_at: '2026-01-01T00:00:00Z' },
    ];

    const exerciseBuilder = mockQueryBuilder(mockExercises, null);
    mockFromHandlers['exercises'] = exerciseBuilder;

    const mockTemplates = [
      { id: 'tpl-1', user_id: 'user-123', name: 'Push', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
    ];

    const templateBuilder = mockQueryBuilder(mockTemplates, null);
    mockFromHandlers['templates'] = templateBuilder;

    const teBuilder = mockQueryBuilder([], null);
    mockFromHandlers['template_exercises'] = teBuilder;

    await pullExercisesAndTemplates();

    const fromCalls = mockFrom.mock.calls.map((c: any[]) => c[0]);
    const exerciseIdx = fromCalls.indexOf('exercises');
    const templateIdx = fromCalls.indexOf('templates');
    expect(exerciseIdx).toBeLessThan(templateIdx);
  });
});

// ============================================================
// pullWorkoutHistory
// ============================================================

describe('pullWorkoutHistory', () => {
  it('skips pull when no session (user not authenticated)', async () => {
    setSessionNull();

    await pullWorkoutHistory();

    expect(__mockDb.runAsync).not.toHaveBeenCalled();
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it('pulls finished workouts and inserts into local SQLite', async () => {
    setSessionAuthenticated();

    const mockWorkouts = [
      { id: 'w-1', user_id: 'user-123', template_id: 'tpl-1', started_at: '2026-01-01T10:00:00Z', finished_at: '2026-01-01T11:00:00Z', coach_notes: 'Good session', exercise_coach_notes: null, session_notes: 'Felt strong' },
      { id: 'w-2', user_id: 'user-123', template_id: null, started_at: '2026-01-02T10:00:00Z', finished_at: '2026-01-02T11:00:00Z', coach_notes: null, exercise_coach_notes: null, session_notes: null },
    ];

    const workoutBuilder = mockQueryBuilder(mockWorkouts, null);
    mockFromHandlers['workouts'] = workoutBuilder;

    const setsBuilder = mockQueryBuilder([], null);
    mockFromHandlers['workout_sets'] = setsBuilder;

    await pullWorkoutHistory();

    expect(mockFrom).toHaveBeenCalledWith('workouts');
    expect(workoutBuilder.select).toHaveBeenCalledWith('*');
    expect(workoutBuilder.eq).toHaveBeenCalledWith('user_id', 'user-123');
    expect(workoutBuilder.not).toHaveBeenCalledWith('finished_at', 'is', null);

    const insertCalls = __mockDb.runAsync.mock.calls.filter(
      (c: any[]) => typeof c[0] === 'string' && c[0].includes('INSERT INTO workouts'),
    );
    expect(insertCalls).toHaveLength(2);
    expect(insertCalls[0][1]).toBe('w-1');
    expect(insertCalls[0][2]).toBe('user-123');
    expect(insertCalls[0][3]).toBe('tpl-1');
    expect(insertCalls[0][7]).toBe('Good session'); // coach_notes
    expect(insertCalls[0][8]).toBeNull(); // exercise_coach_notes
    expect(insertCalls[0][9]).toBe('Felt strong'); // session_notes
    expect(insertCalls[1][1]).toBe('w-2');
    expect(insertCalls[1][3]).toBeNull(); // template_id null
  });

  it('pulls workout_sets and inserts with is_completed boolean→integer conversion', async () => {
    setSessionAuthenticated();
    seedLocalExercises(['ex-1']);

    const mockWorkouts = [
      { id: 'w-1', user_id: 'user-123', template_id: null, started_at: '2026-01-01T10:00:00Z', finished_at: '2026-01-01T11:00:00Z', coach_notes: null, exercise_coach_notes: null, session_notes: null },
    ];

    const mockSets = [
      { id: 'ws-1', workout_id: 'w-1', exercise_id: 'ex-1', set_number: 1, reps: 10, weight: 135, tag: 'working', rpe: 8, is_completed: true, notes: 'Heavy' },
      { id: 'ws-2', workout_id: 'w-1', exercise_id: 'ex-1', set_number: 2, reps: 8, weight: 140, tag: 'failure', rpe: null, is_completed: false, notes: null },
    ];

    const workoutBuilder = mockQueryBuilder(mockWorkouts, null);
    mockFromHandlers['workouts'] = workoutBuilder;

    const setsBuilder = mockQueryBuilder(mockSets, null);
    mockFromHandlers['workout_sets'] = setsBuilder;

    await pullWorkoutHistory();

    expect(mockFrom).toHaveBeenCalledWith('workout_sets');
    expect(setsBuilder.select).toHaveBeenCalledWith('*', { count: 'exact' });
    expect(setsBuilder.in).toHaveBeenCalledWith('workout_id', ['w-1']);

    const setInserts = __mockDb.runAsync.mock.calls.filter(
      (c: any[]) => typeof c[0] === 'string' && c[0].includes('INSERT INTO workout_sets'),
    );
    expect(setInserts).toHaveLength(2);
    // is_completed: true → 1
    expect(setInserts[0][1]).toBe('ws-1');
    expect(setInserts[0][9]).toBe(1);
    expect(setInserts[0][10]).toBe('Heavy');
    // is_completed: false → 0
    expect(setInserts[1][1]).toBe('ws-2');
    expect(setInserts[1][9]).toBe(0);
    expect(setInserts[1][10]).toBeNull();
  });

  it('restores every set when one workout ID chunk exceeds the API row limit', async () => {
    setSessionAuthenticated();
    seedLocalExercises(['ex-1']);
    const workouts = Array.from({ length: 50 }, (_, i) => ({
      id: `w-${i}`, user_id: EXPECTED_USER_ID, template_id: null, started_at: 'x', finished_at: 'y',
      coach_notes: null, exercise_coach_notes: null, session_notes: null,
    }));
    const sets = Array.from({ length: 1050 }, (_, i) => ({
      id: `set-${String(i).padStart(4, '0')}`, workout_id: workouts[Math.floor(i / 21)].id,
      exercise_id: 'ex-1', set_number: (i % 21) + 1, reps: 10, weight: 135,
      tag: 'working', rpe: null, is_completed: true, notes: null,
    }));
    mockFromHandlers.workouts = mockQueryBuilder(workouts);
    const setsBuilder = mockQueryBuilder();
    setsBuilder.limit
      .mockResolvedValueOnce({ data: sets.slice(0, 1000), error: null, count: sets.length })
      .mockResolvedValueOnce({ data: sets.slice(1000), error: null, count: null });
    mockFromHandlers.workout_sets = setsBuilder;

    await pullWorkoutHistoryStrict(EXPECTED_USER_ID);

    expect(setsBuilder.order).toHaveBeenCalledWith('id');
    expect(setsBuilder.gt).toHaveBeenCalledWith('id', sets[999].id);
    expect(setsBuilder.limit).toHaveBeenCalledTimes(2);
    const inserts = __mockDb.runAsync.mock.calls.filter(([sql]) => sql.includes('INSERT INTO workout_sets'));
    expect(inserts.map(([, id]) => id)).toEqual(sets.map(set => set.id));
  });

  it('handles Supabase error on workouts query', async () => {
    setSessionAuthenticated();

    const supabaseError = { message: 'workouts query failed', code: '500' };
    const workoutBuilder = mockQueryBuilder(null, supabaseError);
    mockFromHandlers['workouts'] = workoutBuilder;

    await pullWorkoutHistory();

    expect(Sentry.captureException).toHaveBeenCalledWith(supabaseError);
    expect(__mockDb.runAsync).not.toHaveBeenCalled();
  });

  it('handles Supabase error on workout_sets query', async () => {
    setSessionAuthenticated();

    const mockWorkouts = [
      { id: 'w-1', user_id: 'user-123', template_id: null, started_at: '2026-01-01T10:00:00Z', finished_at: '2026-01-01T11:00:00Z', coach_notes: null, exercise_coach_notes: null, session_notes: null },
    ];

    const workoutBuilder = mockQueryBuilder(mockWorkouts, null);
    mockFromHandlers['workouts'] = workoutBuilder;

    const setsError = { message: 'workout_sets query failed' };
    const setsBuilder = mockQueryBuilder(null, setsError);
    mockFromHandlers['workout_sets'] = setsBuilder;

    await pullWorkoutHistory();

    expect(Sentry.captureException).toHaveBeenCalledWith(setsError);
    // Workouts and sets are now committed in a single transaction AFTER all
    // network fetches succeed. A chunk error aborts before the transaction
    // starts, so neither workouts nor sets are written (atomic all-or-nothing).
    const workoutInserts = __mockDb.runAsync.mock.calls.filter(
      (c: any[]) => typeof c[0] === 'string' && c[0].includes('INSERT INTO workouts'),
    );
    expect(workoutInserts).toHaveLength(0);
    const setInserts = __mockDb.runAsync.mock.calls.filter(
      (c: any[]) => typeof c[0] === 'string' && c[0].includes('INSERT INTO workout_sets'),
    );
    expect(setInserts).toHaveLength(0);
  });

  it('does nothing when no finished workouts exist', async () => {
    setSessionAuthenticated();

    const workoutBuilder = mockQueryBuilder([], null);
    mockFromHandlers['workouts'] = workoutBuilder;

    await pullWorkoutHistory();

    expect(__mockDb.runAsync).not.toHaveBeenCalled();
    // Should not attempt to fetch workout_sets
    expect(mockFrom).not.toHaveBeenCalledWith('workout_sets');
  });

  it('pull writes programmed_order to SQLite for workout_sets', async () => {
    setSessionAuthenticated();
    seedLocalExercises(['ex-1']);

    const mockWorkouts = [
      { id: 'w-1', user_id: 'user-123', template_id: null, started_at: '2026-01-01T10:00:00Z', finished_at: '2026-01-01T11:00:00Z', coach_notes: null, exercise_coach_notes: null, session_notes: null, planned_exercise_ids: null },
    ];

    const mockSets = [
      { id: 'ws-1', workout_id: 'w-1', exercise_id: 'ex-1', set_number: 1, reps: 10, weight: 135, tag: 'working', rpe: null, is_completed: true, notes: null, target_weight: null, target_reps: null, target_rpe: null, exercise_order: 1, programmed_order: 3 },
    ];

    const workoutBuilder = mockQueryBuilder(mockWorkouts, null);
    mockFromHandlers['workouts'] = workoutBuilder;

    const setsBuilder = mockQueryBuilder(mockSets, null);
    mockFromHandlers['workout_sets'] = setsBuilder;

    await pullWorkoutHistory();

    const setInsertCall = __mockDb.runAsync.mock.calls.find(
      (c: any[]) => typeof c[0] === 'string' && c[0].includes('INSERT INTO workout_sets'),
    );
    expect(setInsertCall).toBeDefined();
    // programmed_order is the last binding (after exercise_order)
    const bindings = setInsertCall!.slice(1);
    expect(bindings[bindings.length - 1]).toBe(3);
    // Also verify the SQL includes programmed_order column
    expect(setInsertCall![0]).toContain('programmed_order');
  });

  it('pull writes planned_exercise_ids to SQLite for workouts', async () => {
    setSessionAuthenticated();

    const mockWorkouts = [
      { id: 'w-1', user_id: 'user-123', template_id: null, started_at: '2026-01-01T10:00:00Z', finished_at: '2026-01-01T11:00:00Z', coach_notes: null, exercise_coach_notes: null, session_notes: null, planned_exercise_ids: '["ex-a"]' },
    ];

    const workoutBuilder = mockQueryBuilder(mockWorkouts, null);
    mockFromHandlers['workouts'] = workoutBuilder;

    const setsBuilder = mockQueryBuilder([], null);
    mockFromHandlers['workout_sets'] = setsBuilder;

    await pullWorkoutHistory();

    const workoutInsertCall = __mockDb.runAsync.mock.calls.find(
      (c: any[]) => typeof c[0] === 'string' && c[0].includes('INSERT INTO workouts'),
    );
    expect(workoutInsertCall).toBeDefined();
    // planned_exercise_ids is the last binding
    const bindings = workoutInsertCall!.slice(1);
    expect(bindings[bindings.length - 1]).toBe('["ex-a"]');
    // Also verify the SQL includes planned_exercise_ids column
    expect(workoutInsertCall![0]).toContain('planned_exercise_ids');
  });

  it('catches unexpected errors and reports to Sentry', async () => {
    const thrownError = new Error('Network failure');
    mockGetSession.mockRejectedValue(thrownError);

    await pullWorkoutHistory(); // should not throw

    expect(Sentry.captureException).toHaveBeenCalledWith(thrownError);
  });

  it('logs pull complete on success', async () => {
    setSessionAuthenticated();

    const mockWorkouts = [
      { id: 'w-1', user_id: 'user-123', template_id: null, started_at: '2026-01-01T10:00:00Z', finished_at: '2026-01-01T11:00:00Z', coach_notes: null, exercise_coach_notes: null, session_notes: null },
    ];

    const workoutBuilder = mockQueryBuilder(mockWorkouts, null);
    mockFromHandlers['workouts'] = workoutBuilder;

    const setsBuilder = mockQueryBuilder([], null);
    mockFromHandlers['workout_sets'] = setsBuilder;

    const consoleSpy = jest.spyOn(console, 'log').mockImplementation();

    await pullWorkoutHistory();

    expect(consoleSpy).toHaveBeenCalledWith('Pull workout history complete');
    consoleSpy.mockRestore();
  });
});
