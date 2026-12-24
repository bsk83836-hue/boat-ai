const test = require('node:test');
const assert = require('node:assert/strict');
const { analyze, replaySnapshot, buildLearningDiagnostics, buildFirstPlaceCandidates, filterQualifiedFirstPlaceLanes, buildDiversifiedTicketPortfolio, buildAttackCoverageTicket, isAttackCoverageTicketWorthKeeping, getEscapeInsideBonus, buildPairThirdDiagnostics, buildPairThirdPrior, buildProductionPortfolio } = require('../boat-ai-engine-v2.js');

function fixture(){
  const rows = [
    {lane:1,course:1,start:0.18,exhibition:6.82,motor2:28,motor3:42,national:6.2,local:6.0,registration:'A'},
    {lane:2,course:2,start:0.14,exhibition:6.79,motor2:34,motor3:48,national:6.4,local:6.1,registration:'B'},
    {lane:3,course:3,start:0.08,exhibition:6.75,motor2:36,motor3:51,national:6.1,local:6.0,registration:'C'},
    {lane:4,course:4,start:0.13,exhibition:6.78,motor2:30,motor3:45,national:5.8,local:5.9,registration:'D'},
    {lane:5,course:5,start:0.16,exhibition:6.84,motor2:25,motor3:40,national:5.5,local:5.6,registration:'E'},
    {lane:6,course:6,start:'F.03',exhibition:null,motor2:null,motor3:null,national:5.2,local:5.4,registration:'F'}
  ];
  const score=rows.map(r=>({lane:r.lane,score:5}));
  const playerStatsCache={
    A:{winRate:.18,top3Rate:.55,courseWinRate:.14,courseTop3Rate:.48,courseStarts:12},
    B:{winRate:.21,top3Rate:.62,courseWinRate:.23,courseTop3Rate:.65,courseStarts:14},
    C:{winRate:.16,top3Rate:.58,courseWinRate:.25,courseTop3Rate:.70,courseStarts:10},
    D:{winRate:.13,top3Rate:.50,courseWinRate:.12,courseTop3Rate:.52,courseStarts:9}
  };
  return {rows,score,playerStatsCache};
}

test('replays a saved six-boat V2 input snapshot deterministically',()=>{
  const snapshot=fixture();
  snapshot.learningDiagnostics=buildLearningDiagnostics([]);
  const first=replaySnapshot(snapshot);
  const second=replaySnapshot(JSON.parse(JSON.stringify(snapshot)));
  assert.equal(first.ok,true);
  assert.deepEqual(first.result.positionRankings,second.result.positionRankings);
  assert.deepEqual(first.result.allTickets.map(x=>x.ticket),second.result.allTickets.map(x=>x.ticket));
});

test('rejects incomplete replay snapshots instead of guessing missing input',()=>{
  assert.equal(replaySnapshot({rows:[],score:[],playerStatsCache:{}}).ok,false);
  assert.equal(replaySnapshot(null).ok,false);
});

test('missing fields remain missing and unknown course is not replaced by lane',()=>{
  const input=fixture();input.rows[5].course=null;
  const result=analyze(input);
  const boat=result.boats.find(x=>x.lane===6);
  assert.equal(boat.course,null);
  assert.equal(boat.start,null,'F/L display values must not be treated as numeric ST');
  assert.equal(boat.exhibition,null);
  assert.equal(result.coverage.knownCourses,5);
});

test('excludes normalized negative false-start timing from start scoring',()=>{
  const input=fixture();
  input.rows[5].start=-0.03;
  const result=analyze(input);
  const boat=result.boats.find(x=>x.lane===6);
  assert.equal(boat.start,null,'negative normalized F timing must not be treated as a fast start');
  assert.equal(result.coverage.start,5);
});

test('creates all 120 unique valid trifecta combinations',()=>{
  const result=analyze(fixture());
  assert.equal(result.allTickets.length,120);
  assert.equal(new Set(result.allTickets.map(x=>x.ticket.join('-'))).size,120);
  assert.ok(result.allTickets.every(x=>new Set(x.ticket).size===3));
});

