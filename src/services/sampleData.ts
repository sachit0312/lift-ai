import { clearAllLocalData, getDb, runInTransaction } from './database';
import { isSampleProfile } from './sampleProfile';

const exercises = [
  { id: 'bench', name: 'Bench Press', muscles: ['Chest', 'Triceps'], type: 'weighted', load: 135 },
  { id: 'row', name: 'Seated Cable Row', muscles: ['Back', 'Biceps'], type: 'cable', load: 100 },
  { id: 'raise', name: 'Lateral Raise', muscles: ['Shoulders'], type: 'weighted', load: 15 },
  { id: 'squat', name: 'Back Squat', muscles: ['Quads', 'Glutes'], type: 'weighted', load: 185 },
  { id: 'curl', name: 'Leg Curl', muscles: ['Hamstrings'], type: 'machine', load: 70 },
  { id: 'press', name: 'Overhead Press', muscles: ['Shoulders'], type: 'weighted', load: 65 },
];
const samplePlanCues: Record<string, string> = {
  bench: 'Pause briefly on your chest before pressing.',
  row: 'Keep your torso steady as you pull.',
  raise: 'Lead with your elbows and lower slowly.',
};
const routines = [
  { id: 'upper', name: 'Upper body', lifts: exercises.slice(0, 3) },
  { id: 'lower', name: 'Lower body', lifts: exercises.slice(3, 5) },
];

async function seedBodyweightExample(db: Awaited<ReturnType<typeof getDb>>) {
  await db.runAsync('INSERT OR IGNORE INTO exercises (id,name,type,muscle_groups) VALUES (?,?,?,?)',
    'pullup', 'Pull-up', 'bodyweight', JSON.stringify(['Back', 'Biceps']));
  const now = new Date();
  for (const [index, daysAgo] of [14, 8, 2].entries()) {
    const workoutId = `sample-bodyweight-${index}`;
    const started = new Date(now);
    started.setDate(started.getDate() - daysAgo);
    started.setHours(9, 0, 0, 0);
    const finished = new Date(started.getTime() + 20 * 60000);
    await db.runAsync('INSERT OR IGNORE INTO workouts (id,user_id,template_id,started_at,finished_at) VALUES (?,?,?,?,?)',
      workoutId, 'sample', null, started.toISOString(), finished.toISOString());
    for (let n = 1; n <= 3; n++) {
      await db.runAsync('INSERT OR IGNORE INTO workout_sets (id,workout_id,exercise_id,set_number,reps,weight,tag,is_completed,exercise_order,programmed_order) VALUES (?,?,?,?,?,?,?,1,1,1)',
        `${workoutId}-pullup-${n}`, workoutId, 'pullup', n, 6 + index * 2 - (n === 3 ? 1 : 0), 0, 'working');
    }
  }
}

