import { renderHook, act } from '@testing-library/react-native';
import { LayoutAnimation } from 'react-native';
import { useSetCompletion } from '../useSetCompletion';
import type { ExerciseBlock, LocalSet } from '../../types/workout';
import { createMockExercise } from '../../__tests__/helpers/factories';

// ─── Mocks ───

jest.mock('../../services/database', () => ({
  updateWorkoutSet: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../utils/oneRepMax', () => ({
  calculateE1RM: jest.fn(() => ({ value: 100, confidence: 'HIGH' })),
  getPRGatingMargin: jest.fn(() => 0),
}));

const { updateWorkoutSet } = jest.requireMock('../../services/database');

// ─── Helpers ───

/** Create a LocalSet with sensible defaults */
function makeSet(overrides: Partial<LocalSet> = {}): LocalSet {
  return {
    id: 'set-' + Math.random().toString(36).slice(2),
    exercise_id: '',
    set_number: 1,
    weight: '135',
    reps: '10',
    rpe: '',
    tag: 'working',
    is_completed: false,
    ...overrides,
  };
}

/** Create an ExerciseBlock with N sets, first `completedCount` marked complete */
function buildBlock(
  name: string,
  totalSets: number = 3,
  completedCount: number = 0,
  overrides: Partial<ExerciseBlock> = {},
): ExerciseBlock {
  const exercise = createMockExercise({ id: name.toLowerCase(), name });
  const sets: LocalSet[] = Array.from({ length: totalSets }, (_, i) => makeSet({
    id: `${name.toLowerCase()}-s${i}`,
    exercise_id: exercise.id,
    set_number: i + 1,
    is_completed: i < completedCount,
  }));
  return {
    exercise,
    sets,
    lastTime: null,
    machineNotesExpanded: false,
    machineNotes: '',
    restSeconds: 90,
    restEnabled: false,
    ...overrides,
  };
}

/** Create a fully-completed block (all sets done) */
const makeBlock = buildBlock;
function makeCompletedBlock(name: string, totalSets: number = 3): ExerciseBlock {
  return makeBlock(name, totalSets, totalSets);
}

/** Standard hook setup returning everything needed for assertions */
function setup(initialBlocks: ExerciseBlock[], hasActiveRest?: () => boolean) {
  const blocksRef = { current: initialBlocks };
  const setExerciseBlocks = jest.fn();
  const prSetIdsRef = { current: new Set<string>() };
  const originalBestE1RMRef = { current: new Map<string, number | undefined>() };
  const currentBestE1RMRef = { current: new Map<string, number | undefined>() };
  const lastActiveBlockRef = { current: 0 };
  // Returns the absolute rest deadline, mirroring the real hook — the caller passes it
  // straight to syncWidgetState instead of waiting for isResting state to flush.
  const startRestTimer = jest.fn((seconds: number) => Date.now() + seconds * 1000);
  const syncWidgetState = jest.fn();
  const onConfetti = jest.fn();

  const { result } = renderHook(() => useSetCompletion({
    blocksRef,
    setExerciseBlocks,
    prSetIdsRef,
    originalBestE1RMRef,
    currentBestE1RMRef,
    lastActiveBlockRef,
    workoutRef: { current: null },
    startRestTimer,
    hasActiveRest,
    syncWidgetState,
    onConfetti,
  }));

  /** Execute the state updater that was passed to setExerciseBlocks */
  function applyStateUpdate(prev: ExerciseBlock[]): ExerciseBlock[] {
    const lastCall = setExerciseBlocks.mock.calls[setExerciseBlocks.mock.calls.length - 1];
    const updater = lastCall[0];
    return typeof updater === 'function' ? updater(prev) : updater;
  }

  return {
    result,
    blocksRef,
    setExerciseBlocks,
    lastActiveBlockRef,
    startRestTimer,
    syncWidgetState,
    applyStateUpdate,
  };
}

/** Extract exercise names in order from blocks */
function names(blocks: ExerciseBlock[]): string[] {
  return blocks.map(b => b.exercise.name);
}

// ─── Tests ───

