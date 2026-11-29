jest.mock('@sentry/react-native', () => ({ captureException: jest.fn() }));

jest.mock('../../services/supabase', () => ({
  supabase: {
    auth: { getSession: jest.fn().mockResolvedValue({ data: { session: null } }) },
  },
}));

const __mockDb = require('../../__mocks__/expo-sqlite').__mockDb;
const { stampExerciseOrder } = require('../../services/database');

describe('Batch 6 Task 5: stampExerciseOrder batched UPDATE', () => {
  beforeEach(() => {
    __mockDb.runAsync.mockReset();
    __mockDb.runAsync.mockResolvedValue({ changes: 0 } as any);
    __mockDb.execAsync.mockResolvedValue(undefined);
    __mockDb.getFirstAsync.mockResolvedValue(null);
  });

  it('issues exactly ONE UPDATE for N entries', async () => {
    const entries = [
      { id: 's1', order: 1 },
      { id: 's2', order: 2 },
      { id: 's3', order: 3 },
      { id: 's4', order: 4 },
    ];
    await stampExerciseOrder('w1', entries);

    const updateCalls = __mockDb.runAsync.mock.calls.filter((call: unknown[]) =>
      typeof call[0] === 'string' && /UPDATE workout_sets SET exercise_order/i.test(call[0] as string),
    );
    expect(updateCalls.length).toBe(1);
    expect(updateCalls[0][0]).toMatch(/GROUP BY s.exercise_id/i);
  });

  it('returns early without issuing any UPDATE on empty entries', async () => {
    await stampExerciseOrder('w1', []);
    expect(__mockDb.runAsync).not.toHaveBeenCalled();
  });

  it('binds each (id, order) pair and scopes both sides to the workout', async () => {
    await stampExerciseOrder('w1', [{ id: 's1', order: 1 }, { id: 's2', order: 2 }]);
    const call = __mockDb.runAsync.mock.calls.find((c: unknown[]) =>
      typeof c[0] === 'string' && /UPDATE workout_sets SET exercise_order/i.test(c[0] as string),
    );
    expect(call).toBeDefined();
    expect(call!.slice(1)).toEqual(['s1', 1, 's2', 2, 'w1', 'w1']);
  });

  it('chunks input at MAX_PER_CHUNK = 300 (301 entries → 2 calls)', async () => {
    const entries = Array.from({ length: 301 }, (_, i) => ({ id: `s${i}`, order: i + 1 }));
    await stampExerciseOrder('w1', entries);

    const updateCalls = __mockDb.runAsync.mock.calls.filter((call: unknown[]) =>
      typeof call[0] === 'string' && /UPDATE workout_sets SET exercise_order/i.test(call[0] as string),
    );
    expect(updateCalls.length).toBe(2);
  });
});
