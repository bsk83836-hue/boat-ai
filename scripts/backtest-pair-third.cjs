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


function normalizeTickets(log, limit) {
  const raw = Array.isArray(log?.tickets) ? log.tickets : [];
  return raw.map(ticket => Array.isArray(ticket) ? ticket.map(Number) : String(ticket).split(/[-,>]/).map(Number))
    .filter(ticket => validLanes(ticket)).slice(0, limit);
}

function portfolioOutcomes(tickets, actual) {
  return {
    exact: tickets.some(ticket => ticket.join('-') === actual.join('-')),
    prefix: tickets.some(ticket => ticket[0] === actual[0] && ticket[1] === actual[1]),
    unordered: tickets.some(ticket => ticket.every(lane => actual.includes(lane)))
  };
}

function backtestPortfolioSwap(logs, thresholds = [3, 5, 10, 20], limit = 10) {
  const races = dedupe(logs);
  const priorPairs = new Map();
  const reports = Object.fromEntries(thresholds.map(threshold => [threshold, {
    minPriorSamples: threshold, eligible: 0, changed: 0,
    baseline: { exactHits: 0, prefixHits: 0, unorderedHits: 0 },
    candidate: { exactHits: 0, prefixHits: 0, unorderedHits: 0 }
  }]));
  let index = 0;
  while (index < races.length) {
    const date = races[index].date;
    const day = [];
    while (index < races.length && races[index].date === date) day.push(races[index++]);

    for (const item of day) {
      const tickets = normalizeTickets(item.log, limit);
      if (tickets.length !== limit) continue;
      const candidates = [];
      const seenPrefixes = new Set();
      tickets.forEach((ticket, ticketIndex) => {
        const pair = ticket.slice(0, 2);
        const key = pair.join('-');
        if (seenPrefixes.has(key)) return;
        seenPrefixes.add(key);
        const counts = priorPairs.get(key) || {};
        const samples = Object.values(counts).reduce((sum, count) => sum + count, 0);
        if (!samples) return;
        const ranked = Object.entries(counts).sort((a, b) => Number(b[1]) - Number(a[1]) || Number(a[0]) - Number(b[0]));
        if (!ranked.length) return;
        const replacement = [pair[0], pair[1], Number(ranked[0][0])];
        if (tickets.some(existing => existing.join('-') === replacement.join('-'))) return;
        candidates.push({ samples, rate: Number(ranked[0][1]) / samples, ticketIndex, replacement });
      });

      for (const threshold of thresholds) {
        const report = reports[threshold];
        const eligibleCandidates = candidates.filter(candidate => candidate.samples >= threshold);
        if (!eligibleCandidates.length) continue;
        eligibleCandidates.sort((a, b) => b.samples - a.samples || b.rate - a.rate || a.ticketIndex - b.ticketIndex);
        const modified = tickets.map(ticket => ticket.slice());
        modified[limit - 1] = eligibleCandidates[0].replacement;
        const baselineOutcome = portfolioOutcomes(tickets, item.actual);
        const candidateOutcome = portfolioOutcomes(modified, item.actual);
        report.eligible++;
        if (modified[limit - 1].join('-') !== tickets[limit - 1].join('-')) report.changed++;
        for (const key of ['exact', 'prefix', 'unordered']) {
          const metric = key === 'exact' ? 'exactHits' : key === 'prefix' ? 'prefixHits' : 'unorderedHits';
          if (baselineOutcome[key]) report.baseline[metric]++;
          if (candidateOutcome[key]) report.candidate[metric]++;
        }
      }
    }

    // Add the day's outcomes only after every race on that date has been evaluated.
    for (const item of day) {
      const [first, second, third] = item.actual;
      const key = first + '-' + second;
      const counts = priorPairs.get(key) || {};
      counts[third] = (counts[third] || 0) + 1;
      priorPairs.set(key, counts);
    }
  }

  for (const report of Object.values(reports)) {
    for (const key of ['exactHits', 'prefixHits', 'unorderedHits']) {
      const rateKey = key.replace('Hits', 'Rate');
      report.baseline[rateKey] = rate(report.baseline[key], report.eligible);
      report.candidate[rateKey] = rate(report.candidate[key], report.eligible);
      report.delta = report.delta || {};
      report.delta[rateKey + 'Points'] = report.eligible
        ? Number((report.candidate[rateKey] - report.baseline[rateKey]).toFixed(1))
        : null;
    }
  }
  return {
    scope: 'experimental fixed-10 swap: replace the 10th issued ticket with the most-supported unseen third lane for an existing first-second prefix; no production scoring changes',
    sameDayResultsExcludedUntilNextDate: true,
    reports
  };
}