beforeEach(() => {
  jest.clearAllMocks();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('useSetCompletion – auto-reorder', () => {
  function makeBlock(...args: Parameters<typeof buildBlock>) {
    const block = buildBlock(...args);
    block.sets = block.sets.map(set => set.is_completed ? set : {
      ...set, target_weight: Number(set.weight), target_reps: Number(set.reps), weight: '', reps: '',
    });
    return block;
  }
  it('keeps an earlier exercise with a typed weight ahead even before its first checkbox', () => {
    const blocks = [makeBlock('A'), makeBlock('B'), makeBlock('C')];
    blocks[0].sets[0].weight = '50';
    const { result, applyStateUpdate } = setup(blocks);
    act(() => result.current.handleToggleComplete(2, 0));
    expect(names(applyStateUpdate(blocks))).toEqual(['A', 'C', 'B']);
  });
  it('moves exercise from bottom to top when no blocks are completed', () => {
    const blocks = [makeBlock('A'), makeBlock('B'), makeBlock('C'), makeBlock('D')];
    const { result, setExerciseBlocks, applyStateUpdate } = setup(blocks);

    act(() => {
      result.current.handleToggleComplete(3, 0); // Complete first set of D
    });

    expect(setExerciseBlocks).toHaveBeenCalledTimes(1);
    const newBlocks = applyStateUpdate(blocks);
    expect(names(newBlocks)).toEqual(['D', 'A', 'B', 'C']);
    expect(newBlocks[0].sets[0].is_completed).toBe(true);
  });

  it('moves exercise below fully-completed blocks', () => {
    const blocks = [
      makeCompletedBlock('A'),
      makeCompletedBlock('B'),
      makeBlock('C'),
      makeBlock('D'),
      makeBlock('E'),
    ];
    const { result, applyStateUpdate } = setup(blocks);

    act(() => {
      result.current.handleToggleComplete(4, 0); // Complete first set of E
    });

    const newBlocks = applyStateUpdate(blocks);
    // E should go to position 2 (below A✓ and B✓)
    expect(names(newBlocks)).toEqual(['A', 'B', 'E', 'C', 'D']);
  });

  it('does not reorder when exercise is already at correct position', () => {
    const blocks = [
      makeCompletedBlock('A'),
      makeBlock('B'), // B is already at top of incomplete (position 1)
      makeBlock('C'),
    ];
    const { result, applyStateUpdate } = setup(blocks);

    act(() => {
      result.current.handleToggleComplete(1, 0); // Complete first set of B
    });

    const newBlocks = applyStateUpdate(blocks);
    // No reorder — B stays at position 1
    expect(names(newBlocks)).toEqual(['A', 'B', 'C']);
    expect(newBlocks[1].sets[0].is_completed).toBe(true);
  });

  it('does not reorder on second set completion (prevCompletedCount > 0)', () => {
    const blocks = [
      makeBlock('A'),
      makeBlock('B', 3, 1), // B already has 1 completed set
      makeBlock('C'),
    ];
    const { result, applyStateUpdate } = setup(blocks);

    act(() => {
      result.current.handleToggleComplete(1, 1); // Complete second set of B
    });

    const newBlocks = applyStateUpdate(blocks);
    // No reorder — B was already in-progress
    expect(names(newBlocks)).toEqual(['A', 'B', 'C']);
    expect(newBlocks[1].sets[1].is_completed).toBe(true);
  });

  it('does not reorder when un-completing a set', () => {
    const blocks = [
      makeBlock('A'),
      makeBlock('B', 3, 1), // B has 1 completed set
      makeBlock('C'),
    ];
    const { result, applyStateUpdate } = setup(blocks);

    act(() => {
      result.current.handleToggleComplete(1, 0); // UN-complete first set of B
    });

    const newBlocks = applyStateUpdate(blocks);
    expect(names(newBlocks)).toEqual(['A', 'B', 'C']);
    expect(newBlocks[1].sets[0].is_completed).toBe(false);
  });

  it('keeps the earlier partially completed exercise ahead of the new one', () => {
    // A has 1/3 sets done (in-progress, NOT fully completed)
    const blocks = [
      makeBlock('A', 3, 1),
      makeBlock('B'),
      makeBlock('C'),
      makeBlock('D'),
    ];
    const { result, applyStateUpdate } = setup(blocks);

    act(() => {
      result.current.handleToggleComplete(3, 0); // Complete first set of D
    });

    const newBlocks = applyStateUpdate(blocks);
    expect(names(newBlocks)).toEqual(['A', 'D', 'B', 'C']);
    expect(newBlocks[1].sets.every(set => set.exercise_order === 2)).toBe(true);
  });

  it('handles sequential reorders — each new exercise goes to top of incomplete', () => {
    const blocks = [makeBlock('A'), makeBlock('B'), makeBlock('C'), makeBlock('D'), makeBlock('E')];
    const { result, setExerciseBlocks, applyStateUpdate, blocksRef } = setup(blocks);

    // Step 1: Complete first set of E → E moves to 0
    act(() => { result.current.handleToggleComplete(4, 0); });
    const after1 = applyStateUpdate(blocks);
    expect(names(after1)).toEqual(['E', 'A', 'B', 'C', 'D']);

    // Update blocksRef for next call (simulating React render cycle)
    blocksRef.current = after1;
    setExerciseBlocks.mockClear();

    // D goes directly after E, the first exercise actually started.
    act(() => { result.current.handleToggleComplete(4, 0); });
    const after2 = applyStateUpdate(after1);
    expect(names(after2)).toEqual(['E', 'D', 'A', 'B', 'C']);
  });

  it('respects completed blocks during sequential reorders', () => {
    const blocks = [
      makeCompletedBlock('A'),
      makeBlock('B'),
      makeBlock('C'),
      makeBlock('D'),
    ];
    const { result, setExerciseBlocks, applyStateUpdate, blocksRef } = setup(blocks);

    // Step 1: Complete first set of D → D goes to position 1 (below completed A)
    act(() => { result.current.handleToggleComplete(3, 0); });
    const after1 = applyStateUpdate(blocks);
    expect(names(after1)).toEqual(['A', 'D', 'B', 'C']);

    // Update blocksRef
    blocksRef.current = after1;
    setExerciseBlocks.mockClear();

    // Step 2: Complete first set of C (now at index 3) → C goes to position 1
    act(() => { result.current.handleToggleComplete(3, 0); });
    const after2 = applyStateUpdate(after1);
    expect(names(after2)).toEqual(['A', 'D', 'C', 'B']);
  });

  it('reorders the intended exercise when an earlier completed block is removed before the queued update runs', () => {
    const blocks = [
      makeCompletedBlock('A'),
      makeCompletedBlock('B'),
      makeBlock('C'),
      makeBlock('D'),
    ];
    const { result, applyStateUpdate } = setup(blocks);

    act(() => {
      result.current.handleToggleComplete(3, 0); // Queue completion of D below A and B
    });

    // React may reduce the confirmed removal before this queued completion update.
    // B is gone, so D must now resolve by identity and move directly below A.
    const afterRemoval = [blocks[0], blocks[2], blocks[3]];
    const updated = applyStateUpdate(afterRemoval);

    expect(names(updated)).toEqual(['A', 'D', 'C']);
    expect(updated[1].sets[0].is_completed).toBe(true);
    expect(updated[2].sets[0].is_completed).toBe(false);
  });

  it('shows reorder toast with exercise name', () => {
    const blocks = [makeBlock('A'), makeBlock('B'), makeBlock('Deadlift')];
    const { result } = setup(blocks);

    act(() => {
      result.current.handleToggleComplete(2, 0);
    });

    expect(result.current.reorderToast).toBe('Deadlift');
  });

  it('does not show reorder toast when no reorder occurs', () => {
    const blocks = [makeBlock('A'), makeBlock('B')];
    const { result } = setup(blocks);

    act(() => {
      result.current.handleToggleComplete(0, 0); // A is already at position 0
    });

    expect(result.current.reorderToast).toBeNull();
  });

  it('updates lastActiveBlockRef to reorder insertion point', () => {
    const blocks = [
      makeCompletedBlock('A'),
      makeBlock('B'),
      makeBlock('C'),
    ];
    const { result, lastActiveBlockRef } = setup(blocks);

    act(() => {
      result.current.handleToggleComplete(2, 0); // C moves to position 1
    });

    expect(lastActiveBlockRef.current).toBe(1);
  });

  it('updates lastActiveBlockRef to blockIdx when no reorder', () => {
    const blocks = [makeBlock('A'), makeBlock('B')];
    const { result, lastActiveBlockRef } = setup(blocks);

    act(() => {
      result.current.handleToggleComplete(0, 0);
    });

    expect(lastActiveBlockRef.current).toBe(0);
  });
});

describe('useSetCompletion – completion & validation', () => {
  it('marks set as completed and persists to DB', () => {
    const blocks = [makeBlock('A')];
    const { result, applyStateUpdate } = setup(blocks);

    act(() => {
      result.current.handleToggleComplete(0, 0);
    });

    const newBlocks = applyStateUpdate(blocks);
    expect(newBlocks[0].sets[0].is_completed).toBe(true);
    expect(updateWorkoutSet).toHaveBeenCalledWith(
      blocks[0].sets[0].id,
      expect.objectContaining({ is_completed: true }),
    );
  });

  it('rejects completion when weight is empty', () => {
    const blocks = [makeBlock('A', 3, 0, {})];
    // Clear weight on the first set
    blocks[0].sets[0] = { ...blocks[0].sets[0], weight: '', reps: '10' };
    const { result, setExerciseBlocks } = setup(blocks);

    act(() => {
      result.current.handleToggleComplete(0, 0);
    });

    // Should NOT call setExerciseBlocks — validation failed
    expect(setExerciseBlocks).not.toHaveBeenCalled();
    expect(result.current.validationErrors).toHaveProperty('0-0', true);
  });

  it('rejects completion when reps is empty', () => {
    const blocks = [makeBlock('A')];
    blocks[0].sets[0] = { ...blocks[0].sets[0], weight: '135', reps: '' };
    const { result, setExerciseBlocks } = setup(blocks);

    act(() => {
      result.current.handleToggleComplete(0, 0);
    });

    expect(setExerciseBlocks).not.toHaveBeenCalled();
    expect(result.current.validationErrors).toHaveProperty('0-0', true);
  });

  it('clears validation error after 2 seconds', () => {
    jest.useFakeTimers();
    const blocks = [makeBlock('A')];
    blocks[0].sets[0] = { ...blocks[0].sets[0], weight: '', reps: '' };
    const { result } = setup(blocks);

    act(() => {
      result.current.handleToggleComplete(0, 0);
    });
    expect(result.current.validationErrors).toHaveProperty('0-0', true);

    act(() => {
      jest.advanceTimersByTime(2000);
    });
    expect(result.current.validationErrors).not.toHaveProperty('0-0');
    jest.useRealTimers();
  });

  it('clears validation and reorder timers when unmounted', () => {
    // Removing the hook cleanup should leave both scheduled callbacks behind.
    jest.useFakeTimers();
    jest.spyOn(LayoutAnimation, 'configureNext').mockImplementation(() => {});
    const blocks = [
      makeBlock('A', 1, 0, { sets: [makeSet({ id: 'invalid', weight: '', reps: '' })] }),
      makeBlock('B'),
    ];
    const { result, unmount } = renderHook(() => useSetCompletion({
      blocksRef: { current: blocks },
      setExerciseBlocks: jest.fn(),
      prSetIdsRef: { current: new Set<string>() },
      originalBestE1RMRef: { current: new Map<string, number | undefined>() },
      currentBestE1RMRef: { current: new Map<string, number | undefined>() },
      lastActiveBlockRef: { current: 0 },
      workoutRef: { current: null },
      startRestTimer: jest.fn(() => Date.now()),
      syncWidgetState: jest.fn(),
      onConfetti: jest.fn(),
    }));

    act(() => {
      result.current.handleToggleComplete(0, 0);
      result.current.handleToggleComplete(1, 0);
    });
    expect(jest.getTimerCount()).toBe(2);

    unmount();

    expect(jest.getTimerCount()).toBe(0);
  });

  it('un-completes a previously completed set', () => {
    const blocks = [makeBlock('A', 3, 1)]; // First set already completed
    const { result, applyStateUpdate } = setup(blocks);

    act(() => {
      result.current.handleToggleComplete(0, 0); // Un-complete
    });

    const newBlocks = applyStateUpdate(blocks);
    expect(newBlocks[0].sets[0].is_completed).toBe(false);
    expect(updateWorkoutSet).toHaveBeenCalledWith(
      blocks[0].sets[0].id,
      expect.objectContaining({ is_completed: false }),
    );
  });

  it('starts rest timer when restEnabled and set completed', () => {
    const blocks = [makeBlock('A', 3, 0, { restEnabled: true, restSeconds: 120 })];
    const { result, startRestTimer, syncWidgetState } = setup(blocks);

    act(() => {
      result.current.handleToggleComplete(0, 0);
    });

    expect(startRestTimer).toHaveBeenCalledWith(120, 'A', 'a');
    // The widget is also re-synced explicitly with the POST-completion blocks. startRestTimer
    // reaches the widget via useRestTimer's onRestUpdate, which reads blocksRef — and that ref
    // still holds the pre-completion list inside this handler, which is what left the lock
    // screen counter one set behind for the whole workout.
    expect(syncWidgetState).toHaveBeenCalledTimes(1);
    const [syncedBlocks, resting, restEnd, restingId, restTotal] = syncWidgetState.mock.calls[0];
    // The rest state is passed EXPLICITLY rather than left to default from isRestingRef, which
    // has not flushed inside this handler. Defaulting it sent the widget down the non-rest
    // branch and tore the countdown off the lock screen ~500ms after arming it.
    expect(resting).toBe(true);
    expect(typeof restEnd).toBe('number');
    expect(restEnd).toBeGreaterThan(Date.now());
    expect(restingId).toBe('a');
    expect(restTotal).toBe(120);
    expect(syncedBlocks[0].sets[0].is_completed).toBe(true);
  });

  it('keeps another exercise rest running when a missed set is logged', () => {
    const blocks = [
      makeBlock('Bench Press', 2, 0, { restEnabled: true, restSeconds: 90 }),
      makeBlock('Seated Cable Row', 2, 1, { restEnabled: true, restSeconds: 120 }),
    ];
    const { result, startRestTimer, syncWidgetState } = setup(blocks, () => true);

    act(() => result.current.handleToggleComplete(0, 0));

    expect(startRestTimer).not.toHaveBeenCalled();
    expect(syncWidgetState).toHaveBeenCalledTimes(1);
    expect(syncWidgetState.mock.calls[0]).toHaveLength(1);
  });

  it('syncs widget state when rest not enabled', () => {
    const blocks = [makeBlock('A', 3, 0, { restEnabled: false })];
    const { result, syncWidgetState, startRestTimer } = setup(blocks);

    act(() => {
      result.current.handleToggleComplete(0, 0);
    });

    expect(startRestTimer).not.toHaveBeenCalled();
    expect(syncWidgetState).toHaveBeenCalled();
  });
});

describe('useSetCompletion – auto-fill', () => {
  it('fills weight from upcoming target on completion', () => {
    const blocks = [makeBlock('A')];
    blocks[0].sets[0] = { ...blocks[0].sets[0], weight: '', reps: '10', target_weight: 200, target_reps: 8 };
    const { result, applyStateUpdate } = setup(blocks);

    act(() => {
      result.current.handleToggleComplete(0, 0);
    });

    const newBlocks = applyStateUpdate(blocks);
    expect(newBlocks[0].sets[0].weight).toBe('200');
    expect(newBlocks[0].sets[0].reps).toBe('10');
    expect(newBlocks[0].sets[0].is_completed).toBe(true);
  });

  it('fills weight from previous data when no target', () => {
    const blocks = [makeBlock('A', 3, 0, { previousSets: [{ tag: 'working', weight: 185, reps: 8 }] })];
    blocks[0].sets[0] = {
      ...blocks[0].sets[0],
      weight: '',
      reps: '10',
    };
    const { result, applyStateUpdate } = setup(blocks);

    act(() => {
      result.current.handleToggleComplete(0, 0);
    });

    const newBlocks = applyStateUpdate(blocks);
    expect(newBlocks[0].sets[0].weight).toBe('185');
  });

  it('does not overwrite user-entered weight', () => {
    const blocks = [makeBlock('A', 3, 0, { previousSets: [{ tag: 'working', weight: 185, reps: 8 }] })];
    blocks[0].sets[0] = {
      ...blocks[0].sets[0],
      weight: '225', // User already entered this
      reps: '10',
    };
    const { result, applyStateUpdate } = setup(blocks);

    act(() => {
      result.current.handleToggleComplete(0, 0);
    });

    const newBlocks = applyStateUpdate(blocks);
    expect(newBlocks[0].sets[0].weight).toBe('225');
  });
});
