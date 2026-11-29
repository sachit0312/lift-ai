import { colors } from '../theme';
import type { SetTag } from '../types/database';

export const setTypeNames: Record<SetTag, string> = {
  working: 'Working', warmup: 'Warm-up', failure: 'Failure', drop: 'Drop',
};

export function getSetTagLabel(tag: SetTag): string | null {
  switch (tag) {
    case 'warmup': return 'W';
    case 'failure': return 'F';
    case 'drop': return 'D';
    default: return null;
  }
}

export function getSetTagColor(tag: SetTag): string | undefined {
  switch (tag) {
    case 'warmup': return colors.warning;
    case 'failure': return colors.error;
    case 'drop': return colors.primary;
    default: return undefined;
  }
}

export function loggedRpe(set: { tag: SetTag; rpe: number | null }): number | null {
  return set.tag === 'failure' ? 10 : set.tag === 'warmup' ? null : set.rpe;
}