test('uses position-specific first-place evidence in ticket ranking',()=>{
  const input=fixture();
  input.playerStatsCache.B={winRate:.95,top3Rate:.50,courseWinRate:.95,courseTop3Rate:.50,courseStarts:20};
  input.playerStatsCache.A={winRate:.05,top3Rate:.50,courseWinRate:.05,courseTop3Rate:.50,courseStarts:20};
  const result=analyze(input);
  assert.ok(result.scoreTicket([2,1,3],'escape')>result.scoreTicket([1,2,3],'escape'));
});

test('does not add a weak center attack boat to first-place candidates',()=>{
  const input=fixture();
  input.rows.find(x=>x.lane===3).course=2;
  input.score.find(x=>x.lane===1).score=50;
  input.score.find(x=>x.lane===2).score=40;
  input.score.find(x=>x.lane===5).score=30;
  input.score.find(x=>x.lane===4).score=-100;
  const attackBoat=input.rows.find(x=>x.lane===4);
  attackBoat.start=0.01;
  attackBoat.exhibition=7.20;
  attackBoat.motor2=10;
  attackBoat.motor3=10;
  attackBoat.national=1;
  attackBoat.local=1;
  input.playerStatsCache.D={winRate:.01,top3Rate:.10,courseWinRate:.01,courseTop3Rate:.10,courseStarts:20};
  const result=analyze(input);
  assert.equal(result.attackScenario,null,'a fast start alone cannot establish a reliable attack candidate');
  const center=result.scenarios.find(x=>x.id==='center');
  assert.ok(!center.order.slice(0,3).some(x=>x.lane===4));
  assert.ok(!center.firstPlaceCandidates.includes(4),'a clearly weak attack boat must not be promoted to first-place candidate');
});

test('promotes a fourth-ranked center attack boat only within eight points of third',()=>{
 const scenario={id:'center',order:[{lane:1,scenarioScore:90},{lane:2,scenarioScore:82},{lane:3,scenarioScore:75},{lane:4,scenarioScore:68}]};
 const attack={lane:4};
 assert.deepEqual(buildFirstPlaceCandidates(scenario,attack),[1,2,3,4]);
 scenario.order[3].scenarioScore=66.9;
 assert.deepEqual(buildFirstPlaceCandidates(scenario,attack),[1,2,3]);
});

test('does not expand non-center scenarios or promote candidates ranked fifth or lower',()=>{
 const attack={lane:4};
 const nonCenter={id:'escape',order:[{lane:1,scenarioScore:90},{lane:2,scenarioScore:80},{lane:3,scenarioScore:70},{lane:4,scenarioScore:69}]};
 assert.deepEqual(buildFirstPlaceCandidates(nonCenter,attack),[1,2,3]);
 const fifth={id:'center',order:[{lane:1,scenarioScore:90},{lane:2,scenarioScore:80},{lane:3,scenarioScore:70},{lane:5,scenarioScore:69},{lane:4,scenarioScore:68}]};
 assert.deepEqual(buildFirstPlaceCandidates(fifth,attack),[1,2,3]);
});
test('recognizes a center start advantage without assuming the race outcome',()=>{
  const result=analyze(fixture());
  assert.equal(result.attackScenario.lane,3);
  assert.equal(result.attackScenario.course,3);
});


test('applies only bounded scenario-priority learning after 20 reviewed samples',()=>{
  const input=fixture();
  input.logs=Array.from({length:20},(_,i)=>({actual:[1,2,3],predictionSnapshot:{},predictionReview:{scenarioResults:[{id:'center',winnerCaught:i<16,top3Overlap:3}]}}));
  const result=analyze(input);
  const center=result.scenarios.find(x=>x.id==='center');
  assert.equal(center.learningAdjustment,1.2);
  assert.equal(result.learning.autoCorrectionEnabled,true);
});

test('replay accepts saved learning diagnostics without needing the full mutable log list',()=>{
  const input=fixture();
  const saved=buildLearningDiagnostics([]);
  input.learningDiagnostics=saved;
  input.logs=[{actual:[1,2,3],predictionSnapshot:{},predictionReview:{scenarioResults:[{id:'center',winnerCaught:true,top3Overlap:3}]}}];
  const result=analyze(input);
  assert.equal(result.learning,saved);
  assert.equal(result.learning.reviewedRaces,0);
});