function backtestConservativePortfolioSwap(logs, thresholds = [3, 5, 10, 20], limit = 10) {
  const races = dedupe(logs);
  const priorPairs = new Map();
  const reports = Object.fromEntries(thresholds.map(threshold => [threshold, {
    minPriorSamples: threshold, eligible: 0, changed: 0,
    baseline: { exactHits: 0, prefixHits: 0, unorderedHits: 0 },
    candidate: { exactHits: 0, prefixHits: 0, unorderedHits: 0 }
  }]));
  let index = 0;
  while (index < races.length) {
    const date = races[index].date;
    const day = [];
    while (index < races.length && races[index].date === date) day.push(races[index++]);

    for (const item of day) {
      const tickets = normalizeTickets(item.log, limit);
      if (tickets.length !== limit) continue;
      // Only consider changing ticket #10 when its first-second prefix already exists.
      // This preserves the portfolio's prefix coverage and changes only its third lane.
      const last = tickets[limit - 1];
      const prefix = last.slice(0, 2);
      const key = prefix.join('-');
      const counts = priorPairs.get(key) || {};
      const samples = Object.values(counts).reduce((sum, count) => sum + count, 0);
      if (!samples) continue;
      const ranked = Object.entries(counts).sort((a, b) => Number(b[1]) - Number(a[1]) || Number(a[0]) - Number(b[0]));
      if (!ranked.length) continue;
      const existingThirds = new Set(tickets.filter(ticket => ticket[0] === prefix[0] && ticket[1] === prefix[1]).map(ticket => ticket[2]));
      const replacementLane = Number(ranked.find(([lane]) => !existingThirds.has(Number(lane)))?.[0]);
      if (!Number.isInteger(replacementLane)) continue;
      const replacement = [prefix[0], prefix[1], replacementLane];
      for (const threshold of thresholds) {
        const report = reports[threshold];
        if (samples < threshold) continue;
        const modified = tickets.map(ticket => ticket.slice());
        modified[limit - 1] = replacement;
        const baselineOutcome = portfolioOutcomes(tickets, item.actual);
        const candidateOutcome = portfolioOutcomes(modified, item.actual);
        report.eligible++;
        if (modified[limit - 1].join('-') !== last.join('-')) report.changed++;
        for (const keyName of ['exact', 'prefix', 'unordered']) {
          const metric = keyName === 'exact' ? 'exactHits' : keyName === 'prefix' ? 'prefixHits' : 'unorderedHits';
          if (baselineOutcome[keyName]) report.baseline[metric]++;
          if (candidateOutcome[keyName]) report.candidate[metric]++;
        }
      }
    }
    // Same-day results become available only to later dates.
    for (const item of day) {
      const [first, second, third] = item.actual;
      const key = first + '-' + second;
      const counts = priorPairs.get(key) || {};
      counts[third] = (counts[third] || 0) + 1;
      priorPairs.set(key, counts);
    }
  }
  for (const report of Object.values(reports)) {
    for (const key of ['exactHits', 'prefixHits', 'unorderedHits']) {
      const rateKey = key.replace('Hits', 'Rate');
      report.baseline[rateKey] = rate(report.baseline[key], report.eligible);
      report.candidate[rateKey] = rate(report.candidate[key], report.eligible);
      report.delta = report.delta || {};
      report.delta[rateKey + 'Points'] = report.eligible
        ? Number((report.candidate[rateKey] - report.baseline[rateKey]).toFixed(1))
        : null;
    }
  }
  return {
    scope: 'conservative fixed-10 swap: only change the existing 10th ticket third lane under its own prefix; preserves first-second prefix coverage; prior dates only; experimental',
    sameDayResultsExcludedUntilNextDate: true,
    reports
  };
}


