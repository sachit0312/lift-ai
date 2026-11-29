import { useCallback, useRef } from 'react';
import * as Sentry from '@sentry/react-native';
import { updateWorkoutSet } from '../services/database';
import type { WorkoutSet } from '../types/database';

// Each row has one ordered stream of edits. A checkbox or tag change absorbs
// any unsaved keystrokes, and Finish can await writes already on their way to SQLite.
export function useWorkoutSetWrites() {
  const rows = useRef(new Map<string, {
    edits: Partial<WorkoutSet>;
    timer?: ReturnType<typeof setTimeout>;
    writing?: Promise<void>;
  }>());

  const save = useCallback((id: string, edits: Partial<WorkoutSet>, debounce = false) => {
    const row = rows.current.get(id) ?? { edits: {} };
    rows.current.set(id, row);
    Object.assign(row.edits, edits);
    clearTimeout(row.timer);
    row.timer = undefined;

    function write(): Promise<void> {
      row.timer = undefined;
      if (rows.current.get(id) !== row) return Promise.resolve();
      // The failed batch restores its fields to edits. A queued save must
      // still run and persist the merged batch, including newer keystrokes.
      if (row.writing) return row.writing.then(write, write);
      const patch = row.edits;
      if (!Object.keys(patch).length) return Promise.resolve();
      row.edits = {};
      row.writing = updateWorkoutSet(id, patch)
        .catch(error => {
          row.edits = { ...patch, ...row.edits };
          throw error;
        })
        .finally(() => {
          row.writing = undefined;
          if (!Object.keys(row.edits).length && rows.current.get(id) === row) rows.current.delete(id);
        });
      return row.writing;
    }
    if (debounce) {
      row.timer = setTimeout(() => { write().catch(e => Sentry.captureException(e)); }, 300);
      return Promise.resolve();
    }
    return write();
  }, []);

  const discard = useCallback((id: string) => {
    clearTimeout(rows.current.get(id)?.timer);
    rows.current.delete(id);
  }, []);
  const clear = useCallback(() => { for (const id of rows.current.keys()) discard(id); }, [discard]);
  const flush = useCallback(async () => {
    await Promise.all(Array.from(rows.current.keys(), id => save(id, {})));
  }, [save]);
  return { save, discard, flush, clear };
}
