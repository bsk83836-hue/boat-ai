const test = require('node:test');
const assert = require('node:assert/strict');
const { analyze, buildAttackEvidence, upsetScenarioAdjust, buildProductionPortfolio, selectRecommendedFive } = require('../boat-ai-engine-v2.js');

function fixture(){
  const rows=[
    {lane:1,course:1,start:0.18,exhibition:6.82,motor2:28,national:6.2,local:6.0,registration:'A'},
    {lane:2,course:2,start:0.14,exhibition:6.79,motor2:34,national:6.4,local:6.1,registration:'B'},
    {lane:3,course:3,start:0.08,exhibition:6.75,motor2:36,national:6.1,local:6.0,registration:'C'},
    {lane:4,course:4,start:0.13,exhibition:6.78,motor2:30,national:5.8,local:5.9,registration:'D'},
    {lane:5,course:5,start:0.16,exhibition:6.84,motor2:25,national:5.5,local:5.6,registration:'E'},
    {lane:6,course:6,start:0.17,exhibition:6.86,motor2:22,national:5.2,local:5.4,registration:'F'}
  ];
  const playerStatsCache={A:{winRate:.18,top2Rate:.42,top3Rate:.55,courseWinRate:.14,courseTop2Rate:.42,courseTop3Rate:.48,courseStarts:12},B:{winRate:.21,top2Rate:.54,top3Rate:.62,courseWinRate:.23,courseTop2Rate:.55,courseTop3Rate:.65,courseStarts:14},C:{winRate:.16,top2Rate:.46,top3Rate:.58,courseWinRate:.25,courseTop2Rate:.60,courseTop3Rate:.70,courseStarts:10},D:{winRate:.13,top2Rate:.40,top3Rate:.50,courseWinRate:.12,courseTop2Rate:.42,courseTop3Rate:.52,courseStarts:9}};
  return {rows,score:rows.map(r=>({lane:r.lane,score:5})),playerStatsCache};
}

test('attack candidate requires at least two independent evidence signals',()=>{
  const rows=fixture().rows;
  const median=.14;
  const weak={...rows[3],composite:30,start:0.10,exhibition:7.20,motor2:10};
  const inside={composite:80};
  const boats=rows.map((r,i)=>({...r,composite:i===3?30:60,...(i===3?{exhibition:7.20,motor2:10}:{})}));
  const evidence=buildAttackEvidence(weak,inside,median,boats);
  assert.equal(evidence.eligible,false);
  assert.equal(evidence.confidence,'low');
  assert.ok(evidence.signals.includes('early_start'));
});

test('attack evidence is graded by independent start, exhibition, motor and relative signals',()=>{
  const rows=fixture().rows.map((r,i)=>({...r,composite:i===2?78:50}));
  const evidence=buildAttackEvidence(rows[2],{composite:80},.14,rows);
  assert.ok(evidence.count>=3);
  assert.equal(evidence.eligible,true);
  assert.ok(['medium','high'].includes(evidence.confidence));
});

test('outer and center scenario adjustments require multiple inside-risk signals for full activation',()=>{
  assert.equal(upsetScenarioAdjust(1,0),0);
  assert.equal(upsetScenarioAdjust(3,0),0);
  assert.equal(upsetScenarioAdjust(5,0),0);
  assert.equal(upsetScenarioAdjust(1,1),-5);
  assert.equal(upsetScenarioAdjust(3,1),3);
  assert.equal(upsetScenarioAdjust(5,1),1);
  assert.equal(upsetScenarioAdjust(1,2),-13);
  assert.equal(upsetScenarioAdjust(3,2),10);
  assert.equal(upsetScenarioAdjust(5,2),6);
});

test('V2.1 produces role-diversified tickets without exceeding ten or duplicating tickets',()=>{
  const model=analyze(fixture());
  assert.equal(model.version,'2.1.0');
  const tickets=buildProductionPortfolio(model,10);
  assert.ok(tickets.length>0&&tickets.length<=10);
  assert.equal(new Set(tickets.map(t=>t.join('-'))).size,tickets.length);
  assert.ok(tickets.every(t=>t.length===3&&new Set(t).size===3&&t.every(x=>x>=1&&x<=6)));
  assert.deepEqual(Object.keys(model.positionRankings),['first','second','third']);
});

test('recommended five selection balances finishing-position coverage within a bounded score gap',()=>{
  const model={scoreTicket:(t)=>({ '1-2-3':100,'1-3-2':99,'2-1-3':98,'3-1-2':97,'4-1-2':94,'5-1-2':80 }[t.join('-')]||70)};
  const picked=selectRecommendedFive([[1,2,3],[1,3,2],[2,1,3],[3,1,2],[4,1,2],[5,1,2]],model,'escape');
  assert.equal(picked.length,5);
  assert.ok(picked.some(t=>t[0]===1));
  assert.ok(picked.some(t=>t[0]===2));
  assert.ok(picked.some(t=>t[0]===3));
  assert.ok(!picked.some(t=>t[0]===5),'a candidate more than eight score points below the best is not forced into the recommended five');
});
