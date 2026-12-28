/** A duration in its largest whole unit, for example "24 hours" or "3 days". */
export function formatDuration(seconds: number): string {
  const units: [number, string][] = [
    [86_400, 'day'],
    [3_600, 'hour'],
    [60, 'minute'],
  ];
  for (const [size, unit] of units) {
    if (seconds >= size && seconds % size === 0) {
      const count = seconds / size;
      return `${count} ${unit}${count === 1 ? '' : 's'}`;
    }
  }
  return `${seconds} ${seconds === 1 ? 'second' : 'seconds'}`;
}

/** What a credential's times are rounded to: its `timeGranularity`, or the hour that applies without one. */
export function formatTimeGranularity(seconds?: number | null): string {
  return seconds ? formatDuration(seconds) : `${formatDuration(3_600)} (default)`;
}

/** A lifetime in seconds in its largest whole unit, such as "1 day", or "Not set" without one. */
export function formatLifetime(seconds?: number | null): string {
  return seconds ? formatDuration(seconds) : 'Not set';
}
