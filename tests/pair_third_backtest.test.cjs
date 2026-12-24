const test = require('node:test');
const assert = require('node:assert/strict');
const { backtestPairThird, backtestPortfolioSwap, backtestConservativePortfolioSwap, backtestConfidenceGatedSwap, dedupe } = require('../scripts/backtest-pair-third.cjs');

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
  assert.equal(metric.eligible, 3);
  assert.equal(metric.pairTop1Hits, 0);
  assert.equal(metric.pairTop3Hits, 2);
  assert.equal(metric.globalTop1HitsOnSameRaces, 0);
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

test('fixed-ten portfolio swap uses only prior-day pair outcomes and compares exact hits', () => {
  const tenTickets = [
    [1, 2, 3], [1, 2, 4], [1, 3, 2], [1, 3, 4], [1, 4, 2],
    [1, 4, 3], [2, 1, 3], [2, 1, 4], [2, 3, 1], [6, 5, 4]
  ];
  const logs = [
    { id: 1, dateISO: '2026-12-01', venue: '戸田', race: '1R', actual: [1, 2, 6], tickets: tenTickets },
    { id: 2, dateISO: '2026-12-01', venue: '津', race: '1R', actual: [1, 2, 6], tickets: tenTickets },
    { id: 3, dateISO: '2026-12-02', venue: '戸田', race: '1R', actual: [1, 2, 6], tickets: tenTickets }
  ];
  const result = backtestPortfolioSwap(logs, [2], 10);
  const report = result.reports[2];
  assert.equal(result.sameDayResultsExcludedUntilNextDate, true);
  assert.equal(report.eligible, 1);
  assert.equal(report.changed, 1);
  assert.equal(report.baseline.exactHits, 0);
  assert.equal(report.candidate.exactHits, 1);
  assert.equal(report.baseline.prefixHits, 1);
  assert.equal(report.candidate.prefixHits, 1);
  assert.match(result.scope, /no production scoring changes/);
});

test('conservative portfolio swap changes only the tenth ticket third lane under its existing prefix', () => {
  const tickets = [
    [1, 2, 3], [1, 2, 4], [1, 3, 2], [1, 3, 4], [1, 4, 2],
    [1, 4, 3], [2, 1, 3], [2, 1, 4], [2, 3, 1], [1, 2, 5]
  ];
  const logs = [
    { id: 1, dateISO: '2026-12-01', venue: '戸田', race: '1R', actual: [1, 2, 6], tickets },
    { id: 2, dateISO: '2026-12-02', venue: '戸田', race: '1R', actual: [1, 2, 6], tickets }
  ];
  const result = backtestConservativePortfolioSwap(logs, [1], 10);
  const report = result.reports[1];
  assert.equal(report.eligible, 1);
  assert.equal(report.changed, 1);
  assert.equal(report.baseline.prefixHits, 1);
  assert.equal(report.candidate.prefixHits, 1);
  assert.equal(report.baseline.exactHits, 0);
  assert.equal(report.candidate.exactHits, 1);
  assert.match(result.scope, /preserves first-second prefix coverage/);
});


test('confidence-gated swap requires support and margin among unseen third lanes', () => {
  const tickets = [
    [1, 2, 3], [1, 2, 4], [1, 3, 2], [1, 3, 4], [1, 4, 2],
    [1, 4, 3], [2, 1, 3], [2, 1, 4], [2, 3, 1], [1, 2, 5]
  ];
  const logs = [
    { id: 1, dateISO: '2026-12-01', venue: '戸田', race: '1R', actual: [1, 2, 6], tickets },
    { id: 2, dateISO: '2026-12-01', venue: '津', race: '1R', actual: [1, 2, 6], tickets },
    { id: 3, dateISO: '2026-12-02', venue: '戸田', race: '1R', actual: [1, 2, 6], tickets }
  ];
  const result = backtestConfidenceGatedSwap(logs, [2], 10, 0.5, 0.5);
  const report = result.reports[2];
  assert.equal(result.sameDayResultsExcludedUntilNextDate, true);
  assert.equal(report.eligible, 1);
  assert.equal(report.changed, 1);
  assert.equal(report.baseline.prefixHits, 1);
  assert.equal(report.candidate.prefixHits, 1);
  assert.equal(report.baseline.exactHits, 0);
  assert.equal(report.candidate.exactHits, 1);
  assert.equal(report.gainedExactHits, 1);
  assert.equal(report.lostExactHits, 0);
  assert.equal(report.gainedUnorderedHits, 1);
  assert.equal(report.lostUnorderedHits, 0);
  assert.equal(report.decisions.length, 1);
  assert.deepEqual(report.decisions[0].actual, [1, 2, 6]);
  assert.deepEqual(report.decisions[0].candidateTicket, [1, 2, 6]);
  assert.equal(report.decisions[0].baseline.exact, false);
  assert.equal(report.decisions[0].candidate.exact, true);
  assert.match(result.scope, /confidence measured against other unseen third lanes/);
});

