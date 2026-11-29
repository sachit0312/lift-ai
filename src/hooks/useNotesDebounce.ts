import { useRef, useEffect } from 'react';
import * as Sentry from '@sentry/react-native';
import { updateExerciseMachineNotes } from '../services/database';
import { fireAndForgetSync } from '../services/sync';

interface UseNotesDebounceReturn {
  debouncedSaveNotes: (exerciseId: string, notes: string) => void;
  flushPendingNotes: () => Promise<void>;
  clearPendingNotes: () => void;
}

export function useNotesDebounce(): UseNotesDebounceReturn {
  const pendingNotesRef = useRef<Map<string, { notes: string }>>(new Map());
  const notesTimerRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const writes = useRef(new Map<string, Promise<void>>());
  const generation = useRef(0);

  function persist(exerciseId: string) {
    const pending = pendingNotesRef.current.get(exerciseId);
    if (!pending) return;
    pendingNotesRef.current.delete(exerciseId);
    const previous = writes.current.get(exerciseId);
    const scheduledGeneration = generation.current;
    const write = () => {
      if (generation.current === scheduledGeneration) return updateExerciseMachineNotes(exerciseId, pending.notes || null).then(fireAndForgetSync);
      return Promise.resolve();
    };
    const result = (previous ? previous.catch(() => {}).then(write) : write())
      .catch(error => {
        if (generation.current === scheduledGeneration && !pendingNotesRef.current.has(exerciseId) && writes.current.get(exerciseId) === result) {
          pendingNotesRef.current.set(exerciseId, pending);
        }
        throw error;
      })
      .finally(() => {
        if (writes.current.get(exerciseId) === result) writes.current.delete(exerciseId);
      });
    writes.current.set(exerciseId, result);
    result.catch(e => Sentry.captureException(e));
  }

  // On unmount: flush pending writes BEFORE cancelling timers, so notes
  // typed within the debounce window aren't lost. Writes are fire-and-forget
  // because the cleanup function cannot be async — SQLite operations resolve
  // on their own and Sentry catches any errors.
  useEffect(() => {
    return () => {
      flushPendingNotes().catch(e => Sentry.captureException(e));
    };
  }, []);

  async function flushPendingNotes() {
    for (const timerId of notesTimerRef.current.values()) {
      clearTimeout(timerId);
    }
    notesTimerRef.current.clear();

    for (const exerciseId of [...pendingNotesRef.current.keys()]) persist(exerciseId);
    await Promise.all(writes.current.values());
  }

  function clearPendingNotes() {
    generation.current += 1;
    for (const timerId of notesTimerRef.current.values()) {
      clearTimeout(timerId);
    }
    notesTimerRef.current.clear();
    pendingNotesRef.current.clear();
  }

  function debouncedSaveNotes(exerciseId: string, notes: string) {
    pendingNotesRef.current.set(exerciseId, { notes });

    const existing = notesTimerRef.current.get(exerciseId);
    if (existing) clearTimeout(existing);

    const timerId = setTimeout(() => {
      persist(exerciseId);
      notesTimerRef.current.delete(exerciseId);
    }, 500);

    notesTimerRef.current.set(exerciseId, timerId);
  }

  return { debouncedSaveNotes, flushPendingNotes, clearPendingNotes };
}