test('learning diagnostics require at least 20 comparable samples before eligibility',()=>{
  const makeLog=()=>({actual:[1,2,3],predictionSnapshot:{},predictionReview:{scenarioResults:[{id:'center',winnerCaught:true,top3Overlap:3}]}});
  const under=buildLearningDiagnostics(Array.from({length:19},makeLog));
  const enough=buildLearningDiagnostics(Array.from({length:20},makeLog));
  assert.equal(under.scenario.center.eligibleForReview,false);
  assert.equal(enough.scenario.center.eligibleForReview,true);
  assert.equal(enough.autoCorrectionEnabled,true);
});

test('ranks faster start and exhibition higher, and stronger motor higher',()=>{
  const makeInput=()=>{
    const input=fixture();
    input.playerStatsCache={};
    for(const row of input.rows){
      row.start=null;row.exhibition=null;row.motor2=null;
      row.motor3=null;row.national=null;row.local=null;
    }
    return input;
  };
  let input=makeInput();
  input.rows.find(x=>x.lane===1).start=0.20;
  input.rows.find(x=>x.lane===2).start=0.01;
  let result=analyze(input);
  let byLane=Object.fromEntries(result.boats.map(x=>[x.lane,x.formScore]));
  assert.ok(byLane[2]>byLane[1],'faster start must score higher');

  input=makeInput();
  input.rows.find(x=>x.lane===3).exhibition=6.90;
  input.rows.find(x=>x.lane===4).exhibition=6.50;
  result=analyze(input);
  byLane=Object.fromEntries(result.boats.map(x=>[x.lane,x.formScore]));
  assert.ok(byLane[4]>byLane[3],'faster exhibition time must score higher');

  input=makeInput();
  input.rows.find(x=>x.lane===5).motor2=20;
  input.rows.find(x=>x.lane===6).motor2=50;
  result=analyze(input);
  byLane=Object.fromEntries(result.boats.map(x=>[x.lane,x.formScore]));
  assert.ok(byLane[6]>byLane[5],'higher motor rate must score higher');
});

test('keeps a qualified fourth-ranked center attack in the final ticket candidates',()=>{
 const scenario={id:'center',firstPlaceCandidates:[1,2,3,4],order:[{lane:1},{lane:2},{lane:3},{lane:4},{lane:5},{lane:6}]};
 const ticket=buildAttackCoverageTicket(scenario,{lane:4},t=>t[1]*10+t[2]);
 assert.deepEqual(ticket,[4,6,5]);
 assert.equal(buildAttackCoverageTicket({...scenario,id:'escape'},{lane:4},()=>1),null);
 assert.equal(buildAttackCoverageTicket({...scenario,firstPlaceCandidates:[1,2,3]},{lane:4},()=>1),null);
});


test('does not replace a stronger final ticket with a much weaker center coverage ticket',()=>{
 const score=t=>t[0]===4?71.1:77.6;
 assert.equal(isAttackCoverageTicketWorthKeeping([4,1,3],[[6,1,3],[1,2,3]],score,'center',5),false);
 assert.equal(isAttackCoverageTicketWorthKeeping([4,1,3],[[6,1,3],[1,2,3]],score,'center',7),true);
 assert.equal(isAttackCoverageTicketWorthKeeping([4,1,3],[],score,'center',5),true);
});


test('keeps the full inside escape advantage only when no inside-risk signal exists',()=>{
 assert.equal(getEscapeInsideBonus(0),13);
 assert.equal(getEscapeInsideBonus(1),8);
 assert.equal(getEscapeInsideBonus(2),3);
 assert.equal(getEscapeInsideBonus(3),3);
});

test('prioritizes recent and course top-two rates for second place',()=>{
 const input=fixture();
 input.playerStatsCache.B={...input.playerStatsCache.B,top2Rate:.98,courseTop2Rate:.98};
 input.playerStatsCache.C={...input.playerStatsCache.C,top2Rate:.05,courseTop2Rate:.05};
 const result=analyze(input);
 assert.ok(
  result.scoreTicket([1,2,3],'escape')>result.scoreTicket([1,3,2],'escape'),
  'the boat with stronger recent/course top-two rates should be preferred in second'
 );
});

test('second-place ranking responds to top-two rates while third-place ranking remains based on top-three rates',()=>{
 const input=fixture();
 input.playerStatsCache.B={...input.playerStatsCache.B,top2Rate:.05,courseTop2Rate:.05};
 const before=analyze(input);
 input.playerStatsCache.B={...input.playerStatsCache.B,top2Rate:.99,courseTop2Rate:.99};
 const after=analyze(input);
 assert.deepEqual(Object.keys(after.positionRankings),['first','second','third']);
 assert.equal(after.positionRankings.third.length,6);
 assert.notDeepEqual(after.positionRankings.second,before.positionRankings.second,'2着順位 should respond to 2連対率');
 assert.deepEqual(after.positionRankings.third,before.positionRankings.third,'3着順位 should not change when only 2連対率 changes');
});