function candidateEvidence(log, lane) {
  let fingerprint = log?.fingerprint || {};
  if (typeof fingerprint === 'string') {
    try { fingerprint = JSON.parse(fingerprint); } catch { fingerprint = {}; }
  }
  const snapshot = log?.predictionSnapshot || {};
  const features = log?.featureSnapshot || snapshot?.featureSnapshot || fingerprint?.featureSnapshot || {};
  const rows = Array.isArray(fingerprint?.rows) ? fingerprint.rows : [];
  const exhibitionRows = Array.isArray(features?.exhibition) ? features.exhibition : [];
  const motorRows = Array.isArray(features?.motor) ? features.motor : [];
  const row = rows.find(item => Number(item?.lane) === lane) || {};
  const exhibitionRow = exhibitionRows.find(item => Number(item?.lane) === lane) || {};
  const motorRow = motorRows.find(item => Number(item?.lane) === lane) || {};
  const validNumber = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
  const exhibitionByLane = new Map();
  const motorByLane = new Map();
  for (const item of rows) {
    if (validNumber(item?.exhibition)) exhibitionByLane.set(Number(item.lane), Number(item.exhibition));
    if (validNumber(item?.motor2)) motorByLane.set(Number(item.lane), Number(item.motor2));
  }
  for (const item of exhibitionRows) {
    if (validNumber(item?.time)) exhibitionByLane.set(Number(item.lane), Number(item.time));
  }
  for (const item of motorRows) {
    if (validNumber(item?.two)) motorByLane.set(Number(item.lane), Number(item.two));
  }
  const exhibition = validNumber(exhibitionRow.time) ? Number(exhibitionRow.time) : validNumber(row.exhibition) ? Number(row.exhibition) : null;
  const motor2 = validNumber(motorRow.two) ? Number(motorRow.two) : validNumber(row.motor2) ? Number(row.motor2) : null;
  const details = Array.isArray(snapshot?.rankedDetails) ? snapshot.rankedDetails : [];
  const modelIndex = details.findIndex(item => Number(item?.lane) === lane);
  const modelDetail = modelIndex >= 0 ? details[modelIndex] : null;
  const startRow = Array.isArray(features?.startTimes) ? features.startTimes.find(item => Number(item?.lane) === lane) : null;
  const start = validNumber(row.start) ? Number(row.start) : validNumber(startRow?.start) ? Number(startRow.start) : null;
  return {
    exhibitionTime: exhibition,
    exhibitionRank: exhibition === null ? null : 1 + [...exhibitionByLane.values()].filter(value => value < exhibition).length,
    start,
    motor2Rate: motor2,
    motor2Rank: motor2 === null ? null : 1 + [...motorByLane.values()].filter(value => value > motor2).length,
    modelRank: modelIndex >= 0 ? modelIndex + 1 : null,
    modelGrade: modelDetail?.grade || null
  };
}

