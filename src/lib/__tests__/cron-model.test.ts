import { describe, it, expect } from 'vitest';
import { Cron } from 'croner';
import { isValidCron, nextRuns } from '../cron';
import { describeCron } from '../cron-describe';
import {
  cronError,
  parseCronFields,
  parseCronModel,
  sameRunTimes,
  serializeCronModel,
  type CronField,
  type CronModel,
} from '../cron-model';

function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('parseCronModel / serializeCronModel', () => {
  it.each(['0 9 * * 1-5', '*/15 * * * *', '0 0 1,15 * *', '30 8 * 1,6 0'])(
    'round-trips %s losslessly',
    (cron) => {
      const parsed = parseCronModel(cron);
      expect(parsed).toMatchObject({ ok: true, representable: true });
      if (!parsed.ok || !parsed.representable) return;
      expect(serializeCronModel(parsed.model)).toBe(cron);
    },
  );

  it('exposes the builder model', () => {
    expect(parseCronModel('0 9 * * 1-5')).toEqual({
      ok: true,
      representable: true,
      model: {
        minute: { kind: 'values', values: [0] },
        hour: { kind: 'values', values: [9] },
        dayOfMonth: { kind: 'any' },
        month: { kind: 'any' },
        dayOfWeek: { kind: 'values', values: [1, 2, 3, 4, 5] },
      },
    });
    expect(parseCronModel('*/15 * * * *')).toMatchObject({
      model: { minute: { kind: 'every', step: 15 } },
    });
  });

  it('normalizes names, ? and Sunday-as-7 to the same model', () => {
    const named = parseCronModel('0 9 ? jan,jun SUN');
    const numeric = parseCronModel('0 9 * 1,6 7');
    expect(named).toEqual(numeric);
    if (named.ok && named.representable) expect(serializeCronModel(named.model)).toBe('0 9 * 1,6 0');
  });

  it.each([
    ['0 9 1 * 1', 'both day fields set (croner ORs them)'],
    ['5-50/7 * * * *', 'stepped range'],
    ['0 0 L * *', 'last day of month'],
    ['0 0 15W * *', 'nearest weekday'],
    ['0 0 * * 5#2', 'nth weekday'],
    ['0 12 1 * +MON', 'AND modifier'],
    ['0 0 */5,1 * *', 'step inside a list'],
  ])('%s is valid but not representable (%s), and is still summarized', (cron) => {
    expect(isValidCron(cron)).toBe(true);
    expect(parseCronModel(cron)).toEqual({ ok: true, representable: false, model: null });
    const summary = describeCron(cron);
    expect(summary).toBeTruthy();
    expect(summary).not.toMatch(/^Custom schedule/);
  });

  it('keeps one summary phrase per repeated weekday special', () => {
    const cron = `0 0 * * ${'0-7#1,'.repeat(30)}1#1`;
    expect(cron.length).toBeLessThanOrEqual(256);
    expect(describeCron(cron)).toBe(
      'On the 1st Sunday of the month, the 1st Monday of the month, the 1st Tuesday of the month, ' +
        'the 1st Wednesday of the month, the 1st Thursday of the month, the 1st Friday of the month and ' +
        'the 1st Saturday of the month at 12:00 AM',
    );
  });

  it('rejects serializing a field with no values', () => {
    const model: CronModel = {
      minute: { kind: 'values', values: [] },
      hour: { kind: 'any' },
      dayOfMonth: { kind: 'any' },
      month: { kind: 'any' },
      dayOfWeek: { kind: 'any' },
    };
    expect(() => serializeCronModel(model)).toThrow(/at least one value/);
  });
});

describe('sameRunTimes', () => {
  const model = (cron: string) => {
    const parsed = parseCronModel(cron);
    if (!parsed.ok || !parsed.representable) throw new Error(cron);
    return parsed.model;
  };

  it.each([
    ['0 9 * * MON-FRI', '0 9 * * 1,2,3,4,5'],
    ['*/30 * * * *', '0,30 * * * *'],
    ['0 9 * * *', '0 9 * * 0-6'],
    ['0 9 1-31 * *', '0 9 * * *'],
  ])('treats %s and %s as the same', (a, b) => {
    expect(sameRunTimes(model(a), model(b))).toBe(true);
  });

  it.each([
    ['0 9 * * 1-5', '0 9 * * 1-6'],
    ['*/30 * * * *', '*/15 * * * *'],
    ['0 9 1 * *', '0 9 * * 1'],
  ])('tells %s from %s', (a, b) => {
    expect(sameRunTimes(model(a), model(b))).toBe(false);
  });

  it('reads a step of 1 as every value', () => {
    expect(sameRunTimes({ ...model('0 9 * * *'), hour: { kind: 'every', step: 1 } }, model('0 * * * *'))).toBe(true);
  });
});

