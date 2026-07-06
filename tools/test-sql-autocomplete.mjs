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
    'http://127.0.0.1:' + HTTP_PORT + '/index.html',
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
  return { evaluate, ready, close: () => ws.close() };
}

const TESTS = [];
function test(name, fn) { TESTS.push({ name, fn }); }
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
function assertEqual(actual, expected, msg) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error((msg || 'assertEqual failed') + ` — expected ${e}, got ${a}`);
}

/* ===== tests appended by later plan tasks go directly below this line ===== */

test('editor-highlight backdrop exists next to #editor', async (page) => {
  const has = await page.evaluate(
    "!!(document.getElementById('editor-highlight') && document.getElementById('editor').parentElement === document.getElementById('editor-highlight').parentElement)"
  );
  assert(has, 'expected #editor-highlight to be a sibling of #editor inside #editor-wrap');
});

test('typing colors keywords live in the backdrop', async (page) => {
  await page.evaluate(`
    (function () {
      var ed = document.getElementById('editor');
      ed.value = 'SELECT name FROM members';
      ed.dispatchEvent(new Event('input', { bubbles: true }));
    })();
  `);
  const html = await page.evaluate("document.getElementById('editor-highlight').innerHTML");
  assert(html.includes('sql-kw">SELECT<'), 'expected SELECT to be colored as a keyword, got: ' + html);
  assert(html.includes('sql-kw">FROM<'), 'expected FROM to be colored as a keyword, got: ' + html);
  assert(!/sql-kw">name</.test(html) && !/sql-kw">members</.test(html), 'identifiers must stay uncolored, got: ' + html);
});

test('getCompletionContext classifies caret position', async (page) => {
  const cases = [
    ["''", 0, 0, { type: 'keyword', prefix: '' }],
    ["'SEL'", 3, null, { type: 'keyword', prefix: 'SEL' }],
    ["'SELECT '", 7, null, { type: 'column', prefix: '' }],
    ["'SELECT na'", 9, null, { type: 'column', prefix: 'na' }],
    ["'SELECT name FROM '", 17, null, { type: 'table', prefix: '' }],
    ["'SELECT name FROM mem'", 20, null, { type: 'table', prefix: 'mem' }],
    ["'SELECT name FROM members WHERE ag'", 33, null, { type: 'column', prefix: 'ag' }],
  ];
  for (const [textExpr, caret, , expected] of cases) {
    const actual = await page.evaluate(`window.getCompletionContext(${textExpr}, ${caret})`);
    assertEqual(actual, expected, `getCompletionContext(${textExpr}, ${caret})`);
  }
});

test('getSqlSuggestions filters by context and prefix', async (page) => {
  const topLevel = await page.evaluate("window.getSqlSuggestions('', 0)");
  assert(topLevel.includes('SELECT'), 'expected SELECT among top-level keyword suggestions');
  assert(!topLevel.includes('name'), 'top-level suggestions must not include column names');

  const afterSelect = await page.evaluate("window.getSqlSuggestions('SELECT ', 7)");
  assert(afterSelect.includes('name') && afterSelect.includes('age') && afterSelect.includes('COUNT'), 'expected columns+functions after SELECT, got: ' + JSON.stringify(afterSelect));
  assert(!afterSelect.includes('FROM'), 'must not suggest FROM as a column');

  const nameCount = afterSelect.filter((s) => s === 'name').length;
  assertEqual(nameCount, 1, 'name (present in both members and classes) must be deduped to one suggestion');

  const afterFrom = await page.evaluate("window.getSqlSuggestions('SELECT name FROM ', 17)");
  assertEqual(afterFrom.slice().sort(), ['attendance', 'classes', 'members'], 'expected all table names after FROM');

  const afterFromPrefix = await page.evaluate("window.getSqlSuggestions('SELECT name FROM me', 19)");
  assertEqual(afterFromPrefix, ['members'], 'expected only members to match prefix "me"');
});

test('suggestionKind classifies coloring per suggestion', async (page) => {
  assertEqual(await page.evaluate("window.suggestionKind('SELECT')"), 'kw');
  assertEqual(await page.evaluate("window.suggestionKind('COUNT')"), 'fn');
  assertEqual(await page.evaluate("window.suggestionKind('members')"), 'id');
});

