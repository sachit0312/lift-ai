import * as SQLite from 'expo-sqlite';
import * as Sentry from '@sentry/react-native';
import { supabase } from './supabase';
import { isSampleProfile } from './sampleProfile';
import uuid from '../utils/uuid';
import { calculateEstimated1RM, calculateE1RM, FRESHNESS_HALF_LIFE_DAYS } from '../utils/oneRepMax';
import type { E1RMResult } from '../types/oneRepMax';
import type {
  Exercise, ExerciseNotes, Template, TemplateExercise, Workout, WorkoutSet,
  ExerciseType, TrainingGoal, SetTag,
  UpcomingWorkout, UpcomingWorkoutExercise, UpcomingWorkoutSet,
} from '../types/database';

// ─── Row Interfaces (raw SQLite rows before transformation) ───

/** Raw row from exercises table — muscle_groups is a JSON string, not parsed array */
interface ExerciseRow {
  id: string;
  user_id: string | null;
  name: string;
  type: string;
  muscle_groups: string;
  training_goal: string;
  description: string;
  created_at: string;
}

interface ExerciseNotesRow {
  default_rest_seconds?: number | null;
  exercise_id: string;
  form_notes: string | null;
  machine_notes: string | null;
}

/** Raw row from workouts table, optionally joined with template name */
interface WorkoutRow {
  id: string;
  user_id: string;
  template_id: string | null;
  upcoming_workout_id: string | null;
  started_at: string;
  finished_at: string | null;
  coach_notes: string | null;
  exercise_coach_notes: string | null;
  session_notes: string | null;
  planned_exercise_ids: string | null;
  template_name?: string;
}

/** Raw row from workout_sets table — is_completed is 0/1 integer in SQLite */
interface WorkoutSetRow {
  rpe_previous_tag?: 'working' | 'drop' | null;
  id: string;
  workout_id: string;
  exercise_id: string;
  set_number: number;
  reps: number | null;
  weight: number | null;
  tag: string;
  rpe: number | null;
  is_completed: number;
  notes: string | null;
  target_weight: number | null;
  target_reps: number | null;
  target_rpe: number | null;
  suggested_weight: number | null;
  suggested_reps: number | null;
  suggestion_captured: number;
  exercise_order: number;
  programmed_order: number | null;
}

/** Row from template_exercises joined with exercises table */
interface TemplateExerciseJoinRow {
  id: string;
  template_id: string;
  exercise_id: string;
  sort_order: number;
  default_sets: number;
  warmup_sets: number;
  rest_seconds: number | null;
  exercise_default_rest_seconds: number | null;
  exercise_user_id: string | null;
  exercise_name: string;
  exercise_type: string;
  exercise_muscle_groups: string;
  exercise_training_goal: string;
  exercise_description: string;
  exercise_created_at: string;
}

/** For COUNT(*) queries */
interface CountRow {
  count: number;
}

/** For MAX(sort_order) queries */
interface MaxOrderRow {
  max_order: number | null;
}

/** For SELECT DISTINCT w.id queries (workout ID only) */
interface WorkoutIdRow {
  id: string;
}

/** Joined row from workouts + workout_sets for exercise history */
interface ExerciseHistoryJoinRow {
  w_id: string;
  w_user_id: string;
  w_template_id: string | null;
  w_upcoming_workout_id: string | null;
  w_started_at: string;
  w_finished_at: string | null;
  w_coach_notes: string | null;
  w_exercise_coach_notes: string | null;
  w_session_notes: string | null;
  s_id: string;
  s_workout_id: string;
  s_exercise_id: string;
  s_set_number: number;
  s_reps: number | null;
  s_weight: number | null;
  s_tag: string;
  s_rpe: number | null;
  s_is_completed: number;
  s_notes: string | null;
  s_target_weight: number | null;
  s_target_reps: number | null;
  s_target_rpe: number | null;
  s_exercise_order: number | null;
  s_programmed_order: number | null;
}

/** Row for PR calculation queries — exercise_id, weight, reps, rpe */
interface PRSetRow {
  exercise_id: string;
  weight: number;
  reps: number;
  rpe: number | null;
}

/** Row from upcoming_workout_exercises joined with exercises */
interface UpcomingExerciseJoinRow {
  id: string;
  upcoming_workout_id: string;
  exercise_id: string;
  sort_order: number;
  rest_seconds: number;
  notes: string | null;
  e_id: string;
  e_user_id: string | null;
  e_name: string;
  e_type: string;
  e_muscle_groups: string;
  e_training_goal: string;
  e_description: string;
  e_created_at: string;
}

/** Raw row from upcoming_workouts table */
interface UpcomingWorkoutRow {
  id: string;
  date: string;
  template_id: string | null;
  notes: string | null;
  created_at: string;
}

/** Raw row from upcoming_workout_sets table — tag may be null for pre-migration rows */
interface UpcomingWorkoutSetRow {
  id: string;
  upcoming_exercise_id: string;
  set_number: number;
  target_weight: number;
  target_reps: number;
  target_rpe: number | null;
  tag: string | null;
}

// ─── Helpers ───

