#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { replaySnapshot, buildProductionPortfolio } = require('../boat-ai-engine-v2.js');

function actualLanes(log) {
  const finish = log?.actualResultSnapshot?.finish;
  if (Array.isArray(finish) && finish.length >= 3) {
    const ordered = finish.slice().sort((a, b) => Number(a.place) - Number(b.place));
    const lanes = ordered.slice(0, 3).map(x => Number(x.lane));
    if (lanes.every(x => Number.isInteger(x) && x >= 1 && x <= 6) && new Set(lanes).size === 3) return lanes;
  }
  const actual = Array.isArray(log?.actual) ? log.actual.slice(0, 3).map(Number) : [];
  return actual.length === 3 && actual.every(x => Number.isInteger(x) && x >= 1 && x <= 6) && new Set(actual).size === 3 ? actual : null;
}

function dedupeLogs(logs) {
  const byRace = new Map();
  for (const log of Array.isArray(logs) ? logs : []) {
    const key = [log?.dateISO || log?.date || '', log?.venue || '', log?.race || ''].join('|');
    if (!key.replace(/\|/g, '')) continue;
    const previous = byRace.get(key);
    if (!previous || Number(log?.id || 0) > Number(previous?.id || 0)) byRace.set(key, log);
  }
  return [...byRace.values()];
}