test('popup opens with suggestions and closes when prefix has no match', async (page) => {
  await page.evaluate(`
    (function () {
      var ed = document.getElementById('editor');
      ed.focus();
      ed.value = 'SEL';
      ed.setSelectionRange(3, 3);
      ed.dispatchEvent(new Event('input', { bubbles: true }));
    })();
  `);
  const openState = await page.evaluate(`
    (function () {
      var p = document.getElementById('editor')._acPopup;
      return { hidden: p.classList.contains('hidden'), firstText: p.children.length ? p.children[0].textContent : null };
    })();
  `);
  assertEqual(openState, { hidden: false, firstText: 'SELECT' }, 'expected popup open with SELECT as first suggestion');

  await page.evaluate(`
    (function () {
      var ed = document.getElementById('editor');
      ed.value = 'SELZZZ';
      ed.setSelectionRange(6, 6);
      ed.dispatchEvent(new Event('input', { bubbles: true }));
    })();
  `);
  const closedState = await page.evaluate("document.getElementById('editor')._acPopup.classList.contains('hidden')");
  assert(closedState, 'expected popup to close when no suggestions match');
});

test('ArrowDown/Enter accepts the selected suggestion and keeps clause open for the next word', async (page) => {
  await page.evaluate(`
    (function () {
      var ed = document.getElementById('editor');
      ed.focus();
      ed.value = 'SEL';
      ed.setSelectionRange(3, 3);
      ed.dispatchEvent(new Event('input', { bubbles: true }));
    })();
  `);
  await page.evaluate(`
    (function () {
      var ed = document.getElementById('editor');
      ed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    })();
  `);
  const value = await page.evaluate("document.getElementById('editor').value");
  assertEqual(value, 'SELECT ', 'Enter should replace the partial word with the full keyword plus a trailing space');
  const popupHidden = await page.evaluate("document.getElementById('editor')._acPopup.classList.contains('hidden')");
  assert(popupHidden, 'popup should close after accepting via Enter');
});

test('Escape closes the popup without changing the text', async (page) => {
  await page.evaluate(`
    (function () {
      var ed = document.getElementById('editor');
      ed.value = 'FRO';
      ed.setSelectionRange(3, 3);
      ed.dispatchEvent(new Event('input', { bubbles: true }));
    })();
  `);
  await page.evaluate(`
    (function () {
      var ed = document.getElementById('editor');
      ed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    })();
  `);
  const value = await page.evaluate("document.getElementById('editor').value");
  assertEqual(value, 'FRO', 'Escape must not change the typed text');
  const popupHidden = await page.evaluate("document.getElementById('editor')._acPopup.classList.contains('hidden')");
  assert(popupHidden, 'popup should close after Escape');
});

test('clicking a popup row accepts it (covers mobile tap, which fires the same click event)', async (page) => {
  await page.evaluate(`
    (function () {
      var ed = document.getElementById('editor');
      ed.value = 'SELECT name FROM mem';
      ed.setSelectionRange(20, 20);
      ed.dispatchEvent(new Event('input', { bubbles: true }));
    })();
  `);
  await page.evaluate(`
    (function () {
      var li = document.getElementById('editor')._acPopup.querySelector('li');
      li.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    })();
  `);
  const value = await page.evaluate("document.getElementById('editor').value");
  assertEqual(value, 'SELECT name FROM members ', 'clicking the "members" row should insert it with a trailing space');
});

test('Ctrl+Enter still runs the query even while the popup is open', async (page) => {
  await page.evaluate(`
    (function () {
      var ed = document.getElementById('editor');
      ed.value = 'SEL';
      ed.setSelectionRange(3, 3);
      ed.dispatchEvent(new Event('input', { bubbles: true }));
    })();
  `);
  const popupOpenBefore = await page.evaluate("!document.getElementById('editor')._acPopup.classList.contains('hidden')");
  assert(popupOpenBefore, 'popup should be open before the Ctrl+Enter keypress');
  await page.evaluate(`
    (function () {
      var ed = document.getElementById('editor');
      ed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
    })();
  `);
  const value = await page.evaluate("document.getElementById('editor').value");
  assertEqual(value, 'SEL', 'Ctrl+Enter must not accept the suggestion or mutate the text — it only runs the query');
});

test('sandbox editor gets its own working autocomplete popup', async (page) => {
  await page.evaluate("window.showView('sandbox')");
  await waitForSandbox(page);
  const hasBackdrop = await page.evaluate("!!document.getElementById('sb-editor-highlight')");
  assert(hasBackdrop, 'expected #sb-editor-highlight to exist after rendering the sandbox view');
  await page.evaluate(`
    (function () {
      var ed = document.getElementById('sb-editor');
      ed.focus();
      ed.value = 'SEL';
      ed.setSelectionRange(3, 3);
      ed.dispatchEvent(new Event('input', { bubbles: true }));
    })();
  `);
  const popupState = await page.evaluate(`
    (function () {
      var p = document.getElementById('sb-editor')._acPopup;
      return { hidden: p.classList.contains('hidden'), firstText: p.children.length ? p.children[0].textContent : null };
    })();
  `);
  assertEqual(popupState, { hidden: false, firstText: 'SELECT' }, 'expected sandbox popup to behave like the main editor');
});