describe('cronError', () => {
  it.each([
    ['* * * *', 'Expected 5 fields (minute hour day-of-month month day-of-week), got 4'],
    ['0 0 * * * *', 'Expected 5 fields (minute hour day-of-month month day-of-week), got 6'],
    ['61 * * * *', 'Minute 61 is out of range (0-59)'],
    ['0 24 * * *', 'Hour 24 is out of range (0-23)'],
    ['0 0 0 * *', 'Day of month 0 is out of range (1-31)'],
    ['0 0 * 13 *', 'Month 13 is out of range (1-12)'],
    ['0 0 * * 8', 'Day of week 8 is out of range (0-6, or 7 for Sunday)'],
    ['0 9 * * +', 'Day of week is missing after +'],
    ['abc * * * *', 'Minute value "abc" is not a number'],
    ['not a cron at all', 'Minute value "not" is not a number'],
    ['every weekday please', 'Expected 5 fields (minute hour day-of-month month day-of-week), got 3'],
    ['2030-01-01T00:00:00', 'Expected a recurring cron expression, not a one-time date'],
    ['30-10 * * * *', 'Minute range 30-10 runs backwards'],
    ['*/0 * * * *', 'Minute step must be at least 1'],
    ['5/7 * * * *', 'Minute step "5/7" needs a range or *, e.g. */7 or 0-30/7'],
    ['@daily', 'Shortcuts like @daily are not supported; use five fields'],
    ['', 'Enter a cron expression'],
  ])('%j -> %s', (cron, message) => {
    expect(cronError(cron)).toBe(message);
    expect(isValidCron(cron)).toBe(false);
    expect(parseCronModel(cron)).toEqual({ ok: false, error: message });
    expect(describeCron(cron)).toBeNull();
  });

  it.each([
    ['0 0 31 2 *', 'This schedule never runs: no date matches its day and month'],
    [`0 0 * * ${'1,'.repeat(200)}2`, 'Cron expression is longer than 256 characters'],
  ])('flags %j in the form while save validation keeps croner rules', (cron, message) => {
    expect(cronError(cron)).toBe(message);
    expect(parseCronModel(cron)).toEqual({ ok: false, error: message });
    expect(describeCron(cron)).toBeNull();
    expect(isValidCron(cron)).toBe(true);
  });

  it('falls back to croner for errors this parser does not catch', () => {
    expect(cronError('*/90 * * * *')).toMatch(/steps cannot be greater than maximum value/);
  });

  it('is null exactly when isValidCron accepts', () => {
    expect(cronError('0 9 * * 1-5')).toBeNull();
  });
});

