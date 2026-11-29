import * as Sentry from '@sentry/react-native';
import type { Session } from '@supabase/supabase-js';
import { supabase } from './supabase';
import {
  getDb,
  LEGACY_TEMPLATE_REVISION,
  getCurrentUserGeneration,
  isSyncReadyForGeneration,
  runInTransaction,
} from './database';

function handleSyncError(label: string, error: unknown): void {
  if (__DEV__) console.error(`Sync ${label} error:`, error);
  Sentry.captureException(error);
}

/**
 * Serialize a JSONB-shaped value into the TEXT representation SQLite expects.
 * Supabase returns JSONB columns as parsed JS (arrays/objects); naive binding
 * coerces them via toString to "[object Object]" or "a,b,c". This normalizes:
 *   - null/undefined → null
 *   - strings (already JSON) → unchanged
 *   - everything else → JSON.stringify(value)
 */
export function jsonbToText(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

/**
 * Inverse of jsonbToText: parse a SQLite TEXT value into a JS value before
 * sending to Supabase, so the JSONB column receives a real object/array
 * (not a stringified blob). Returns null for null/empty/invalid input.
 */
export function textToJsonb(value: string | null): unknown {
  if (value == null) return null;
  try { return JSON.parse(value); } catch { return null; }
}

/**
 * PostgREST's default URL length cap is ~8KB. At 36 chars per UUID plus
 * encoding, ~50 IDs per .in() is a safe upper bound that leaves headroom
 * for other query params and headers.
 */
const IN_CHUNK_SIZE = 50;

/**
 * Deduplicates concurrent invocations of a pull: a second caller awaits the first instead of
 * starting a competing run.
 *
 * The sign-in flow races its pull chain against a 30s timeout, but Promise.race only settles the
 * outer promise — the inner pull keeps going. Auth reconciliation stays fail-closed and holds its
 * queue until that work quiesces; this dedupe also prevents background callers from starting a
 * competing pull for the same user while it remains in flight.
 */
const inFlightPulls = new Map<string, Promise<void>>();

async function dedupePull(key: string, run: () => Promise<void>): Promise<void> {
  // Key by session user, not just by pull name. The sign-in race above does not CANCEL the
  // timed-out chain — it keeps running under the old session. Without the user in the key, a
  // subsequent account switch would dedupe the new user's pull onto that stale promise, which
  // queries under the previous user_id, legitimately returns zero rows, and resolves
  // "successfully" having written nothing for the new user — with no error anywhere.
  //
  // The lookup is guarded: best-effort public pulls report failures and resolve, while strict
  // auth pulls reject. A failing getSession here must fall through to the wrapped run(), which
  // preserves whichever error contract its caller selected.
  let sessionUserId = 'anon';
  try {
    const { data: { session } } = await supabase.auth.getSession();
    sessionUserId = session?.user?.id ?? 'anon';
  } catch {
    // Leave 'anon'; run() surfaces the real failure.
  }
  const scopedKey = `${key}:${sessionUserId}`;

  const existing = inFlightPulls.get(scopedKey);
  if (existing) return existing;
  const started = run().finally(() => { inFlightPulls.delete(scopedKey); });
  inFlightPulls.set(scopedKey, started);
  return started;
}

/** Rows per page when pulling workout history, and a hard stop so a bad response can't spin. */
const PULL_PAGE_SIZE = 200;
const MAX_PULL_PAGES = 50;
const CHILD_PULL_PAGE_SIZE = 1000;

/** Chunk parent IDs for URL length, then page their children for the API row limit. */
async function fetchChildRows<Row extends { id: string }>(
  table: 'template_exercises' | 'workout_sets',
  parentColumn: 'template_id' | 'workout_id',
  parentIds: string[],
): Promise<Row[]> {
  const rows: Row[] = [];
  for (let i = 0; i < parentIds.length; i += IN_CHUNK_SIZE) {
    const chunk = parentIds.slice(i, i + IN_CHUNK_SIZE);
    let expectedCount: number | null = null;
    let fetchedCount = 0;
    let afterId: string | undefined;

    do {
      let query = supabase
        .from(table)
        .select('*', afterId === undefined ? { count: 'exact' } : undefined)
        .in(parentColumn, chunk)
        .order('id');
      if (afterId !== undefined) query = query.gt('id', afterId);

      const { data, error, count } = await query.limit(CHILD_PULL_PAGE_SIZE);
      if (error) throw error;

      // An exact count also handles projects whose row limit is lower than our page size.
      // Never treat an incomplete template response as proof that a local row was deleted.
      expectedCount ??= count;
      const page = data as Row[] | null;
      const lastId = page?.[page.length - 1]?.id;
      if (
        expectedCount == null || !page || fetchedCount + page.length > expectedCount ||
        (fetchedCount < expectedCount && (!lastId || (afterId !== undefined && lastId <= afterId)))
      ) {
        throw new Error(`Incomplete ${table} pull`);
      }

      rows.push(...page);
      fetchedCount += page.length;
      afterId = lastId;
    } while (fetchedCount < expectedCount);
  }
  return rows;
}

/** Rows per local write transaction during a history import. Bounds how long any single
 *  transaction holds the SQLite write connection while still batching fsyncs. */
const WRITE_CHUNK_SIZE = 500;

/** Rows per upsert request when pushing. Keeps a single payload from growing unbounded
 *  with history — the full set corpus is re-pushed on every sync trigger. */
const UPSERT_CHUNK_SIZE = 500;

/** Upserts `rows` in fixed-size batches, reporting the first failure per batch. */
async function upsertInChunks<T>(
  table: string,
  rows: T[],
  onConflict: string,
  label: string,
  canContinue?: () => boolean,
): Promise<boolean> {
  let ok = true;
  for (let i = 0; i < rows.length; i += UPSERT_CHUNK_SIZE) {
    if (canContinue && !canContinue()) return false;
    const { error } = await supabase
      .from(table)
      .upsert(rows.slice(i, i + UPSERT_CHUNK_SIZE), { onConflict });
    if (error) { handleSyncError(label, error); ok = false; }
  }
  return ok;
}

export function fireAndForgetSync(): void {
  syncToSupabase().catch(() => {});
}

// ─── Row Interfaces (raw SQLite rows for sync queries) ───

/** Exercise row for sync — subset of columns selected */
interface SyncExerciseRow {
  id: string;
  user_id: string | null;
  name: string;
  type: string;
  muscle_groups: string;
  training_goal: string;
  description: string;
}

/** User exercise notes row for sync */
interface SyncExerciseNotesRow {
  exercise_id: string;
  form_notes: string | null;
  machine_notes: string | null;
  form_notes_revision: string | null;
  machine_notes_revision: string | null;
  needs_sync_seed: number;
}

const exerciseNoteFields = ['form_notes', 'machine_notes'] as const;
let exerciseNotePushQueue: Promise<void> = Promise.resolve();
let exerciseNotePushEpoch = 0;

function pushExerciseNotes(
  db: Awaited<ReturnType<typeof getDb>>,
  userId: string,
  canContinue: () => boolean,
  exerciseId: string | null = null,
): Promise<void> {
  const run = exerciseNotePushQueue.then(async () => {
    if (!canContinue()) return;
    const notes = await db.getAllAsync<SyncExerciseNotesRow>(
      `SELECT exercise_id, form_notes, machine_notes, form_notes_revision, machine_notes_revision, needs_sync_seed
       FROM user_exercise_notes WHERE user_id = ? AND (? IS NULL OR exercise_id = ?)
         AND (form_notes_revision IS NOT NULL OR machine_notes_revision IS NOT NULL
           OR (needs_sync_seed = 1 AND (form_notes IS NOT NULL OR machine_notes IS NOT NULL)))`,
      userId, exerciseId, exerciseId,
    );

    // Legacy rows may initialize missing cloud rows. Only an explicit local edit can
    // overwrite an existing field, and its payload never carries the cached sibling.
    for (const field of ['seed', ...exerciseNoteFields] as const) {
      const revisionColumn = field === 'seed' ? null : `${field}_revision` as const;
      const pending = notes.filter(note => revisionColumn
        ? note[revisionColumn] != null
        : note.needs_sync_seed === 1 && (note.form_notes != null || note.machine_notes != null));
      for (let i = 0; i < pending.length; i += UPSERT_CHUNK_SIZE) {
        if (!canContinue()) return;
        const chunk = pending.slice(i, i + UPSERT_CHUNK_SIZE);
        const rows = chunk.map(note => ({
          user_id: userId,
          exercise_id: note.exercise_id,
          ...(field === 'seed'
            ? { form_notes: note.form_notes, machine_notes: note.machine_notes }
            : { [field]: note[field] }),
        }));
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15_000);
        try {
          const { error } = await supabase.from('user_exercise_notes').upsert(rows, {
            onConflict: 'user_id,exercise_id',
            ignoreDuplicates: field === 'seed',
          }).abortSignal(controller.signal);
          if (error) throw error;
          if (!canContinue()) return;
          await runInTransaction(db, async () => {
            if (!canContinue()) return;
            exerciseNotePushEpoch += 1;
            for (const note of chunk) {
              if (revisionColumn) {
                await db.runAsync(
                  `UPDATE user_exercise_notes SET ${revisionColumn} = NULL
                   WHERE user_id = ? AND exercise_id = ? AND ${revisionColumn} = ?`,
                  userId, note.exercise_id, note[revisionColumn],
                );
              } else {
                await db.runAsync(
                  'UPDATE user_exercise_notes SET needs_sync_seed = 0 WHERE user_id = ? AND exercise_id = ?',
                  userId, note.exercise_id,
                );
              }
            }
          });
        } catch (error) {
          handleSyncError('push exercise notes', error);
        } finally {
          clearTimeout(timer);
        }
      }
    }
  });
  exerciseNotePushQueue = run.catch(() => {});
  return run;
}