test('filters first-place coverage candidates by score proximity to the tenth primary ticket',()=>{
 const primary=[[1,2,3],[1,3,2],[2,1,3],[3,1,2],[4,1,2],[5,1,2],[6,1,2],[1,4,2],[2,3,1],[1,5,2],[4,2,1],[5,2,1]];
 const score=t=>({1:100,2:99,3:97,4:96,5:94,6:80}[t[0]]||0);
 assert.deepEqual(filterQualifiedFirstPlaceLanes(primary,[1,2,3,4,5,6],score,4),[1,2,3,4]);
 assert.deepEqual(filterQualifiedFirstPlaceLanes(primary,[1,2,3,4,5,6],score,10),[1,2,3,4,5]);
});
test('reserves first-place coverage for each qualified lane before scenario diversification',()=>{
 const primary=[[1,2,3],[1,3,2],[2,1,3],[3,1,2],[4,1,2],[5,1,2]];
 const scenarios=[
  [[1,4,5],[1,5,4]],
  [[1,3,4],[3,1,4]],
  [[2,4,6],[4,2,6]],
  [[1,2,4],[4,1,2]]
 ];
 const tickets=buildDiversifiedTicketPortfolio(primary,[1,2,3,4],scenarios,10);
 assert.equal(tickets.length,10);
 assert.ok([1,2,3,4].every(lane=>tickets.some(ticket=>ticket[0]===lane)),
  'each of the four qualified first-place lanes should retain at least one ticket');
 assert.deepEqual(tickets.slice(0,2),primary.slice(0,2),'the two strongest overall tickets stay first');
 assert.equal(new Set(tickets.map(ticket=>ticket.join('-'))).size,10);
 assert.ok(tickets.every(ticket=>ticket.length===3&&new Set(ticket).size===3));
});

test('ticket portfolio skips invalid candidates and respects the ten-ticket cap',()=>{
 const tickets=buildDiversifiedTicketPortfolio([[1,1,2],[1,2,3],[7,2,3]], [1,7], [[[2,3,4]]], 20);
 assert.deepEqual(tickets,[[1,2,3],[2,3,4]]);
});

test('reserves role-ranked third-place candidates before scenario tickets',()=>{
 const primary=[[1,2,3],[2,1,3],[1,2,4],[2,1,5],[1,3,6],[2,3,6],[3,1,2],[4,1,2]];
 const scenarios=[[[1,4,5]],[[2,4,6]],[[3,5,6]]];
 const tickets=buildDiversifiedTicketPortfolio(primary,[1,2],scenarios,10,[4,5]);
 assert.ok(tickets.some(t=>t[2]===4),'third-place candidate 4 should be covered');
 assert.ok(tickets.some(t=>t[2]===5),'third-place candidate 5 should be covered');
 assert.equal(tickets.length,10);
 assert.equal(new Set(tickets.map(t=>t.join('-'))).size,10);
});


const { scoreReplayRecords, dedupeLogs } = require('../scripts/replay-v2.cjs');

test('historical replay report skips old logs without saved V2 inputs and deduplicates races',()=>{
  const logs=[
    {id:1,dateISO:'2026-12-01',venue:'戸田',race:1,actual:[1,2,3]},
    {id:2,dateISO:'2026-12-01',venue:'戸田',race:1,actual:[1,2,3],tickets:[[1,2,3],[1,3,2]],featureSnapshot:{exhibition:[]},predictionSnapshot:{rankedDetails:[{lane:1,score:5}]}},
    {id:3,dateISO:'2026-12-01',venue:'大村',race:1,actual:[1,2,3],tickets:[[1,2,3]]}
  ];
  assert.equal(dedupeLogs(logs).length,2);
  const report=scoreReplayRecords(logs);
  assert.equal(report.totalUniqueRaces,2);
  assert.equal(report.skippedMissingSnapshot,2);
  assert.equal(report.legacyPartialSnapshots,1);
  assert.ok(report.replayabilityNote.includes('V2再現用'));
  assert.equal(report.replayable,0);
  assert.equal(report.rates,null);
  assert.equal(report.issuedPortfolio.races,2);
  assert.equal(report.issuedPortfolio.exactHits,2);
  assert.equal(report.issuedPortfolio.rates.exactHitRate,100);
});