describe('describeCron', () => {
  it.each([
    ['0 9 * * 1-5', 'Every weekday at 9:00 AM'],
    ['*/15 * * * *', 'Every 15 minutes'],
    ['* * * * *', 'Every minute'],
    ['0 * * * *', 'Every hour'],
    ['30 * * * *', 'Every hour at :30'],
    ['0 */2 * * *', 'Every 2 hours'],
    ['*/1 * * * *', 'Every minute'],
    ['0-59 */1 * * *', 'Every minute'],
    ['*/45 * * * *', 'Every hour at :00 and :45'],
    ['0 */5 * * *', 'Every day at 12:00 AM, 5:00 AM, 10:00 AM, 3:00 PM and 8:00 PM'],
    ['0 9 * */5 *', 'Every day in January, June and November at 9:00 AM'],
    ['0 9 * * sun-sat', 'Every day at 9:00 AM'],
    ['0 9 15 * */1', 'Every day at 9:00 AM'],
    ['0 9 1-31 * 1', 'Every day at 9:00 AM'],
    ['0 9 1-31 * +1', 'Every Monday at 9:00 AM'],
    ['0 0 29 2 *', 'On the 29th of February at 12:00 AM'],
    ['0 0 * * *', 'Every day at 12:00 AM'],
    ['30 12 * * *', 'Every day at 12:30 PM'],
    ['0 9,17 * * *', 'Every day at 9:00 AM and 5:00 PM'],
    ['0 9-17 * * *', 'Every hour from 9:00 AM to 5:00 PM'],
    ['*/15 9-17 * * 1-5', 'Every 15 minutes from 9:00 AM to 5:45 PM, on weekdays'],
    ['0 0 1,15 * *', 'On the 1st and 15th of every month at 12:00 AM'],
    ['30 8 * 1,6 0', 'Every Sunday in January and June at 8:30 AM'],
    ['0 9 * * 0,6', 'Every Saturday and Sunday at 9:00 AM'],
    ['0 9 * jan-mar mon', 'Every Monday in January through March at 9:00 AM'],
    ['0 0 1 */3 *', 'On the 1st of every 3rd month at 12:00 AM'],
    ['0 9 1 * 1', 'On the 1st of the month and every Monday at 9:00 AM'],
    ['5-50/7 * * * *', 'Every hour at :05, :12, :19, :26, :33, :40 and :47'],
    ['0 0 L * *', 'On the last day of every month at 12:00 AM'],
    ['0 0 15W * *', 'On the weekday nearest the 15th of every month at 12:00 AM'],
    ['0 0 * * 5#2', 'On the 2nd Friday of the month at 12:00 AM'],
    ['0 12 1 * +MON', 'On the 1st of the month when it is Monday at 12:00 PM'],
  ])('%s -> %s', (cron, summary) => {
    expect(describeCron(cron)).toBe(summary);
  });
});

describe('nextRuns', () => {
  const tz = 'America/New_York';
  const iso = (dates: Date[]) => dates.map((d) => d.toISOString());

  it.each([
    ['0 9 * * 1-5', '2026-03-05T12:00:00Z'],
    ['30 2 * * *', '2026-03-06T00:00:00Z'],
    ['30 1 * * *', '2026-10-30T00:00:00Z'],
    ['*/30 1 * * *', '2026-10-31T00:00:00Z'],
  ])('matches croner for %s from %s', (cron, from) => {
    const expected = new Cron(cron, { mode: '5-part', timezone: tz }).nextRuns(5, new Date(from));
    expect(iso(nextRuns(cron, tz, new Date(from), 5))).toEqual(iso(expected));
  });

  it('moves a fixed time inside the spring-forward gap to 3:00 AM', () => {
    expect(iso(nextRuns('30 2 * * *', tz, new Date('2026-03-07T00:00:00Z'), 3))).toEqual([
      '2026-03-07T07:30:00.000Z',
      '2026-03-08T07:00:00.000Z',
      '2026-03-09T06:30:00.000Z',
    ]);
  });

  it('keeps 9:00 AM local across spring forward (EST -> EDT)', () => {
    expect(iso(nextRuns('0 9 * * *', tz, new Date('2026-03-07T00:00:00Z'), 2))).toEqual([
      '2026-03-07T14:00:00.000Z',
      '2026-03-08T13:00:00.000Z',
    ]);
  });

  it('runs a fixed time once and an interval job twice in the fall-back hour', () => {
    expect(iso(nextRuns('30 1 * * *', tz, new Date('2026-10-31T00:00:00Z'), 3))).toEqual([
      '2026-10-31T05:30:00.000Z',
      '2026-11-01T05:30:00.000Z',
      '2026-11-02T06:30:00.000Z',
    ]);
    expect(iso(nextRuns('*/30 1 * * *', tz, new Date('2026-11-01T04:00:00Z'), 5))).toEqual([
      '2026-11-01T05:00:00.000Z',
      '2026-11-01T05:30:00.000Z',
      '2026-11-01T06:00:00.000Z',
      '2026-11-01T06:30:00.000Z',
      '2026-11-02T06:00:00.000Z',
    ]);
  });
});