/** Template row for sync — subset of columns selected */
interface SyncTemplateRow {
  id: string;
  name: string;
}

/** Template exercise row for sync — subset of columns selected.
 *  sort_order intentionally excluded — pushed only by explicit reorder operations
 *  (drag-to-reorder, F5 template update) to prevent overwriting MCP changes. */
interface SyncTemplateExerciseRow {
  id: string;
  template_id: string;
  exercise_id: string;
  default_sets: number;
  warmup_sets: number;
  rest_seconds: number;
}

interface PendingTemplateChange {
  id: string;
  template_id: string;
  action: 'add' | 'remove' | 'defaults' | 'delete-template' | 'order';
  revision: string | null;
}

interface TemplateOrderRow {
  id: string;
  sort_order: number;
}

type TemplateChangeScope = { action: 'delete-template' | 'order'; templateId: string };

interface PendingTemplateExerciseRow extends SyncTemplateExerciseRow {
  sort_order: number;
  template_name: string;
  exercise_user_id: string | null;
}

// A pull must not apply a snapshot taken before an acknowledged push cleared its pending row.
// Serialize the remote operations without holding a SQLite transaction across network calls.
let templateMembershipSync: Promise<void> = Promise.resolve();

function serializeTemplateMembershipSync(run: () => Promise<void>): Promise<void> {
  const next = templateMembershipSync.then(run);
  templateMembershipSync = next.catch(() => {});
  return next;
}

/** Workout row for sync — subset of columns selected */
interface SyncWorkoutRow {
  id: string;
  template_id: string | null;
  upcoming_workout_id: string | null;
  started_at: string;
  finished_at: string | null;
  coach_notes: string | null;
  exercise_coach_notes: string | null;
  session_notes: string | null;
  planned_exercise_ids: string | null;
}

/** Workout set row for sync — is_completed is 0/1 integer in SQLite */
interface SyncWorkoutSetRow {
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
  exercise_order: number;
  programmed_order: number | null;
}

let inFlightPush: Promise<void> | null = null;
let pushRequested = false;
let pushRequestedGeneration: number | null = null;

function authGeneration(): number {
  // Some narrowly mocked pull-only test modules do not provide the new optional signal.
  return getCurrentUserGeneration?.() ?? 0;
}

/**
 * Coalesces all callers onto one dirty drain. A call made after a pass has snapshotted local rows
 * leaves pushRequested set, so the drain takes one more snapshot before resolving every caller.
 */
export function syncToSupabase(): Promise<void> {
  pushRequestedGeneration = authGeneration();
  pushRequested = true;
  if (!inFlightPush) {
    // Install the promise before the drain can clear it. A disabled generation
    // can finish synchronously without reaching an await inside drainPushes.
    inFlightPush = Promise.resolve().then(drainPushes);
  }
  return inFlightPush;
}

