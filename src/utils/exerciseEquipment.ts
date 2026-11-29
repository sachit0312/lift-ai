import type { Exercise, ExerciseType } from '../types/database';
import type { Ionicons } from '@expo/vector-icons';

export type EquipmentType = 'free_weights' | 'plate_loaded' | 'bodyweight' | 'machine' | 'cable';

export const EQUIPMENT_OPTIONS: { value: EquipmentType; label: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { value: 'free_weights', label: 'Free weights', icon: 'barbell-outline' },
  { value: 'plate_loaded', label: 'Plate-loaded', icon: 'disc-outline' },
  { value: 'bodyweight', label: 'Bodyweight', icon: 'body-outline' },
  { value: 'machine', label: 'Machine', icon: 'cog-outline' },
  { value: 'cable', label: 'Cable', icon: 'git-pull-request-outline' },
];

const EQUIPMENT_LABELS: Record<EquipmentType, string> = {
  free_weights: 'Free weights',
  plate_loaded: 'Plate-loaded',
  bodyweight: 'Bodyweight',
  machine: 'Machine',
  cable: 'Cable',
};

const EQUIPMENT_LINE = /^Equipment: (Free weights|Plate-loaded|Bodyweight|Machine|Cable)$/;

export function exerciseTypeForEquipment(equipment: EquipmentType): ExerciseType {
  if (equipment === 'free_weights' || equipment === 'plate_loaded') return 'weighted';
  return equipment;
}

export function descriptionWithEquipment(description: string, equipment: EquipmentType): string {
  const lines = description.split('\n');
  if (EQUIPMENT_LINE.test(lines[lines.length - 1])) lines.pop();
  const prose = lines.join('\n').replace(/\n+$/, '');
  return `${prose ? `${prose}\n` : ''}Equipment: ${EQUIPMENT_LABELS[equipment]}`;
}

function explicitEquipment(description: string): EquipmentType | null {
  const lines = description.split('\n');
  const lastLine = lines[lines.length - 1];
  const label = lastLine?.match(EQUIPMENT_LINE)?.[1];
  return EQUIPMENT_OPTIONS.find(option => option.label === label)?.value ?? null;
}

export function getExerciseEquipment(exercise: Pick<Exercise, 'name' | 'type' | 'description'>): EquipmentType {
  const explicit = explicitEquipment(exercise.description ?? '');
  if (explicit) return explicit;

  const name = exercise.name.toLowerCase();
  // Catalog names can be more specific than the four-value storage enum.
  if (/\b(plate[ -]loaded|hammer strength|iso[ -]lateral|leverage)\b/.test(name)) return 'plate_loaded';
  if (exercise.type === 'bodyweight' || exercise.type === 'cable' || exercise.type === 'machine') return exercise.type;
  if (/\b(cable|pulley)\b/.test(name)) return 'cable';
  if (/\b(dumbbell|barbell|kettlebell|ez[ -]?bar|free[ -]?weight)\b/.test(name)) return 'free_weights';
  if (/\b(machine|smith|leg press|hack squat|leg extension|leg curl|pec deck|lat pulldown|assisted|hip abduction|hip adduction)\b/.test(name)) return 'machine';
  if (/\b(push[ -]?up|pull[ -]?up|chin[ -]?up|dip|plank)\b/.test(name)) return 'bodyweight';
  return 'free_weights';
}

export function exerciseEquipmentLabel(exercise: Pick<Exercise, 'name' | 'type' | 'description'>): string {
  return EQUIPMENT_LABELS[getExerciseEquipment(exercise)];
}
