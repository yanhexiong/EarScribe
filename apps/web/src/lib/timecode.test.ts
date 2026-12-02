import { describe, expect, it } from 'vitest';
import { formatTimecode, parseTimecode } from './timecode';

describe('parseTimecode', () => {
  it.each([
    ['0', 0],
    ['12.345', 12_345],
    ['90.5', 90_500],
    ['3:04', 184_000],
    ['3:04.5', 184_500],
    ['3:04.567', 184_567],
    ['1:02:03.004', 3_723_004],
    ['12:00:00', 43_200_000],
  ])('parses %s to %i milliseconds', (input, expected) => {
    expect(parseTimecode(input)).toBe(expected);
  });

  it.each([
    '',
    '  ',
    ':',
    '1:',
    ':02',
    '1::02',
    '1:2:3:4',
    '-1',
    '-1:02',
    '1:-2',
    '1:60',
    '1:60:00',
    '1:00:60',
    '1.2345',
    '1:02.1234',
  ])('rejects invalid timecode %j', (input) => {
    expect(parseTimecode(input)).toBeNull();
  });
});

describe('formatTimecode', () => {
  it.each([
    [0, '0:00.000'],
    [12_345, '0:12.345'],
    [59_999, '0:59.999'],
    [60_000, '1:00.000'],
    [3_599_999, '59:59.999'],
    [3_600_000, '1:00:00.000'],
    [3_723_004, '1:02:03.004'],
  ])('formats %i milliseconds as %s', (milliseconds, expected) => {
    expect(formatTimecode(milliseconds)).toBe(expected);
  });

  it('uses an empty string for a missing or invalid value', () => {
    expect(formatTimecode(null)).toBe('');
    expect(formatTimecode(Number.NaN)).toBe('');
    expect(formatTimecode(-1)).toBe('');
  });
});