async function drainPushes(): Promise<void> {
  try {
    while (pushRequested) {
      const expectedGeneration = pushRequestedGeneration;
      pushRequested = false;
      pushRequestedGeneration = null;
      if (expectedGeneration === null || !isSyncReadyForGeneration(expectedGeneration)) {
        continue;
      }
      try {
        await pushToSupabase(expectedGeneration);
      } catch (err) {
        // Sync is best-effort. Keep a request that arrived during this failed pass dirty so it
        // receives its own trailing snapshot, rather than clearing it in the drain cleanup.
        handleSyncError('syncToSupabase', err);
      }
    }
  } finally {
    // This executes synchronously when the final pass settles. A later caller sees null and
    // starts a fresh drain instead of setting a dirty bit on a promise that is about to resolve.
    inFlightPush = null;
  }
}

async function pushToSupabase(expectedGeneration: number): Promise<void> {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    const canContinue = () => authGeneration() === expectedGeneration;
    if (!session || !canContinue()) return;

    const db = await getDb();
    if (!canContinue()) return;

    // Self-healing rescue: any rows written under the default 'local' user
    // (e.g., during a race with AuthContext propagation) get rewritten to the
    // real session user id so they're picked up by the push queries below.
    try {
      // Keep each revision with its value. A revision on a NULL value is an explicit
      // clear. If both rows have pending edits, use the edit already scoped to the owner.
      await runInTransaction(db, async () => {
        if (!canContinue()) return;
        await db.runAsync(
          `INSERT INTO user_exercise_notes (
             user_id, exercise_id, form_notes, machine_notes, form_notes_revision, machine_notes_revision, needs_sync_seed, default_rest_seconds
           )
           SELECT ?, exercise_id, form_notes, machine_notes, form_notes_revision, machine_notes_revision, needs_sync_seed, default_rest_seconds
             FROM user_exercise_notes WHERE user_id = 'local'
           ON CONFLICT(user_id, exercise_id) DO UPDATE SET
             default_rest_seconds = COALESCE(user_exercise_notes.default_rest_seconds, excluded.default_rest_seconds),
             form_notes = CASE
               WHEN user_exercise_notes.form_notes_revision IS NOT NULL THEN user_exercise_notes.form_notes
               WHEN excluded.form_notes_revision IS NOT NULL THEN excluded.form_notes
               ELSE COALESCE(excluded.form_notes, user_exercise_notes.form_notes)
             END,
             machine_notes = CASE
               WHEN user_exercise_notes.machine_notes_revision IS NOT NULL THEN user_exercise_notes.machine_notes
               WHEN excluded.machine_notes_revision IS NOT NULL THEN excluded.machine_notes
               ELSE COALESCE(excluded.machine_notes, user_exercise_notes.machine_notes)
             END,
             form_notes_revision = COALESCE(user_exercise_notes.form_notes_revision, excluded.form_notes_revision),
             machine_notes_revision = COALESCE(user_exercise_notes.machine_notes_revision, excluded.machine_notes_revision),
             needs_sync_seed = MAX(user_exercise_notes.needs_sync_seed, excluded.needs_sync_seed)`,
          session.user.id,
        );
        await db.runAsync(`DELETE FROM user_exercise_notes WHERE user_id = 'local'`);
        // exercises.id is the sole primary key, so user_id can be rewritten freely.
        await db.runAsync(
          `UPDATE exercises SET user_id = ? WHERE user_id = 'local'`,
          session.user.id,
        );
      });
    } catch (err) {
      handleSyncError('rescue local rows', err);
    }
    if (!canContinue()) return;

    // Each sync step runs independently — one step's failure must not block others.
    // Exercises — only push custom exercises (global exercises have user_id = NULL)
    const exercises = await db.getAllAsync<SyncExerciseRow>(
      'SELECT id, user_id, name, type, muscle_groups, training_goal, description FROM exercises WHERE user_id IS NOT NULL'
    );
    if (!canContinue()) return;
    if (exercises.length > 0) {
      const parsed = exercises.map((e: SyncExerciseRow) => ({
        id: e.id,
        user_id: session.user.id,
        name: e.name,
        type: e.type,
        muscle_groups: JSON.parse(e.muscle_groups || '[]'),
        training_goal: e.training_goal,
        description: e.description,
      }));
      const { error } = await supabase.from('exercises').upsert(parsed, { onConflict: 'id' });
      if (error) handleSyncError('exercises', error);
    }
    if (!canContinue()) return;

    await pushExerciseNotes(db, session.user.id, canContinue).catch(error => handleSyncError('exercise notes', error));
    if (!canContinue()) return;

    // A full template push must not recreate a template after a concurrent delete.
    await serializeTemplateMembershipSync(async () => {
      if (!canContinue()) return;
      const templates = await db.getAllAsync<SyncTemplateRow>('SELECT id, name FROM templates');
      if (!canContinue() || templates.length === 0) return;
      const mapped = templates.map(t => ({ ...t, user_id: session.user.id }));
      const { error } = await supabase.from('templates').upsert(mapped, { onConflict: 'id' });
      if (error) handleSyncError('templates', error);
    });
    if (!canContinue()) return;

    await pushPendingTemplateChanges(session, expectedGeneration, true)
      .catch(error => handleSyncError('template changes', error));
    if (!canContinue()) return;

    // Workouts (only finished) — select specific columns
    let workoutsOk = true;
    const workouts = await db.getAllAsync<SyncWorkoutRow>('SELECT id, template_id, upcoming_workout_id, started_at, finished_at, coach_notes, exercise_coach_notes, session_notes, planned_exercise_ids FROM workouts WHERE finished_at IS NOT NULL');
    if (!canContinue()) return;
    if (workouts.length > 0) {
      const mappedWorkouts = workouts.map((w: SyncWorkoutRow) => ({
        ...w,
        user_id: session.user.id,
        // Nullify upcoming_workout_id — the referenced upcoming_workout is ephemeral
        // and may have been deleted by create_upcoming_workout before this sync runs,
        // which would cause an FK constraint violation on insert.
        upcoming_workout_id: null,
        // JSONB columns must be sent as JS values, not stringified text, so
        // Supabase stores structured data (not a quoted blob).
        exercise_coach_notes: textToJsonb(w.exercise_coach_notes),
        planned_exercise_ids: textToJsonb(w.planned_exercise_ids),
      }));
      workoutsOk = await upsertInChunks('workouts', mappedWorkouts, 'id', 'workouts', canContinue);
    }
    if (!canContinue()) return;

    // Workout sets — only attempt if workouts upsert succeeded (FK dependency on workout_id)
    if (workoutsOk) {
      const workoutSets = await db.getAllAsync<SyncWorkoutSetRow>(
        `SELECT ws.id, ws.workout_id, ws.exercise_id, ws.set_number, ws.reps, ws.weight, ws.tag, ws.rpe, ws.notes, ws.is_completed, ws.target_weight, ws.target_reps, ws.target_rpe, ws.exercise_order, ws.programmed_order
         FROM workout_sets ws
         JOIN workouts w ON ws.workout_id = w.id
         WHERE w.finished_at IS NOT NULL`
      );
      if (!canContinue()) return;
      if (workoutSets.length > 0) {
        const mapped = workoutSets.map((s: SyncWorkoutSetRow) => ({
          ...s,
          is_completed: !!s.is_completed,
        }));
        await upsertInChunks('workout_sets', mapped, 'id', 'workout_sets', canContinue);
      }
    }

    if (__DEV__) console.log('Sync to Supabase complete');
  } catch (err) {
    throw err;
  }
}