export function safeJsonParse<T>(str: string | null, fallback: T): T {
  if (!str) return fallback;
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function parseExercise(r: ExerciseRow): Exercise {
  return {
    ...r,
    type: r.type as ExerciseType,
    muscle_groups: safeJsonParse(r.muscle_groups, []),
    training_goal: r.training_goal as TrainingGoal,
  };
}

/** Map a raw WorkoutSetRow to a typed WorkoutSet (tag cast, boolean conversion, order default) */
function mapWorkoutSetRow(r: WorkoutSetRow): WorkoutSet {
  return {
    ...r,
    tag: r.tag as SetTag,
    is_completed: !!r.is_completed,
    suggestion_captured: !!r.suggestion_captured,
    exercise_order: r.exercise_order ?? 0,
    programmed_order: r.programmed_order ?? null,
  };
}

/** Build a typed Exercise from join-row columns with e_ prefix */
function parseExerciseFromJoin(r: { e_id: string; e_user_id: string | null; e_name: string; e_type: string; e_muscle_groups: string; e_training_goal: string; e_description: string; e_created_at: string }): Exercise {
  return {
    id: r.e_id,
    user_id: r.e_user_id,
    name: r.e_name,
    type: r.e_type as ExerciseType,
    muscle_groups: safeJsonParse(r.e_muscle_groups, []),
    training_goal: r.e_training_goal as TrainingGoal,
    description: r.e_description,
    created_at: r.e_created_at,
  };
}

/** Map a raw UpcomingWorkoutSetRow to a typed UpcomingWorkoutSet (tag default + cast) */
function mapUpcomingWorkoutSetRow(r: UpcomingWorkoutSetRow): UpcomingWorkoutSet {
  return {
    ...r,
    tag: (r.tag ?? 'working') as SetTag,
  };
}

/** Build a typed Exercise from template-exercise join-row columns with exercise_ prefix */
function parseExerciseFromTemplateJoin(r: TemplateExerciseJoinRow): Exercise {
  return {
    id: r.exercise_id,
    user_id: r.exercise_user_id ?? null,
    name: r.exercise_name,
    type: r.exercise_type as ExerciseType,
    muscle_groups: safeJsonParse(r.exercise_muscle_groups, []),
    training_goal: r.exercise_training_goal as TrainingGoal,
    description: r.exercise_description,
    created_at: r.exercise_created_at,
  };
}

let db: SQLite.SQLiteDatabase | undefined;
let dbInitPromise: Promise<SQLite.SQLiteDatabase> | null = null;
let dbResetPromise: Promise<void> | null = null;
let databaseResetFailure: Error | null = null;

export const DB_NAME = isSampleProfile ? 'liftai-sample.db' : 'workout-enhanced.db';
// Legacy membership can seed a missing row, but its cached defaults have no edit timestamp.
export const LEGACY_TEMPLATE_REVISION = 'legacy-membership';

const RESET_TABLES = [
  'upcoming_workout_sets',
  'upcoming_workout_exercises',
  'upcoming_workouts',
  'workout_sets',
  'workouts',
  'template_exercise_changes',
  'template_order_changes',
  'template_exercises',
  'template_deletions',
  'templates',
  'user_exercise_notes',
  'exercises',
] as const;

// ─── Current User ID (set by AuthContext on login/logout) ───
let currentUserId = 'local';
let currentUserGeneration = 0;
let syncReadyGeneration: number | null = null;

/**
 * AuthContext calls this synchronously from every auth-state event. The generation lets an
 * in-flight service operation detect an account change without waiting for another async
 * getSession() lookup, which may still be blocked behind the auth lock or Secure Store.
 */
export function setCurrentUserId(id: string) {
  if (currentUserId === id) return;
  currentUserId = id;
  currentUserGeneration += 1;
  syncReadyGeneration = null;
}
export function getCurrentUserId(): string { return currentUserId; }
export function getCurrentUserGeneration(): number { return currentUserGeneration; }

/**
 * Auth reconciliation calls this only once the current account either owns the on-disk data or
 * has completed a reset and strict pull. A push requested before that boundary is unsafe: it
 * could upload rows that still belong to the prior account.
 */
export function markSyncReadyForUser(userId: string): void {
  if (userId !== 'local' && currentUserId === userId) {
    syncReadyGeneration = currentUserGeneration;
  }
}

export function isSyncReadyForGeneration(generation: number): boolean {
  // Generation zero is the pre-auth process state. It keeps existing best-effort callers
  // harmless before AuthContext has observed any account transition; once an identity changes,
  // only reconciliation can explicitly reopen pushes.
  return generation === 0 || syncReadyGeneration === generation;
}

/**
 * Returns the effective user id for DB reads/writes.
 *
 * If the module global is a real id, returns it. Otherwise consults the live
 * Supabase session and self-heals the global. Returns 'local' only when there
 * is genuinely no session (logged out / offline first run).
 *
 * Defense in depth: AuthContext is supposed to keep currentUserId in sync,
 * but if a write fires before that propagation (cold-start race, future code
 * path we forgot), this prevents silent 'local' orphans.
 */
async function resolveUserId(): Promise<string> {
  if (currentUserId && currentUserId !== 'local') return currentUserId;
  try {
    const { data: { session } } = await supabase.auth.getSession();
    const id = session?.user?.id;
    if (id) {
      currentUserId = id;
      return id;
    }
  } catch (err) {
    Sentry.captureException(err);
  }
  return 'local';
}

export async function getDb(): Promise<SQLite.SQLiteDatabase> {
  // A reset changes the physical file. No caller may retain or open the old file while that
  // transition is in progress, and a failed reset leaves the old owner data unavailable.
  if (dbResetPromise) {
    await dbResetPromise;
    return getDb();
  }
  if (databaseResetFailure) throw databaseResetFailure;
  if (db) return db;
  if (!dbInitPromise) {
    dbInitPromise = (async () => {
      const opened = await SQLite.openDatabaseAsync(DB_NAME);
      try {
        await initSchema(opened);
        db = opened;
        return opened;
      } catch (error) {
        await opened.closeAsync().catch(e => Sentry.captureException(e));
        throw error;
      }
    })().catch(error => {
      dbInitPromise = null;
      throw error;
    });
  }
  return dbInitPromise;
}

/**
 * Cheap probe that the local SQLite file is readable and its core tables are intact.
 *
 * Sign-in no longer resets the database unconditionally (that destroyed unsynced finished
 * workouts when the same user simply signed back in), but the documented corruption-recovery
 * path in AGENTS.md is precisely "sign out and back in". This probe preserves that: a same-user
 * resume keeps its local data when the file is healthy and still gets the nuclear reset when
 * it is not. Reads one row from each table sync/PR paths depend on — enough to surface the
 * "database disk image is malformed" class of failure without scanning anything.
 */
export async function isDatabaseHealthy(): Promise<boolean> {
  try {
    const database = await getDb();
    // PRAGMA quick_check verifies the WHOLE file — every table and index — and returns the
    // single row 'ok' when intact. Probing a handful of tables with SELECT ... LIMIT 1 was
    // not enough: corruption confined to templates, template_exercises or upcoming_workouts,
    // or to rows past the first b-tree page of a probed table, still reported healthy — and
    // this function is the gate that decides whether sign-out/sign-in performs the documented
    // corruption reset, so a false "healthy" leaves the user stuck with a broken file.
    const row = await database.getFirstAsync<{ quick_check: string }>('PRAGMA quick_check(1)');
    const result = row?.quick_check;
    if (result !== 'ok') {
      if (__DEV__) console.error('Local database failed quick_check', result);
      Sentry.captureException(new Error(`SQLite quick_check failed: ${result ?? 'no result'}`));
      return false;
    }
    return true;
  } catch (e) {
    if (__DEV__) console.error('Local database failed health check', e);
    Sentry.captureException(e);
    return false;
  }
}

/**
 * Upgrade-only ownership proof for installs created before the SecureStore owner marker existed.
 * Unscoped rows are deliberately ignored: only a single non-local value across every table that
 * carries a user_id can prove that preserving the file cannot expose another account's data.
 */
export async function inferLocalDataOwner(): Promise<string | null> {
  try {
    const database = await getDb();
    const owners = await database.getAllAsync<{ user_id: string }>(`
      SELECT DISTINCT user_id FROM (
        SELECT user_id FROM workouts WHERE user_id IS NOT NULL
        UNION
        SELECT user_id FROM templates WHERE user_id IS NOT NULL
        UNION
        SELECT user_id FROM exercises WHERE user_id IS NOT NULL
        UNION
        SELECT user_id FROM user_exercise_notes WHERE user_id IS NOT NULL
      )
    `);
    const authenticatedOwners = owners.filter(({ user_id }) => user_id && user_id !== 'local');
    if (authenticatedOwners.length !== 1) return null;
    return authenticatedOwners[0].user_id;
  } catch (error) {
    Sentry.captureException(error);
    return null;
  }
}

/** Nuclear reset: close connection, delete the SQLite file, reinitialize fresh schema.
 *  Use when the DB file is corrupted beyond repair (e.g. phone died mid-write). */
export function resetDatabase(): Promise<void> {
  if (dbResetPromise) return dbResetPromise;

  databaseResetFailure = null;
  // The file transition must be ordered with the same queue as SQLite transactions. A caller
  // can hold a connection from getDb() while another flow starts a reset; closing/deleting
  // before the queued writes finish leaves those writes targeting a closed (or replacement)
  // file. Calls that arrive after dbResetPromise is published are rejected by
  // runInTransaction instead of joining on the stale connection.
  const reset = enqueueTransactionBarrier(performDatabaseReset);
  dbResetPromise = reset;
  void reset.finally(() => {
    if (dbResetPromise === reset) dbResetPromise = null;
  }).catch(() => {});
  return reset;
}

async function performDatabaseReset(): Promise<void> {
  // An already-started open can otherwise finish after deletion and hand out the stale file.
  // Wait for it before closing/deleting, but still try to remove a database whose init failed.
  const pendingInitialization = dbInitPromise;
  if (pendingInitialization) {
    try {
      await pendingInitialization;
    } catch (error) {
      Sentry.captureException(error);
    }
  }

  const oldDatabase = db;
  db = undefined;
  dbInitPromise = null;
  try {
    if (oldDatabase) await oldDatabase.closeAsync();
  } catch (error) {
    // A corrupt connection can fail to close; deletion/fallback still decide whether reset is
    // safe, so do not reopen this connection or treat close failure as successful recovery.
    Sentry.captureException(error);
  }

  let deleteError: unknown;
  try {
    await SQLite.deleteDatabaseAsync(DB_NAME);
  } catch (error) {
    deleteError = error;
    Sentry.captureException(error);
  }

  let resetDatabaseConnection: SQLite.SQLiteDatabase | undefined;
  try {
    // Publish the initialization promise before awaiting it so concurrent getDb callers join
    // this reset instead of starting a second open against the old-or-new file.
    dbInitPromise = (async () => {
      const database = await SQLite.openDatabaseAsync(DB_NAME);
      await initSchema(database);
      return database;
    })();
    resetDatabaseConnection = await dbInitPromise;
    db = resetDatabaseConnection;

    if (deleteError) {
      // deleteDatabaseAsync can fail without removing anything. In that case, an empty schema
      // is not enough: explicitly clear every owner-bearing table before a different account
      // may pull into it.
      await clearDatabaseContents(resetDatabaseConnection);
    }
    await verifyEmptyInitializedDatabase(resetDatabaseConnection);
  } catch (error) {
    db = undefined;
    dbInitPromise = null;
    databaseResetFailure = error instanceof Error ? error : new Error(String(error));
    Sentry.captureException(error);
    try {
      await resetDatabaseConnection?.closeAsync();
    } catch (closeError) {
      Sentry.captureException(closeError);
    }
    throw error;
  }
}

async function clearDatabaseContents(database: SQLite.SQLiteDatabase): Promise<void> {
  for (const table of RESET_TABLES) {
    await database.runAsync(`DELETE FROM ${table}`);
  }
}

async function verifyEmptyInitializedDatabase(database: SQLite.SQLiteDatabase): Promise<void> {
  const integrity = await database.getFirstAsync<{ quick_check: string }>('PRAGMA quick_check(1)');
  if (integrity?.quick_check !== 'ok') {
    throw new Error(`SQLite reset quick_check failed: ${integrity?.quick_check ?? 'no result'}`);
  }

  for (const table of RESET_TABLES) {
    const row = await database.getFirstAsync<CountRow>(`SELECT COUNT(*) AS count FROM ${table}`);
    if ((row?.count ?? -1) !== 0) {
      throw new Error(`SQLite reset verification found rows in ${table}`);
    }
  }
}

/**
 * Serializes every transaction in the app onto a single promise chain.
 *
 * expo-sqlite's `withTransactionAsync` is literally `BEGIN / task / COMMIT` with a
 * `catch → ROLLBACK`, issued on one shared connection with no mutual exclusion. Two
 * overlapping calls therefore corrupt each other: the second `BEGIN` fails with "cannot start
 * a transaction within a transaction", its catch fires a `ROLLBACK` that tears down the FIRST
 * transaction's work, and whichever one commits last reports "cannot commit / cannot rollback
 * - no transaction is active". One of the two transactions is silently discarded.
 *
 * That is not hypothetical — it is Sentry REACT-NATIVE-G, hit during a real workout. The
 * overlap is easy to produce: `syncToSupabase` is fire-and-forget from eight call sites
 * (including per-keystroke debounced note saves), the pull functions dedupe only against
 * themselves so different pulls still race each other, and workout finish writes concurrently
 * with all of it.
 *
 * Every transactional write must go through here. Calling `db.withTransactionAsync` directly
 * reintroduces the bug, since a raw call does not join this queue.
 */
let transactionChain: Promise<unknown> = Promise.resolve();
declare const transactionContextBrand: unique symbol;

/**
 * Opaque capability for detecting an attempt to start a transaction from inside its own
 * callback. Callers receive it from runInTransaction; they cannot construct one themselves.
 */
export type TransactionContext = { readonly [transactionContextBrand]: true };

let activeTransactionContext: TransactionContext | undefined;

/** Queue a non-transactional database transition after every already-admitted transaction. */
function enqueueTransactionBarrier<T>(fn: () => Promise<T>): Promise<T> {
  const run = transactionChain.then(fn, fn);
  transactionChain = run.catch(() => {});
  return run;
}

export function runInTransaction<T>(
  database: SQLite.SQLiteDatabase,
  fn: (context: TransactionContext) => Promise<T>,
  context?: TransactionContext,
): Promise<T> {
  // getDb() waits for a reset, but a caller may already have captured the old connection when
  // the reset begins. Do not let that stale handle queue behind the reset and mutate a closed
  // or newly-created file. After a successful reset, db identity also rejects retained handles.
  if (dbResetPromise || databaseResetFailure || (db !== undefined && database !== db)) {
    const err = new Error('Database connection is unavailable during or after a reset');
    Sentry.captureException(err);
    return Promise.reject(err);
  }

  // A context-free call is independent work and must queue behind the active transaction. Only
  // a callback that explicitly forwards its own context is nested and would deadlock waiting
  // for itself. Helpers that open their own transaction (clearLocalUpcomingWorkout,
  // deleteWorkout, deleteTemplate, ...) must never receive this context; inline their
  // statements instead, as pullUpcomingWorkout does.
  if (context !== undefined && context === activeTransactionContext) {
    const err = new Error(
      'Nested runInTransaction: this would deadlock. Inline the inner writes instead of ' +
      'calling a helper that opens its own transaction.',
    );
    Sentry.captureException(err);
    return Promise.reject(err);
  }

  // withTransactionAsync resolves to void and drops whatever the task returned, so capture
  // the value out of band.
  const exec = async (): Promise<T> => {
    let result!: T;
    const transactionContext = {} as TransactionContext;
    activeTransactionContext = transactionContext;
    try {
      await database.withTransactionAsync(async () => { result = await fn(transactionContext); });
    } finally {
      activeTransactionContext = undefined;
    }
    return result;
  };
  // Chain off the settled result, never the rejection, so one failed transaction does not
  // poison every subsequent one.
  const run = transactionChain.then(exec, exec);
  transactionChain = run.catch(() => {});
  return run;
}

async function withDb<T>(label: string, fn: (db: SQLite.SQLiteDatabase) => Promise<T>): Promise<T> {
  try {
    const database = await getDb();
    return await fn(database);
  } catch (error) {
    if (__DEV__) console.error(`${label} error:`, error);
    Sentry.captureException(error);
    throw error;
  }
}

async function initSchema(database: SQLite.SQLiteDatabase) {
  await database.execAsync('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  await database.execAsync(`
    CREATE TABLE IF NOT EXISTS exercises (
      id TEXT PRIMARY KEY,
      user_id TEXT DEFAULT NULL,
      name TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'weighted',
      muscle_groups TEXT NOT NULL DEFAULT '[]',
      training_goal TEXT NOT NULL DEFAULT 'hypertrophy',
      description TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS templates (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT 'local',
      name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS template_deletions (
      id TEXT PRIMARY KEY
    );

    CREATE TABLE IF NOT EXISTS template_order_changes (
      template_id TEXT PRIMARY KEY REFERENCES templates(id) ON DELETE CASCADE,
      revision TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS template_exercises (
      id TEXT PRIMARY KEY,
      template_id TEXT NOT NULL,
      exercise_id TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      default_sets INTEGER NOT NULL DEFAULT 3,
      FOREIGN KEY (template_id) REFERENCES templates(id) ON DELETE CASCADE,
      FOREIGN KEY (exercise_id) REFERENCES exercises(id)
    );

    CREATE TABLE IF NOT EXISTS template_exercise_changes (
      id TEXT PRIMARY KEY,
      template_id TEXT NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
      action TEXT NOT NULL CHECK (action IN ('add', 'remove', 'defaults')),
      revision TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workouts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT 'local',
      template_id TEXT,
      started_at TEXT NOT NULL DEFAULT (datetime('now')),
      finished_at TEXT,
      coach_notes TEXT,
      exercise_coach_notes TEXT,
      session_notes TEXT,
      FOREIGN KEY (template_id) REFERENCES templates(id)
    );

    CREATE TABLE IF NOT EXISTS workout_sets (
      id TEXT PRIMARY KEY,
      workout_id TEXT NOT NULL,
      exercise_id TEXT NOT NULL,
      set_number INTEGER NOT NULL,
      reps INTEGER,
      weight REAL,
      tag TEXT NOT NULL DEFAULT 'working',
      rpe REAL,
      is_completed INTEGER NOT NULL DEFAULT 0,
      notes TEXT,
      FOREIGN KEY (workout_id) REFERENCES workouts(id) ON DELETE CASCADE,
      FOREIGN KEY (exercise_id) REFERENCES exercises(id)
    );

    CREATE TABLE IF NOT EXISTS upcoming_workouts (
      id TEXT PRIMARY KEY,
      date TEXT NOT NULL,
      template_id TEXT,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (template_id) REFERENCES templates(id)
    );

    CREATE TABLE IF NOT EXISTS upcoming_workout_exercises (
      id TEXT PRIMARY KEY,
      upcoming_workout_id TEXT NOT NULL,
      exercise_id TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      rest_seconds INTEGER NOT NULL DEFAULT 90,
      notes TEXT,
      FOREIGN KEY (upcoming_workout_id) REFERENCES upcoming_workouts(id) ON DELETE CASCADE,
      FOREIGN KEY (exercise_id) REFERENCES exercises(id)
    );

    CREATE TABLE IF NOT EXISTS upcoming_workout_sets (
      id TEXT PRIMARY KEY,
      upcoming_exercise_id TEXT NOT NULL,
      set_number INTEGER NOT NULL,
      target_weight REAL NOT NULL,
      target_reps INTEGER NOT NULL,
      FOREIGN KEY (upcoming_exercise_id) REFERENCES upcoming_workout_exercises(id) ON DELETE CASCADE
    );
  `);

  // Database indexes for performance
  // Older builds retried all local template memberships on push. Carry their
  // unsynced edits forward once before the first authoritative cloud pull.
  const schema = await database.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  if (schema?.user_version === 0) {
    await database.execAsync(`
      INSERT OR IGNORE INTO template_exercise_changes(id, template_id, action, revision)
      SELECT id, template_id, 'add', '${LEGACY_TEMPLATE_REVISION}' FROM template_exercises;
      PRAGMA user_version = 2;
    `);
  } else if (schema?.user_version === 1) {
    // The first journal build gave migrated rows 32 hex digits. User edits use hyphenated UUIDs.
    await database.execAsync(`
      UPDATE template_exercise_changes SET revision = '${LEGACY_TEMPLATE_REVISION}'
      WHERE action = 'add' AND length(revision) = 32 AND revision NOT GLOB '*[^0-9a-f]*';
      PRAGMA user_version = 2;
    `);
  }

  await database.execAsync(`
    CREATE INDEX IF NOT EXISTS idx_workout_sets_workout_id ON workout_sets(workout_id);
    CREATE INDEX IF NOT EXISTS idx_workout_sets_exercise_id ON workout_sets(exercise_id);
    CREATE INDEX IF NOT EXISTS idx_workouts_finished_at ON workouts(finished_at);
    CREATE INDEX IF NOT EXISTS idx_workouts_started_at ON workouts(started_at);
    CREATE INDEX IF NOT EXISTS idx_template_exercises_template_id ON template_exercises(template_id);
    CREATE INDEX IF NOT EXISTS idx_template_exercises_exercise_id ON template_exercises(exercise_id);
  `);

  // Migration: drop columns that may exist from older schema
  await database.runAsync('ALTER TABLE template_exercises DROP COLUMN default_reps').catch(() => {});
  await database.runAsync('ALTER TABLE template_exercises DROP COLUMN default_weight').catch(() => {});
  await database.runAsync('ALTER TABLE template_exercises ADD COLUMN rest_seconds INTEGER NOT NULL DEFAULT 150').catch(() => {});

  // Migration: add target_rpe column for MCP-prescribed RPE per set
  await database.runAsync('ALTER TABLE upcoming_workout_sets ADD COLUMN target_rpe REAL').catch(() => {});

  // Migration: add warmup_sets to template_exercises and tag to upcoming_workout_sets
  await database.runAsync('ALTER TABLE template_exercises ADD COLUMN warmup_sets INTEGER NOT NULL DEFAULT 0').catch(() => {});
  await database.runAsync("ALTER TABLE upcoming_workout_sets ADD COLUMN tag TEXT DEFAULT 'working'").catch(() => {});

  // Migration: planned vs actual comparison — persist upcoming targets alongside workout results
  await database.runAsync('ALTER TABLE workouts ADD COLUMN upcoming_workout_id TEXT').catch(() => {});
  await database.runAsync('ALTER TABLE workout_sets ADD COLUMN target_weight REAL').catch(() => {});
  await database.runAsync('ALTER TABLE workout_sets ADD COLUMN target_reps INTEGER').catch(() => {});
  await database.runAsync('ALTER TABLE workout_sets ADD COLUMN target_rpe REAL').catch(() => {});
  // Local-only placeholders: never use target_* for historical suggestions.
  await database.runAsync('ALTER TABLE workout_sets ADD COLUMN suggested_weight REAL').catch(() => {});
  await database.runAsync('ALTER TABLE workout_sets ADD COLUMN suggested_reps INTEGER').catch(() => {});
  await database.runAsync('ALTER TABLE workout_sets ADD COLUMN suggestion_captured INTEGER NOT NULL DEFAULT 0').catch(() => {});

  // Migration: exercise_order for workout history sequence tracking
  await database.runAsync('ALTER TABLE workout_sets ADD COLUMN exercise_order INTEGER NOT NULL DEFAULT 0').catch(() => {});
  await database.runAsync('ALTER TABLE workout_sets ADD COLUMN programmed_order INTEGER').catch(() => {});
  await database.runAsync('CREATE INDEX IF NOT EXISTS workout_sets_workout_programmed_idx ON workout_sets(workout_id, programmed_order)').catch(() => {});
  await database.runAsync('ALTER TABLE workouts ADD COLUMN planned_exercise_ids TEXT').catch(() => {});
  await database.runAsync('ALTER TABLE workouts ADD COLUMN is_initializing INTEGER NOT NULL DEFAULT 0').catch(() => {});
  await database.runAsync('ALTER TABLE workouts ADD COLUMN rest_settings TEXT').catch(() => {});
  try {
    await database.execAsync('ALTER TABLE workout_sets ADD COLUMN rpe_previous_tag TEXT');
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes('duplicate column name:')) throw error;
  }
  // Only a never-published start can have this flag. Preserve all active workouts the lifter has seen.
  await database.runAsync('DELETE FROM workouts WHERE is_initializing = 1');

  // Migration: rename workouts.notes → session_notes for clarity
  await database.runAsync('ALTER TABLE workouts RENAME COLUMN notes TO session_notes').catch(() => {});

  // Migration: null out RPE on failure sets (failure = implicit RPE 10, no need to store it).
  // Cheap pre-check avoids a full-table UPDATE on every cold start once the migration
  // has effectively converged. .catch swallows transient errors so initSchema never
  // crashes the app on boot — matches the pattern used by every other ALTER above.
  try {
    // EXISTS-style short-circuit: returns the first matching row (or null) and stops scanning.
    // COUNT(*) aggregates the entire matching set first, defeating the purpose of the guard.
    const stale = await database.getFirstAsync<{ one: number }>(
      "SELECT 1 as one FROM workout_sets WHERE tag = 'failure' AND rpe IS NOT NULL LIMIT 1"
    );
    if (stale !== null && stale !== undefined) {
      await database.runAsync("UPDATE workout_sets SET rpe = NULL WHERE tag = 'failure' AND rpe IS NOT NULL");
    }
  } catch {}

  // Migration: add form_notes and machine_notes to exercises (pre-user_exercise_notes era; later moved to user_exercise_notes table)
  await database.runAsync('ALTER TABLE exercises ADD COLUMN form_notes TEXT').catch(() => {});
  await database.runAsync('ALTER TABLE exercises ADD COLUMN machine_notes TEXT').catch(() => {});

  // Migration: persist AI coach notes — rename ai_summary to coach_notes, add exercise_coach_notes
  await database.runAsync('ALTER TABLE workouts RENAME COLUMN ai_summary TO coach_notes').catch(() => {});
  await database.runAsync('ALTER TABLE workouts ADD COLUMN exercise_coach_notes TEXT').catch(() => {});

  // Migration: create user_exercise_notes table for per-user notes
  await database.execAsync(`
    CREATE TABLE IF NOT EXISTS user_exercise_notes (
      user_id TEXT NOT NULL,
      exercise_id TEXT NOT NULL,
      form_notes TEXT,
      machine_notes TEXT,
      PRIMARY KEY (user_id, exercise_id)
    )
  `);

  for (const definition of [
    'default_rest_seconds INTEGER',
    'form_notes_revision TEXT',
    'machine_notes_revision TEXT',
    'needs_sync_seed INTEGER NOT NULL DEFAULT 1',
  ]) {
    try {
      await database.execAsync(`ALTER TABLE user_exercise_notes ADD COLUMN ${definition}`);
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('duplicate column name:')) throw error;
    }
  }

  // Migration (2026-04-26): remove AI-coach scratchpad notes — replaced by external agent knowledge.
  // See docs/superpowers/specs/2026-04-26-remove-mcp-coach-notes-design.md
  await database.runAsync('ALTER TABLE user_exercise_notes DROP COLUMN notes').catch(() => {});
  await database.runAsync('ALTER TABLE exercises DROP COLUMN notes').catch(() => {});
}

// ─── Exercises ───

export function getAllExercises(): Promise<Exercise[]> {
  return withDb('getAllExercises', async (database) => {
    const rows = await database.getAllAsync<ExerciseRow>('SELECT id, user_id, name, type, muscle_groups, training_goal, description, created_at FROM exercises ORDER BY name');
    return rows.map(parseExercise);
  });
}

export async function createExercise(e: Omit<Exercise, 'id' | 'user_id' | 'created_at'>): Promise<Exercise> {
  const userId = await resolveUserId();
  return withDb('createExercise', async (database) => {
    const id = uuid();
    const now = new Date().toISOString();
    await database.runAsync(
      'INSERT INTO exercises (id, user_id, name, type, muscle_groups, training_goal, description, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id, userId, e.name, e.type, JSON.stringify(e.muscle_groups), e.training_goal, e.description, now,
    );
    return { id, user_id: userId, name: e.name, type: e.type, muscle_groups: e.muscle_groups, training_goal: e.training_goal, description: e.description, created_at: now };
  });
}

export function getBulkExercises(ids: string[]): Promise<Exercise[]> {
  if (ids.length === 0) return Promise.resolve([]);
  return withDb('getBulkExercises', async (database) => {
    const placeholders = ids.map(() => '?').join(',');
    const rows = await database.getAllAsync<ExerciseRow>(
      `SELECT id, user_id, name, type, muscle_groups, training_goal, description, created_at FROM exercises WHERE id IN (${placeholders})`, ...ids
    );
    return rows.map(parseExercise);
  });
}

// ─── User Exercise Notes ───

export async function getUserExerciseNotes(exerciseId: string): Promise<ExerciseNotes | null> {
  const userId = await resolveUserId();
  return withDb('getUserExerciseNotes', async (database) => {
    const rows = await database.getAllAsync<ExerciseNotesRow>(
      'SELECT exercise_id, form_notes, machine_notes, default_rest_seconds FROM user_exercise_notes WHERE user_id = ? AND exercise_id = ?',
      userId, exerciseId,
    );
    if (rows.length === 0) return null;
    return { form_notes: rows[0].form_notes, machine_notes: rows[0].machine_notes, default_rest_seconds: rows[0].default_rest_seconds };
  });
}

export async function getUserExerciseNotesBatch(exerciseIds: string[]): Promise<Map<string, ExerciseNotes>> {
  if (exerciseIds.length === 0) return new Map();
  const userId = await resolveUserId();
  return withDb('getUserExerciseNotesBatch', async (database) => {
    const placeholders = exerciseIds.map(() => '?').join(',');
    const rows = await database.getAllAsync<ExerciseNotesRow>(
      `SELECT exercise_id, form_notes, machine_notes, default_rest_seconds FROM user_exercise_notes WHERE user_id = ? AND exercise_id IN (${placeholders})`,
      userId, ...exerciseIds,
    );
    const map = new Map<string, ExerciseNotes>();
    for (const r of rows) {
      map.set(r.exercise_id, { form_notes: r.form_notes, machine_notes: r.machine_notes, default_rest_seconds: r.default_rest_seconds });
    }
    return map;
  });
}

const VALID_NOTE_FIELDS = new Set(['form_notes', 'machine_notes'] as const);

export async function saveExerciseRestDefault(exerciseId: string, seconds: number): Promise<void> {
  if (!Number.isSafeInteger(seconds) || seconds < 15) throw new Error('Invalid exercise rest duration');
  const userId = await resolveUserId();
  const generation = getCurrentUserGeneration();
  return withDb('saveExerciseRestDefault', database => runInTransaction(database, async () => {
    if (generation !== getCurrentUserGeneration() || userId !== getCurrentUserId()) {
      throw new Error('Account changed before saving the rest duration');
    }
    await database.runAsync(
      `INSERT INTO user_exercise_notes (user_id, exercise_id, default_rest_seconds, needs_sync_seed)
       VALUES (?, ?, ?, 0) ON CONFLICT(user_id, exercise_id) DO UPDATE SET
       default_rest_seconds = excluded.default_rest_seconds`,
      userId, exerciseId, seconds,
    );
  }));
}

export async function upsertExerciseNote(exerciseId: string, field: 'form_notes' | 'machine_notes', value: string | null): Promise<void> {
  if (!VALID_NOTE_FIELDS.has(field)) throw new Error(`Invalid note field: ${field}`);
  const userId = await resolveUserId();
  const generation = getCurrentUserGeneration();
  const revision = field === 'form_notes' ? 'form_notes_revision' : 'machine_notes_revision';
  return withDb('upsertExerciseNote', database => runInTransaction(database, async () => {
    if (generation !== getCurrentUserGeneration() || userId !== getCurrentUserId()) {
      throw new Error('Account changed before saving the exercise note');
    }
    await database.runAsync(
      `INSERT INTO user_exercise_notes (user_id, exercise_id, ${field}, ${revision}, needs_sync_seed)
       VALUES (?, ?, ?, ?, 0)
       ON CONFLICT(user_id, exercise_id) DO UPDATE SET
         ${field} = excluded.${field}, ${revision} = excluded.${revision}`,
      userId, exerciseId, value, uuid(),
    );
  }));
}

export function updateExerciseFormNotes(exerciseId: string, formNotes: string | null): Promise<void> {
  return upsertExerciseNote(exerciseId, 'form_notes', formNotes);
}

export function updateExerciseMachineNotes(exerciseId: string, machineNotes: string | null): Promise<void> {
  return upsertExerciseNote(exerciseId, 'machine_notes', machineNotes);
}

export function updateExercise(
  exerciseId: string,
  updates: { name?: string; type?: string; muscle_groups?: string[]; training_goal?: string; description?: string }
): Promise<void> {
  return withDb('updateExercise', async (database) => {
    const setClauses: string[] = [];
    const values: (string | number | null)[] = [];
    if (updates.name !== undefined) { setClauses.push('name = ?'); values.push(updates.name); }
    if (updates.type !== undefined) { setClauses.push('type = ?'); values.push(updates.type); }
    if (updates.muscle_groups !== undefined) { setClauses.push('muscle_groups = ?'); values.push(JSON.stringify(updates.muscle_groups)); }
    if (updates.training_goal !== undefined) { setClauses.push('training_goal = ?'); values.push(updates.training_goal); }
    if (updates.description !== undefined) { setClauses.push('description = ?'); values.push(updates.description); }
    if (setClauses.length === 0) return;
    values.push(exerciseId);
    await database.runAsync(`UPDATE exercises SET ${setClauses.join(', ')} WHERE id = ?`, ...values);
  });
}

// ─── Templates ───

export function getAllTemplates(): Promise<Template[]> {
  return withDb('getAllTemplates', (database) =>
    database.getAllAsync<Template>('SELECT * FROM templates ORDER BY updated_at DESC')
  );
}

export async function createTemplate(name: string): Promise<Template> {
  const userId = await resolveUserId();
  return withDb('createTemplate', async (database) => {
    const id = uuid();
    const now = new Date().toISOString();
    await database.runAsync(
      'INSERT INTO templates (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      id, userId, name, now, now,
    );
    return { id, user_id: userId, name, created_at: now, updated_at: now };
  });
}

export function updateTemplate(id: string, name: string): Promise<void> {
  return withDb('updateTemplate', async (database) => {
    await database.runAsync('UPDATE templates SET name = ?, updated_at = datetime(\'now\') WHERE id = ?', name, id);
  });
}

export function deleteTemplate(id: string): Promise<void> {
  return withDb('deleteTemplate', async (database) => {
    await runInTransaction(database, async () => {
      await database.runAsync(
        'INSERT OR IGNORE INTO template_deletions (id) SELECT id FROM templates WHERE id = ?',
        id,
      );
      await database.runAsync('DELETE FROM template_exercises WHERE template_id = ?', id);
      // workouts.template_id references templates(id) with no ON DELETE clause, and
      // foreign_keys = ON, so deleting a template that has ANY workout history raised
      // "FOREIGN KEY constraint failed" and rolled the whole thing back — the user just
      // saw "Failed to delete template". Detach the history first; those workouts stay
      // intact and simply lose their template association.
      await database.runAsync('UPDATE workouts SET template_id = NULL WHERE template_id = ?', id);
      // upcoming_workouts.template_id has the identical unguarded FK, and MCP's
      // create_upcoming_workout actively writes it when the coach plans a session from a
      // template — so this row alone would still fail the delete.
      await database.runAsync('UPDATE upcoming_workouts SET template_id = NULL WHERE template_id = ?', id);
      await database.runAsync('DELETE FROM templates WHERE id = ?', id);
    });
  });
}

// ─── Template Exercises ───

export function getTemplateExercises(templateId: string): Promise<TemplateExercise[]> {
  return withDb('getTemplateExercises', async (database) => {
    const rows = await database.getAllAsync<TemplateExerciseJoinRow>(
      `SELECT te.*, n.default_rest_seconds AS exercise_default_rest_seconds, e.user_id as exercise_user_id, e.name as exercise_name, e.type as exercise_type, e.muscle_groups as exercise_muscle_groups, e.training_goal as exercise_training_goal, e.description as exercise_description, e.created_at as exercise_created_at
       FROM template_exercises te
       JOIN exercises e ON te.exercise_id = e.id
       LEFT JOIN user_exercise_notes n ON n.exercise_id = e.id AND n.user_id = ?
       WHERE te.template_id = ?
       ORDER BY te.sort_order`,
      await resolveUserId(), templateId,
    );
    return rows.map((r: TemplateExerciseJoinRow) => ({
      id: r.id,
      template_id: r.template_id,
      exercise_id: r.exercise_id,
      order: r.sort_order,
      default_sets: r.default_sets,
      warmup_sets: r.warmup_sets ?? 0,
      rest_seconds: r.rest_seconds ?? 150,
      exercise_default_rest_seconds: r.exercise_default_rest_seconds ?? null,
      exercise: parseExerciseFromTemplateJoin(r),
    }));
  });
}

export function getTemplateExerciseCountsBatch(templateIds: string[]): Promise<Map<string, number>> {
  if (templateIds.length === 0) return Promise.resolve(new Map());
  return withDb('getTemplateExerciseCountsBatch', async (database) => {
    const placeholders = templateIds.map(() => '?').join(',');
    const rows = await database.getAllAsync<{ template_id: string; count: number }>(
      `SELECT template_id, COUNT(*) as count FROM template_exercises WHERE template_id IN (${placeholders}) GROUP BY template_id`,
      ...templateIds,
    );
    const map = new Map<string, number>();
    for (const r of rows) map.set(r.template_id, r.count);
    return map;
  });
}

export function addExerciseToTemplate(templateId: string, exerciseId: string, defaults?: { sets?: number; warmup_sets?: number; rest_seconds?: number }): Promise<TemplateExercise> {
  return withDb('addExerciseToTemplate', async (database) => {
    return runInTransaction(database, async () => {
      const id = uuid();
      const existing = await database.getAllAsync<MaxOrderRow>('SELECT MAX(sort_order) as max_order FROM template_exercises WHERE template_id = ?', templateId);
      const order = (existing[0]?.max_order ?? -1) + 1;
      const restSec = defaults?.rest_seconds ?? 150;
      const warmupSets = defaults?.warmup_sets ?? 0;
      await database.runAsync(
        'INSERT INTO template_exercises (id, template_id, exercise_id, sort_order, default_sets, warmup_sets, rest_seconds) VALUES (?, ?, ?, ?, ?, ?, ?)',
        id, templateId, exerciseId, order, defaults?.sets ?? 3, warmupSets, restSec,
      );
      await database.runAsync(
        "INSERT INTO template_exercise_changes (id, template_id, action, revision) VALUES (?, ?, 'add', ?)",
        id, templateId, uuid(),
      );
      return { id, template_id: templateId, exercise_id: exerciseId, order, default_sets: defaults?.sets ?? 3, warmup_sets: warmupSets, rest_seconds: restSec };
    });
  });
}

export function removeExerciseFromTemplate(id: string): Promise<void> {
  return withDb('removeExerciseFromTemplate', async (database) => {
    await runInTransaction(database, async () => {
      const row = await database.getFirstAsync<{ template_id: string }>(
        'SELECT template_id FROM template_exercises WHERE id = ?', id,
      );
      if (!row) return;
      // Keep the delete even if this was a pending add, since its request may be in flight.
      await database.runAsync(
        `INSERT INTO template_exercise_changes (id, template_id, action, revision) VALUES (?, ?, 'remove', ?)
         ON CONFLICT(id) DO UPDATE SET action=excluded.action, revision=excluded.revision`,
        id, row.template_id, uuid(),
      );
      await database.runAsync('DELETE FROM template_exercises WHERE id = ?', id);
      const remaining = await database.getAllAsync<{ id: string }>(
        'SELECT id FROM template_exercises WHERE template_id = ? ORDER BY sort_order', row.template_id,
      );
      for (let i = 0; i < remaining.length; i++) {
        await database.runAsync('UPDATE template_exercises SET sort_order = ? WHERE id = ?', i, remaining[i].id);
      }
    });
  });
}

/** Store a reordered template and its sync revision inside the caller's transaction. */
async function saveTemplateExerciseOrder(
  database: SQLite.SQLiteDatabase,
  templateId: string,
  orderedIds: string[],
): Promise<void> {
  if (orderedIds.length === 0) return;
  const rows = await database.getAllAsync<{ id: string }>(
    'SELECT id FROM template_exercises WHERE template_id = ? ORDER BY sort_order, id',
    templateId,
  );
  const existingIds = new Set(rows.map(row => row.id));
  const requestedIds = new Set(orderedIds.filter(id => existingIds.has(id)));
  // A workout plan or drag list may omit rows added since it loaded.
  const finalOrder = [...requestedIds, ...rows.map(row => row.id).filter(id => !requestedIds.has(id))];
  if (finalOrder.every((id, i) => id === rows[i].id)) return;

  const MAX_PER_CHUNK = 300;
  for (let start = 0; start < finalOrder.length; start += MAX_PER_CHUNK) {
    const chunk = finalOrder.slice(start, start + MAX_PER_CHUNK);
    const whens = chunk.map(() => 'WHEN ? THEN ?').join(' ');
    const placeholders = chunk.map(() => '?').join(',');
    const binds: (string | number)[] = [];
    for (const [i, id] of chunk.entries()) binds.push(id, start + i);
    binds.push(...chunk, templateId);
    await database.runAsync(
      `UPDATE template_exercises SET sort_order = CASE id ${whens} END WHERE id IN (${placeholders}) AND template_id = ?`,
      ...binds,
    );
  }
  await database.runAsync(
    `INSERT INTO template_order_changes (template_id, revision)
     VALUES (?, ?) ON CONFLICT(template_id) DO UPDATE SET revision=excluded.revision`,
    templateId, uuid(),
  );
}

/** Batch-update sort_order from template_exercises row IDs. */
export function updateTemplateExerciseOrder(templateId: string, orderedIds: string[]): Promise<void> {
  return withDb('updateTemplateExerciseOrder', database => runInTransaction(
    database, () => saveTemplateExerciseOrder(database, templateId, orderedIds),
  ));
}

/** Fields accepted by updateTemplateExerciseDefaults. Exported so callers can key off it
 *  instead of passing a bare string — an unrecognised key silently updates nothing. */
export type TemplateExerciseDefaultsField = 'sets' | 'warmup_sets' | 'rest_seconds';

async function markTemplateExerciseDefaultsChanged(database: SQLite.SQLiteDatabase, id: string): Promise<void> {
  await database.runAsync(
    `INSERT INTO template_exercise_changes (id, template_id, action, revision)
     SELECT id, template_id, 'defaults', ? FROM template_exercises WHERE id = ?
     ON CONFLICT(id) DO UPDATE SET revision=excluded.revision`,
    uuid(), id,
  );
}

export function updateTemplateExerciseDefaults(id: string, defaults: Partial<Record<TemplateExerciseDefaultsField, number>>): Promise<void> {
  return withDb('updateTemplateExerciseDefaults', async (database) => {
    const parts: string[] = [];
    const values: (string | number)[] = [];
    if (defaults.sets !== undefined) { parts.push('default_sets = ?'); values.push(defaults.sets); }
    if (defaults.warmup_sets !== undefined) { parts.push('warmup_sets = ?'); values.push(defaults.warmup_sets); }
    if (defaults.rest_seconds !== undefined) { parts.push('rest_seconds = ?'); values.push(defaults.rest_seconds); }
    if (parts.length === 0) return;
    values.push(id);
    await runInTransaction(database, async () => {
      await database.runAsync(`UPDATE template_exercises SET ${parts.join(', ')} WHERE id = ?`, ...values);
      await markTemplateExerciseDefaultsChanged(database, id);
    });
  });
}

// ─── Workouts ───

export function startWorkout(templateId: string | null, upcomingWorkoutId?: string | null, initializing = false): Promise<Workout> {
  return withDb('startWorkout', async (database) => {
    const id = uuid();
    const now = new Date().toISOString();
    const userId = await resolveUserId();
    await database.runAsync(
      'INSERT INTO workouts (id, user_id, template_id, upcoming_workout_id, started_at, is_initializing) VALUES (?, ?, ?, ?, ?, ?)',
      id, userId, templateId, upcomingWorkoutId ?? null, now, initializing ? 1 : 0,
    );
    return { id, user_id: userId, template_id: templateId, upcoming_workout_id: upcomingWorkoutId ?? null, started_at: now, finished_at: null, coach_notes: null, exercise_coach_notes: null, session_notes: null, planned_exercise_ids: null };
  });
}

export function publishWorkoutStart(id: string, restSettings: Record<string, { seconds: number; enabled: boolean }>): Promise<void> {
  return withDb('publishWorkoutStart', database => runInTransaction(database, async () => {
    await database.runAsync('UPDATE workouts SET is_initializing=0, rest_settings=? WHERE id=?', JSON.stringify(restSettings), id);
  }));
}

export function saveWorkoutRest(workoutId: string, exerciseId: string, seconds: number, enabled: boolean) {
  return withDb('saveWorkoutRest', database => runInTransaction(database, async () => {
    await database.runAsync(`UPDATE workouts SET rest_settings=json_set(COALESCE(rest_settings,'{}'), ?, json(?))
      WHERE id=? AND finished_at IS NULL`, '$.' + JSON.stringify(exerciseId), JSON.stringify({ seconds, enabled }), workoutId);
  }));
}

export function finishWorkout(id: string, sessionNotes?: string): Promise<void> {
  return withDb('finishWorkout', async (database) => {
    await database.runAsync('UPDATE workouts SET finished_at = ?, session_notes = ? WHERE id = ?', new Date().toISOString(), sessionNotes ?? null, id);
  });
}

export function updateWorkoutSessionNotes(id: string, sessionNotes: string | null): Promise<void> {
  return withDb('updateWorkoutSessionNotes', async (database) => {
    await database.runAsync('UPDATE workouts SET session_notes = ? WHERE id = ?', sessionNotes, id);
  });
}

export function updateWorkoutCoachNotes(workoutId: string, coachNotes: string | null, exerciseCoachNotes: string | null): Promise<void> {
  return withDb('updateWorkoutCoachNotes', async (database) => {
    await database.runAsync('UPDATE workouts SET coach_notes = ?, exercise_coach_notes = ? WHERE id = ?', coachNotes, exerciseCoachNotes, workoutId);
  });
}

export function getWorkoutHistory(limit = 100, before?: Pick<Workout, 'id' | 'started_at'>): Promise<Workout[]> {
  return withDb('getWorkoutHistory', (database) =>
    database.getAllAsync<WorkoutRow>(
      `SELECT w.*, t.name as template_name FROM workouts w LEFT JOIN templates t ON w.template_id = t.id
       WHERE w.finished_at IS NOT NULL ${before ? 'AND (w.started_at, w.id) < (?, ?)' : ''}
       ORDER BY w.started_at DESC, w.id DESC LIMIT ?`,
      ...(before ? [before.started_at, before.id] : []), limit,
    )
  );
}

export function getFinishedWorkoutDates(): Promise<string[]> {
  return withDb('getFinishedWorkoutDates', async database => {
    const rows = await database.getAllAsync<{ started_at: string }>(
      'SELECT started_at FROM workouts WHERE finished_at IS NOT NULL',
    );
    return rows.map(row => row.started_at);
  });
}

export function getActiveWorkout(): Promise<Workout | null> {
  return withDb('getActiveWorkout', async (database) => {
    const rows = await database.getAllAsync<WorkoutRow>(
      'SELECT w.*, t.name as template_name FROM workouts w LEFT JOIN templates t ON w.template_id = t.id WHERE w.finished_at IS NULL AND w.is_initializing = 0 ORDER BY w.started_at DESC LIMIT 1'
    );
    return rows[0] ?? null;
  });
}

export function deleteWorkout(id: string): Promise<void> {
  return withDb('deleteWorkout', async (database) => {
    await runInTransaction(database, async () => {
      await database.runAsync('DELETE FROM workout_sets WHERE workout_id = ?', id);
      await database.runAsync('DELETE FROM workouts WHERE id = ?', id);
    });
  });
}

// ─── Workout Sets ───

export function getWorkoutSets(workoutId: string): Promise<WorkoutSet[]> {
  return withDb('getWorkoutSets', async (database) => {
    const rows = await database.getAllAsync<WorkoutSetRow>(
      'SELECT * FROM workout_sets WHERE workout_id = ? ORDER BY exercise_order, set_number',
      workoutId,
    );
    return rows.map(mapWorkoutSetRow);
  });
}

export function addWorkoutSet(set: Omit<WorkoutSet, 'id'>): Promise<WorkoutSet> {
  return withDb('addWorkoutSet', async (database) => {
    const id = uuid();
    await database.runAsync(
      'INSERT INTO workout_sets (id, workout_id, exercise_id, set_number, reps, weight, tag, rpe, is_completed, notes, target_weight, target_reps, target_rpe, exercise_order, programmed_order, suggested_weight, suggested_reps, suggestion_captured) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, set.workout_id, set.exercise_id, set.set_number, set.reps, set.weight, set.tag, set.rpe, set.is_completed ? 1 : 0, set.notes,
      set.target_weight ?? null, set.target_reps ?? null, set.target_rpe ?? null, set.exercise_order ?? 0,
      set.programmed_order ?? null, set.suggested_weight ?? null, set.suggested_reps ?? null, set.suggestion_captured ? 1 : 0,
    );
    return { id, ...set };
  });
}

export function appendSetToBlock(
  workoutId: string,
  exerciseId: string,
  previousWorkingSets: ReadonlyArray<Pick<WorkoutSet, 'weight' | 'reps'>> = [],
): Promise<WorkoutSet | null> {
  return withDb('appendSetToBlock', database => runInTransaction(database, async () => {
    const count = await database.getFirstAsync<{ total: number }>(
      "SELECT COUNT(*) AS total FROM workout_sets WHERE workout_id=? AND exercise_id=? AND tag='working'",
      workoutId, exerciseId,
    );
    const suggestion = previousWorkingSets[count?.total ?? 0];
    const row = await database.getFirstAsync<WorkoutSetRow>(
      `INSERT INTO workout_sets (id,workout_id,exercise_id,set_number,exercise_order,programmed_order,tag,
                                suggested_weight,suggested_reps,suggestion_captured)
       SELECT ?, ws.workout_id, ws.exercise_id, MAX(ws.set_number) + 1, ws.exercise_order,
              MAX(ws.programmed_order), 'working', ?, ?, 1
       FROM workout_sets ws JOIN workouts w ON w.id=ws.workout_id
       WHERE ws.workout_id=? AND ws.exercise_id=? AND w.finished_at IS NULL
       GROUP BY ws.workout_id, ws.exercise_id
       RETURNING *`, uuid(), suggestion?.weight ?? null, suggestion?.reps ?? null, workoutId, exerciseId);
    return row ? mapWorkoutSetRow(row) : null;
  }));
}

export function addWorkoutSetsBatch(sets: Omit<WorkoutSet, 'id'>[]): Promise<WorkoutSet[]> {
  if (sets.length === 0) return Promise.resolve([]);
  return withDb('addWorkoutSetsBatch', async (database) => {
    const ids = sets.map(() => uuid());
    const placeholderGroup = '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';
    const placeholders = sets.map(() => placeholderGroup).join(', ');
    const values: (string | number | null)[] = [];
    for (let i = 0; i < sets.length; i++) {
      const set = sets[i];
      values.push(
        ids[i], set.workout_id, set.exercise_id, set.set_number,
        set.reps, set.weight, set.tag, set.rpe,
        set.is_completed ? 1 : 0, set.notes,
        set.target_weight ?? null, set.target_reps ?? null, set.target_rpe ?? null,
        set.exercise_order ?? 0,
        set.programmed_order ?? null, set.suggested_weight ?? null, set.suggested_reps ?? null, set.suggestion_captured ? 1 : 0,
      );
    }
    await database.runAsync(
      `INSERT INTO workout_sets (id, workout_id, exercise_id, set_number, reps, weight, tag, rpe, is_completed, notes, target_weight, target_reps, target_rpe, exercise_order, programmed_order, suggested_weight, suggested_reps, suggestion_captured) VALUES ${placeholders}`,
      ...values,
    );
    return sets.map((set, i) => ({ id: ids[i], ...set }));
  });
}

export function updateWorkoutSet(id: string, updates: Partial<WorkoutSet>): Promise<void> {
  return withDb('updateWorkoutSet', async (database) => {
    const parts: string[] = [];
    const values: (string | number | null)[] = [];
    if (updates.reps !== undefined) { parts.push('reps = ?'); values.push(updates.reps); }
    if (updates.weight !== undefined) { parts.push('weight = ?'); values.push(updates.weight); }
    if (updates.tag !== undefined) { parts.push('tag = ?'); values.push(updates.tag); }
    if (updates.rpe !== undefined) { parts.push('rpe = ?'); values.push(updates.rpe); }
    if (updates.rpe_previous_tag !== undefined) { parts.push('rpe_previous_tag = ?'); values.push(updates.rpe_previous_tag); }
    if (updates.is_completed !== undefined) { parts.push('is_completed = ?'); values.push(updates.is_completed ? 1 : 0); }
    if (updates.notes !== undefined) { parts.push('notes = ?'); values.push(updates.notes); }
    if (updates.set_number !== undefined) { parts.push('set_number = ?'); values.push(updates.set_number); }
    if (updates.target_weight !== undefined) { parts.push('target_weight = ?'); values.push(updates.target_weight ?? null); }
    if (updates.target_reps !== undefined) { parts.push('target_reps = ?'); values.push(updates.target_reps ?? null); }
    if (updates.target_rpe !== undefined) { parts.push('target_rpe = ?'); values.push(updates.target_rpe ?? null); }
    if (updates.suggested_weight !== undefined) { parts.push('suggested_weight = ?'); values.push(updates.suggested_weight); }
    if (updates.suggested_reps !== undefined) { parts.push('suggested_reps = ?'); values.push(updates.suggested_reps); }
    if (updates.suggestion_captured !== undefined) { parts.push('suggestion_captured = ?'); values.push(updates.suggestion_captured ? 1 : 0); }
    if (updates.exercise_order !== undefined) { parts.push('exercise_order = ?'); values.push(updates.exercise_order); }
    if (parts.length === 0) return;
    values.push(id);
    await runInTransaction(database, async () => {
      await database.runAsync(`UPDATE workout_sets SET ${parts.join(', ')} WHERE id = ?`, ...values);
    });
  });
}

export function deleteWorkoutSet(id: string): Promise<void> {
  return withDb('deleteWorkoutSet', async (database) => {
    await database.runAsync('DELETE FROM workout_sets WHERE id = ?', id);
  });
}

export function deleteSetFromBlock(workoutId: string, exerciseId: string, setId: string): Promise<boolean> {
  return withDb('deleteSetFromBlock', database => runInTransaction(database, async () => {
    const sets = await database.getAllAsync<{ id: string; set_number: number }>(
      `SELECT ws.id, ws.set_number FROM workout_sets ws JOIN workouts w ON w.id=ws.workout_id
       WHERE workout_id=? AND exercise_id=? AND w.finished_at IS NULL ORDER BY set_number, ws.id`,
      workoutId, exerciseId);
    if (sets.length < 2 || !sets.some(set => set.id === setId)) return false;
    await database.runAsync('DELETE FROM workout_sets WHERE id=?', setId);
    const remaining = sets.filter(set => set.id !== setId);
    for (const [i, set] of remaining.entries()) {
      if (set.set_number !== i + 1) await database.runAsync('UPDATE workout_sets SET set_number=? WHERE id=?', i + 1, set.id);
    }
    return true;
  }));
}

export function deleteExerciseBlock(workoutId: string, exerciseId: string) {
  return withDb('deleteExerciseBlock', database => runInTransaction(database, async () => {
    await database.runAsync(
      `DELETE FROM workout_sets WHERE workout_id=? AND exercise_id=?
       AND EXISTS (SELECT 1 FROM workouts WHERE id=? AND finished_at IS NULL)`, workoutId, exerciseId, workoutId);
  }));
}

/** Stamp exercise_order on all sets for a finished workout based on block positions.
 *  Issues a single CASE WHEN UPDATE instead of N separate statements — meaningful
 *  on workout finish where 30-50 sets are common. SQLite parameter limit is 999;
 *  guard for safety even though typical workouts are well below. */
export function stampExerciseOrder(workoutId: string, entries: Array<{ id: string; order: number }>): Promise<void> {
  return withDb('stampExerciseOrder', async (database) => {
    if (entries.length === 0) return;
    // Leave room under SQLite's host-parameter limit.
    const MAX_PER_CHUNK = 300;
    await runInTransaction(database, async () => {
      for (let i = 0; i < entries.length; i += MAX_PER_CHUNK) {
        const chunk = entries.slice(i, i + MAX_PER_CHUNK);
        const pairs = chunk.map(() => '(?, ?)').join(', ');
        // An append can commit just before a drag finishes. Stamp every set of the
        // affected exercise, including rows the earlier UI snapshot didn't contain.
        await database.runAsync(
          `WITH requested(id, position) AS (VALUES ${pairs}),
                positions AS (
                  SELECT s.exercise_id, MIN(r.position) AS position
                  FROM requested r JOIN workout_sets s ON s.id = r.id
                  WHERE s.workout_id = ? GROUP BY s.exercise_id
                )
           UPDATE workout_sets SET exercise_order = positions.position
           FROM positions WHERE workout_sets.workout_id = ? AND workout_sets.exercise_id = positions.exercise_id`,
          ...chunk.flatMap(({ id, order }) => [id, order]), workoutId, workoutId,
        );
      }
    });
  });
}

export function setPlannedExerciseIds(workoutId: string, exerciseIds: string[] | null): Promise<void> {
  return withDb('setPlannedExerciseIds', async (database) => {
    const json = exerciseIds === null ? null : JSON.stringify(exerciseIds);
    await database.runAsync(
      'UPDATE workouts SET planned_exercise_ids = ? WHERE id = ?',
      json, workoutId,
    );
  });
}

export function getPlannedExerciseIds(workoutId: string): Promise<string[] | null> {
  return withDb('getPlannedExerciseIds', async (database) => {
    const row = await database.getFirstAsync<{ planned_exercise_ids: string | null }>(
      'SELECT planned_exercise_ids FROM workouts WHERE id = ?',
      workoutId,
    );
    if (!row?.planned_exercise_ids) return null;
    try {
      const parsed = JSON.parse(row.planned_exercise_ids);
      return Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  });
}

export function insertSkippedPlaceholderSets(
  workoutId: string,
  skipped: Array<{ exercise_id: string; programmed_order: number }>,
): Promise<void> {
  if (skipped.length === 0) return Promise.resolve();
  return withDb('insertSkippedPlaceholderSets', async (database) => {
    await runInTransaction(database, async () => {
      for (const { exercise_id, programmed_order } of skipped) {
        // Idempotent per (workout, exercise). Every call previously inserted a fresh uuid(),
        // so any retry of the finish flow — the "Finish Failed, please try again" path, where
        // a later step threw after these rows were already committed — added a SECOND ghost
        // row for the same skipped exercise. Those duplicates sync to Supabase and get
        // double-reported to the coach as separate skipped exercises.
        //
        // Matches the documented ghost sentinel (see migrations/013): programmed_order set,
        // exercise_order 0, not completed, zero reps and weight.
        const existing = await database.getFirstAsync<{ id: string }>(
          `SELECT id FROM workout_sets
            WHERE workout_id = ? AND exercise_id = ?
              AND programmed_order IS NOT NULL AND exercise_order = 0
              AND is_completed = 0 AND reps = 0 AND weight = 0
            LIMIT 1`,
          workoutId, exercise_id,
        );
        if (existing) continue;

        const id = uuid();
        await database.runAsync(
          `INSERT INTO workout_sets
             (id, workout_id, exercise_id, set_number, reps, weight, tag, rpe,
              is_completed, notes, target_weight, target_reps, target_rpe,
              exercise_order, programmed_order)
           VALUES (?, ?, ?, 1, 0, 0, 'working', NULL, 0, NULL, NULL, NULL, NULL, 0, ?)`,
          id, workoutId, exercise_id, programmed_order,
        );
      }
    });
  });
}

export function applyWorkoutChangesToTemplate(plan: import('../utils/setDiff').TemplateUpdatePlan): Promise<void> {
  return withDb('applyWorkoutChangesToTemplate', async (database) => {
    await runInTransaction(database, async () => {
      for (const change of plan.setChanges) {
        const parts: string[] = [];
        const values: (string | number)[] = [];
        if (change.sets !== undefined) { parts.push('default_sets = ?'); values.push(change.sets); }
        if (change.warmup_sets !== undefined) { parts.push('warmup_sets = ?'); values.push(change.warmup_sets); }
        if (parts.length > 0) {
          values.push(change.templateExerciseId);
          await database.runAsync(`UPDATE template_exercises SET ${parts.join(', ')} WHERE id = ?`, ...values);
          await markTemplateExerciseDefaultsChanged(database, change.templateExerciseId);
        }
      }
      if (plan.reorderedTemplateExerciseIds) {
        await saveTemplateExerciseOrder(database, plan.templateId, plan.reorderedTemplateExerciseIds);
      }
    });
  });
}

export function getExerciseHistory(
  exerciseId: string,
  limit = 5,
  { requireLoadedWorkingSet = false, includeZeroLoad = false, includeDrop = false, maxReps, since, until }: { requireLoadedWorkingSet?: boolean; includeZeroLoad?: boolean; includeDrop?: boolean; maxReps?: number; since?: string; until?: string } = {},
): Promise<{ workout: Workout; sets: WorkoutSet[] }[]> {
  return withDb('getExerciseHistory', async (database) => {
    // Choose eligible workouts before applying the session limit. Keep the
    // previous-set lookup's broader selection unless the chart opts in.
    const loadedWorkingSetFilter = requireLoadedWorkingSet
      ? `AND ${includeDrop ? "ws.tag != 'warmup'" : "ws.tag IN ('working', 'failure')"} AND ws.weight ${includeZeroLoad ? '>=' : '>'} 0 AND ws.reps > 0 ${maxReps != null ? 'AND ws.reps <= ?' : ''} AND julianday(w.started_at) IS NOT NULL`
      : '';
    const dateFilter = `${since ? ' AND julianday(w.started_at) >= julianday(?)' : ''}${until ? ' AND julianday(w.started_at) <= julianday(?)' : ''}`;
    const workoutOrder = requireLoadedWorkingSet ? 'julianday(w.started_at)' : 'w.started_at';
    const workoutIds = await database.getAllAsync<WorkoutIdRow>(
      `SELECT DISTINCT w.id FROM workouts w
       INNER JOIN workout_sets ws ON ws.workout_id = w.id
       WHERE ws.exercise_id = ? AND w.finished_at IS NOT NULL AND ws.is_completed = 1
       ${loadedWorkingSetFilter}${dateFilter}
       ORDER BY ${workoutOrder} DESC, w.id
       LIMIT ?`,
      exerciseId, ...(maxReps != null && requireLoadedWorkingSet ? [maxReps] : []), ...(since ? [since] : []), ...(until ? [until] : []), limit,
    );

    if (workoutIds.length === 0) return [];

    const ids = workoutIds.map((w: WorkoutIdRow) => w.id);
    const placeholders = ids.map(() => '?').join(',');

    // Single JOIN query for workouts and sets
    const rows = await database.getAllAsync<ExerciseHistoryJoinRow>(
      `SELECT
         w.id as w_id, w.user_id as w_user_id, w.template_id as w_template_id,
         w.upcoming_workout_id as w_upcoming_workout_id,
         w.started_at as w_started_at, w.finished_at as w_finished_at,
         w.coach_notes as w_coach_notes, w.exercise_coach_notes as w_exercise_coach_notes, w.session_notes as w_session_notes,
         ws.id as s_id, ws.workout_id as s_workout_id, ws.exercise_id as s_exercise_id,
         ws.set_number as s_set_number, ws.reps as s_reps, ws.weight as s_weight,
         ws.tag as s_tag, ws.rpe as s_rpe, ws.is_completed as s_is_completed, ws.notes as s_notes,
         ws.target_weight as s_target_weight, ws.target_reps as s_target_reps, ws.target_rpe as s_target_rpe,
         ws.exercise_order as s_exercise_order, ws.programmed_order as s_programmed_order
       FROM workouts w
       INNER JOIN workout_sets ws ON ws.workout_id = w.id
       WHERE w.id IN (${placeholders}) AND ws.exercise_id = ?
       ORDER BY w.started_at DESC, ws.set_number`,
      ...ids, exerciseId,
    );

    // Group by workout_id in memory
    const workoutMap = new Map<string, { workout: Workout; sets: WorkoutSet[] }>();

    for (const r of rows) {
      if (!workoutMap.has(r.w_id)) {
        workoutMap.set(r.w_id, {
          workout: {
            id: r.w_id,
            user_id: r.w_user_id,
            template_id: r.w_template_id,
            upcoming_workout_id: r.w_upcoming_workout_id,
            started_at: r.w_started_at,
            finished_at: r.w_finished_at,
            coach_notes: r.w_coach_notes,
            exercise_coach_notes: r.w_exercise_coach_notes,
            session_notes: r.w_session_notes,
            planned_exercise_ids: null,
          },
          sets: [],
        });
      }

      workoutMap.get(r.w_id)!.sets.push(mapWorkoutSetRow({
        id: r.s_id,
        workout_id: r.s_workout_id,
        exercise_id: r.s_exercise_id,
        set_number: r.s_set_number,
        reps: r.s_reps,
        weight: r.s_weight,
        tag: r.s_tag,
        rpe: r.s_rpe,
        is_completed: r.s_is_completed,
        notes: r.s_notes,
        target_weight: r.s_target_weight ?? null,
        target_reps: r.s_target_reps ?? null,
        target_rpe: r.s_target_rpe ?? null,
        suggested_weight: null,
        suggested_reps: null,
        suggestion_captured: 0,
        exercise_order: r.s_exercise_order ?? 0,
        programmed_order: r.s_programmed_order ?? null,
      }));
    }

    // Return in same order as workout IDs (most recent first)
    return ids.map(id => workoutMap.get(id)!).filter(Boolean);
  });
}


// ─── PRs This Week ───

export function getPRsThisWeek(): Promise<number> {
  return withDb('getPRsThisWeek', async (database) => {
    const now = new Date();
    const dayOfWeek = now.getDay();
    const weekStart = new Date(now);
    weekStart.setDate(now.getDate() - dayOfWeek);
    weekStart.setHours(0, 0, 0, 0);
    const weekStartISO = weekStart.toISOString();

    // Get this week's sets
    const weekSets = await database.getAllAsync<PRSetRow>(
      `SELECT ws.exercise_id, ws.weight, ws.reps, CASE WHEN ws.tag='failure' THEN 10 ELSE ws.rpe END AS rpe
       FROM workout_sets ws
       JOIN workouts w ON ws.workout_id = w.id
       WHERE w.finished_at IS NOT NULL
         AND w.started_at >= ?
         AND ws.tag != 'warmup'
         AND ws.is_completed = 1
         AND ws.weight IS NOT NULL
         AND ws.reps IS NOT NULL`,
      weekStartISO,
    );

    if (weekSets.length === 0) return 0;

    const exerciseIds = Array.from(new Set(weekSets.map((s: PRSetRow) => s.exercise_id)));

    // Get all prior sets in a single query (only for exercises that have sets this week)
    const placeholders = exerciseIds.map(() => '?').join(',');
    const priorSets = await database.getAllAsync<PRSetRow>(
      `SELECT ws.exercise_id, ws.weight, ws.reps, CASE WHEN ws.tag='failure' THEN 10 ELSE ws.rpe END AS rpe
       FROM workout_sets ws
       JOIN workouts w ON ws.workout_id = w.id
       WHERE w.finished_at IS NOT NULL
         AND w.started_at < ?
         AND ws.tag != 'warmup'
         AND ws.exercise_id IN (${placeholders})
         AND ws.is_completed = 1
         AND ws.weight IS NOT NULL
         AND ws.reps IS NOT NULL`,
      weekStartISO, ...exerciseIds,
    );

    // Group prior sets by exercise_id and calculate best e1RM for each
    const priorBestByExercise = new Map<string, number>();
    for (const s of priorSets) {
      const e1rm = calculateEstimated1RM(s.weight, s.reps, s.rpe);
      const current = priorBestByExercise.get(s.exercise_id) ?? 0;
      if (e1rm > current) {
        priorBestByExercise.set(s.exercise_id, e1rm);
      }
    }

    // Pre-group week sets by exercise_id (single pass) so the per-exercise PR
    // check below doesn't re-filter the full weekSets array E times.
    const weekSetsByExercise = new Map<string, PRSetRow[]>();
    for (const s of weekSets) {
      const bucket = weekSetsByExercise.get(s.exercise_id);
      if (bucket) bucket.push(s);
      else weekSetsByExercise.set(s.exercise_id, [s]);
    }

    let prCount = 0;
    for (const exId of exerciseIds) {
      const weekSetsForEx = weekSetsByExercise.get(exId) ?? [];
      let weekBest = 0;
      for (const s of weekSetsForEx) {
        const e1rm = calculateEstimated1RM(s.weight, s.reps, s.rpe);
        if (e1rm > weekBest) weekBest = e1rm;
      }

      const priorBest = priorBestByExercise.get(exId) ?? 0;

      // weekBest is always > 0 here because the SELECT filters on weight + reps
      // being non-null and is_completed = 1. priorBest = 0 means the user has
      // no prior history for this exercise — that first-ever lift IS a PR.
      if (weekBest > priorBest) {
        prCount++;
      }
    }

    return prCount;
  });
}

// ─── Upcoming Workouts ───

async function buildUpcomingExercises(
  database: SQLite.SQLiteDatabase,
  workoutId: string,
): Promise<(UpcomingWorkoutExercise & { exercise: Exercise; sets: UpcomingWorkoutSet[] })[]> {
  const exerciseRows = await database.getAllAsync<UpcomingExerciseJoinRow>(
    `SELECT ue.*, e.id as e_id, e.user_id as e_user_id, e.name as e_name, e.type as e_type,
            e.muscle_groups as e_muscle_groups, e.training_goal as e_training_goal,
            e.description as e_description, e.created_at as e_created_at
     FROM upcoming_workout_exercises ue
     JOIN exercises e ON ue.exercise_id = e.id
     WHERE ue.upcoming_workout_id = ?
     ORDER BY ue.sort_order`,
    workoutId,
  );

  if (exerciseRows.length === 0) return [];

  // Batched sets fetch: one IN query for all upcoming_exercise_ids, then group
  // by upcoming_exercise_id in memory. Replaces an N+1 of one query per
  // exercise — which was 8-15 sequential round-trips on workout-start.
  const ueIds = exerciseRows.map((r) => r.id);
  const placeholders = ueIds.map(() => '?').join(',');
  const rawSets = await database.getAllAsync<UpcomingWorkoutSetRow>(
    `SELECT * FROM upcoming_workout_sets
     WHERE upcoming_exercise_id IN (${placeholders})
     ORDER BY upcoming_exercise_id, set_number`,
    ...ueIds,
  );

  const setsByExerciseId = new Map<string, UpcomingWorkoutSet[]>();
  for (const row of rawSets) {
    const mapped = mapUpcomingWorkoutSetRow(row);
    const bucket = setsByExerciseId.get(row.upcoming_exercise_id);
    if (bucket) {
      bucket.push(mapped);
    } else {
      setsByExerciseId.set(row.upcoming_exercise_id, [mapped]);
    }
  }

  return exerciseRows.map((r) => ({
    id: r.id,
    upcoming_workout_id: r.upcoming_workout_id,
    exercise_id: r.exercise_id,
    order: r.sort_order,
    rest_seconds: r.rest_seconds,
    notes: r.notes,
    exercise: parseExerciseFromJoin(r),
    sets: setsByExerciseId.get(r.id) ?? [],
  }));
}

export function getUpcomingWorkoutForToday(): Promise<{
  workout: UpcomingWorkout;
  exercises: (UpcomingWorkoutExercise & { exercise: Exercise; sets: UpcomingWorkoutSet[] })[];
} | null> {
  return withDb('getUpcomingWorkoutForToday', async (database) => {
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

    const workouts = await database.getAllAsync<UpcomingWorkoutRow>(
      `SELECT * FROM upcoming_workouts WHERE date = ?
       AND NOT EXISTS (SELECT 1 FROM workouts WHERE upcoming_workout_id = upcoming_workouts.id AND finished_at IS NOT NULL)
       ORDER BY created_at DESC LIMIT 1`,
      today,
    );
    if (workouts.length === 0) return null;

    const workout: UpcomingWorkout = workouts[0];
    const exercises = await buildUpcomingExercises(database, workout.id);
    return { workout, exercises };
  });
}

/** Fetch upcoming workout by ID (for restoring targets on resume) */
export function getUpcomingWorkoutById(id: string): Promise<{
  workout: UpcomingWorkout;
  exercises: (UpcomingWorkoutExercise & { exercise: Exercise; sets: UpcomingWorkoutSet[] })[];
} | null> {
  return withDb('getUpcomingWorkoutById', async (database) => {
    const workouts = await database.getAllAsync<UpcomingWorkoutRow>(
      'SELECT * FROM upcoming_workouts WHERE id = ? LIMIT 1',
      id,
    );
    if (workouts.length === 0) return null;

    const workout: UpcomingWorkout = workouts[0];
    const exercises = await buildUpcomingExercises(database, workout.id);
    return { workout, exercises };
  });
}

// ─── Last Performed By Template ───

/** Row for last-performed query */
interface LastPerformedRow {
  template_id: string;
  last_performed: string;
}

export function getLastPerformedByTemplate(templateIds: string[]): Promise<Record<string, string>> {
  if (templateIds.length === 0) return Promise.resolve({});
  return withDb('getLastPerformedByTemplate', async (database) => {
    const placeholders = templateIds.map(() => '?').join(',');
    const rows = await database.getAllAsync<LastPerformedRow>(
      `SELECT template_id, MAX(started_at) as last_performed
       FROM workouts
       WHERE finished_at IS NOT NULL AND template_id IN (${placeholders})
       GROUP BY template_id`,
      ...templateIds,
    );
    const result: Record<string, string> = {};
    for (const r of rows) result[r.template_id] = r.last_performed;
    return result;
  });
}

// ─── Best Estimated 1RM ───

export function getBestE1RM(exerciseId: string): Promise<number | null> {
  return withDb('getBestE1RM', async (database) => {
    const rows = await database.getAllAsync<PRSetRow>(
      `SELECT ws.exercise_id, ws.weight, ws.reps, CASE WHEN ws.tag='failure' THEN 10 ELSE ws.rpe END AS rpe
       FROM workout_sets ws
       JOIN workouts w ON ws.workout_id = w.id
       WHERE w.finished_at IS NOT NULL
         AND ws.exercise_id = ?
         AND ws.tag != 'warmup'
         AND ws.is_completed = 1
         AND ws.weight IS NOT NULL AND ws.weight > 0
         AND ws.reps IS NOT NULL AND ws.reps > 0`,
      exerciseId,
    );
    if (rows.length === 0) return null;
    let best = 0;
    for (const r of rows) {
      const e1rm = calculateEstimated1RM(r.weight, r.reps, r.rpe);
      if (e1rm > best) best = e1rm;
    }
    return best > 0 ? best : null;
  });
}

/** Row for freshness-weighted 1RM queries — includes workout date */
interface PRSetWithDateRow extends PRSetRow {
  finished_at: string;
}

// ─── Combined 1RM summary (single-scan) ───

export interface E1RMSummary {
  /** Best raw estimated 1RM across all completed sets (no decay). */
  best: number;
  /** Freshness-weighted estimated 1RM (6-week half-life decay). */
  current: number;
  /** Best e1RM with confidence tier + margin (Tuchscherer / ensemble engine). */
  confidenceResult: E1RMResult;
}

/**
 * Combined 1RM query: returns best (raw), current (freshness-weighted), and
 * confidence-tier result in ONE JOIN scan over workout_sets × workouts.
 *
 * Replaces ExerciseHistoryContent's previous single-purpose current-1RM query
 * while also surfacing best and confidence for future callers. Note: the three
 * values are independent maxima — best/current/confidence may originate from
 * different rows because each uses a different scoring formula.
 *
 * The pre-existing single-purpose function getBestE1RM remains exported for
 * callers that need only that one value (e.g., PR detection in
 * useWorkoutLifecycle / useSetCompletion).
 */
export function getE1RMSummary(exerciseId: string): Promise<E1RMSummary | null> {
  return withDb('getE1RMSummary', async (database) => {
    const rows = await database.getAllAsync<PRSetWithDateRow>(
      `SELECT ws.exercise_id, ws.weight, ws.reps, CASE WHEN ws.tag='failure' THEN 10 ELSE ws.rpe END AS rpe, w.finished_at
       FROM workout_sets ws
       JOIN workouts w ON ws.workout_id = w.id
       WHERE w.finished_at IS NOT NULL
         AND ws.exercise_id = ?
         AND ws.tag != 'warmup'
         AND ws.is_completed = 1
         AND ws.weight IS NOT NULL AND ws.weight > 0
         AND ws.reps IS NOT NULL AND ws.reps > 0`,
      exerciseId,
    );
    if (rows.length === 0) return null;

    const now = Date.now();
    let best = 0;
    let current = 0;
    let confidence: E1RMResult | null = null;

    for (const r of rows) {
      const rawE1RM = calculateEstimated1RM(r.weight, r.reps, r.rpe);
      if (rawE1RM > best) best = rawE1RM;

      const daysAgo = (now - new Date(r.finished_at).getTime()) / (1000 * 60 * 60 * 24);
      const decayFactor = Math.exp(-0.693 * daysAgo / FRESHNESS_HALF_LIFE_DAYS);
      const weighted = rawE1RM * decayFactor;
      if (weighted > current) current = weighted;

      const result = calculateE1RM(r.weight, r.reps, r.rpe);
      if (!confidence || result.value > confidence.value) {
        confidence = result;
      }
    }

    if (best <= 0 || !confidence) return null;
    return { best, current, confidenceResult: confidence };
  });
}

// ─── Clear Upcoming Workout ───

export function clearLocalUpcomingWorkout(id?: string): Promise<void> {
  return withDb('clearLocalUpcomingWorkout', async (database) => {
    if (id) {
      // Child tables cascade. A newer plan may already have arrived from the coach.
      await runInTransaction(database, async () => {
        await database.runAsync('DELETE FROM upcoming_workouts WHERE id = ?', id);
      });
      return;
    }
    await runInTransaction(database, async () => {
      await database.runAsync('DELETE FROM upcoming_workout_sets');
      await database.runAsync('DELETE FROM upcoming_workout_exercises');
      await database.runAsync('DELETE FROM upcoming_workouts');
    });
  });
}

// ─── Clear All ───

export function clearAllLocalData(): Promise<void> {
  return withDb('clearAllLocalData', async (database) => {
    await database.runAsync('DELETE FROM upcoming_workout_sets');
    await database.runAsync('DELETE FROM upcoming_workout_exercises');
    await database.runAsync('DELETE FROM upcoming_workouts');
    await database.runAsync('DELETE FROM workout_sets');
    await database.runAsync('DELETE FROM workouts');
    await database.runAsync('DELETE FROM template_exercise_changes');
    await database.runAsync('DELETE FROM template_order_changes');
    await database.runAsync('DELETE FROM template_exercises');
    await database.runAsync('DELETE FROM template_deletions');
    await database.runAsync('DELETE FROM templates');
    await database.runAsync('DELETE FROM user_exercise_notes');
    await database.runAsync('DELETE FROM exercises');
  });
}
