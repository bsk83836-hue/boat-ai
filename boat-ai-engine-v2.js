/* BOAT AI model v2: explainable, data-aware relative ranking.
 * No synthetic values, no probability claims, and no writes to user storage.
 */
(function(root){
 'use strict';
 const FEATURES = {
  start:{weight:0.13,high:false},
  exhibition:{weight:0.14,high:false},
  motor2:{weight:0.10,high:true},
  motor3:{weight:0.05,high:true},
  national:{weight:0.08,high:true},
  local:{weight:0.06,high:true},
  recentWin:{weight:0.10,high:true},
  recentTop3:{weight:0.12,high:true},
  courseWin:{weight:0.10,high:true},
  courseTop3:{weight:0.12,high:true}
 };
 const num=v=>{
  if(v===null||v===undefined||v===''||typeof v==='boolean')return null;
  const n=Number(v);return Number.isFinite(n)?n:null;
 };
 const validCourse=v=>{const n=num(v);return Number.isInteger(n)&&n>=1&&n<=6?n:null;};
 function getEscapeInsideBonus(riskSignals){
  const signals=Math.max(0,Number(riskSignals)||0);
  return signals>=2?3:signals===1?8:13;
 }
 function filterQualifiedFirstPlaceLanes(primaryTickets,firstPlaceLanes,scoreTicket,maxLoss=4){
  if(!Array.isArray(primaryTickets)||!Array.isArray(firstPlaceLanes)||typeof scoreTicket!=='function')return [];
  const baseline=primaryTickets[Math.min(9,primaryTickets.length-1)];
  if(!baseline)return [];
  const baselineScore=Number(scoreTicket(baseline));
  if(!Number.isFinite(baselineScore))return [];
  const allowedLoss=Math.max(0,num(maxLoss)??4);
  return firstPlaceLanes.filter(lane=>{
   const candidate=primaryTickets.find(t=>Array.isArray(t)&&Number(t[0])===Number(lane));
   if(!candidate)return false;
   const score=Number(scoreTicket(candidate));
   return Number.isFinite(score)&&score>=baselineScore-allowedLoss;
  });
 }
 function buildDiversifiedTicketPortfolio(primaryTickets,firstPlaceLanes,scenarioTicketLists,limit=10,thirdPlaceLanes=[]){
  const cap=Math.max(1,Math.min(10,Math.floor(Number(limit)||10)));
  const primary=Array.isArray(primaryTickets)?primaryTickets:[];
  const scenarios=Array.isArray(scenarioTicketLists)?scenarioTicketLists:[];
  const out=[],seen=new Set();
  const add=t=>{
   if(out.length>=cap||!Array.isArray(t)||t.length!==3)return;
   const ticket=t.map(Number);
   if(ticket.some(n=>!Number.isInteger(n)||n<1||n>6)||new Set(ticket).size!==3)return;
   const key=ticket.join('-');
   if(seen.has(key))return;
   seen.add(key);out.push(ticket);
  };
  // Keep the two strongest overall combinations, then reserve one best ticket
  // for each qualified first-place candidate.
  primary.slice(0,2).forEach(add);
  for(const lane of (Array.isArray(firstPlaceLanes)?firstPlaceLanes:[])){
   const candidate=primary.find(t=>Array.isArray(t)&&Number(t[0])===Number(lane));
   if(candidate)add(candidate);
  }
  // Reserve coverage for the strongest third-place candidates before scenario
  // tickets consume the remaining slots. This balances first-place spread with
  // the third-place ordering weakness seen in historical reviews.
  for(const lane of (Array.isArray(thirdPlaceLanes)?thirdPlaceLanes:[])){
   const candidate=primary.find(t=>Array.isArray(t)&&Number(t[2])===Number(lane));
   if(candidate)add(candidate);
  }
  for(const list of scenarios)if(Array.isArray(list)&&list.length)add(list[0]);
  for(const ticket of primary)add(ticket);
  for(const list of scenarios)if(Array.isArray(list))for(const ticket of list)add(ticket);
  return out;
 }
 function buildAttackEvidence(boat,inside,stMedian,boats){
  if(!boat)return {signals:[],count:0,confidence:'none',eligible:false};
  const signals=[];
  if(boat.start!==null&&stMedian!==null&&boat.start<=stMedian-0.025)signals.push('early_start');
  if(inside&&Number.isFinite(inside.composite)&&boat.composite>=inside.composite-8)signals.push('relative_strength');
  const exh=boats.filter(x=>x.exhibition!==null).sort((a,b)=>a.exhibition-b.exhibition);
  if(boat.exhibition!==null&&exh.slice(0,2).some(x=>x.lane===boat.lane))signals.push('exhibition_top2');
  const motor=boats.filter(x=>x.motor2!==null).sort((a,b)=>b.motor2-a.motor2);
  if(boat.motor2!==null&&motor.slice(0,2).some(x=>x.lane===boat.lane))signals.push('motor_top2');
  const count=signals.length;
  return {signals,count,confidence:count>=3?'high':count>=2?'medium':count===1?'low':'none',eligible:count>=2};
 }
 function upsetScenarioAdjust(course,riskSignals){
  const risks=Math.max(0,Number(riskSignals)||0);
  if(risks>=2)return course===1?-13:(course===3||course===4)?Math.min(12,6+2*risks):course>=5?Math.min(10,4+risks):0;
  if(risks===1)return course===1?-5:(course===3||course===4)?3:course>=5?1:0;
  return 0;
 }
 function buildFirstPlaceCandidates(scenario,attack){
  const candidates=scenario.order.slice(0,3).map(x=>x.lane);
  if(scenario.id==='center'&&attack&&attack.confidence!=='low'&&attack.confidence!=='none'&&!candidates.includes(attack.lane)){
   const attackIndex=scenario.order.findIndex(x=>x.lane===attack.lane);
   const attackRow=scenario.order[attackIndex];
   const thirdRow=scenario.order[2];
   if(attackIndex===3&&attackRow&&thirdRow&&attackRow.scenarioScore>=thirdRow.scenarioScore-8)candidates.push(attack.lane);
  }
  return candidates;
 }
 function buildAttackCoverageTicket(scenario,attack,scoreTicket){
  if(!scenario||scenario.id!=='center'||!attack||typeof scoreTicket!=='function')return null;
  const lane=Number(attack.lane);
  const top3=scenario.order.slice(0,3).map(x=>Number(x.lane));
  if(top3.includes(lane)||!scenario.firstPlaceCandidates?.includes(lane))return null;
  const others=scenario.order.map(x=>Number(x.lane)).filter(x=>Number.isInteger(x)&&x>=1&&x<=6&&x!==lane);
  let best=null,bestScore=-Infinity;
  for(const second of others)for(const third of others){
   if(second===third)continue;
   const ticket=[lane,second,third],score=Number(scoreTicket(ticket,'center'));
   if(Number.isFinite(score)&&score>bestScore){best=ticket;bestScore=score;}
  }
  return best;
 }
 function isAttackCoverageTicketWorthKeeping(ticket,existingTickets,scoreTicket,scenarioId='center',maxLoss=5){
  if(!Array.isArray(ticket)||!Array.isArray(existingTickets)||typeof scoreTicket!=='function')return false;
  const candidateScore=Number(scoreTicket(ticket,scenarioId));
  if(!Number.isFinite(candidateScore))return false;
  const existingScores=existingTickets.map(t=>Number(scoreTicket(t,scenarioId))).filter(Number.isFinite);
  if(!existingScores.length)return true;
  const allowedLoss=Math.max(0,num(maxLoss)??5);
  return candidateScore>=Math.min(...existingScores)-allowedLoss;
 }
 const percentile=(rows,key,higher)=>{
  const valid=rows.filter(x=>num(x[key])!==null).slice().sort((a,b)=>higher?num(b[key])-num(a[key]):num(a[key])-num(b[key]));
  const out={};if(!valid.length)return out;
  let i=0;
  while(i<valid.length){
   let j=i;while(j+1<valid.length&&num(valid[j+1][key])===num(valid[i][key]))j++;
   const rank=(i+j)/2,score=valid.length===1?50:100*(valid.length-1-rank)/(valid.length-1);
   for(let k=i;k<=j;k++)out[valid[k].lane]=score;
   i=j+1;
  }
  return out;
 };
 function buildPairThirdDiagnostics(logs){
  const pairs={};
  for(const log of (Array.isArray(logs)?logs:[])){
   let actual=null;
   const finish=log?.actualResultSnapshot?.finish;
   if(Array.isArray(finish)&&finish.length>=3){
    const ordered=finish.slice().sort((a,b)=>Number(a.place)-Number(b.place));
    const lanes=ordered.slice(0,3).map(x=>Number(x.lane));
    if(lanes.every(n=>Number.isInteger(n)&&n>=1&&n<=6)&&new Set(lanes).size===3)actual=lanes;
   }
   if(!actual&&Array.isArray(log?.actual)){
    const lanes=log.actual.slice(0,3).map(Number);
    if(lanes.length===3&&lanes.every(n=>Number.isInteger(n)&&n>=1&&n<=6)&&new Set(lanes).size===3)actual=lanes;
   }
   if(!actual)continue;
   const key=actual[0]+'-'+actual[1];
   const row=pairs[key]||(pairs[key]={samples:0,actualThirds:{},selectedThirds:{},selectedThirdRaceCounts:{},prefixCovered:0,exactHits:0});
   row.samples++;
   row.actualThirds[actual[2]]=(row.actualThirds[actual[2]]||0)+1;
   const tickets=Array.isArray(log?.tickets)?log.tickets.map(t=>Array.isArray(t)?t.map(Number):String(t).split(/[-,>]/).map(Number)).filter(t=>t.length===3&&t.every(n=>Number.isInteger(n)&&n>=1&&n<=6)&&new Set(t).size===3):[];
   const pairTickets=tickets.filter(t=>t[0]===actual[0]&&t[1]===actual[1]);
   if(pairTickets.length)row.prefixCovered++;
   if(pairTickets.some(t=>t[2]===actual[2]))row.exactHits++;
   const selectedInRace=new Set(pairTickets.map(ticket=>ticket[2]));
   for(const lane of selectedInRace)row.selectedThirdRaceCounts[lane]=(row.selectedThirdRaceCounts[lane]||0)+1;
   for(const ticket of pairTickets)row.selectedThirds[ticket[2]]=(row.selectedThirds[ticket[2]]||0)+1;
  }
  for(const row of Object.values(pairs)){
   row.eligibleForReview=row.samples>=20;
   row.actualThirdRates=Object.fromEntries(Object.entries(row.actualThirds).map(([lane,count])=>[lane,Number((count/row.samples).toFixed(3))]));
  }
  return pairs;
 }
 function buildPairThirdPrior(logs,targetDate,minSamples=20){
  if(typeof targetDate!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(targetDate))return {targetDate:null,available:false,pairs:{}};
  const races=new Map();
  for(const log of (Array.isArray(logs)?logs:[])){
   const date=String(log?.dateISO||log?.date||'').slice(0,10);
   if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||date>=targetDate)continue;
   const venue=String(log?.venue||''),race=String(log?.race||'');
   const key=[date,venue,race].join('|');
   const old=races.get(key);
   if(!old||Number(log?.id||0)>Number(old?.id||0))races.set(key,log);
  }
  const pairs={};
  for(const log of races.values()){
   let actual=null;
   const finish=log?.actualResultSnapshot?.finish;
   if(Array.isArray(finish)&&finish.length>=3){
    const ordered=finish.slice().sort((a,b)=>Number(a.place)-Number(b.place));
    const lanes=ordered.slice(0,3).map(x=>Number(x.lane));
    if(lanes.every(n=>Number.isInteger(n)&&n>=1&&n<=6)&&new Set(lanes).size===3)actual=lanes;
   }
   if(!actual&&Array.isArray(log?.actual)){
    const lanes=log.actual.slice(0,3).map(Number);
    if(lanes.length===3&&lanes.every(n=>Number.isInteger(n)&&n>=1&&n<=6)&&new Set(lanes).size===3)actual=lanes;
   }
   if(!actual)continue;
   const key=actual[0]+'-'+actual[1];
   const row=pairs[key]||(pairs[key]={samples:0,actualThirds:{},selectedThirdRaceCounts:{}});
   row.samples++;
   row.actualThirds[actual[2]]=(row.actualThirds[actual[2]]||0)+1;
   const tickets=Array.isArray(log?.tickets)?log.tickets.map(t=>Array.isArray(t)?t.map(Number):String(t).split(/[-,>]/).map(Number)).filter(t=>t.length===3&&t.every(n=>Number.isInteger(n)&&n>=1&&n<=6)&&new Set(t).size===3):[];
   const selected=new Set(tickets.filter(t=>t[0]===actual[0]&&t[1]===actual[1]).map(t=>t[2]));
   for(const lane of selected)row.selectedThirdRaceCounts[lane]=(row.selectedThirdRaceCounts[lane]||0)+1;
  }
  for(const row of Object.values(pairs)){
   row.eligibleForReview=row.samples>=Math.max(1,Number(minSamples)||20);
   row.actualThirdRates=Object.fromEntries(Object.entries(row.actualThirds).map(([lane,count])=>[lane,Number((count/row.samples).toFixed(3))]));
   row.selectedThirdRaceRates=Object.fromEntries(Object.entries(row.selectedThirdRaceCounts).map(([lane,count])=>[lane,Number((count/row.samples).toFixed(3))]));
  }
  return {targetDate,available:true,cutoff:'strictly_before_target_date',minSamples:Math.max(1,Number(minSamples)||20),priorRaces:races.size,pairs};
 }
 function buildLearningDiagnostics(logs){
  const reviewed=(Array.isArray(logs)?logs:[]).filter(x=>Array.isArray(x.actual)&&x.actual.length>=3&&x.predictionSnapshot);
  const tags={inner_bias:0,winner_low_rank:0,winner_outside_rank:0,top_pick_not_win:0,attack_missed:0,ticket_ordering:0,ticket_coverage:0};
  const scenario={escape:{n:0,wins:0,overlap:0},center:{n:0,wins:0,overlap:0},sashi:{n:0,wins:0,overlap:0},upset:{n:0,wins:0,overlap:0}};
  for(const log of reviewed){
   const review=log.postRaceReview||{};
   (review.tags||[]).forEach(t=>{if(tags[t]!==undefined)tags[t]++;});
   for(const row of log.predictionReview?.scenarioResults||[]){
    const s=scenario[row.id];if(!s)continue;s.n++;s.wins+=row.winnerCaught?1:0;s.overlap+=num(row.top3Overlap)||0;
   }
  }
  const scenarioSummary={};
  for(const [id,s] of Object.entries(scenario)){
   scenarioSummary[id]={samples:s.n,winnerCaptureRate:s.n?Math.round(s.wins/s.n*100):null,meanTop3Overlap:s.n?Number((s.overlap/s.n).toFixed(2)):null,eligibleForReview:s.n>=20};
  }
  const pairThird=buildPairThirdDiagnostics(logs);
  return {version:1,reviewedRaces:reviewed.length,tags,scenario:scenarioSummary,pairThird,autoCorrectionEnabled:Object.values(scenarioSummary).some(x=>x.eligibleForReview),reason:'条件別20件以上の実績がある場合だけ、展開シナリオの優先度を最大±2点で補正。ペア別3着分布は診断のみで、現時点では艇別スコアを変更しない。'};
 }

 function selectRecommendedFive(tickets,model,scenarioId){
  const source=Array.isArray(tickets)?tickets.filter(t=>Array.isArray(t)&&t.length===3):[];
  if(!source.length||!model||typeof model.scoreTicket!=='function')return [];
  const unique=[...new Map(source.map(t=>[t.join('-'),t.slice()])).values()];
  const ranked=unique.map(ticket=>({ticket,score:Number(model.scoreTicket(ticket,scenarioId))})).filter(x=>Number.isFinite(x.score)).sort((a,b)=>b.score-a.score||a.ticket.join('-').localeCompare(b.ticket.join('-')));
  if(!ranked.length)return [];
  const floor=ranked[0].score-8,eligible=ranked.filter(x=>x.score>=floor),chosen=[],covered={first:new Set(),second:new Set(),third:new Set()};
  while(chosen.length<5&&eligible.length){
   let bestIndex=0,bestValue=-Infinity;
   eligible.forEach((item,index)=>{
    const [a,b,c]=item.ticket;
    const diversity=(covered.first.has(a)?0:2.5)+(covered.second.has(b)?0:2)+(covered.third.has(c)?0:1.5);
    const value=item.score+diversity;
    if(value>bestValue){bestValue=value;bestIndex=index;}
   });
   const picked=eligible.splice(bestIndex,1)[0];chosen.push(picked.ticket);
   covered.first.add(picked.ticket[0]);covered.second.add(picked.ticket[1]);covered.third.add(picked.ticket[2]);
  }
  return chosen;
 }
 function buildProductionPortfolio(model,limit=10,portfolioContext=null){
  if(!model||!Array.isArray(model.scenarios)||typeof model.scoreTicket!=='function')return [];
  const cap=Math.max(1,Math.min(10,Math.floor(Number(limit)||10)));
  const supplied=Array.isArray(portfolioContext?.scenarioSet)&&portfolioContext.scenarioSet.length>0;
  const scenarioSet=supplied?portfolioContext.scenarioSet.map(sc=>({...sc,order:Array.isArray(sc.order)?sc.order:[]})):
   model.scenarios.slice().sort((a,b)=>(a.id===model.preferredScenarioId?-1:b.id===model.preferredScenarioId?1:0)||b.strength-a.strength);
  if(scenarioSet.some(sc=>!sc.id||!Array.isArray(sc.order)||sc.order.length<3))return [];
  const buildScenarioTickets=sc=>{
   const first=(Array.isArray(sc.firstPlaceCandidates)&&sc.firstPlaceCandidates.length?sc.firstPlaceCandidates:sc.order.slice(0,3).map(x=>x.lane));
   const second=sc.order.slice(0,5).map(x=>x.lane),third=sc.order.map(x=>x.lane),items=[];
   for(const a of first)for(const b of second)for(const c of third)if(a!==b&&a!==c&&b!==c)items.push([a,b,c]);
   return items.sort((a,b)=>model.scoreTicket(b,sc.id)-model.scoreTicket(a,sc.id)||a[0]-b[0]||a[1]-b[1]||a[2]-b[2]);
  };
  const primary=scenarioSet[0];
  const first=[...new Set([...(model.positionRankings?.first||[]).slice(0,4).map(x=>x.lane),...primary.order.slice(0,3).map(x=>x.lane)])];
  const second=[...new Set([...(model.positionRankings?.second||[]).slice(0,5).map(x=>x.lane),...primary.order.slice(0,4).map(x=>x.lane)])];
  const third=[...new Set([...(model.positionRankings?.third||[]).slice(0,4).map(x=>x.lane),...primary.order.map(x=>x.lane)])],combos=[];
  for(const a of first)for(const b of second)for(const c of third)if(a!==b&&a!==c&&b!==c)combos.push([a,b,c]);
  combos.sort((a,b)=>model.scoreTicket(b,primary.id)-model.scoreTicket(a,primary.id)||a[0]-b[0]||a[1]-b[1]||a[2]-b[2]);
  const qualified=filterQualifiedFirstPlaceLanes(combos,first,t=>model.scoreTicket(t,primary.id),4);
  const scenarioLists=scenarioSet.map(buildScenarioTickets);
  const portfolio=buildDiversifiedTicketPortfolio(combos,qualified,scenarioLists,cap,(model.positionRankings?.third||[]).slice(0,2).map(x=>x.lane));
  const attackScenario=portfolioContext?.attackScenario||model.attackScenario;
  const center=scenarioSet.find(x=>x.id==='center');
  if(attackScenario&&portfolio.length&&center){
   const candidate=buildAttackCoverageTicket(center,attackScenario,(t,id)=>model.scoreTicket(t,id));
   const already=candidate&&portfolio.some(t=>t.join('-')===candidate.join('-'));
   if(candidate&&!already&&isAttackCoverageTicketWorthKeeping(candidate,portfolio,(t,id)=>model.scoreTicket(t,id),'center',5)){
    let weakest=0,weakestScore=Infinity;
    portfolio.forEach((ticket,i)=>{const value=model.scoreTicket(ticket,'center');if(Number.isFinite(value)&&value<weakestScore){weakestScore=value;weakest=i;}});
    portfolio[weakest]=candidate;
   }
  }
  const capped=portfolio.slice(0,cap).map(ticket=>ticket.slice());
  const recommended=selectRecommendedFive(capped,model,primary.id);
  const recommendedKeys=new Set(recommended.map(t=>t.join('-')));
  return [...recommended,...capped.filter(t=>!recommendedKeys.has(t.join('-')))].slice(0,cap);
 }
 function analyze(input){
  const rows=Array.isArray(input?.rows)?input.rows:[],scores=Array.isArray(input?.score)?input.score:[];
  const stats=input?.playerStatsCache||{};
  const scoreByLane=Object.fromEntries(scores.map(x=>[Number(x.lane),num(x.score)??0]));
  const baseRows=rows.map(r=>{
   const lane=Number(r.lane),course=validCourse(r.course),p=stats[String(r.registration)]||{};
   const st=num(r.start),start=(st!==null&&st>=0&&st<=0.5)?st:null;
   return {lane,course,base:scoreByLane[lane]??0,start,exhibition:num(r.exhibition),motor2:num(r.motor2),motor3:num(r.motor3),national:num(r.national),local:num(r.local),recentWin:num(p.winRate),recentTop2:num(p.top2Rate),recentTop3:num(p.top3Rate),courseWin:num(p.courseWinRate),courseTop2:num(p.courseTop2Rate),courseTop3:num(p.courseTop3Rate),courseStarts:num(p.courseStarts)};
  }).filter(x=>Number.isInteger(x.lane)&&x.lane>=1&&x.lane<=6);
  const featureScores={};
  for(const [key,meta] of Object.entries(FEATURES))featureScores[key]=percentile(baseRows,key,meta.high);
  const baseRank=percentile(baseRows.map(x=>({...x,base:x.base})),'base',true);
  const boats=baseRows.map(r=>{
   let weighted=0,weight=0,coverage=0;
   for(const [key,meta] of Object.entries(FEATURES)){
    const value=featureScores[key][r.lane];
    if(value===undefined)continue;
    weighted+=value*meta.weight;weight+=meta.weight;coverage++;
   }
   const form=weight?weighted/weight:50;
   const base=baseRank[r.lane]??50;
   const composite=base*0.62+form*0.38;
   return {...r,baseRank:Math.round(base),formScore:Math.round(form),composite:Number(composite.toFixed(2)),coverage};
  });
  const median=(values)=>{const a=values.slice().sort((x,y)=>x-y);return a.length?a[Math.floor(a.length/2)]:null;};
  const stMedian=median(boats.map(x=>x.start).filter(x=>x!==null));
  const inside=boats.find(x=>x.course===1)||null;
  const rivals=boats.filter(x=>x.course!==null&&x.course!==1);
  const learningBase=input?.learningDiagnostics||buildLearningDiagnostics(input?.logs);
  const pairThirdPrior=Array.isArray(input?.logs)&&input?.raceDate?buildPairThirdPrior(input.logs,input.raceDate):(learningBase.pairThirdPrior||null);
  const learning=input?.raceDate?{...learningBase,pairThirdPrior}:learningBase;
  const insideStartRisk=inside&&inside.start!==null&&stMedian!==null&&inside.start>=stMedian+0.04;
  const centerEarly=boats.some(x=>(x.course===3||x.course===4)&&x.start!==null&&stMedian!==null&&x.start<=stMedian-0.025);
  const insideExh=inside?.exhibition,exhValues=boats.map(x=>x.exhibition).filter(x=>x!==null);
  const insideExhRisk=insideExh!==null&&insideExh!==undefined&&exhValues.length>=4&&insideExh>=median(exhValues)+0.08;
  const insideCourseRisk=inside&&inside.courseStarts>=5&&inside.courseWin!==null&&inside.courseWin<0.12;
  const riskSignals=[insideStartRisk,insideExhRisk,insideCourseRisk].filter(Boolean).length+(centerEarly?1:0);
  const escapeInsideBonus=getEscapeInsideBonus(riskSignals);
  const scenarios=[
   {id:'escape',name:'イン逃げ成立',adjust:c=>c===1?escapeInsideBonus:c===2?4:0},
   {id:'center',name:'センター攻め',adjust:c=>c===1?-7:(c===3||c===4)?13:c===5?3:0},
   {id:'sashi',name:'差し・内残り',adjust:c=>c===1?4:c===2?15:c===3?3:0},
   {id:'upset',name:'イン崩れ・外連動',adjust:c=>upsetScenarioAdjust(c,riskSignals)}
  ];
  const scenarioRows=scenarios.map(s=>{
   const order=boats.map(b=>({...b,scenarioScore:b.composite+(b.course===null?0:s.adjust(b.course))})).sort((a,b)=>b.scenarioScore-a.scenarioScore||a.lane-b.lane);
   const top=order.slice(0,3).map(x=>x.lane),gap=order.length>1?order[0].scenarioScore-order[1].scenarioScore:0;
   const rawStrength=order.slice(0,3).reduce((sum,x,i)=>sum+x.scenarioScore*[0.5,0.3,0.2][i],0);
   const history=learning.scenario[s.id],learningAdjustment=history?.eligibleForReview&&history.winnerCaptureRate!==null?Math.max(-2,Math.min(2,(history.winnerCaptureRate-65)*0.08)):0;
   const strength=rawStrength+learningAdjustment;
   return {...s,order,top,gap:Number(gap.toFixed(2)),strength:Number(strength.toFixed(2)),learningAdjustment:Number(learningAdjustment.toFixed(2))};
  });
  let attack=null;
  const centerCandidates=rivals.filter(x=>x.course===3||x.course===4).sort((a,b)=>{
   const aEarly=a.start!==null&&stMedian!==null&&a.start<=stMedian-0.025?1:0;
   const bEarly=b.start!==null&&stMedian!==null&&b.start<=stMedian-0.025?1:0;
   return bEarly-aEarly||b.composite-a.composite;
  });
  if(centerCandidates.length){
   const evaluated=centerCandidates.map(c=>({boat:c,evidence:buildAttackEvidence(c,inside,stMedian,boats)})).sort((a,b)=>b.evidence.count-a.evidence.count||b.boat.composite-a.boat.composite);
   const selected=evaluated[0],c=selected.boat,evidence=selected.evidence;
   if(evidence.eligible)attack={lane:c.lane,course:c.course,type:evidence.confidence==='high'?'高信頼攻め候補':'条件付き攻め候補',confidence:evidence.confidence,signalCount:evidence.count,signals:evidence.signals,reason:'展示ST・相対評価・展示タイム・モーターの独立根拠を確認。攻め成立は断定しない。'};
  }
  // センター攻め候補でも、評価が大きく離れている艇は1着候補に加えない。
  // 4位以内かつ3位艇とのシナリオ評価差が8点以内の場合だけ候補を拡張する。
  for(const scenario of scenarioRows){
   scenario.firstPlaceCandidates=buildFirstPlaceCandidates(scenario,attack);
  }
  let preferredScenarioId='escape';
  if(riskSignals>=2)preferredScenarioId='upset';
  else if(centerEarly)preferredScenarioId='center';
  else if(inside&&rivals.some(x=>x.course===2&&x.composite>=inside.composite-8))preferredScenarioId='sashi';
  else preferredScenarioId=scenarioRows.slice().sort((a,b)=>b.strength-a.strength)[0]?.id||'escape';
  const role=(boat,kind)=>{
   const common=boat.composite;
   if(kind==='first')return common+(boat.courseWin===null?0:(boat.courseWin-0.16)*22)+(boat.recentWin===null?0:(boat.recentWin-0.15)*14);
   if(kind==='second')return common+(boat.courseTop2===null?0:(boat.courseTop2-0.5)*19)+(boat.recentTop2===null?0:(boat.recentTop2-0.45)*17);
   return common+(boat.courseTop3===null?0:(boat.courseTop3-0.5)*16)+(boat.recentTop3===null?0:(boat.recentTop3-0.45)*14);
  };
  const scoreTicket=(ticket,scenarioId)=>{
   const [a,b,c]=ticket.map(Number),map=Object.fromEntries(boats.map(x=>[x.lane,x]));
   if(!map[a]||!map[b]||!map[c]||new Set([a,b,c]).size!==3)return -Infinity;
   const sc=scenarioRows.find(x=>x.id===scenarioId)||scenarioRows[0];
   const adj=lane=>{const boat=map[lane];return boat.course===null?0:sc.adjust(boat.course)*0.35;};
   return role(map[a],'first')*0.55+role(map[b],'second')*0.25+role(map[c],'third')*0.20+adj(a)*0.55+adj(b)*0.25+adj(c)*0.20;
  };
  const positionRankings={
   first:boats.map(b=>({lane:b.lane,score:Number(role(b,'first').toFixed(2))})).sort((a,b)=>b.score-a.score||a.lane-b.lane),
   second:boats.map(b=>({lane:b.lane,score:Number(role(b,'second').toFixed(2))})).sort((a,b)=>b.score-a.score||a.lane-b.lane),
   third:boats.map(b=>({lane:b.lane,score:Number(role(b,'third').toFixed(2))})).sort((a,b)=>b.score-a.score||a.lane-b.lane)
  };
  const allTickets=[];
  for(let a=1;a<=6;a++)for(let b=1;b<=6;b++)for(let c=1;c<=6;c++)if(a!==b&&a!==c&&b!==c)allTickets.push([a,b,c]);
  const ticketRankings=allTickets.map(ticket=>({ticket,score:scoreTicket(ticket,scenarioRows[0]?.id)})).sort((a,b)=>b.score-a.score);
  return {
   version:'2.1.0',boats,scenarios:scenarioRows,preferredScenarioId,scoreTicket,positionRankings,allTickets:ticketRankings,
   attackScenario:attack,insideRisk:{signals:riskSignals,escapeInsideBonus,insideStartRisk:!!insideStartRisk,insideExhibitionRisk:!!insideExhRisk,insideCourseRisk:!!insideCourseRisk,centerEarly:!!centerEarly,knownActualCourses:boats.filter(x=>x.course!==null).length},
   coverage:{boats:boats.length,meanFeatures:boats.length?Number((boats.reduce((s,x)=>s+x.coverage,0)/boats.length).toFixed(1)):0,exhibition:boats.filter(x=>x.exhibition!==null).length,start:boats.filter(x=>x.start!==null).length,motor:boats.filter(x=>x.motor2!==null||x.motor3!==null).length,knownCourses:boats.filter(x=>x.course!==null).length},
   learning
  };
 }
 function replaySnapshot(snapshot){
  if(!snapshot||!Array.isArray(snapshot.rows)||snapshot.rows.length!==6||!Array.isArray(snapshot.score)||!snapshot.playerStatsCache||typeof snapshot.playerStatsCache!=='object')return {ok:false,reason:'必要なV2入力が不足しています。'};
  const result=analyze(snapshot);
  return {ok:true,result};
 }
 const api={analyze,replaySnapshot,buildProductionPortfolio,buildLearningDiagnostics,buildPairThirdDiagnostics,buildPairThirdPrior,buildFirstPlaceCandidates,filterQualifiedFirstPlaceLanes,buildDiversifiedTicketPortfolio,buildAttackCoverageTicket,isAttackCoverageTicketWorthKeeping,getEscapeInsideBonus,buildAttackEvidence,upsetScenarioAdjust,selectRecommendedFive};
 root.BOATAIEngineV2=api;
 if(typeof module!=='undefined'&&module.exports)module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