async function syncPendingTemplateChanges(scope?: TemplateChangeScope): Promise<void> {
  const generation = authGeneration();
  const { data: { session } } = await supabase.auth.getSession();
  if (session) await pushPendingTemplateChanges(session, generation, false, scope);
}

/** Retry pending template changes without uploading workout history. */
export function syncTemplateExerciseChanges(): Promise<void> {
  return syncPendingTemplateChanges();
}

export function deleteTemplateFromSupabase(templateId: string): Promise<void> {
  return syncPendingTemplateChanges({ action: 'delete-template', templateId })
    .catch(error => handleSyncError('deleteTemplateFromSupabase', error));
}

function pushPendingTemplateChanges(
  session: Session,
  generation: number,
  parentsPushed = false,
  scope?: TemplateChangeScope,
): Promise<void> {
  return serializeTemplateMembershipSync(async () => {
    const canContinue = () => authGeneration() === generation && isSyncReadyForGeneration(generation);
    if (!canContinue()) return;
    const db = await getDb();
    const pending = await runInTransaction(db, async () => {
      const changes = await db.getAllAsync<PendingTemplateChange>(
        `SELECT id, template_id, action, revision FROM (
           SELECT id, id AS template_id, 'delete-template' AS action, NULL AS revision FROM template_deletions
           UNION ALL
           SELECT id, template_id, action, revision FROM template_exercise_changes
           UNION ALL
           SELECT template_id, template_id, 'order', revision FROM template_order_changes
         )
         WHERE ? IS NULL OR (action = ? AND template_id = ?)
         ORDER BY CASE WHEN action = 'order' THEN 1 ELSE 0 END`,
        scope?.action ?? null, scope?.action ?? null, scope?.templateId ?? null,
      );
      return Promise.all(changes.map(async change => {
        if (change.action === 'order') {
          const order = await db.getAllAsync<TemplateOrderRow>(
            'SELECT id, sort_order FROM template_exercises WHERE template_id = ? ORDER BY sort_order, id',
            change.template_id,
          );
          return { change, row: null, order };
        }
        if (change.action === 'remove' || change.action === 'delete-template') return { change, row: null };
        const row = await db.getFirstAsync<PendingTemplateExerciseRow>(
          `SELECT te.id, te.template_id, te.exercise_id, te.default_sets, te.warmup_sets,
                  te.rest_seconds, te.sort_order,
                  t.name AS template_name, e.user_id AS exercise_user_id
             FROM template_exercises te
             JOIN templates t ON te.template_id = t.id
             JOIN exercises e ON te.exercise_id = e.id
            WHERE te.id = ?`,
          change.id,
        );
        return { change, row };
      }));
    });

    for (const { change, row, order } of pending) {
      if (!canContinue()) return;
      try {
        if (change.action === 'delete-template') {
          const { error } = await supabase.from('templates').delete()
            .eq('id', change.id).eq('user_id', session.user.id);
          if (error) throw error;
        } else if (change.action === 'order') {
          await pushPendingTemplateOrder(change.template_id, order ?? []);
        } else if (change.action === 'remove') {
          const { error } = await supabase.from('template_exercises').delete()
            .eq('id', change.id).eq('template_id', change.template_id);
          if (error) throw error;
        } else if (row) {
          if (change.action === 'add' && !parentsPushed) {
            await pushTemplateExerciseParents(db, row, session.user.id, canContinue);
            if (!canContinue()) return;
          }
          await pushTemplateExerciseRow(row, change.revision === LEGACY_TEMPLATE_REVISION ? 'seed' : change.action, canContinue);
        }

        if (!canContinue()) return;
        // A revision protects a new edit made while this request was in flight.
        await runInTransaction(db, async () => {
          if (!canContinue()) return;
          if (change.action === 'delete-template') {
            await db.runAsync('DELETE FROM template_deletions WHERE id = ?', change.id);
          } else if (change.action === 'order') {
            await db.runAsync(
              'DELETE FROM template_order_changes WHERE template_id = ? AND revision = ?',
              change.template_id, change.revision,
            );
          } else {
            await db.runAsync(
              'DELETE FROM template_exercise_changes WHERE id = ? AND revision = ?',
              change.id, change.revision,
            );
          }
        });
      } catch (error) {
        handleSyncError(`template change ${change.action}`, error);
      }
    }
  });
}

async function pushTemplateExerciseRow(
  row: PendingTemplateExerciseRow,
  action: 'add' | 'defaults' | 'seed',
  canContinue: () => boolean,
): Promise<void> {
  const defaults = {
    default_sets: row.default_sets,
    warmup_sets: row.warmup_sets,
    rest_seconds: row.rest_seconds,
  };
  if (action === 'add' || action === 'seed') {
    // Retrying an acknowledged insert must preserve any MCP reorder of that row.
    const { data, error } = await supabase.from('template_exercises').upsert({
      id: row.id,
      template_id: row.template_id,
      exercise_id: row.exercise_id,
      sort_order: row.sort_order,
      ...defaults,
    }, { onConflict: 'id', ignoreDuplicates: true }).select('id');
    if (error) throw error;
    if (action === 'seed' || !canContinue() || data?.length !== 0) return;
    // An empty result means the earlier insert already reached the server.
  }

  // A defaults edit must never recreate membership deleted by MCP.
  const { error } = await supabase.from('template_exercises').update(defaults)
    .eq('id', row.id).eq('template_id', row.template_id);
  if (error) throw error;
}

