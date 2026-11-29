import { descriptionWithEquipment, exerciseTypeForEquipment, getExerciseEquipment } from '../exerciseEquipment';
import type { Exercise } from '../../types/database';

const exercise = (name: string, type: Exercise['type'] = 'weighted', description = '') => ({ name, type, description });

describe('exercise equipment', () => {
  it('keeps the existing wire types for both weighted choices', () => {
    expect(exerciseTypeForEquipment('free_weights')).toBe('weighted');
    expect(exerciseTypeForEquipment('plate_loaded')).toBe('weighted');
    expect(exerciseTypeForEquipment('cable')).toBe('cable');
  });

  it('persists explicit equipment as a readable final description line without losing prose', () => {
    const prose = 'Keep the bench low.\nDo not lock out.';
    const plateDescription = descriptionWithEquipment(prose, 'plate_loaded');
    expect(plateDescription).toBe(`${prose}\nEquipment: Plate-loaded`);
    expect(getExerciseEquipment(exercise('Row', 'weighted', plateDescription))).toBe('plate_loaded');
    expect(descriptionWithEquipment(plateDescription, 'machine')).toBe(`${prose}\nEquipment: Machine`);
    expect(descriptionWithEquipment('Equipment: Plate-loaded\nPersonal note', 'cable')).toBe('Equipment: Plate-loaded\nPersonal note\nEquipment: Cable');
  });

  it('infers legacy and shared catalog equipment from names when no explicit choice exists', () => {
    expect(getExerciseEquipment(exercise('Hammer Strength Iso-Lateral Chest Press', 'machine'))).toBe('plate_loaded');
    expect(getExerciseEquipment(exercise('Plate-loaded Leg Press', 'weighted'))).toBe('plate_loaded');
    expect(getExerciseEquipment(exercise('Seated Leg Curl', 'weighted'))).toBe('machine');
    expect(getExerciseEquipment(exercise('Smith Machine Squat', 'weighted'))).toBe('machine');
    expect(getExerciseEquipment(exercise('Dumbbell Bench Press'))).toBe('free_weights');
    expect(getExerciseEquipment(exercise('Cable Fly', 'cable'))).toBe('cable');
    expect(getExerciseEquipment(exercise('Pull Up', 'bodyweight'))).toBe('bodyweight');
    expect(getExerciseEquipment(exercise('Push-up'))).toBe('bodyweight');
    expect(getExerciseEquipment(exercise('Pull-up'))).toBe('bodyweight');
    expect(getExerciseEquipment(exercise('Chin-up'))).toBe('bodyweight');
    expect(getExerciseEquipment(exercise('Assisted Pull-up'))).toBe('machine');
  });

  it('uses explicit custom choice ahead of name inference', () => {
    expect(getExerciseEquipment(exercise('Machine Row', 'weighted', 'Equipment: Free weights'))).toBe('free_weights');
    expect(getExerciseEquipment(exercise('Plate-loaded Row', 'machine', 'Equipment: Machine'))).toBe('machine');
  });
});
