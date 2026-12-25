import { describe, it, expect } from 'vitest';
import {
  areAcceptanceCriteriaItems,
  normalizeAcceptanceCriteria,
  hasNonEmptyAcceptanceCriteria,
  ACCEPTANCE_CRITERIA_REQUIRED_MESSAGE,
} from '../acceptance-criteria';

describe('normalizeAcceptanceCriteria', () => {
  it('returns [] for undefined', () => {
    expect(normalizeAcceptanceCriteria(undefined)).toEqual([]);
  });

  it('returns [] for null', () => {
    expect(normalizeAcceptanceCriteria(null)).toEqual([]);
  });

  it('returns [] for an empty array', () => {
    expect(normalizeAcceptanceCriteria([])).toEqual([]);
  });

  it('drops items whose description is blank after trimming', () => {
    const result = normalizeAcceptanceCriteria([
      { description: '   ' },
      { description: '\t\n' },
      { description: '' },
    ]);
    expect(result).toEqual([]);
  });

  it('trims surviving descriptions and defaults required to true', () => {
    const result = normalizeAcceptanceCriteria([
      { description: '  has trailing space  ' },
    ]);
    expect(result).toEqual([{ description: 'has trailing space', required: true }]);
  });

  it('preserves an explicit required: false', () => {
    const result = normalizeAcceptanceCriteria([
      { description: 'optional one', required: false },
    ]);
    expect(result).toEqual([{ description: 'optional one', required: false }]);
  });

  it('keeps non-blank items in order while dropping blanks (mixed)', () => {
    const result = normalizeAcceptanceCriteria([
      { description: 'first' },
      { description: '   ' },
      { description: 'second', required: false },
    ]);
    expect(result).toEqual([
      { description: 'first', required: true },
      { description: 'second', required: false },
    ]);
  });
});

describe('hasNonEmptyAcceptanceCriteria', () => {
  it('returns false for undefined', () => {
    expect(hasNonEmptyAcceptanceCriteria(undefined)).toBe(false);
  });

  it('returns false for null', () => {
    expect(hasNonEmptyAcceptanceCriteria(null)).toBe(false);
  });

  it('returns false for an empty array', () => {
    expect(hasNonEmptyAcceptanceCriteria([])).toBe(false);
  });

  it('returns false when every description is blank', () => {
    expect(
      hasNonEmptyAcceptanceCriteria([{ description: '  ' }, { description: '\n' }]),
    ).toBe(false);
  });

  it('returns true when at least one description is non-blank', () => {
    expect(
      hasNonEmptyAcceptanceCriteria([{ description: '  ' }, { description: 'real' }]),
    ).toBe(true);
  });

  it('returns true for a single non-blank item', () => {
    expect(hasNonEmptyAcceptanceCriteria([{ description: 'done' }])).toBe(true);
  });
});

describe('areAcceptanceCriteriaItems', () => {
  it.each<[string, unknown]>([
    ['undefined', undefined],
    ['null', null],
    ['an empty array', []],
    ['items with text, blank text and extra keys', [{ description: 'works' }, { description: ' ' }, { description: 'x', uuid: 'c-1' }]],
    ['a required that is a boolean, null or left out', [{ description: 'a', required: false }, { description: 'b', required: null }, { description: 'c' }]],
  ])('accepts %s, which normalizeAcceptanceCriteria can read', (_kind, items) => {
    expect(areAcceptanceCriteriaItems(items)).toBe(true);
    expect(() => normalizeAcceptanceCriteria(items as never)).not.toThrow();
  });

  it.each<[string, unknown]>([
    ['a numeric description', [{ description: 5 }]],
    ['a missing description', [{}]],
    ['a null description', [{ description: null }]],
    ['an item that is null', [null]],
    ['an item that is text', ['works']],
    ['an item that is a list', [[]]],
    ['a wrong item after a good one', [{ description: 'works' }, { description: 5 }]],
    ['a required that is text', [{ description: 'works', required: 'no' }]],
    ['a required that is a number', [{ description: 'works', required: 0 }]],
    ['text', 'works'],
    ['an object', { description: 'works' }],
    ['a number', 0],
    ['false', false],
  ])('refuses %s', (_kind, items) => {
    expect(areAcceptanceCriteriaItems(items)).toBe(false);
  });
});

describe('ACCEPTANCE_CRITERIA_REQUIRED_MESSAGE', () => {
  it('is a non-empty string', () => {
    expect(typeof ACCEPTANCE_CRITERIA_REQUIRED_MESSAGE).toBe('string');
    expect(ACCEPTANCE_CRITERIA_REQUIRED_MESSAGE.length).toBeGreaterThan(0);
  });
});