async function pushTemplateExerciseParents(
  db: Awaited<ReturnType<typeof getDb>>,
  row: PendingTemplateExerciseRow,
  userId: string,
  canContinue: () => boolean,
): Promise<void> {
  // A global exercise already exists on the server.
  if (row.exercise_user_id !== null) {
    const exercise = await db.getFirstAsync<SyncExerciseRow>(
      'SELECT id, user_id, name, type, muscle_groups, training_goal, description FROM exercises WHERE id = ?',
      row.exercise_id,
    );
    if (!canContinue()) return;
    if (exercise) {
      const { error } = await supabase.from('exercises').upsert({
        ...exercise,
        user_id: userId,
        muscle_groups: JSON.parse(exercise.muscle_groups || '[]'),
      }, { onConflict: 'id', ignoreDuplicates: true });
      if (error) throw error;
    }

    await pushExerciseNotes(db, userId, canContinue, row.exercise_id)
      .catch(error => handleSyncError('template exercise notes', error));
  }

  if (!canContinue()) return;
  const { error } = await supabase.from('templates').upsert({
    id: row.template_id,
    user_id: userId,
    name: row.template_name,
  }, { onConflict: 'id', ignoreDuplicates: true });
  if (error) throw error;
}

async function pushPendingTemplateOrder(templateId: string, rows: TemplateOrderRow[]): Promise<void> {
  // Keep the template sync lane occupied until all requests settle, even if one fails.
  const results = await Promise.allSettled(rows.map(async row => {
    const { error } = await supabase.from('template_exercises').update({ sort_order: row.sort_order })
      .eq('id', row.id).eq('template_id', templateId);
    if (error) throw error;
  }));
  for (const result of results) {
    if (result.status === 'rejected') throw result.reason;
  }
}

/** Retry a locally saved order after a template reorder or workout update. */
export function pushTemplateOrderToSupabase(templateId: string): Promise<void> {
  return syncPendingTemplateChanges({ action: 'order', templateId })
    .catch(error => handleSyncError('pushTemplateOrderToSupabase', error));
}

export async function deleteUpcomingWorkoutFromSupabase(upcomingWorkoutId: string): Promise<void> {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) return;

    const { error } = await supabase
      .from('upcoming_workouts')
      .delete()
      .eq('id', upcomingWorkoutId)
      .eq('user_id', session.user.id);

    if (error) { handleSyncError('deleteUpcomingWorkout', error); }
  } catch (err) {
    handleSyncError('deleteUpcomingWorkoutFromSupabase', err);
  }
}

// ─── Pull Row Interfaces (Supabase → local SQLite) ───

/** Exercise row from Supabase (muscle_groups is JSONB array) */
interface PullExerciseRow {
  id: string;
  user_id: string | null;
  name: string;
  type: string;
  muscle_groups: string[];
  training_goal: string;
  description: string;
  created_at: string;
}

/** Template row from Supabase */
interface PullTemplateRow {
  id: string;
  user_id: string;
  name: string;
  created_at: string;
  updated_at: string;
}

/** Template exercise row from Supabase (includes rest_seconds, warmup_sets) */
interface PullTemplateExerciseRow {
  id: string;
  template_id: string;
  exercise_id: string;
  sort_order: number;
  default_sets: number;
  warmup_sets: number;
  rest_seconds: number;
}

// ─── Pull Exercises & Templates from Supabase ───

async function pullExercises(strict: boolean, expectedUserId?: string): Promise<void> {
  const generation = authGeneration();
  const session = sessionForPull(
    await supabase.auth.getSession(),
    strict,
    expectedUserId,
  );
  if (!session) return;

  const db = await getDb();

  const { data: exercises, error } = await supabase
    .from('exercises')
    .select('id, user_id, name, type, muscle_groups, training_goal, description, created_at');

  if (error) {
    if (strict) throw error;
    handleSyncError('pull exercises', error);
    return;
  }
  if (!exercises || exercises.length === 0) return;

  // One commit for the whole batch instead of a per-row fsync, matching pullWorkoutHistory.
  // Safe because the pull functions run sequentially (see pullExercisesAndTemplates and both
  // call sites) — there is no concurrent transaction on this connection. The network fetch
  // above is deliberately outside the transaction so we never hold the write lock over IO.
  await runInTransaction(db, async () => {
    for (const ex of exercises as PullExerciseRow[]) {
      await db.runAsync(
        `INSERT INTO exercises (id, user_id, name, type, muscle_groups, training_goal, description, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           user_id=excluded.user_id, name=excluded.name, type=excluded.type,
           muscle_groups=excluded.muscle_groups, training_goal=excluded.training_goal,
           description=excluded.description, created_at=excluded.created_at`,
        ex.id, ex.user_id, ex.name, ex.type,
        JSON.stringify(ex.muscle_groups ?? []),
        ex.training_goal, ex.description, ex.created_at,
      );
    }
  });

  // A push acknowledged after this fetch started may be missing from the response.
  const noteReadEpoch = exerciseNotePushEpoch;
  const { data: notes, error: notesErr } = await supabase
    .from('user_exercise_notes')
    .select('exercise_id, form_notes, machine_notes')
    .eq('user_id', session.user.id);

  if (notesErr) {
    if (strict) throw notesErr;
    handleSyncError('pull exercise notes', notesErr);
  } else if (notes && notes.length > 0) {
    await runInTransaction(db, async () => {
      if (authGeneration() !== generation || exerciseNotePushEpoch !== noteReadEpoch) return;
      for (const n of notes) {
        await db.runAsync(
          `INSERT INTO user_exercise_notes (user_id, exercise_id, form_notes, machine_notes, needs_sync_seed)
           VALUES (?, ?, ?, ?, 0)
           ON CONFLICT(user_id, exercise_id) DO UPDATE SET
             form_notes = CASE WHEN user_exercise_notes.form_notes_revision IS NULL
               THEN excluded.form_notes ELSE user_exercise_notes.form_notes END,
             machine_notes = CASE WHEN user_exercise_notes.machine_notes_revision IS NULL
               THEN excluded.machine_notes ELSE user_exercise_notes.machine_notes END,
             needs_sync_seed = 0`,
          session.user.id, n.exercise_id, n.form_notes ?? null, n.machine_notes ?? null,
        );
      }
    });
  }

  const canPush = () => authGeneration() === generation && isSyncReadyForGeneration(generation);
  if (!strict && canPush()) {
    pushExerciseNotes(db, session.user.id, canPush).catch(error => handleSyncError('retry exercise notes', error));
  }

  if (__DEV__) console.log('Pull exercises complete');
}

