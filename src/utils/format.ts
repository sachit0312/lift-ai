import { daysAgo } from './daysAgo';

export function parseWorkoutTime(value: string): number {
  // SQLite's datetime('now') writes UTC without a timezone suffix.
  const legacyUtc = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/;
  return Date.parse(legacyUtc.test(value) ? `${value.replace(' ', 'T')}Z` : value);
}

export function formatDuration(startedAt: string, finishedAt: string | null): string {
  if (!finishedAt) return '--';
  const ms = parseWorkoutTime(finishedAt) - parseWorkoutTime(startedAt);
  if (!Number.isFinite(ms)) return '--';
  const totalMin = Math.max(0, Math.round(ms / 60000));
  if (totalMin < 60) return `${totalMin}m`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return `${h}h ${m}m`;
}

export function formatDate(iso: string): string {
  const d = new Date(parseWorkoutTime(iso));
  if (!Number.isFinite(d.getTime())) return 'Unknown date';
  const now = new Date();
  const days = daysAgo(d.toISOString());

  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return d.toLocaleDateString('en-US', { weekday: 'long' });

  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: d.getFullYear() !== now.getFullYear() ? 'numeric' : undefined,
  });
}
