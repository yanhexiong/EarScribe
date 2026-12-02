import { describe, expect, it } from 'vitest';
import { errorContextExcerpt } from './error-context-excerpt';

describe('errorContextExcerpt', () => {
  it('centres a short context window around the blank expression', () => {
    const text = 'A long lead in that should not repeat. I have a bad habit of saying that.';
    const start = text.indexOf('bad');
    const excerpt = errorContextExcerpt(text, start, start + 3, 'bad', 12);

    expect(excerpt.target).toBe('bad');
    expect(excerpt.before).toBe('t. I have a ');
    expect(excerpt.after).toBe(' habit of sa');
    expect(excerpt.hasLeadingEllipsis).toBe(true);
    expect(excerpt.hasTrailingEllipsis).toBe(true);
  });

  it('uses the expected expression if saved offsets no longer point into the sentence', () => {
    const excerpt = errorContextExcerpt('We can hear it anywhere.', 0, 2, 'hear', 8);

    expect(excerpt.target).toBe('hear');
    expect(excerpt.before).toBe('We can ');
    expect(excerpt.after).toBe(' it anyw');
  });
});