describe('property: round trip over random cron', () => {
  const SPANS = {
    minute: [0, 59],
    hour: [0, 23],
    dayOfMonth: [1, 31],
    month: [1, 12],
    dayOfWeek: [0, 6],
  } as const;

  function randomField(rand: () => number, [min, max]: readonly [number, number]): CronField {
    const r = rand();
    if (r < 0.3) return { kind: 'any' };
    if (r < 0.5) return { kind: 'every', step: 2 + Math.floor(rand() * (max - min - 1)) };
    const values = new Set<number>();
    const count = 1 + Math.floor(rand() * 6);
    for (let i = 0; i < count; i++) values.add(min + Math.floor(rand() * (max - min + 1)));
    if (rand() < 0.3) {
      const start = min + Math.floor(rand() * (max - min));
      const end = start + Math.floor(rand() * (max - start + 1));
      for (let v = start; v <= end; v++) values.add(v);
    }
    return { kind: 'values', values: [...values].sort((a, b) => a - b) };
  }

  it('serialize -> parse returns the same model for 1000 random builder models', () => {
    const rand = mulberry32(20261208);
    for (let i = 0; i < 1000; i++) {
      const model = {} as CronModel;
      for (const [name, span] of Object.entries(SPANS)) {
        model[name as keyof CronModel] = randomField(rand, span);
      }
      if (model.dayOfMonth.kind !== 'any' && model.dayOfWeek.kind !== 'any') model.dayOfWeek = { kind: 'any' };
      const cron = serializeCronModel(model);
      expect(isValidCron(cron), cron).toBe(true);
      expect(parseCronModel(cron), cron).toEqual({ ok: true, representable: true, model });
      expect(describeCron(cron), cron).toBeTruthy();
    }
  });

  function randomItem(rand: () => number, name: keyof typeof SPANS): string {
    const [min, max] = SPANS[name];
    const top = name === 'dayOfWeek' ? 7 : max;
    const num = () => min + Math.floor(rand() * (top - min + 1));
    const r = rand();
    if (r < 0.15) return '*';
    if (r < 0.25) return `*/${1 + Math.floor(rand() * 12)}`;
    if (r < 0.4) {
      const a = num();
      return `${a}-${a + Math.floor(rand() * (top - a + 1))}`;
    }
    if (r < 0.5) {
      const a = num();
      return `${a}-${a + Math.floor(rand() * (top - a + 1))}/${1 + Math.floor(rand() * 5)}`;
    }
    if (r < 0.55 && name === 'month') return ['jan', 'MAR', 'Jun', 'dec'][Math.floor(rand() * 4)];
    if (r < 0.55 && name === 'dayOfWeek') return ['mon', 'FRI', 'sun'][Math.floor(rand() * 3)];
    if (r < 0.6 && name === 'dayOfWeek') return `${Math.floor(rand() * 7)}#${1 + Math.floor(rand() * 5)}`;
    if (r < 0.6 && name === 'dayOfMonth') return ['L', 'LW', `${1 + Math.floor(rand() * 28)}W`][Math.floor(rand() * 3)];
    return String(num());
  }

  it('valid random cron parses, is summarized, and a representable round trip fires identically', () => {
    const rand = mulberry32(42);
    const from = new Date('2026-03-01T00:00:00Z');
    let representable = 0;
    for (let i = 0; i < 600; i++) {
      const cron = (Object.keys(SPANS) as (keyof typeof SPANS)[])
        .map((name) => {
          const items = [randomItem(rand, name)];
          if (rand() < 0.2 && items[0] !== '*') items.push(randomItem(rand, name));
          return items.includes('*') ? '*' : items.join(',');
        })
        .join(' ');
      const parsed = parseCronModel(cron);
      if (!isValidCron(cron)) {
        expect(parsed.ok, cron).toBe(false);
        expect(cronError(cron), cron).toBeTruthy();
        continue;
      }
      expect(parseCronFields(cron).ok, cron).toBe(true);
      expect(describeCron(cron), cron).toMatch(/^(Every|On) /);
      expect(parsed.ok, cron).toBe(true);
      if (!parsed.ok || !parsed.representable) continue;
      representable++;
      const again = serializeCronModel(parsed.model);
      expect(parseCronModel(again), cron).toEqual(parsed);
      for (const tz of ['UTC', 'America/New_York']) {
        expect(nextRuns(again, tz, from, 10), `${cron} -> ${again}`).toEqual(nextRuns(cron, tz, from, 10));
      }
    }
    expect(representable).toBeGreaterThan(50);
  });
});
