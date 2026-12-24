#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

function validLanes(lanes) {
  return Array.isArray(lanes) && lanes.length === 3 &&
    lanes.every(lane => Number.isInteger(lane) && lane >= 1 && lane <= 6) &&
    new Set(lanes).size === 3;
}

function actualLanes(log) {
  const finish = log?.actualResultSnapshot?.finish;
  if (Array.isArray(finish) && finish.length >= 3) {
    const ordered = finish.slice().sort((a, b) => Number(a.place) - Number(b.place));
    const lanes = ordered.slice(0, 3).map(row => Number(row.lane));
    if (validLanes(lanes)) return lanes;
  }
  const lanes = Array.isArray(log?.actual) ? log.actual.slice(0, 3).map(Number) : [];
  return validLanes(lanes) ? lanes : null;
}

function normalizeTickets(log) {
  return (Array.isArray(log?.tickets) ? log.tickets : []).map(ticket => {
    const value = Array.isArray(ticket) ? ticket :
      (ticket?.combo || ticket?.ticket || ticket?.lanes || []);
    const lanes = typeof value === 'string'
      ? value.split('').map(Number)
      : Array.isArray(value) ? value.map(Number) : [];
    return lanes.length >= 3 && validLanes(lanes.slice(0, 3)) ? lanes.slice(0, 3) : null;
  }).filter(Boolean);
}

function dedupe(logs) {
  const map = new Map();
  for (const log of Array.isArray(logs) ? logs : []) {
    const date = String(log?.dateISO || log?.date || '').slice(0, 10);
    if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(date) || !log?.venue || !log?.race) continue;
    const key = [date, log.venue, log.race].join('|');
    const old = map.get(key);
    if (!old || Number(log?.id || 0) > Number(old?.id || 0)) map.set(key, log);
  }
  return [...map.values()].map(log => ({ log, actual: actualLanes(log) }))
    .filter(row => row.actual);
}

function featureRanks(log) {
  const feature = log?.featureSnapshot || log?.predictionSnapshot?.featureSnapshot || {};
  const exhibition = new Map();
  const motor = new Map();
  const starts = new Map();
  const setValues = (target, rows, field) => {
    for (const row of Array.isArray(rows) ? rows : []) {
      const lane = Number(row?.lane), value = Number(row?.[field]);
      if (Number.isInteger(lane) && lane >= 1 && lane <= 6 &&
          row?.[field] !== null && row?.[field] !== undefined && row?.[field] !== '' &&
          Number.isFinite(value)) target.set(lane, value);
    }
  };
  setValues(exhibition, feature.exhibition, 'time');
  setValues(motor, feature.motor, 'two');
  setValues(starts, feature.startTimes, 'start');
  const details = Array.isArray(log?.predictionSnapshot?.rankedDetails)
    ? log.predictionSnapshot.rankedDetails : [];
  const model = new Map();
  details.forEach((row, index) => {
    const lane = Number(row?.lane);
    if (Number.isInteger(lane) && lane >= 1 && lane <= 6) model.set(lane, index + 1);
  });
  const rank = (map, lane, lowerIsBetter) => {
    if (!map.has(lane)) return null;
    const value = map.get(lane);
    return 1 + [...map.values()].filter(other => lowerIsBetter ? other < value : other > value).length;
  };
  return {
    exhibition: lane => rank(exhibition, lane, true),
    motor: lane => rank(motor, lane, false),
    start: lane => rank(starts, lane, true),
    model: lane => model.get(lane) ?? null
  };
}

function classify(tickets, actual) {
  if (tickets.some(ticket => ticket.every((lane, index) => lane === actual[index]))) return 'exact';
  if (tickets.some(ticket => ticket[0] === actual[0] && ticket[1] === actual[1])) return 'third_only';
  if (tickets.some(ticket => ticket[0] === actual[0])) return 'second_miss';
  if (tickets.some(ticket => new Set(ticket).size === 3 && ticket.every(lane => actual.includes(lane)))) {
    return 'order_miss_winner_not_first';
  }
  return 'lane_set_miss';
}

function summarize(rows) {
  const result = {};
  for (const feature of ['exhibition', 'motor', 'start', 'model']) {
    const values = rows.map(row => row?.[feature]).filter(value => typeof value === 'number' && Number.isFinite(value));
    result[feature] = {
      available: values.length,
      top2: values.filter(rank => rank <= 2).length,
      top2Rate: values.length ? Number((values.filter(rank => rank <= 2).length / values.length * 100).toFixed(1)) : null,
      medianRank: values.length ? values.slice().sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)] : null
    };
  }
  return result;
}

function analyzeMissPatterns(logs) {
  const groups = {};
  const examples = [];
  for (const { log, actual } of dedupe(logs)) {
    const tickets = normalizeTickets(log);
    if (!tickets.length) continue;
    const category = classify(tickets, actual);
    if (!groups[category]) groups[category] = { races: 0, actual1: [], actual2: [], actual3: [] };
    const group = groups[category];
    group.races += 1;
    const ranks = featureRanks(log);
    for (let position = 1; position <= 3; position += 1) {
      const lane = actual[position - 1];
      group['actual' + position].push({
        exhibition: ranks.exhibition(lane),
        motor: ranks.motor(lane),
        start: ranks.start(lane),
        model: ranks.model(lane)
      });
    }
    if (category !== 'exact' && examples.length < 100) {
      examples.push({
        date: String(log.dateISO || log.date).slice(0, 10),
        venue: log.venue,
        race: log.race,
        category,
        actual,
        tickets,
        actual2Evidence: group.actual2[group.actual2.length - 1],
        actual3Evidence: group.actual3[group.actual3.length - 1]
      });
    }
  }
  const report = {};
  for (const [category, group] of Object.entries(groups)) {
    report[category] = {
      races: group.races,
      actual1: summarize(group.actual1),
      actual2: summarize(group.actual2),
      actual3: summarize(group.actual3)
    };
  }
  return {
    scope: 'Historical miss diagnostics only; feature ranks are descriptive and do not change production picks or scores.',
    uniqueRaces: Object.values(groups).reduce((sum, group) => sum + group.races, 0),
    groups: report,
    missExamples: examples
  };
}

if (require.main === module) {
  const input = process.argv[2];
  if (!input) {
    console.error('使い方: node scripts/miss-pattern-diagnostics.cjs <BOAT_AIバックアップ.json>');
    process.exitCode = 2;
  } else {
    try {
      const backup = JSON.parse(fs.readFileSync(path.resolve(input), 'utf8'));
      const logs = backup?.data?.boatLogs;
      if (!Array.isArray(logs)) throw new Error('data.boatLogs がありません。');
      console.log(JSON.stringify(analyzeMissPatterns(logs), null, 2));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}

module.exports = { actualLanes, normalizeTickets, dedupe, featureRanks, classify, analyzeMissPatterns };