async function pullTemplates(strict: boolean, expectedUserId?: string): Promise<void> {
  const session = sessionForPull(
    await supabase.auth.getSession(),
    strict,
    expectedUserId,
  );
  if (!session) return;

  const db = await getDb();

  const { data: templates, error: tErr } = await supabase
    .from('templates')
    .select('*')
    .eq('user_id', session.user.id);

  if (tErr) {
    if (strict) throw tErr;
    handleSyncError('pull templates', tErr);
    return;
  }
  if (!templates || templates.length === 0) return;

  // Keep local-only templates. Absence alone cannot distinguish an offline creation
  // from a template deleted on another client.
  const templateList = templates as PullTemplateRow[];
  const templateIds = templateList.map(t => t.id);

  // Upsert all templates — single commit (see the note in pullExercises).
  await runInTransaction(db, async () => {
    for (const t of templateList) {
      await db.runAsync(
        `INSERT INTO templates (id, user_id, name, created_at, updated_at)
         SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM template_deletions WHERE id = ?)
         ON CONFLICT(id) DO UPDATE SET user_id=excluded.user_id, name=excluded.name, updated_at=excluded.updated_at`,
        t.id, t.user_id, t.name, t.created_at, t.updated_at, t.id,
      );
    }
  });

  // Finish all child queries before deleting any local rows.
  let allTemplateExercises: PullTemplateExerciseRow[];
  try {
    allTemplateExercises = await fetchChildRows('template_exercises', 'template_id', templateIds);
  } catch (teErr) {
    if (strict) throw teErr;
    handleSyncError('pull template_exercises', teErr);
    return;
  }

  const teByTemplate = new Map<string, PullTemplateExerciseRow[]>();
  for (const te of allTemplateExercises) {
    if (!teByTemplate.has(te.template_id)) teByTemplate.set(te.template_id, []);
    teByTemplate.get(te.template_id)!.push(te);
  }

  await runInTransaction(db, async () => {
    for (const t of templateList) {
      const teList = teByTemplate.get(t.id)?.sort((a, b) => a.sort_order - b.sort_order) ?? [];

      // Remote membership is authoritative unless a local insertion is still pending.
      const keepPendingAdds = "AND id NOT IN (SELECT id FROM template_exercise_changes WHERE action = 'add')";
      if (teList.length > 0) {
        const placeholders = teList.map(() => '?').join(', ');
        await db.runAsync(
          `DELETE FROM template_exercises WHERE template_id = ? AND id NOT IN (${placeholders}) ${keepPendingAdds}`,
          t.id, ...teList.map(te => te.id),
        );
      } else {
        await db.runAsync(`DELETE FROM template_exercises WHERE template_id = ? ${keepPendingAdds}`, t.id);
      }

      // Preserve pending local order and append additions from the server by remote rank.
      for (const te of teList) {
        await db.runAsync(
          `WITH incoming(id, template_id, exercise_id, sort_order, default_sets, warmup_sets, rest_seconds) AS (
             VALUES (?, ?, ?, ?, ?, ?, ?)
           )
           INSERT INTO template_exercises (id, template_id, exercise_id, sort_order, default_sets, warmup_sets, rest_seconds)
           SELECT id, template_id, exercise_id,
             CASE WHEN EXISTS (SELECT 1 FROM template_order_changes WHERE template_id=incoming.template_id)
               THEN (SELECT COALESCE(MAX(sort_order) + 1, 0) FROM template_exercises WHERE template_id=incoming.template_id)
               ELSE sort_order END,
             default_sets, warmup_sets, rest_seconds
           FROM incoming
           WHERE NOT EXISTS (SELECT 1 FROM template_exercise_changes WHERE id=incoming.id AND revision <> '${LEGACY_TEMPLATE_REVISION}')
             AND EXISTS (SELECT 1 FROM templates WHERE id=incoming.template_id)
           ON CONFLICT(id) DO UPDATE SET
             sort_order=CASE WHEN EXISTS (SELECT 1 FROM template_order_changes WHERE template_id=excluded.template_id)
               THEN template_exercises.sort_order ELSE excluded.sort_order END,
             default_sets=excluded.default_sets, warmup_sets=excluded.warmup_sets, rest_seconds=excluded.rest_seconds`,
          te.id, te.template_id, te.exercise_id, te.sort_order, te.default_sets, te.warmup_sets ?? 0, te.rest_seconds ?? 150,
        );
      }
    }
  });

  if (__DEV__) console.log('Pull templates complete');
}

interface PullOptions {
  strict?: boolean;
  expectedUserId?: string;
}

function sessionForPull(
  result: { data: { session: Session | null }; error?: unknown | null },
  strict: boolean,
  expectedUserId?: string,
): Session | null {
  const { data: { session }, error } = result;
  if (!strict) return session;
  if (error) throw error;
  if (!session) throw new Error('Strict pull requires an authenticated session');
  if (!expectedUserId) throw new Error('Strict pull requires an expected user ID');
  if (session.user.id !== expectedUserId) {
    throw new Error('Strict pull session does not match expected user');
  }
  return session;
}

export function pullExercisesAndTemplates(options: PullOptions = {}): Promise<void> {
  const strict = options.strict ?? false;
  const generation = authGeneration();
  // A strict reconciliation must never inherit a best-effort pull that reported and swallowed
  // an error. Keep their in-flight contracts separate even though both are user-scoped.
  return dedupePull(`exercisesAndTemplates:${strict ? 'strict' : 'best-effort'}`, async () => {
    try {
      await pullExercises(strict, options.expectedUserId);   // exercises first (FK dependency)
      await serializeTemplateMembershipSync(async () => {
        if (authGeneration() !== generation) {
          if (strict) throw new Error('Template pull was superseded by an account change');
          return;
        }
        await pullTemplates(strict, options.expectedUserId);
      });
      if (!strict && authGeneration() === generation) {
        syncTemplateExerciseChanges().catch(error => handleSyncError('retry template changes', error));
      }
    } catch (err) {
      if (strict) throw err;
      handleSyncError('pullExercisesAndTemplates', err);
    }
  });
}

/** Auth reconciliation needs a rejected promise whenever a pull fails. */
export function pullExercisesAndTemplatesStrict(expectedUserId: string): Promise<void> {
  return pullExercisesAndTemplates({ strict: true, expectedUserId });
}

// ─── Pull Workout History from Supabase ───