function scoreReplayRecords(logs, limit = 10) {
  const report = {
    totalUniqueRaces: dedupeLogs(logs).length,
    replayable: 0,
    modelVersions: {},
    snapshotVersions: {},
    skippedMissingSnapshot: 0,
    legacyPartialSnapshots: 0,
    skippedInvalidSnapshot: 0,
    skippedMissingResult: 0,
    limit,
    exactHits: 0,
    winnerInFirst: 0,
    firstSecondPrefix: 0,
    allThreeUnordered: 0,
    positionCoverage: { first: 0, second: 0, third: 0 },
    issuedPortfolio: { races: 0, exactHits: 0, winnerInFirst: 0, firstSecondPrefix: 0, allThreeUnordered: 0, slotCoverage: { first: 0, second: 0, third: 0 }, missTypes: { thirdOnly: 0, secondOrOrder: 0, allThreeWrongOrder: 0, laneSetMiss: 0 } },
    missBreakdownByActualPair: {},
    thirdOnlyMisses: [],
    issuedMissBreakdownByActualPair: {},
    issuedThirdOnlyMisses: [],
    issuedPairPerformance: {},
    races: [],
    replayabilityNote: null
  };
  for (const log of dedupeLogs(logs)) {
    const actual = actualLanes(log);
    if (!actual) { report.skippedMissingResult++; continue; }
    const issuedTickets = Array.isArray(log?.tickets) ? log.tickets.map(t => Array.isArray(t) ? t.map(Number) : String(t).split(/[-,>]/).map(Number)).filter(t => t.length === 3 && t.every(x => Number.isInteger(x) && x >= 1 && x <= 6) && new Set(t).size === 3) : [];
    const issuedExact = issuedTickets.some(t => t.join('-') === actual.join('-'));
    const issuedWinner = issuedTickets.some(t => t[0] === actual[0]);
    const issuedPrefix = issuedTickets.some(t => t[0] === actual[0] && t[1] === actual[1]);
    const issuedUnordered = issuedTickets.some(t => t.every(x => actual.includes(x)));
    if (issuedTickets.length) {
      const pairKey = actual.slice(0,2).join('-');
      const pairStats = report.issuedPairPerformance[pairKey] || { races: 0, prefixCovered: 0, exactHits: 0, actualThirds: {}, selectedThirds: {} };
      pairStats.races++;
      pairStats.actualThirds[actual[2]] = (pairStats.actualThirds[actual[2]] || 0) + 1;
      const pairTickets = issuedTickets.filter(t => t[0] === actual[0] && t[1] === actual[1]);
      if (pairTickets.length) pairStats.prefixCovered++;
      if (issuedExact) pairStats.exactHits++;
      for (const ticket of pairTickets) pairStats.selectedThirds[ticket[2]] = (pairStats.selectedThirds[ticket[2]] || 0) + 1;
      report.issuedPairPerformance[pairKey] = pairStats;
      report.issuedPortfolio.races++;
      if (issuedExact) report.issuedPortfolio.exactHits++;
      if (issuedWinner) report.issuedPortfolio.winnerInFirst++;
      if (issuedPrefix) report.issuedPortfolio.firstSecondPrefix++;
      if (issuedUnordered) report.issuedPortfolio.allThreeUnordered++;
      if (issuedTickets.some(t => t[0] === actual[0])) report.issuedPortfolio.slotCoverage.first++;
      if (issuedTickets.some(t => t[1] === actual[1])) report.issuedPortfolio.slotCoverage.second++;
      if (issuedTickets.some(t => t[2] === actual[2])) report.issuedPortfolio.slotCoverage.third++;
      if (!issuedExact) {
        if (issuedPrefix) {
          report.issuedPortfolio.missTypes.thirdOnly++;
          const pairKey = actual.slice(0,2).join('-');
          const pair = report.issuedMissBreakdownByActualPair[pairKey] || { count: 0, actualThirds: {}, selectedThirds: {} };
          pair.count++;
          pair.actualThirds[actual[2]] = (pair.actualThirds[actual[2]] || 0) + 1;
          for (const ticket of issuedTickets.filter(t => t[0] === actual[0] && t[1] === actual[1])) pair.selectedThirds[ticket[2]] = (pair.selectedThirds[ticket[2]] || 0) + 1;
          report.issuedMissBreakdownByActualPair[pairKey] = pair;
          report.issuedThirdOnlyMisses.push({ date: log.dateISO || log.date || null, venue: log.venue || null, race: log.race || null, actual, selectedThirds: issuedTickets.filter(t => t[0] === actual[0] && t[1] === actual[1]).map(t => t[2]) });
        } else if (issuedWinner) report.issuedPortfolio.missTypes.secondOrOrder++;
        else if (issuedUnordered) report.issuedPortfolio.missTypes.allThreeWrongOrder++;
        else report.issuedPortfolio.missTypes.laneSetMiss++;
      }
    }
    const snapshot = log?.predictionSnapshot?.modelV2Replay;
    if (!snapshot) {
      report.skippedMissingSnapshot++;
      const legacyFeature = log?.featureSnapshot || log?.predictionSnapshot?.featureSnapshot;
      const legacyRanking = log?.predictionSnapshot?.rankedDetails;
      if (legacyFeature && Array.isArray(legacyRanking) && legacyRanking.length) report.legacyPartialSnapshots++;
      continue;
    }
    const modelVersion = String(snapshot.modelVersion || 'unversioned');
    const snapshotVersion = String(snapshot.snapshotVersion || 'unversioned');
    report.modelVersions[modelVersion] = (report.modelVersions[modelVersion] || 0) + 1;
    report.snapshotVersions[snapshotVersion] = (report.snapshotVersions[snapshotVersion] || 0) + 1;
    const replay = replaySnapshot(snapshot);
    if (!replay.ok) { report.skippedInvalidSnapshot++; continue; }
    const tickets = buildProductionPortfolio(replay.result, limit, snapshot.portfolioContext || null);
    const first = replay.result.positionRankings?.first?.map(x => Number(x.lane)) || [];
    const second = replay.result.positionRankings?.second?.map(x => Number(x.lane)) || [];
    const third = replay.result.positionRankings?.third?.map(x => Number(x.lane)) || [];
    const exact = tickets.some(t => t.join('-') === actual.join('-'));
    const winner = tickets.some(t => t[0] === actual[0]);
    const prefix = tickets.some(t => t[0] === actual[0] && t[1] === actual[1]);
    const unordered = tickets.some(t => t.length === 3 && t.every(x => actual.includes(x)));
    report.replayable++;
    if (exact) report.exactHits++;
    if (winner) report.winnerInFirst++;
    if (prefix) report.firstSecondPrefix++;
    if (unordered) report.allThreeUnordered++;
    if (first.includes(actual[0])) report.positionCoverage.first++;
    if (second.includes(actual[1])) report.positionCoverage.second++;
    if (third.includes(actual[2])) report.positionCoverage.third++;
    const missType = exact ? 'exact' : prefix ? 'thirdOnly' : winner ? 'secondOrOrder' : unordered ? 'allThreeWrongOrder' : 'laneSetMiss';
    if (missType === 'thirdOnly') {
      const pairKey = actual.slice(0,2).join('-');
      const pair = report.missBreakdownByActualPair[pairKey] || { count: 0, actualThirds: {}, selectedThirds: {} };
      pair.count++;
      pair.actualThirds[actual[2]] = (pair.actualThirds[actual[2]] || 0) + 1;
      for (const ticket of tickets.filter(t => t[0] === actual[0] && t[1] === actual[1])) pair.selectedThirds[ticket[2]] = (pair.selectedThirds[ticket[2]] || 0) + 1;
      report.missBreakdownByActualPair[pairKey] = pair;
      report.thirdOnlyMisses.push({ date: log.dateISO || log.date || null, venue: log.venue || null, race: log.race || null, actual, selectedThirds: tickets.filter(t => t[0] === actual[0] && t[1] === actual[1]).map(t => t[2]) });
    }
    report.races.push({
      date: log.dateISO || log.date || null,
      venue: log.venue || null,
      race: log.race || null,
      actual,
      topTicket: tickets[0] || null,
      exact,
      winnerInFirst: winner,
      firstSecondPrefix: prefix,
      allThreeUnordered: unordered,
      issuedTicketCount: issuedTickets.length,
      issuedExact,
      issuedWinnerInFirst: issuedWinner,
      issuedFirstSecondPrefix: issuedPrefix,
      issuedAllThreeUnordered: issuedUnordered
    });
  }
  const n = report.replayable;
  if (n === 0 && report.totalUniqueRaces > 0) {
    report.replayabilityNote = '保存済み履歴にV2再現用の6艇入力スナップショットがありません。旧形式の展示・モーター・順位情報は一部残っていますが、選手成績・元入力・実進入を完全復元できないため、V2再現成績には混ぜません。新しい予想からV2入力を保存し、結果確定後に時系列で検証します。';
  }
  const issuedN = report.issuedPortfolio.races;
  for (const [pairKey, pairStats] of Object.entries(report.issuedPairPerformance)) {
    const missStats = report.issuedMissBreakdownByActualPair[pairKey];
    pairStats.thirdOnlyMisses = missStats?.count || 0;
    pairStats.prefixCoverageRate = +(pairStats.prefixCovered / pairStats.races * 100).toFixed(1);
    pairStats.exactHitRate = +(pairStats.exactHits / pairStats.races * 100).toFixed(1);
    pairStats.thirdOnlyMissRateOfPrefix = pairStats.prefixCovered
      ? +(pairStats.thirdOnlyMisses / pairStats.prefixCovered * 100).toFixed(1)
      : null;
  }
  report.issuedPortfolio.rates = issuedN ? {
    exactHitRate: +(report.issuedPortfolio.exactHits / issuedN * 100).toFixed(1),
    winnerInFirstRate: +(report.issuedPortfolio.winnerInFirst / issuedN * 100).toFixed(1),
    firstSecondPrefixRate: +(report.issuedPortfolio.firstSecondPrefix / issuedN * 100).toFixed(1),
    allThreeUnorderedRate: +(report.issuedPortfolio.allThreeUnordered / issuedN * 100).toFixed(1),
    slotCoverage: Object.fromEntries(Object.entries(report.issuedPortfolio.slotCoverage).map(([k,v]) => [k, +(v / issuedN * 100).toFixed(1)])),
    missTypes: report.issuedPortfolio.missTypes
  } : null;
  report.rates = n ? {
    exactHitRate: +(report.exactHits / n * 100).toFixed(1),
    winnerInFirstRate: +(report.winnerInFirst / n * 100).toFixed(1),
    firstSecondPrefixRate: +(report.firstSecondPrefix / n * 100).toFixed(1),
    allThreeUnorderedRate: +(report.allThreeUnordered / n * 100).toFixed(1),
    positionCoverage: Object.fromEntries(Object.entries(report.positionCoverage).map(([k, v]) => [k, +(v / n * 100).toFixed(1)]))
  } : null;
  return report;
}

if (require.main === module) {
  const input = process.argv[2];
  const limitArg = process.argv.find(x => x.startsWith('--limit='));
  const limit = limitArg ? Math.max(1, Math.min(120, Number(limitArg.split('=')[1]) || 10)) : 10;
  if (!input) {
    console.error('使い方: node scripts/replay-v2.cjs <BOAT_AIバックアップ.json> [--limit=10]');
    process.exitCode = 2;
  } else {
    try {
      const backup = JSON.parse(fs.readFileSync(path.resolve(input), 'utf8'));
      if (backup?.format !== 'BOAT_AI_BACKUP' || backup?.version !== 1 || !Array.isArray(backup?.data?.boatLogs)) {
        throw new Error('BOAT AIバックアップ形式ではありません。');
      }
      console.log(JSON.stringify(scoreReplayRecords(backup.data.boatLogs, limit), null, 2));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}

module.exports = { actualLanes, dedupeLogs, scoreReplayRecords };