function backtestConfidenceGatedSwap(logs, thresholds = [3, 5, 10], limit = 10, minShare = 0.3, minMargin = 0.15) {
  const races = dedupe(logs);
  const priorPairs = new Map();
  const reports = Object.fromEntries(thresholds.map(threshold => [threshold, {
    minPriorSamples: threshold, minShare, minMargin, eligible: 0, changed: 0,
    gainedExactHits: 0, lostExactHits: 0, gainedUnorderedHits: 0, lostUnorderedHits: 0,
    decisions: [],
    baseline: { exactHits: 0, prefixHits: 0, unorderedHits: 0 },
    candidate: { exactHits: 0, prefixHits: 0, unorderedHits: 0 }
  }]));
  let index = 0;
  while (index < races.length) {
    const date = races[index].date;
    const day = [];
    while (index < races.length && races[index].date === date) day.push(races[index++]);

    for (const item of day) {
      const tickets = normalizeTickets(item.log, limit);
      if (tickets.length !== limit) continue;
      const last = tickets[limit - 1];
      const prefix = last.slice(0, 2);
      const key = prefix.join('-');
      const counts = priorPairs.get(key) || {};
      const samples = Object.values(counts).reduce((sum, count) => sum + count, 0);
      if (!samples) continue;
      const existingThirds = new Set(tickets
        .filter(ticket => ticket[0] === prefix[0] && ticket[1] === prefix[1])
        .map(ticket => ticket[2]));
      const unseen = Object.entries(counts)
        .filter(([lane]) => !existingThirds.has(Number(lane)))
        .sort((a, b) => Number(b[1]) - Number(a[1]) || Number(a[0]) - Number(b[0]));
      if (!unseen.length) continue;
      const selectedCount = Number(unseen[0][1]);
      const nextUnseenCount = Number(unseen[1]?.[1] || 0);
      const share = selectedCount / samples;
      const margin = (selectedCount - nextUnseenCount) / samples;
      if (share < minShare || margin < minMargin) continue;
      const replacement = [prefix[0], prefix[1], Number(unseen[0][0])];
      for (const threshold of thresholds) {
        const report = reports[threshold];
        if (samples < threshold) continue;
        const modified = tickets.map(ticket => ticket.slice());
        modified[limit - 1] = replacement;
        const baselineOutcome = portfolioOutcomes(tickets, item.actual);
        const candidateOutcome = portfolioOutcomes(modified, item.actual);
        report.eligible++;
        if (modified[limit - 1].join('-') !== last.join('-')) report.changed++;
        if (!baselineOutcome.exact && candidateOutcome.exact) report.gainedExactHits++;
        if (baselineOutcome.exact && !candidateOutcome.exact) report.lostExactHits++;
        if (!baselineOutcome.unordered && candidateOutcome.unordered) report.gainedUnorderedHits++;
        if (baselineOutcome.unordered && !candidateOutcome.unordered) report.lostUnorderedHits++;
        report.decisions.push({
          date: item.date,
          venue: String(item.log?.venue || ''),
          race: String(item.log?.race || ''),
          prefix: prefix.slice(),
          priorSamples: samples,
          selectedThird: Number(unseen[0][0]),
          selectedShare: Number(share.toFixed(3)),
          margin: Number(margin.toFixed(3)),
          replacedTicket: last.slice(),
          candidateTicket: replacement.slice(),
          candidateEvidence: candidateEvidence(item.log, replacement[2]),
          actual: item.actual.slice(),
          baseline: { exact: baselineOutcome.exact, prefix: baselineOutcome.prefix, unordered: baselineOutcome.unordered },
          candidate: { exact: candidateOutcome.exact, prefix: candidateOutcome.prefix, unordered: candidateOutcome.unordered }
        });
        for (const keyName of ['exact', 'prefix', 'unordered']) {
          const metric = keyName === 'exact' ? 'exactHits' : keyName === 'prefix' ? 'prefixHits' : 'unorderedHits';
          if (baselineOutcome[keyName]) report.baseline[metric]++;
          if (candidateOutcome[keyName]) report.candidate[metric]++;
        }
      }
    }
    for (const item of day) {
      const [first, second, third] = item.actual;
      const key = first + '-' + second;
      const counts = priorPairs.get(key) || {};
      counts[third] = (counts[third] || 0) + 1;
      priorPairs.set(key, counts);
    }
  }
  for (const report of Object.values(reports)) {
    for (const key of ['exactHits', 'prefixHits', 'unorderedHits']) {
      const rateKey = key.replace('Hits', 'Rate');
      report.baseline[rateKey] = rate(report.baseline[key], report.eligible);
      report.candidate[rateKey] = rate(report.candidate[key], report.eligible);
      report.delta = report.delta || {};
      report.delta[rateKey + 'Points'] = report.eligible
        ? Number((report.candidate[rateKey] - report.baseline[rateKey]).toFixed(1))
        : null;
    }
  }
  return {
    scope: 'experimental confidence-gated fixed-10 swap: only change ticket #10 third lane; confidence measured against other unseen third lanes; prior dates only; no production scoring changes',
    sameDayResultsExcludedUntilNextDate: true,
    reports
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
      console.log(JSON.stringify({ pairThird: backtestPairThird(backup.data.boatLogs), portfolioSwap: backtestPortfolioSwap(backup.data.boatLogs), conservativePortfolioSwap: backtestConservativePortfolioSwap(backup.data.boatLogs), confidenceGatedSwap: backtestConfidenceGatedSwap(backup.data.boatLogs) }, null, 2));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}

module.exports = { actualLanes, dedupe, backtestPairThird, backtestPortfolioSwap, backtestConservativePortfolioSwap, backtestConfidenceGatedSwap };
