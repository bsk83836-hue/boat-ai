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
  assert.match(html, /time:x\\.exhibition!=null&&x\\.exhibition!==''&&Number\\.isFinite\\(Number\\(x\\.exhibition\\)\\)\\?Number\\(x\\.exhibition\\):null/);
  assert.match(html, /two:x\\.motor2!=null&&x\\.motor2!==''&&Number\\.isFinite\\(Number\\(x\\.motor2\\)\\)\\?Number\\(x\\.motor2\\):null/);
  assert.match(html, /course:Number\\.isInteger\\(c\\)&&c>=1&&c<=6\\?c:null/);
  assert.doesNotMatch(html, /course:Number\\(x\\.course\\)\\|\\|x\\.lane/);
});

test('unknown actual course is not silently replaced with lane in player course stats', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  assert.match(html, /course=Number\\.isInteger\\(rawCourse\\)&&rawCourse>=1&&rawCourse<=6\\?rawCourse:null,courseRows=course===null\\?\\[\\]:valid\\.filter\\(z=>z\\.course===course\\)/);
  assert.doesNotMatch(html, /const course=Number\\(x\\.course\\)\\|\\|x\\.lane/);
});