/** Finished workout row from Supabase */
interface PullWorkoutRow {
  id: string;
  user_id: string;
  template_id: string | null;
  upcoming_workout_id: string | null;
  started_at: string;
  finished_at: string;
  coach_notes: string | null;
  exercise_coach_notes: unknown; // Supabase JSONB → parsed JS object | null
  session_notes: string | null;
  planned_exercise_ids: unknown; // Supabase JSONB → parsed JS array | null
}

/** Workout set row from Supabase (is_completed is boolean in Supabase) */
/** Upcoming-workout set row from Supabase */
interface PullUpcomingSetRow {
  id: string;
  upcoming_exercise_id: string;
  set_number: number;
  target_weight: number | null;
  target_reps: number | null;
  target_rpe: number | null;
  tag: string | null;
}

interface PullWorkoutSetRow {
  id: string;
  workout_id: string;
  exercise_id: string;
  set_number: number;
  reps: number | null;
  weight: number | null;
  tag: string;
  rpe: number | null;
  is_completed: boolean;
  notes: string | null;
  target_weight: number | null;
  target_reps: number | null;
  target_rpe: number | null;
  exercise_order: number;
  programmed_order: number | null;
}

export function pullWorkoutHistory(options: PullOptions = {}): Promise<void> {
  const strict = options.strict ?? false;
  return dedupePull(
    `workoutHistory:${strict ? 'strict' : 'best-effort'}`,
    () => pullWorkoutHistoryInner(strict, options.expectedUserId),
  );
}

/** Auth reconciliation needs a rejected promise whenever a pull fails. */
export function pullWorkoutHistoryStrict(expectedUserId: string): Promise<void> {
  return pullWorkoutHistory({ strict: true, expectedUserId });
}

async function pullWorkoutHistoryInner(strict: boolean, expectedUserId?: string): Promise<void> {
  try {
    const session = sessionForPull(
      await supabase.auth.getSession(),
      strict,
      expectedUserId,
    );
    if (!session) return;

    const db = await getDb();

    // ── Network phase: fetch everything first, then commit in one transaction ──

    // Page through ALL finished workouts. This used to be a flat .limit(200), which meant
    // that after any resetDatabase() (sign-out/in, corruption recovery) the device held only
    // the 200 most recent sessions — and getBestE1RM / PR detection silently computed
    // "all-time" bests over that truncated corpus, so old PRs could reappear as beatable.
    const workouts: PullWorkoutRow[] = [];
    for (let page = 0; page < MAX_PULL_PAGES; page++) {
      const from = page * PULL_PAGE_SIZE;
      const { data, error: wErr } = await supabase
        .from('workouts')
        .select('*')
        .eq('user_id', session.user.id)
        .not('finished_at', 'is', null)
        .order('finished_at', { ascending: false })
        // `id` is a unique tiebreaker. Range pagination is only stable when the sort key is
        // unique — two workouts finished in the same second could otherwise be returned on
        // both pages or on neither, silently over- or under-importing history.
        .order('id', { ascending: false })
        .range(from, from + PULL_PAGE_SIZE - 1);

      if (wErr) {
        if (strict) throw wErr;
        handleSyncError('pull workouts', wErr);
        return;
      }
      if (!data || data.length === 0) break;
      workouts.push(...(data as PullWorkoutRow[]));
      if (data.length < PULL_PAGE_SIZE) break;

      if (page === MAX_PULL_PAGES - 1) {
        // Loud rather than silently truncating, which is the failure mode this replaced.
        const error = new Error(`Workout history exceeds ${MAX_PULL_PAGES * PULL_PAGE_SIZE} rows; older sessions were not pulled`);
        if (strict) throw error;
        handleSyncError('pull workouts', error);
      }
    }

    if (workouts.length === 0) return;

    let allSets: PullWorkoutSetRow[];
    try {
      allSets = await fetchChildRows('workout_sets', 'workout_id', workouts.map(w => w.id));
    } catch (setsError) {
      if (strict) throw setsError;
      handleSyncError('pull workout_sets', setsError);
      return;
    }

    // Drop sets referencing an exercise that isn't present locally. foreign_keys = ON, and
    // the whole import shares one transaction — so a single orphan row (reachable when
    // pullExercises bailed early and the wrapper swallowed the error) would roll back every
    // workout and leave the History tab empty with no user-visible explanation.
    const localExerciseRows = await db.getAllAsync<{ id: string }>('SELECT id FROM exercises');
    const localExerciseIds = new Set(localExerciseRows.map(r => r.id));
    const importableSets = allSets.filter(s => localExerciseIds.has(s.exercise_id));
    if (importableSets.length !== allSets.length) {
      const error = new Error(`Skipped ${allSets.length - importableSets.length} set(s) referencing exercises missing locally`);
      if (strict) throw error;
      handleSyncError('pull workout_sets', error);
    }

    // ── Write phase ──
    //
    // Committed in chunks rather than as one giant transaction. Batching still collapses
    // per-row fsyncs (the reason for transactions here), but a single transaction spanning a
    // full history import — up to MAX_PULL_PAGES × PULL_PAGE_SIZE workouts plus all their
    // sets — holds the one SQLite write connection through tens of thousands of sequential
    // inserts, blocking every other read/write on the app for that whole window.
    //
    // Workouts are written before sets so the FK from workout_sets.workout_id is satisfied
    // across chunk boundaries. Every statement is an idempotent upsert, so a failure
    // partway leaves a partial-but-valid import that the next pull completes.
    for (let i = 0; i < workouts.length; i += WRITE_CHUNK_SIZE) {
      const chunk = workouts.slice(i, i + WRITE_CHUNK_SIZE);
      await runInTransaction(db, async () => {
        for (const w of chunk) {
          await db.runAsync(
          `INSERT INTO workouts (id, user_id, template_id, upcoming_workout_id, started_at, finished_at, coach_notes, exercise_coach_notes, session_notes, planned_exercise_ids)
           VALUES (?, ?, (SELECT id FROM templates WHERE id = ?), ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             user_id=excluded.user_id, template_id=excluded.template_id,
             upcoming_workout_id=COALESCE(excluded.upcoming_workout_id, workouts.upcoming_workout_id),
             started_at=excluded.started_at, finished_at=excluded.finished_at,
             coach_notes=excluded.coach_notes, exercise_coach_notes=excluded.exercise_coach_notes, session_notes=excluded.session_notes,
             planned_exercise_ids=excluded.planned_exercise_ids`,
            w.id, w.user_id, w.template_id, w.upcoming_workout_id ?? null, w.started_at, w.finished_at, w.coach_notes, jsonbToText(w.exercise_coach_notes), w.session_notes, jsonbToText(w.planned_exercise_ids),
          );
        }
      });
    }

    for (let i = 0; i < importableSets.length; i += WRITE_CHUNK_SIZE) {
      const chunk = importableSets.slice(i, i + WRITE_CHUNK_SIZE);
      await runInTransaction(db, async () => {
        for (const s of chunk) {
          await db.runAsync(
            `INSERT INTO workout_sets (id, workout_id, exercise_id, set_number, reps, weight, tag, rpe, is_completed, notes, target_weight, target_reps, target_rpe, exercise_order, programmed_order)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               workout_id=excluded.workout_id, exercise_id=excluded.exercise_id,
               set_number=excluded.set_number, reps=excluded.reps, weight=excluded.weight,
               tag=excluded.tag, rpe=excluded.rpe, is_completed=excluded.is_completed, notes=excluded.notes,
               target_weight=excluded.target_weight, target_reps=excluded.target_reps, target_rpe=excluded.target_rpe,
               exercise_order=excluded.exercise_order, programmed_order=excluded.programmed_order`,
            s.id, s.workout_id, s.exercise_id, s.set_number, s.reps, s.weight, s.tag, s.rpe, s.is_completed ? 1 : 0, s.notes,
            s.target_weight ?? null, s.target_reps ?? null, s.target_rpe ?? null, s.exercise_order ?? 0, s.programmed_order ?? null,
          );
        }
      });
    }

    if (__DEV__) console.log('Pull workout history complete');
  } catch (err) {
    if (strict) throw err;
    handleSyncError('pullWorkoutHistory', err);
  }
}

