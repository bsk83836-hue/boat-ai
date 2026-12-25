const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('index.html inline application script parses without syntax errors', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.ok(scripts.length > 0, 'inline application script must exist');
  for (const script of scripts) new vm.Script(script[1], { filename: 'index.html inline script' });
});

test('V2 snapshots preserve missing exhibition, motor, and course values as null', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  assert.ok(html.includes("time:x.exhibition!=null&&x.exhibition!==''&&Number.isFinite(Number(x.exhibition))?Number(x.exhibition):null"));
  assert.ok(html.includes("two:x.motor2!=null&&x.motor2!==''&&Number.isFinite(Number(x.motor2))?Number(x.motor2):null"));
  assert.ok(html.includes("course:Number.isInteger(c)&&c>=1&&c<=6?c:null"));
  assert.ok(!html.includes("course:Number(x.course)||x.lane"));
});

test('unknown actual course is not silently replaced with lane in player course stats', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  assert.ok(html.includes("course=Number.isInteger(rawCourse)&&rawCourse>=1&&rawCourse<=6?rawCourse:null,courseRows=course===null?[]:valid.filter(z=>z.course===course)"));
  assert.ok(!html.includes("const course=Number(x.course)||x.lane"));
});


test('unknown actual courses are never inferred from lane in legacy attack or learning paths', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  assert.ok(!html.includes('?.course)||lane'));
  assert.ok(!html.includes('?.course)||x.lane'));
  assert.ok(!html.includes('?.course)||attackLane'));
  assert.ok(html.includes('getCourse=lane=>{const c=Number(rows.find(x=>x.lane===lane)?.course);return Number.isInteger(c)&&c>=1&&c<=6?c:null;}'));
});


test('V2 scenario candidates and position scoring are wired into live ticket generation', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  assert.ok(html.includes('const first=(sc.firstPlaceCandidates?.length?sc.firstPlaceCandidates:sc.order.slice(0,3).map(x=>x.lane))'));
  assert.ok(html.includes('modelV2.scoreTicket(t,sc.id)'));
  assert.ok(html.includes('modelV2.scoreTicket(t,scenarioSet[0]?.id)'));
});


test('V2 replay snapshots carry explicit model and snapshot versions', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  assert.ok(html.includes('snapshotVersion:1,modelVersion:modelV2.version||\'2.1.0\''));
  assert.ok(html.includes('直近30走・コース別成績・展示・モーター等の基礎評価に、V2の着順別評価と展開シナリオを組み合わせた候補です。'));
});


test('service worker precaches the V2 engine and advances the shell cache', () => {
  const sw = fs.readFileSync('sw.js', 'utf8');
  assert.ok(sw.includes("const CACHE='boat-ai-v55';"));
  assert.ok(sw.includes("'./boat-ai-engine-v2.js'"));
});

test('V2.1 production portfolio is wired into the live prediction screen', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  assert.ok(html.includes('window.BOATAIEngineV2?.buildProductionPortfolio'));
  assert.ok(html.includes('buildProductionPortfolio(modelV2,10,{scenarioSet,attackScenario:modelV2.attackScenario})'));
  assert.ok(html.includes("lastTickets.slice(0,5).map"));
  assert.ok(html.includes("lastTickets.slice(5).map"));
});