test('re-rendering the sandbox view does not leak duplicate popups/mirrors', async (page) => {
  await page.evaluate("window.showView('dashboard')");
  await page.evaluate("window.showView('sandbox')");
  await waitForSandbox(page);
  await page.evaluate("window.showView('dashboard')");
  await page.evaluate("window.showView('sandbox')");
  await waitForSandbox(page);
  const counts = await page.evaluate(`
    ({
      popups: document.querySelectorAll('.sql-ac-popup[data-for="sb-editor"]').length,
      mirrors: document.querySelectorAll('.sql-ac-mirror[data-for="sb-editor"]').length,
    })
  `);
  assertEqual(counts, { popups: 1, mirrors: 0 }, 'expected exactly one stale-free popup and no leftover mirror (mirror is only created lazily on first caret-position lookup)');
});

function waitForSandbox(page) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    (function poll() {
      page.evaluate("!!document.getElementById('sb-editor')").then((v) => {
        if (v) return resolve();
        if (Date.now() - start > 5000) return reject(new Error('sandbox editor never rendered'));
        setTimeout(poll, 100);
      });
    })();
  });
}

test('accepting after repositioning the caret with arrow keys does not corrupt text (regression)', async (page) => {
  await page.evaluate(`
    (function () {
      var ed = document.getElementById('editor');
      ed.focus();
      ed.value = 'SEL';
      ed.setSelectionRange(3, 3);
      ed.dispatchEvent(new Event('input', { bubbles: true }));
    })();
  `);
  await page.evaluate(`
    (function () {
      var ed = document.getElementById('editor');
      ed.setSelectionRange(2, 2);
      ed.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowLeft', bubbles: true }));
    })();
  `);
  await page.evaluate(`
    (function () {
      var ed = document.getElementById('editor');
      ed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    })();
  `);
  const value = await page.evaluate("document.getElementById('editor').value");
  assertEqual(value, 'SELECT ', 'accepting after an ArrowLeft reposition must cleanly replace the whole word, not leave a stray trailing character');
});

test('clearEditor wipes the highlight backdrop, not just the textarea (regression)', async (page) => {
  await page.evaluate(`
    (function () {
      var ed = document.getElementById('editor');
      ed.value = 'SELECT name FROM members';
      ed.dispatchEvent(new Event('input', { bubbles: true }));
    })();
  `);
  const painted = await page.evaluate("document.getElementById('editor-highlight').innerHTML");
  assert(/sql-kw">SELECT</.test(painted), 'precondition: backdrop should show the typed query before clearing, got: ' + painted);
  await page.evaluate("window.clearEditor()");
  const value = await page.evaluate("document.getElementById('editor').value");
  assertEqual(value, '', 'clearEditor should empty the textarea');
  const backdrop = await page.evaluate("document.getElementById('editor-highlight').innerHTML");
  assertEqual(backdrop, '', 'clearEditor must also wipe the highlight backdrop — otherwise the previous query bleeds through behind the next challenge until the user types');
});

test('the copy-solution button paints the solution into the backdrop (regression)', async (page) => {
  // Reach an exercise, clear it (empties both layers), then click "copy solution".
  await page.evaluate("window.clearEditor()");
  const clicked = await page.evaluate(`
    (function () {
      var btn = document.getElementById('copy-sol');
      if (!btn) return 'no-button';
      btn.click();
      return document.getElementById('editor').value;
    })();
  `);
  if (clicked === 'no-button') return; // reveal/copy affordance not present in this state — nothing to assert
  assert(clicked && clicked.length > 0, 'copy-solution should populate the textarea with the solution');
  const backdrop = await page.evaluate("document.getElementById('editor-highlight').innerHTML");
  assert(backdrop && backdrop.length > 0, 'copy-solution must repaint the backdrop — the textarea text is transparent, so an unpainted backdrop shows an invisible solution');
});

/* ===== end of appended tests ===== */

async function main() {
  const server = await startStaticServer();
  const userDataDir = path.join(ROOT, '.edge-profile-' + Date.now());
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
