#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

function actualLanes(log) {
  const finish = log?.actualResultSnapshot?.finish;
  if (Array.isArray(finish) && finish.length >= 3) {
    const ordered = finish.slice().sort((a, b) => Number(a.place) - Number(b.place));
    const lanes = ordered.slice(0, 3).map(x => Number(x.lane));
    if (validLanes(lanes)) return lanes;
  }
  const actual = Array.isArray(log?.actual) ? log.actual.slice(0, 3).map(Number) : [];
  return validLanes(actual) ? actual : null;
}

function validLanes(lanes) {
  return lanes.length === 3 && lanes.every(x => Number.isInteger(x) && x >= 1 && x <= 6) && new Set(lanes).size === 3;
}

function dedupe(logs) {
  const map = new Map();
  for (const log of Array.isArray(logs) ? logs : []) {
    const date = String(log?.dateISO || log?.date || '').slice(0, 10);
    const venue = String(log?.venue || '');
    const race = String(log?.race || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !venue || !race) continue;
    const key = [date, venue, race].join('|');
    const old = map.get(key);
    if (!old || Number(log?.id || 0) > Number(old?.id || 0)) map.set(key, log);
  }
  return [...map.values()].map(log => ({ log, date: String(log.dateISO || log.date).slice(0, 10), actual: actualLanes(log) }))
    .filter(x => x.actual)
    .sort((a, b) => a.date.localeCompare(b.date) || String(a.log.venue).localeCompare(String(b.log.venue)) || String(a.log.race).localeCompare(String(b.log.race)));
}

function rankedLanes(counts) {
  return Object.entries(counts).sort((a, b) => b[1] - a[1] || Number(a[0]) - Number(b[0])).map(([lane]) => Number(lane));
}

function rate(hits, total) {
  return total ? Number((hits / total * 100).toFixed(1)) : null;
}

function backtestPairThird(logs, thresholds = [3, 5, 10, 20]) {
  const races = dedupe(logs);
  const pairs = new Map();
  const globalThirds = {};
  const metrics = Object.fromEntries(thresholds.map(threshold => [threshold, {
    minPriorSamples: threshold, eligible: 0,
    pairTop1Hits: 0, pairTop3Hits: 0,
    globalTop1HitsOnSameRaces: 0, globalTop3HitsOnSameRaces: 0
  }]));
  let index = 0;
  while (index < races.length) {
    const date = races[index].date;
    const day = [];
    while (index < races.length && races[index].date === date) day.push(races[index++]);

    // Score every race against prior dates only. Same-day results are added after scoring the day.
    for (const item of day) {
      const [first, second, third] = item.actual;
      const pairKey = first + '-' + second;
      const pairCounts = pairs.get(pairKey) || {};
      const pairSamples = Object.values(pairCounts).reduce((sum, n) => sum + n, 0);
      const pairRanking = rankedLanes(pairCounts);
      const globalRanking = rankedLanes(globalThirds);
      for (const threshold of thresholds) {
        const m = metrics[threshold];
        if (pairSamples < threshold || !pairRanking.length) continue;
        m.eligible++;
        if (pairRanking[0] === third) m.pairTop1Hits++;
        if (pairRanking.slice(0, 3).includes(third)) m.pairTop3Hits++;
        if (globalRanking.length) {
          if (globalRanking[0] === third) m.globalTop1HitsOnSameRaces++;
          if (globalRanking.slice(0, 3).includes(third)) m.globalTop3HitsOnSameRaces++;
        }
      }
    }
    for (const item of day) {
      const [first, second, third] = item.actual;
      const pairKey = first + '-' + second;
      const counts = pairs.get(pairKey) || {};
      counts[third] = (counts[third] || 0) + 1;
      pairs.set(pairKey, counts);
      globalThirds[third] = (globalThirds[third] || 0) + 1;
    }
  }

  for (const m of Object.values(metrics)) {
    m.pairTop1Rate = rate(m.pairTop1Hits, m.eligible);
    m.pairTop3Rate = rate(m.pairTop3Hits, m.eligible);
    m.globalTop1RateOnSameRaces = rate(m.globalTop1HitsOnSameRaces, m.eligible);
    m.globalTop3RateOnSameRaces = rate(m.globalTop3HitsOnSameRaces, m.eligible);
  }
  return {
    scope: 'conditional-third-only-diagnostic; groups by the realized first-second pair; not a full ticket backtest',
    uniqueRacesWithResults: races.length,
    dateRange: races.length ? { from: races[0].date, to: races[races.length - 1].date } : null,
    sameDayResultsExcludedUntilNextDate: true,
    metrics
  };
}

if (require.main === module) {
  const input = process.argv[2];
  if (!input) {
    console.error('使い方: node scripts/backtest-pair-third.cjs <BOAT_AIバックアップ.json>');
    process.exitCode = 2;
  } else {
    try {
      const backup = JSON.parse(fs.readFileSync(path.resolve(input), 'utf8'));
      if (backup?.format !== 'BOAT_AI_BACKUP' || backup?.version !== 1 || !Array.isArray(backup?.data?.boatLogs)) {
        throw new Error('BOAT AIバックアップ形式ではありません。');
      }
      console.log(JSON.stringify({ pairThird: backtestPairThird(backup.data.boatLogs), portfolioSwap: backtestPortfolioSwap(backup.data.boatLogs) }, null, 2));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}

module.exports = { actualLanes, dedupe, backtestPairThird, backtestPortfolioSwap };
