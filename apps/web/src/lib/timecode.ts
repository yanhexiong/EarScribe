export function parseTimecode(value: string): number | null {
  const input = value.trim();
  if (!input) return null;

  const parts = input.split(':');
  if (parts.length === 1) {
    const match = /^(\d+)(?:\.(\d{1,3}))?$/.exec(parts[0]!);
    if (!match) return null;
    return millisecondsFromParts([Number(match[1])], match[2]);
  }

  if (parts.length === 2) {
    const minutes = /^(\d+)$/.exec(parts[0]!);
    const seconds = /^(\d{1,2})(?:\.(\d{1,3}))?$/.exec(parts[1]!);
    if (!minutes || !seconds || Number(seconds[1]) >= 60) return null;
    return millisecondsFromParts([Number(minutes[1]), Number(seconds[1])], seconds[2]);
  }

  if (parts.length === 3) {
    const hours = /^(\d+)$/.exec(parts[0]!);
    const minutes = /^(\d{1,2})$/.exec(parts[1]!);
    const seconds = /^(\d{1,2})(?:\.(\d{1,3}))?$/.exec(parts[2]!);
    if (!hours || !minutes || !seconds || Number(minutes[1]) >= 60 || Number(seconds[1]) >= 60)
      return null;
    return millisecondsFromParts(
      [Number(hours[1]), Number(minutes[1]), Number(seconds[1])],
      seconds[2],
    );
  }

  return null;
}

export function formatTimecode(milliseconds: number | null): string {
  if (milliseconds === null || !Number.isFinite(milliseconds) || milliseconds < 0) return '';
  const totalMilliseconds = Math.round(milliseconds);
  if (!Number.isSafeInteger(totalMilliseconds)) return '';

  const totalSeconds = Math.floor(totalMilliseconds / 1000);
  const fraction = totalMilliseconds % 1000;
  const seconds = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60);
  const fractionText = String(fraction).padStart(3, '0');

  if (totalSeconds >= 3600) {
    const hours = Math.floor(totalSeconds / 3600);
    return `${hours}:${String(minutes % 60).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${fractionText}`;
  }
  return `${minutes}:${String(seconds).padStart(2, '0')}.${fractionText}`;
}

function millisecondsFromParts(units: number[], fraction = ''): number | null {
  const multipliers =
    units.length === 1 ? [1000] : units.length === 2 ? [60_000, 1000] : [3_600_000, 60_000, 1000];
  const wholeMilliseconds = units.reduce(
    (total, unit, index) => total + unit * multipliers[index]!,
    0,
  );
  const fractionalMilliseconds = Number(fraction.padEnd(3, '0') || '0');
  const result = wholeMilliseconds + fractionalMilliseconds;
  return Number.isSafeInteger(result) ? result : null;
}
