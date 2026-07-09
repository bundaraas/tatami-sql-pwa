'use strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const HTTP_PORT = 8934;
const DEBUG_PORT = 9333;
const EDGE_PATH = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.json': 'application/json', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.wasm': 'application/wasm',
};
const APP_URL = 'http://127.0.0.1:' + HTTP_PORT + '/index.html';
const BOOT_CHECK = "!!(document.getElementById('task-prompt') && document.getElementById('task-prompt').textContent.length > 0)";

function startStaticServer() {
  const server = http.createServer(async (req, res) => {
    let urlPath = decodeURIComponent(req.url.split('?')[0]);
    if (urlPath === '/') urlPath = '/index.html';
    const filePath = path.join(ROOT, urlPath);
    try {
      const data = await readFile(filePath);
      res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end('not found');
    }
  });
  return new Promise((resolve) => server.listen(HTTP_PORT, '127.0.0.1', () => resolve(server)));
}

function launchEdge(userDataDir) {
  return spawn(EDGE_PATH, [
    '--headless=new',
    '--disable-gpu',
    '--remote-debugging-port=' + DEBUG_PORT,
    '--user-data-dir=' + userDataDir,
    APP_URL,
  ], { stdio: 'ignore' });
}

function waitFor(check, timeoutMs) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    (function poll() {
      Promise.resolve(check()).then((v) => {
        if (v) return resolve(v);
        if (Date.now() - start > timeoutMs) return reject(new Error('waitFor timed out'));
        setTimeout(poll, 200);
      }).catch((e) => {
        if (Date.now() - start > timeoutMs) return reject(e);
        setTimeout(poll, 200);
      });
    })();
  });
}