test('historical replay report scores a saved snapshot against its actual finish',()=>{
  const snapshot=fixture();
  snapshot.learningDiagnostics=buildLearningDiagnostics([]);
  const { replaySnapshot }=require('../boat-ai-engine-v2.js');
  const first=replaySnapshot(snapshot).result.allTickets[0].ticket;
  const log={
    id:1,dateISO:'2026-12-02',venue:'三国',race:2,
    predictionSnapshot:{modelV2Replay:snapshot},
    tickets:[first],
    actualResultSnapshot:{finish:first.map((lane,i)=>({place:i+1,lane}))}
  };
  const report=scoreReplayRecords([log],10);
  assert.equal(report.replayable,1);
  assert.equal(report.exactHits,1);
  assert.equal(report.winnerInFirst,1);
  assert.equal(report.firstSecondPrefix,1);
  assert.equal(report.allThreeUnordered,1);
  assert.equal(report.rates.exactHitRate,100);
  assert.equal(report.issuedPortfolio.races,1);
  assert.equal(report.issuedPortfolio.exactHits,1);
  assert.equal(report.issuedPortfolio.rates.exactHitRate,100);
});


test('classifies issued ticket misses by the first incorrect finishing position',()=>{
  const make=(id,tickets)=>({
    id,dateISO:'2026-12-03',venue:'戸田',race:id,
    tickets,actual:[1,2,3]
  });
  const report=scoreReplayRecords([
    make(1,[[1,2,4]]),
    make(2,[[1,4,3]]),
    make(3,[[2,1,3]]),
    make(4,[[3,5,6]])
  ]);
  assert.equal(report.issuedPortfolio.races,4);
  assert.deepEqual(report.issuedPortfolio.missTypes,{
    thirdOnly:1,secondOrOrder:1,allThreeWrongOrder:1,laneSetMiss:1
  });
  assert.deepEqual(report.issuedPortfolio.slotCoverage,{
    first:2,second:1,third:2
  });
});


test('replay report records third-place misses by exact first-second pair',()=>{
  const snapshot=fixture();
  snapshot.learningDiagnostics=buildLearningDiagnostics([]);
  const { replaySnapshot, buildProductionPortfolio }=require('../boat-ai-engine-v2.js');
  const result=replaySnapshot(snapshot).result;
  const topTen=buildProductionPortfolio(result,10);
  const pair=topTen.slice(0,1)[0].slice(0,2);
  const selected=topTen.filter(t=>t[0]===pair[0]&&t[1]===pair[1]);
  assert.ok(selected.length>=1);
  const actualThird=[1,2,3,4,5,6].find(x=>x!==pair[0]&&x!==pair[1]&&!selected.some(t=>t[2]===x));
  assert.ok(actualThird);
  const actual=[pair[0],pair[1],actualThird];
  const log={
    id:1,dateISO:'2026-12-04',venue:'戸田',race:1,
    predictionSnapshot:{modelV2Replay:snapshot},
    actual
  };
  const report=scoreReplayRecords([log],10);
  assert.equal(report.thirdOnlyMisses.length,1);
  assert.ok(Object.keys(report.missBreakdownByActualPair).length>0);
  assert.ok(report.missBreakdownByActualPair[actual.slice(0,2).join('-')].count>=1);
  assert.ok(report.thirdOnlyMisses[0].selectedThirds.length>=1);
});


test('issued historical tickets retain third-place misses grouped by exact first-second pair',()=>{
  const report=scoreReplayRecords([{
    id:1,dateISO:'2026-12-05',venue:'戸田',race:2,
    actual:[1,2,3],
    tickets:[[1,2,4],[1,2,5],[1,3,2]]
  }],10);
  assert.equal(report.issuedPortfolio.missTypes.thirdOnly,1);
  assert.equal(report.issuedThirdOnlyMisses.length,1);
  assert.equal(report.issuedMissBreakdownByActualPair['1-2'].count,1);
  assert.deepEqual(report.issuedMissBreakdownByActualPair['1-2'].actualThirds,{3:1});
  assert.deepEqual(report.issuedMissBreakdownByActualPair['1-2'].selectedThirds,{4:1,5:1});
});