export function pullUpcomingWorkout(options: PullOptions = {}): Promise<void> {
  const strict = options.strict ?? false;
  return dedupePull(
    `upcomingWorkout:${strict ? 'strict' : 'best-effort'}`,
    () => pullUpcomingWorkoutInner(strict, options.expectedUserId),
  );
}

/** Auth reconciliation needs a rejected promise whenever a pull fails. */
export function pullUpcomingWorkoutStrict(expectedUserId: string): Promise<void> {
  return pullUpcomingWorkout({ strict: true, expectedUserId });
}

async function pullUpcomingWorkoutInner(strict: boolean, expectedUserId?: string): Promise<void> {
  try {
    const generation = authGeneration();
    const session = sessionForPull(
      await supabase.auth.getSession(),
      strict,
      expectedUserId,
    );
    if (!session) return;

    const db = await getDb();

    // Fetch latest upcoming workout from Supabase
    const { data: workouts, error: wErr } = await supabase
      .from('upcoming_workouts')
      .select('*')
      .eq('user_id', session.user.id)
      .order('created_at', { ascending: false })
      .limit(1);

    if (wErr) {
      if (strict) throw wErr;
      handleSyncError('pull upcoming_workouts', wErr);
      return;
    }

    // Fetch EVERYTHING before touching local state. Clearing first and then fetching meant
    // any failure mid-way left an upcoming_workouts row with zero exercises (or exercises
    // with zero sets), which getUpcomingWorkoutForToday still advertises — so the user could
    // start an AI-planned workout that opens completely empty.
    if (!workouts || workouts.length === 0) {
      await runInTransaction(db, async () => {
        if (authGeneration() !== generation) throw new Error('Upcoming workout pull was superseded');
        await db.runAsync('DELETE FROM upcoming_workout_sets');
        await db.runAsync('DELETE FROM upcoming_workout_exercises');
        await db.runAsync('DELETE FROM upcoming_workouts');
      });
      return;
    }

    const workout = workouts[0];

    const { data: exercises, error: eErr } = await supabase
      .from('upcoming_workout_exercises')
      .select('*')
      .eq('upcoming_workout_id', workout.id)
      .order('sort_order');

    if (eErr) {
      if (strict) throw eErr;
      handleSyncError('pull upcoming_workout_exercises', eErr);
      return;
    }

    const exerciseList = exercises ?? [];

    let setList: PullUpcomingSetRow[] = [];
    if (exerciseList.length > 0) {
      const exerciseIds = exerciseList.map(ex => ex.id);
      const { data: allSets, error: sErr } = await supabase
        .from('upcoming_workout_sets')
        .select('*')
        .in('upcoming_exercise_id', exerciseIds)
        .order('set_number');

      if (sErr) {
        if (strict) throw sErr;
        handleSyncError('pull upcoming_workout_sets', sErr);
        return;
      }
      setList = (allSets ?? []) as PullUpcomingSetRow[];
    }

    // Every fetch succeeded — now swap local state atomically.
    await runInTransaction(db, async () => {
      if (authGeneration() !== generation) throw new Error('Upcoming workout pull was superseded');
      // Deletes are inlined rather than calling clearLocalUpcomingWorkout(): that helper
      // opens its own withTransactionAsync, and SQLite rejects a nested transaction.
      await db.runAsync('DELETE FROM upcoming_workout_sets');
      await db.runAsync('DELETE FROM upcoming_workout_exercises');
      await db.runAsync('DELETE FROM upcoming_workouts');

      await db.runAsync(
        'INSERT INTO upcoming_workouts (id, date, template_id, notes, created_at) VALUES (?, ?, (SELECT id FROM templates WHERE id = ?), ?, ?)',
        workout.id, workout.date, workout.template_id, workout.notes, workout.created_at,
      );

      for (const ex of exerciseList) {
        await db.runAsync(
          'INSERT INTO upcoming_workout_exercises (id, upcoming_workout_id, exercise_id, sort_order, rest_seconds, notes) VALUES (?, ?, ?, ?, ?, ?)',
          ex.id, ex.upcoming_workout_id, ex.exercise_id, ex.sort_order, ex.rest_seconds, ex.notes,
        );
      }

      for (const s of setList) {
        await db.runAsync(
          'INSERT INTO upcoming_workout_sets (id, upcoming_exercise_id, set_number, target_weight, target_reps, target_rpe, tag) VALUES (?, ?, ?, ?, ?, ?, ?)',
          s.id, s.upcoming_exercise_id, s.set_number, s.target_weight, s.target_reps, s.target_rpe ?? null, s.tag ?? 'working',
        );
      }
    });

    if (__DEV__) console.log('Pull upcoming workout complete');
  } catch (err) {
    if (strict) throw err;
    handleSyncError('pullUpcomingWorkout', err);
  }
}