async function waitForTarget(timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch('http://127.0.0.1:' + DEBUG_PORT + '/json');
      const targets = await res.json();
      const page = targets.find((t) => t.type === 'page' && t.url.includes('index.html'));
      if (page) return page;
    } catch { /* devtools endpoint not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('Edge devtools target never appeared');
}

function connectCDP(webSocketDebuggerUrl) {
  const ws = new WebSocket(webSocketDebuggerUrl);
  let nextId = 1;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    }
  };
  const ready = new Promise((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = reject; });
  function send(method, params) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  async function evaluate(expression) {
    await ready;
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) {
      const desc = result.exceptionDetails.exception && result.exceptionDetails.exception.description;
      throw new Error('Evaluate failed: ' + (desc || result.exceptionDetails.text));
    }
    return result.result.value;
  }
  async function navigate(url) {
    await ready;
    return send('Page.navigate', { url });
  }
  return { evaluate, navigate, ready, close: () => ws.close() };
}

const TESTS = [];
function test(name, fn) { TESTS.push({ name, fn }); }
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
function assertEqual(actual, expected, msg) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error((msg || 'assertEqual failed') + ` — expected ${e}, got ${a}`);
}

test('Phase A — black ladder determinism and non-empty SQL', async (page) => {
  const raw = await page.evaluate(`(function(){
  var seed = 20260617 + 404;
  var A = buildAdvancedLadder('black', seed), B = buildAdvancedLadder('black', seed);
  var out = { len: A.length, sameOrder: A.length === B.length, degrees: {}, empties: [] };
  for (var i=0;i<A.length;i++){
    if (!B[i] || A[i].sol !== B[i].sol) out.sameOrder = false;
    out.degrees[A[i].degree] = (out.degrees[A[i].degree]||0)+1;
    try { if (!SQLEngine.run(A[i].sol, DB).rows.length) out.empties.push(A[i].sol); }
    catch(e){ out.empties.push('ERR '+A[i].sol); }
  }
  return JSON.stringify(out);
})()`);
  const out = JSON.parse(raw);
  assertEqual(out.len, 60, 'black ladder length');
  assertEqual(out.sameOrder, true, 'black ladder should be deterministic');
  assertEqual(out.degrees, { '1': 10, '2': 10, '3': 10, '4': 10, '5': 10, '6': 10 }, 'black degree shape');
  assertEqual(out.empties, [], 'all black SQL exercises should return rows');
});

test('Phase B — blackV3 migration clears old black progress once', async (page) => {
  const seeded = await page.evaluate(`(function(){
  localStorage.setItem('tatami-sql.save.v1', JSON.stringify({
    v:2, blackV2:true, xp:99,
    solved:{'black#0':1,'black#5':1,'white#0':1,'white#1':1},
    m:0, t:0, briefingSeen:{black:true}, stats:{byBelt:{black:{attempts:3,correct:1}}},
    history:[{belt:'black',ok:true},{belt:'white',ok:true}], streak:{current:2}, ui:{}
  }));
  return 'seeded';
})()`);
  assertEqual(seeded, 'seeded', 'old save seed');
  await page.navigate(APP_URL);
  await waitFor(() => page.evaluate(BOOT_CHECK), 20000);

  const migratedRaw = await page.evaluate(`(function(){
  var d = JSON.parse(localStorage.getItem('tatami-sql.save.v1'));
  var blackKeys = Object.keys(d.solved).filter(function(k){return k.indexOf('black#')===0;});
  return JSON.stringify({ v3: d.blackV3===true, blackCleared: blackKeys.length===0,
    whiteKept: d.solved['white#0']===1 && d.solved['white#1']===1,
    statsCleared: !(d.stats.byBelt && d.stats.byBelt.black),
    historyCleared: (d.history||[]).filter(function(h){return h.belt==='black';}).length===0,
    xpKept: d.xp===99 });
})()`);
  const migrated = JSON.parse(migratedRaw);
  assertEqual(migrated, {
    v3: true, blackCleared: true, whiteKept: true,
    statsCleared: true, historyCleared: true, xpKept: true
  }, 'migration result');

  await page.navigate(APP_URL);
  await waitFor(() => page.evaluate(BOOT_CHECK), 20000);
  const idempotentRaw = await page.evaluate(`(function(){
  var d = JSON.parse(localStorage.getItem('tatami-sql.save.v1'));
  var blackKeys = Object.keys(d.solved).filter(function(k){return k.indexOf('black#')===0;});
  return JSON.stringify({ blackCleared: blackKeys.length===0 });
})()`);
  assertEqual(JSON.parse(idempotentRaw), { blackCleared: true }, 'migration must be idempotent');
});

test('Phase C — degree-keyed briefing plumbing auto-shows black degree 1', async (page) => {
  const keyOk = await page.evaluate(`typeof briefingKey === 'function' &&
briefingKey('black').indexOf('black:') === 0 && (BELT_CONFIG.white.unit !== 'degree')`);
  assertEqual(keyOk, true, 'briefingKey should resolve degree belts and leave white non-degree');

  const shown = await page.evaluate(`(function(){
  openTrain('black',0);
  return !document.getElementById('briefing-overlay').classList.contains('hidden');
})()`);
  assertEqual(shown, true, 'black degree-1 briefing should auto-show on entry');

  const stored = await page.evaluate(`(function(){
  closeBriefing();
  return JSON.parse(localStorage.getItem('tatami-sql.save.v1')).briefingSeen['black:1'] === true;
})()`);
  assertEqual(stored, true, 'closing black degree-1 briefing should persist black:1');
});

test('WP5 — black random drills sample SQL from current degree only', async (page) => {
  const ok = await page.evaluate(`(function(){
  localStorage.removeItem('tatami-sql.save.v1');
  state.solved = {}; state.briefingSeen = {};
  openTrain('black',0);
  if (!document.getElementById('briefing-overlay').classList.contains('hidden')) closeBriefing();
  var ok=true;
  for(var i=0;i<30;i++){
    newRandom();
    var e=state.randomEx;
    if(!e||e.degree>currentDegree('black')||e.type==='mcq'||e.type==='schema') ok=false;
  }
  return ok;
})()`);
  assertEqual(ok, true, 'black random drills should stay within current degree and SQL exercise types');
});

test('WP3 — solved black SQL reveal renders explain text', async (page) => {
  const hasExplain = await page.evaluate(`(function(){
  localStorage.removeItem('tatami-sql.save.v1');
  state.solved = {}; state.briefingSeen = {'black:1': true};
  openTrain('black',0);
  if (!document.getElementById('briefing-overlay').classList.contains('hidden')) closeBriefing();
  var ex = curEx();
  document.getElementById('editor').value = ex.sol;
  runQuery();
  showExplain();
  var p = document.getElementById('explain-panel');
  var blocks = p.querySelectorAll('.mcq-explain');
  return Array.prototype.some.call(blocks, function (b) {
    return b.textContent && b.textContent.trim().length > 20;
  });
})()`);
  assertEqual(hasExplain, true, 'expected SQL reveal panel to include ex.explain content');
});

async function main() {
  const server = await startStaticServer();
  const userDataDir = path.join(ROOT, '.edge-profile-black-' + Date.now());
  const edge = launchEdge(userDataDir);
  try {
    const target = await waitForTarget(15000);
    const page = connectCDP(target.webSocketDebuggerUrl);
    await page.ready;
    await waitFor(() => page.evaluate(BOOT_CHECK), 20000);
    let failed = 0;
    for (const t of TESTS) {
      try {
        await t.fn(page);
        console.log('PASS ' + t.name);
      } catch (e) {
        failed++;
        console.log('FAIL ' + t.name + ' — ' + e.message);
      }
    }
    console.log(failed === 0 ? `\nAll ${TESTS.length} tests passed.` : `\n${failed}/${TESTS.length} tests FAILED.`);
    process.exitCode = failed === 0 ? 0 : 1;
  } finally {
    edge.kill();
    server.close();
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