test('confidence-gated audit includes candidate exhibition, motor, and model evidence', () => {
  const tickets = [
    [1, 2, 3], [1, 2, 4], [1, 3, 2], [1, 3, 4], [1, 4, 2],
    [1, 4, 3], [2, 1, 3], [2, 1, 4], [2, 3, 1], [1, 2, 5]
  ];
  const prior = [1, 2, 6];
  const logs = [
    { id: 1, dateISO: '2026-12-01', venue: '戸田', race: '1R', actual: prior, tickets },
    { id: 2, dateISO: '2026-12-02', venue: '戸田', race: '1R', actual: prior, tickets },
    { id: 3, dateISO: '2026-12-03', venue: '戸田', race: '1R', actual: prior, tickets },
    {
      id: 4, dateISO: '2026-12-04', venue: '戸田', race: '1R',
      actual: [1, 2, 6], tickets,
      fingerprint: { rows: [
        { lane: 1, exhibition: 6.70, start: 0.01, motor2: 20 },
        { lane: 2, exhibition: 6.80, start: 0.02, motor2: 30 },
        { lane: 3, exhibition: 6.90, start: 0.03, motor2: 25 },
        { lane: 4, exhibition: 6.85, start: 0.04, motor2: 35 },
        { lane: 5, exhibition: 6.95, start: 0.05, motor2: 15 },
        { lane: 6, exhibition: 6.75, start: 0.06, motor2: 40 }
      ] },
      predictionSnapshot: { rankedDetails: [
        { lane: 1, grade: 'SSS' }, { lane: 2, grade: 'A' },
        { lane: 3, grade: 'B' }, { lane: 6, grade: 'C' }
      ] }
    }
  ];
  const report = backtestConfidenceGatedSwap(logs, [3], 10, 0.3, 0.15).reports[3];
  assert.equal(report.decisions.length, 1);
  assert.deepEqual(report.decisions[0].candidateEvidence, {
    exhibitionTime: 6.75, exhibitionRank: 2, start: 0.06,
    motor2Rate: 40, motor2Rank: 1, modelRank: 4, modelGrade: 'C'
  });
});

test('confidence-gated swap rejects tied unseen third-lane support', () => {
  const tickets = [
    [1, 2, 3], [1, 3, 2], [1, 4, 2], [1, 5, 2], [2, 1, 3],
    [2, 3, 1], [3, 1, 2], [3, 2, 1], [4, 1, 2], [1, 2, 5]
  ];
  const logs = [
    { id: 1, dateISO: '2026-12-01', venue: '戸田', race: '1R', actual: [1, 2, 6], tickets },
    { id: 2, dateISO: '2026-12-02', venue: '戸田', race: '1R', actual: [1, 2, 4], tickets },
    { id: 3, dateISO: '2026-12-03', venue: '戸田', race: '1R', actual: [1, 2, 6], tickets }
  ];
  const result = backtestConfidenceGatedSwap(logs, [2], 10, 0.3, 0.1);
  assert.equal(result.reports[2].eligible, 0);
  assert.equal(result.reports[2].candidate.exactHits, 0);
});


test('confidence-gated swap explicitly counts when replacing a correct tenth ticket loses an exact hit', () => {
  const tickets = [
    [1, 2, 3], [1, 2, 4], [1, 3, 2], [1, 3, 4], [1, 4, 2],
    [1, 4, 3], [2, 1, 3], [2, 1, 4], [2, 3, 1], [1, 2, 5]
  ];
  const logs = [
    { id: 1, dateISO: '2026-12-01', venue: '戸田', race: '1R', actual: [1, 2, 6], tickets },
    { id: 2, dateISO: '2026-12-02', venue: '戸田', race: '1R', actual: [1, 2, 6], tickets },
    { id: 3, dateISO: '2026-12-03', venue: '戸田', race: '1R', actual: [1, 2, 5], tickets }
  ];
  const result = backtestConfidenceGatedSwap(logs, [2], 10, 0.5, 0.5);
  const report = result.reports[2];
  assert.equal(report.baseline.exactHits, 1);
  assert.equal(report.candidate.exactHits, 0);
  assert.equal(report.gainedExactHits, 0);
  assert.equal(report.lostExactHits, 1);
  assert.equal(report.decisions.length, 1);
  assert.equal(report.decisions[0].baseline.exact, true);
  assert.equal(report.decisions[0].candidate.exact, false);
});