export async function prepareSampleProfile(reset = false) {
  if (!isSampleProfile) throw new Error('Sample data requires the sample profile');
  const db = await getDb();
  await runInTransaction(db, async () => {
    // This marker survives deleting an example workout or template.
    await db.execAsync('CREATE TABLE IF NOT EXISTS sample_seed (version INTEGER PRIMARY KEY)');
    if (reset) {
      if (await db.getFirstAsync('SELECT id FROM workouts WHERE finished_at IS NULL LIMIT 1')) {
        throw new Error('Finish or discard the active sample workout before resetting.');
      }
      await clearAllLocalData();
      await db.runAsync('DELETE FROM sample_seed');
    }
    const seed = await db.getFirstAsync<{ version: number }>('SELECT version FROM sample_seed LIMIT 1');
    if (seed && seed.version >= 3) return;
    if (seed) {
      if (seed.version === 1) await seedBodyweightExample(db);
      for (const [liftId, cue] of Object.entries(samplePlanCues)) {
        await db.runAsync('UPDATE upcoming_workout_exercises SET notes = ? WHERE id = ? AND upcoming_workout_id = ? AND notes IS NULL', cue, `plan-${liftId}`, 'sample-plan');
      }
      await db.runAsync('UPDATE sample_seed SET version = 3');
      return;
    }
    for (const exercise of exercises) {
      await db.runAsync('INSERT INTO exercises (id,name,type,muscle_groups) VALUES (?,?,?,?)',
        exercise.id, exercise.name, exercise.type, JSON.stringify(exercise.muscles));
    }
    for (const routine of routines) {
      await db.runAsync('INSERT INTO templates (id,user_id,name) VALUES (?, ?, ?)', routine.id, 'sample', routine.name);
      for (const [order, lift] of routine.lifts.entries()) {
        await db.runAsync('INSERT INTO template_exercises (id,template_id,exercise_id,sort_order,default_sets,warmup_sets,rest_seconds) VALUES (?,?,?,?,3,1,90)',
          `${routine.id}-${lift.id}`, routine.id, lift.id, order);
      }
    }

    const now = new Date();
    const offsets = [48, 39, 28, 25, 22, 19, 16, 13, 10, 7, 4, 1];
    for (const [index, daysAgo] of offsets.entries()) {
      const routine = routines[index % 2];
      const sessionId = `sample-${index}`;
      const started = new Date(now);
      started.setDate(started.getDate() - daysAgo);
      started.setHours(9, 0, 0, 0);
      const finished = new Date(started.getTime() + (38 + index % 8) * 60000);
      await db.runAsync('INSERT INTO workouts (id,user_id,template_id,started_at,finished_at) VALUES (?,?,?,?,?)',
        sessionId, 'sample', routine.id, started.toISOString(), finished.toISOString());
      // Overhead Press provides an older-history example without a recent chart.
      const lifts = index === 0 ? [...routine.lifts, exercises[5]] : routine.lifts;
      for (const [order, lift] of lifts.entries()) {
        const weight = lift.load + (['bench', 'squat'].includes(lift.id) ? 5 * Math.floor(index / 3) : 0);
        for (let n = 1; n <= 4; n++) {
          const warmup = n === 1;
          await db.runAsync('INSERT INTO workout_sets (id,workout_id,exercise_id,set_number,reps,weight,tag,rpe,is_completed,exercise_order,programmed_order) VALUES (?,?,?,?,?,?,?,?,1,?,?)',
            `${sessionId}-${lift.id}-${n}`, sessionId, lift.id, n, warmup ? 10 : 8,
            warmup ? Math.round(weight / 2) : weight, warmup ? 'warmup' : 'working', warmup ? null : 8, order + 1, order + 1);
        }
      }
    }
    const date = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
    await db.runAsync('INSERT INTO upcoming_workouts (id,date,template_id,notes) VALUES (?,?,?,?)',
      'sample-plan', date, 'upper', 'Start with a warmup on each lift. Use the last set to check how the load feels.');
    for (const [order, lift] of routines[0].lifts.entries()) {
      const id = `plan-${lift.id}`;
      await db.runAsync('INSERT INTO upcoming_workout_exercises (id,upcoming_workout_id,exercise_id,sort_order,rest_seconds,notes) VALUES (?,?,?,?,90,?)',
        id, 'sample-plan', lift.id, order, samplePlanCues[lift.id]);
      for (let n = 1; n <= 4; n++) {
        await db.runAsync('INSERT INTO upcoming_workout_sets (id,upcoming_exercise_id,set_number,target_weight,target_reps,target_rpe,tag) VALUES (?,?,?,?,?,?,?)',
          `${id}-${n}`, id, n, n === 1 ? Math.round(lift.load / 2) : lift.id === 'bench' ? 150 : lift.load,
          n === 1 ? 10 : 8, n === 1 ? null : 8, n === 1 ? 'warmup' : 'working');
      }
    }
    await seedBodyweightExample(db);
    await db.runAsync('INSERT INTO sample_seed (version) VALUES (3)');
  });
}
