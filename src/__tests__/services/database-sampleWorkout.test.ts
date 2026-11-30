import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import * as db from '../../services/database';
import { prepareSampleProfile } from '../../services/sampleData';

const mockDatabase = new DatabaseSync(':memory:');
jest.mock('../../services/sampleProfile', () => ({ isSampleProfile: true }));
jest.mock('../../services/supabase', () => ({ supabase: { auth: { getSession: jest.fn() } } }));
jest.mock('expo-sqlite', () => ({
  openDatabaseAsync: async (filename: string) => {
    expect(filename).toBe('liftai-sample.db');
    return {
      execAsync: async (sql: string) => mockDatabase.exec(sql),
      runAsync: async (sql: string, ...args: SQLInputValue[]) => mockDatabase.prepare(sql).run(...args),
      getFirstAsync: async (sql: string, ...args: SQLInputValue[]) => mockDatabase.prepare(sql).get(...args) ?? null,
      getAllAsync: async (sql: string, ...args: SQLInputValue[]) => mockDatabase.prepare(sql).all(...args),
      withTransactionAsync: async (callback: () => Promise<void>) => {
        mockDatabase.exec('BEGIN');
        try { await callback(); mockDatabase.exec('COMMIT'); }
        catch (error) { mockDatabase.exec('ROLLBACK'); throw error; }
      },
    };
  },
}));

afterAll(() => mockDatabase.close());

it('preserves legacy membership once, then seeds, resumes, finishes and resets a sample workout', async () => {
  // The original app predates the template pending-changes table.
  mockDatabase.exec(`
    CREATE TABLE template_exercises (
      id TEXT PRIMARY KEY, template_id TEXT, exercise_id TEXT, sort_order INTEGER, default_sets INTEGER
    );
    CREATE TABLE templates (id TEXT PRIMARY KEY, user_id TEXT, name TEXT, created_at TEXT, updated_at TEXT);
    INSERT INTO templates VALUES ('old','sample','Old workout',NULL,NULL);
    INSERT INTO template_exercises VALUES ('old-row','old','legacy-exercise',0,4);
  `);
  db.setCurrentUserId('sample');
  await db.getDb();
  expect(mockDatabase.prepare('SELECT id,action,revision FROM template_exercise_changes').all())
    .toEqual([{ id: 'old-row', action: 'add', revision: db.LEGACY_TEMPLATE_REVISION }]);
  await prepareSampleProfile(true);
  await Promise.all([prepareSampleProfile(), prepareSampleProfile()]);
  expect(await db.getWorkoutHistory()).toHaveLength(15);
  expect((await db.getExerciseHistory('pullup', 5, { requireLoadedWorkingSet: true, includeZeroLoad: true })).length).toBe(3);
  const plan = await db.getUpcomingWorkoutForToday();
  expect(plan?.exercises[0].sets.map(set => set.tag)).toEqual(['warmup', 'working', 'working', 'working']);
  const workout = await db.startWorkout('upper', plan!.workout.id, true);
  expect(await db.getActiveWorkout()).toBeNull();
  await db.publishWorkoutStart(workout.id, { bench: { seconds: 90, enabled: true } });
  mockDatabase.prepare('INSERT INTO workout_sets (id,workout_id,exercise_id,set_number,exercise_order) VALUES (?,?,?,1,1)').run('initial-bench', workout.id, 'bench');
  const previous = [{ weight: 95, reps: 10 }, { weight: 135, reps: 8 }, { weight: 145, reps: 6 }];
  const appended = await Promise.all([
    db.appendSetToBlock(workout.id, 'bench', previous),
    db.appendSetToBlock(workout.id, 'bench', previous),
  ]);
  expect(appended).toMatchObject([
    { set_number: 2, suggested_weight: 135, suggested_reps: 8, suggestion_captured: true },
    { set_number: 3, suggested_weight: 145, suggested_reps: 6, suggestion_captured: true },
  ]);
  await db.stampExerciseOrder(workout.id, [{ id: 'initial-bench', order: 2 }]);
  expect((await db.getWorkoutSets(workout.id)).map(set => set.exercise_order)).toEqual([2, 2, 2]);
  await db.updateWorkoutSet('initial-bench', { tag: 'failure', rpe: 10, rpe_previous_tag: 'drop' });
  expect((await db.getWorkoutSets(workout.id))[0]).toMatchObject({ tag: 'failure', rpe_previous_tag: 'drop' });
  await db.saveExerciseRestDefault('bench', 120);
  expect((await db.getUserExerciseNotesBatch(['bench'])).get('bench')?.default_rest_seconds).toBe(120);
  db.setCurrentUserId('other');
  expect(await db.getUserExerciseNotes('bench')).toBeNull();
  db.setCurrentUserId('sample');
  expect((await db.getUserExerciseNotes('bench'))?.default_rest_seconds).toBe(120);
  await db.saveWorkoutRest(workout.id, 'bench', 105, false);
  expect(JSON.parse((await db.getActiveWorkout())!.rest_settings!)).toEqual({ bench: { seconds: 105, enabled: false } });
  await expect(prepareSampleProfile(true)).rejects.toThrow('active sample workout');
  await db.finishWorkout(workout.id, 'Good session');
  expect(await db.getUpcomingWorkoutForToday()).toBeNull();
  const page = await db.getWorkoutHistory(3);
  expect(page[0].session_notes).toBe('Good session');
  const older = await db.getWorkoutHistory(3, page[2]);
  expect(older.map(w => w.id)).toEqual((await db.getWorkoutHistory()).slice(3, 6).map(w => w.id));
  await prepareSampleProfile(true);
  expect(await db.getFinishedWorkoutDates()).toHaveLength(15);
  expect((await db.getUpcomingWorkoutForToday())?.exercises).toHaveLength(3);
  mockDatabase.exec("DELETE FROM workouts WHERE id LIKE 'sample-bodyweight-%'; UPDATE sample_seed SET version = 1");
  await prepareSampleProfile();
  expect(await db.getWorkoutHistory()).toHaveLength(15);
  expect((await db.getExerciseHistory('pullup', 5, { requireLoadedWorkingSet: true, includeZeroLoad: true })).length).toBe(3);
  expect(mockDatabase.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});
