const test = require('node:test');
const assert = require('node:assert/strict');
const { analyzeMissPatterns, classify, featureRanks } = require('../scripts/miss-pattern-diagnostics.cjs');

test('classifies third-only, second miss, unordered and lane-set misses', () => {
  const actual = [1, 2, 3];
  assert.equal(classify([[1, 2, 4]], actual), 'third_only');
  assert.equal(classify([[1, 4, 2]], actual), 'second_miss');
  assert.equal(classify([[2, 3, 1]], actual), 'order_miss_winner_not_first');
  assert.equal(classify([[1, 4, 5]], actual), 'lane_set_miss');
});

test('feature ranks keep missing values missing and rank lower exhibition times higher', () => {
  const ranks = featureRanks({
    featureSnapshot: {
      exhibition: [{ lane: 1, time: 6.70 }, { lane: 2, time: 6.80 }, { lane: 3, time: 6.90 }],
      motor: [{ lane: 1, two: 20 }, { lane: 2, two: 40 }, { lane: 3, two: 30 }]
    },
    predictionSnapshot: { rankedDetails: [{ lane: 1 }, { lane: 3 }, { lane: 2 }] }
  });
  assert.equal(ranks.exhibition(1), 1);
  assert.equal(ranks.motor(2), 1);
  assert.equal(ranks.model(3), 2);
  assert.equal(ranks.start(1), null);
});

test('miss report separates actual second and third evidence by ticket failure class', () => {
  const logs = [
    { id: 1, dateISO: '2026-12-01', venue: '戸田', race: '1R', actual: [1, 2, 3], tickets: [[1, 2, 4]], featureSnapshot: { exhibition: [{ lane: 3, time: 6.70 }] } },
    { id: 2, dateISO: '2026-12-02', venue: '戸田', race: '2R', actual: [1, 2, 3], tickets: [[1, 4, 2]], featureSnapshot: { motor: [{ lane: 2, two: 40 }] } }
  ];
  const report = analyzeMissPatterns(logs);
  assert.equal(report.uniqueRaces, 2);
  assert.equal(report.groups.third_only.races, 1);
  assert.equal(report.groups.second_miss.races, 1);
  assert.equal(report.groups.third_only.actual3.exhibition.available, 1);
  assert.equal(report.groups.second_miss.actual2.motor.available, 1);
});