test('issued pair performance includes every observed actual first-second pair',()=>{
  const report=scoreReplayRecords([
    {id:1,dateISO:'2026-12-06',venue:'戸田',race:1,actual:[1,3,4],tickets:[[1,3,4],[1,3,2]]},
    {id:2,dateISO:'2026-12-06',venue:'戸田',race:2,actual:[1,3,6],tickets:[[1,3,2],[1,3,5]]},
    {id:3,dateISO:'2026-12-06',venue:'戸田',race:3,actual:[1,4,5],tickets:[[1,4,5]]}
  ],10);
  const p=report.issuedPairPerformance['1-3'];
  assert.equal(p.races,2);
  assert.equal(p.prefixCovered,2);
  assert.equal(p.exactHits,1);
  assert.equal(p.exactHitRate,50);
  assert.equal(p.thirdOnlyMisses,1);
  assert.equal(p.thirdOnlyMissRateOfPrefix,50);
  assert.deepEqual(p.actualThirds,{4:1,6:1});
  assert.deepEqual(p.selectedThirds,{2:2,4:1,5:1});
  assert.equal(report.issuedPairPerformance['1-4'].exactHitRate,100);
});

test('builds pair-conditioned third-place diagnostics without changing scores',()=>{
 const logs=[
  {actual:[1,3,4],tickets:[[1,3,4],[1,3,2],[1,3,2]]},
  {actual:[1,3,6],tickets:[[1,3,2],[1,3,5]]},
  {actual:[1,4,5],tickets:[[1,4,5]]}
 ];
 const before=analyze(fixture()).positionRankings.third;
 const pairs=buildPairThirdDiagnostics(logs);
 assert.equal(pairs['1-3'].samples,2);
 assert.deepEqual(pairs['1-3'].actualThirds,{4:1,6:1});
 assert.deepEqual(pairs['1-3'].selectedThirds,{2:3,4:1,5:1});
 assert.deepEqual(pairs['1-3'].selectedThirdRaceCounts,{2:2,4:1,5:1});
 assert.equal(pairs['1-3'].eligibleForReview,false);
 assert.equal(pairs['1-4'].exactHits,1);
 assert.deepEqual(analyze(fixture()).positionRankings.third,before);
});

test('pair-conditioned third-place diagnostics require twenty samples for review eligibility',()=>{
 const logs=Array.from({length:20},(_,i)=>({actual:[1,3,[2,4,5,6][i%4]],tickets:[[1,3,2]]}));
 const pairs=buildPairThirdDiagnostics(logs);
 assert.equal(pairs['1-3'].samples,20);
 assert.equal(pairs['1-3'].eligibleForReview,true);
 assert.deepEqual(pairs['1-3'].actualThirdRates,{'2':0.25,'4':0.25,'5':0.25,'6':0.25});
});

test('pair diagnostics sort official finish rows by place and count selected lanes once per race',()=>{
 const pairs=buildPairThirdDiagnostics([{
  actualResultSnapshot:{finish:[
   {place:3,lane:6},{place:1,lane:2},{place:2,lane:4}
  ]},
  tickets:[[2,4,6],[2,4,6],[2,4,5]]
 }]);
 assert.equal(pairs['2-4'].samples,1);
 assert.deepEqual(pairs['2-4'].actualThirds,{6:1});
 assert.deepEqual(pairs['2-4'].selectedThirds,{5:1,6:2});
 assert.deepEqual(pairs['2-4'].selectedThirdRaceCounts,{5:1,6:1});
 assert.equal(pairs['2-4'].prefixCovered,1);
 assert.equal(pairs['2-4'].exactHits,1);
});

