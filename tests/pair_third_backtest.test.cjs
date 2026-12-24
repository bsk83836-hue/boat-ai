const test = require('node:test');
const assert = require('node:assert/strict');
const { backtestPairThird, dedupe } = require('../scripts/backtest-pair-third.cjs');

test('walk-forward pair third backtest excludes same-day and future outcomes', () => {
  const logs = [
    { id: 1, dateISO: '2026-12-01', venue: '戸田', race: '1R', actual: [1, 3, 4] },
    { id: 2, dateISO: '2026-12-02', venue: '戸田', race: '1R', actual: [1, 3, 6] },
    { id: 3, dateISO: '2026-12-03', venue: '戸田', race: '1R', actual: [1, 3, 6] },
    { id: 4, dateISO: '2026-12-03', venue: '津', race: '1R', actual: [1, 3, 2] },
    { id: 5, dateISO: '2026-12-04', venue: '戸田', race: '1R', actual: [1, 3, 4] }
  ];
  const result = backtestPairThird(logs, [2]);
  const metric = result.metrics[2];
  assert.equal(result.uniqueRacesWithResults, 5);
  assert.equal(result.sameDayResultsExcludedUntilNextDate, true);
  assert.equal(metric.eligible, 2);
  assert.equal(metric.pairTop1Hits, 1);
  assert.equal(metric.pairTop3Hits, 2);
  assert.equal(metric.globalTop1HitsOnSameRaces, 1);
  assert.equal(metric.globalTop3HitsOnSameRaces, 2);
});

test('dedupe keeps the newest duplicate race and ignores invalid dates', () => {
  const rows = dedupe([
    { id: 1, dateISO: '2026-12-01', venue: '戸田', race: '1R', actual: [1, 3, 4] },
    { id: 2, dateISO: '2026-12-01', venue: '戸田', race: '1R', actual: [1, 3, 6] },
    { id: 3, dateISO: 'bad-date', venue: '戸田', race: '2R', actual: [1, 3, 2] }
  ]);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].actual, [1, 3, 6]);
});

test('backtest clearly identifies its conditional scope and reports insufficient sample thresholds', () => {
  const result = backtestPairThird([
    { id: 1, dateISO: '2026-12-01', venue: '戸田', race: '1R', actual: [1, 3, 4] }
  ], [20]);
  assert.match(result.scope, /not a full ticket backtest/);
  assert.equal(result.metrics[20].eligible, 0);
  assert.equal(result.metrics[20].pairTop3Rate, null);
});