test('pair third-place priors use only earlier dates and deduplicate each race',()=>{
 const logs=[
  {id:1,dateISO:'2026-12-01',venue:'戸田',race:1,actual:[1,3,4],tickets:[[1,3,4],[1,3,4]]},
  {id:2,dateISO:'2026-12-01',venue:'戸田',race:1,actual:[1,3,6],tickets:[[1,3,6]]},
  {id:3,dateISO:'2026-12-02',venue:'戸田',race:2,actual:[1,3,6],tickets:[[1,3,2],[1,3,5]]},
  {id:4,dateISO:'2026-12-03',venue:'戸田',race:3,actual:[1,3,2],tickets:[[1,3,2]]},
  {id:5,dateISO:'2026-12-04',venue:'戸田',race:4,actual:[1,3,5],tickets:[[1,3,5]]}
 ];
 const prior=buildPairThirdPrior(logs,'2026-12-03',2);
 assert.equal(prior.available,true);
 assert.equal(prior.cutoff,'strictly_before_target_date');
 assert.equal(prior.priorRaces,2);
 assert.equal(prior.pairs['1-3'].samples,2);
 assert.deepEqual(prior.pairs['1-3'].actualThirds,{6:2});
 assert.deepEqual(prior.pairs['1-3'].selectedThirdRaceCounts,{2:1,5:1,6:1});
 assert.equal(prior.pairs['1-3'].eligibleForReview,true);
 assert.deepEqual(prior.pairs['1-3'].actualThirdRates,{'6':1});
 assert.equal(buildPairThirdPrior(logs,'invalid').available,false);
});

test('analysis attaches past-only priors and snapshot replay preserves them without raw logs',()=>{
 const logs=[{id:1,dateISO:'2026-12-01',venue:'戸田',race:1,actual:[1,3,4],tickets:[[1,3,4]]}];
 const live=analyze({...fixture(),logs,raceDate:'2026-12-02'});
 assert.equal(live.learning.pairThirdPrior.pairs['1-3'].samples,1);
 const replay=replaySnapshot({...fixture(),raceDate:'2026-12-02',learningDiagnostics:live.learning});
 assert.equal(replay.ok,true);
 assert.equal(replay.result.learning.pairThirdPrior.pairs['1-3'].samples,1);
});

test('production replay portfolio matches the app diversification rules and stays within ten valid tickets',()=>{
 const model=analyze(fixture());
 const a=buildProductionPortfolio(model,10),b=buildProductionPortfolio(model,10);
 assert.deepEqual(a,b,'portfolio construction must be deterministic');
 assert.ok(a.length>0&&a.length<=10);
 for(const ticket of a){
  assert.equal(ticket.length,3);
  assert.equal(new Set(ticket).size,3);
  assert.ok(ticket.every(lane=>Number.isInteger(lane)&&lane>=1&&lane<=6));
 }
 const firstCandidates=model.scenarios.find(x=>x.id===model.preferredScenarioId).firstPlaceCandidates;
 for(const lane of firstCandidates){
  assert.ok(a.some(ticket=>ticket[0]===lane)||a.length===10,
   'the portfolio builder should reserve first-place coverage where the cap allows');
 }
});

test('production replay honors the exact saved scenario order from the prediction',()=>{
 const model=analyze(fixture());
 const scenarios=model.scenarios.map(sc=>({
  id:sc.id,strength:sc.strength,
  firstPlaceCandidates:(sc.firstPlaceCandidates||[]).slice(),
  order:sc.order.map(x=>({lane:x.lane,scenarioScore:x.scenarioScore,score:x.score}))
 }));
 const primaryIndex=scenarios.findIndex(sc=>sc.id===model.preferredScenarioId);
 assert.ok(primaryIndex>=0);
 const alteredPrimary={...scenarios[primaryIndex],order:scenarios[primaryIndex].order.slice().reverse()};
 const reordered=[alteredPrimary,...scenarios.filter((_,i)=>i!==primaryIndex)];
 const context={scenarioSet:reordered,attackScenario:model.attackScenario||null};
 const actual=buildProductionPortfolio(model,10,context);
 const repeated=buildProductionPortfolio(model,10,context);
 assert.deepEqual(actual,repeated,'saved scenario context must replay deterministically');
 assert.ok(actual.length>0&&actual.length<=10);
 assert.notDeepEqual(actual,buildProductionPortfolio(model,10),
  'saved production scenario order must override the engine default order');
});


test('historical replay report exposes model and snapshot version counts', () => {
  const logs = [{id:1,dateISO:'2026-12-01',venue:'戸田',race:1,actual:[1,2,3],tickets:[[1,2,3]],predictionSnapshot:{modelV2Replay:{rows:[],score:[],playerStatsCache:{},modelVersion:'2.0.0',snapshotVersion:1}}}];
  const report = scoreReplayRecords(logs);
  assert.deepEqual(report.modelVersions, {'2.0.0':1});
  assert.deepEqual(report.snapshotVersions, {'1':1});
});
