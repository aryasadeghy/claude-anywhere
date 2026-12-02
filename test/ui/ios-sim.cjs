// The iOS Simulator in the Remote desktop pane, as a person meets it, without a Mac: the app runs
// with CLAUDE_ANYWHERE_FAKE_DARWIN and test/fixtures/fake-xcrun.mjs and fake-idb.mjs standing in
// for `xcrun simctl` and idb (they write down what they were asked), and the real Claude Code
// talks to the fake Anthropic API (test/fixtures):
//   - where the server is not a Mac, iOS is not offered anywhere, and nothing says why;
//   - on a "Mac", the session menu and the pane's picker list the simulators by name and iOS
//     version; picking one boots it and its screen streams into the pane;
//   - a click in the pane is an idb tap in points, a drag a swipe, typing is idb text, and the
//     keys menu presses Home;
//   - Claude attaches, takes a screenshot and taps with ios_simulator, and the pane follows;
//   - without idb the pane says how to install it, above a picture that still streams;
//   - on a 390-wide phone the pane fills the screen.
//
//   npm i --no-save playwright && npx playwright install chromium
//   node test/ui/ios-sim.cjs          (PW_CHANNEL=chrome to use an installed Chrome)
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const SHOTS = path.join(__dirname, 'shots');
const FIX = path.join(__dirname, '..', 'fixtures');
const channel = process.env.PW_CHANNEL || undefined;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0, failed = 0;
function check(name, ok, detail = '') { ok ? passed++ : failed++; console.log((ok ? 'ok    ' : 'FAIL  ') + name + (detail && !ok ? '  — ' + detail : '')); }
const until = async (fn, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await fn()) return true; } catch {} await wait(60); } return false; };
const U = '11111111-AAAA-4000-8000-000000000001';

async function main() {
  const fx = await import(pathToFileURL(path.join(FIX, 'index.mjs')).href);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-ui-ios-'));
  const simDir = path.join(tmp, 'sim'), cwd = path.join(tmp, 'project');
  fs.mkdirSync(simDir, { recursive: true }); fs.mkdirSync(cwd, { recursive: true }); fs.mkdirSync(SHOTS, { recursive: true });
  const idbLog = () => { try { return fs.readFileSync(path.join(simDir, 'idb.log'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const uiCalls = (kind) => idbLog().filter((a) => a[0] === 'ui' && a[1] === kind);
  const fakeEnv = (extra = {}) => ({ CLAUDE_ANYWHERE_FAKE_DARWIN: '1', CLAUDE_ANYWHERE_XCRUN: path.join(FIX, 'fake-xcrun.mjs'), CLAUDE_ANYWHERE_IDB: path.join(FIX, 'fake-idb.mjs'), FAKE_SIM_DIR: simDir, ...extra });
  const api = await fx.startFakeApi();
  const apps = [], browsers = [];
  const sid = 'abababab-1111-2222-3333-444444444444';
  async function start(env, name) {
    const configDir = path.join(tmp, 'claude-' + name);
    const app = await fx.startApp({ port: await fx.freePort(), dataDir: path.join(tmp, 'data-' + name), configDir, env: { ...fx.fakeApiEnv(api), ...env } });
    fx.makeSession(configDir, cwd, sid);
    apps.push(app);
    return app;
  }
  async function open(app, viewport = { width: 1380, height: 860 }) {
    const browser = await chromium.launch({ headless: true, ...(channel ? { channel } : {}) });
    browsers.push(browser);
    const ctx = await browser.newContext({ colorScheme: 'dark', viewport });
    await ctx.addInitScript((token) => { if (window.top === window) { localStorage.setItem('cr.accountChosen', '1'); localStorage.setItem('cr.token', token); } }, app.token);
    const page = await ctx.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(app.base + '/#/s/' + sid);
    await page.waitForSelector('#thread .msg');
    await wait(500);
    return { page, errors };
  }
  const get = async (app, url) => (await fetch(app.base + url, { headers: { authorization: 'Bearer ' + app.token } })).json();
  // Where a pixel of the simulator's screen is in the pane: the picture is fitted, letterboxed.
  async function inPane(page, sx, sy) {
    const r = await page.$eval('#sd-stage', (s) => { const b = s.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height, size: s.dataset.size }; });
    const [W, H] = r.size.split('x').map(Number);
    const s = Math.min(r.w / W, r.h / H);
    return { x: r.x + (r.w - W * s) / 2 + sx * s, y: r.y + (r.h - H * s) / 2 + sy * s };
  }
  const near = (a, x, y, d = 4) => Math.abs(Number(a[2]) - x) <= d && Math.abs(Number(a[3]) - y) <= d;
  try {
    // ---- 1. not a Mac: no iOS anywhere, and no error about it ----
    if (process.platform !== 'darwin') {
      const plain = await start({}, 'plain');
      check('off a Mac the server says no simulator, at once', (await get(plain, '/api/ios/status')).available === false);
      const { page, errors } = await open(plain);
      await page.click('#session-menu-btn');
      check('...the session menu does not offer one', await until(() => page.isVisible('#session-menu .menu-item:has-text("Android emulator")'), 5000) && !(await page.isVisible('#session-menu .menu-item:has-text("iOS Simulator")')));
      await page.click('#session-menu .menu-item:has-text("Android emulator")');
      await until(() => page.$eval('#sd-source', (s) => s.options.length > 0), 5000);
      const opts = await page.$$eval('#sd-source option', (os) => os.map((o) => o.textContent));
      check('...nor the pane\'s picker', !opts.some((t) => /iOS|iPhone/.test(t)), opts.join(' | '));
      check('...and nothing errs', !errors.length, errors.join(' | '));
      await plain.stop(); apps.splice(apps.indexOf(plain), 1);
    }

    // ---- 2. a "Mac" with idb: pick a simulator, it boots and streams ----
    const app = await start(fakeEnv(), 'mac');
    const st = await get(app, '/api/ios/status');
    check('the server lists the simulators, with idb for input', st.available && st.input && st.devices.length === 3, JSON.stringify(st).slice(0, 300));
    check('...and says so in the screen status', (await get(app, '/api/screen/status')).ios === true);
    const { page, errors } = await open(app);
    await page.click('#session-menu-btn');
    check('the session menu offers the iOS Simulator', await until(() => page.isVisible('#session-menu .menu-item:has-text("iOS Simulator")'), 5000));
    await page.click('#session-menu .menu-item:has-text("iOS Simulator")');
    check('with none booted the pane offers to start one', await until(() => page.isVisible('.sd-card:has-text("No simulator is booted")'), 8000));
    check('...by Xcode\'s name and the iOS version', await page.isVisible('.sd-card button:has-text("Start iPhone 16 Pro · iOS 18.2")'));
    const opts = await page.$$eval('#sd-source option', (os) => os.map((o) => o.textContent));
    check('the picker lists them next to Android', opts.includes('Start iPhone 16 Pro · iOS 18.2') && opts.includes('Start iPhone 16 Pro · iOS 17.5') && opts.some((t) => /Android/.test(t)), opts.join(' | '));
    check('...and the title says iOS Simulator', (await page.textContent('#sd-title')) === 'iOS Simulator');
    await page.screenshot({ path: path.join(SHOTS, 'ios-sim-pick.png') });
    await page.selectOption('#sd-source', 'iosboot:' + U);
    check('picking one boots it and its screen streams in', await until(() => page.$eval('#sd-stage', (s) => s.classList.contains('live') && s.dataset.size === '1206x2622'), 20000));
    check('...now listed as running', await until(async () => (await page.$eval('#sd-source', (s) => s.selectedOptions[0]?.textContent)) === 'iPhone 16 Pro · iOS 18.2', 5000));
    check('...with no idb note', await page.isHidden('#sd-ios-note'));
    await until(async () => (await page.$eval('.sd-img', (i) => i.naturalWidth)) > 0, 5000);
    await page.screenshot({ path: path.join(SHOTS, 'ios-sim-live.png') });

    // ---- 3. the person's fingers: tap, swipe, text, Home ----
    let p = await inPane(page, 600, 1320);
    await page.mouse.click(p.x, p.y);
    check('a click in the pane is an idb tap, in points', await until(() => uiCalls('tap').some((a) => near(a, 200, 440) && a.at(-1) === U), 8000), JSON.stringify(idbLog()));
    const a = await inPane(page, 600, 2100), b = await inPane(page, 600, 900);
    await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 5 }); await page.mouse.up();
    check('a drag is an idb swipe, upwards', await until(() => uiCalls('swipe').some((s) => near(s, 200, 700, 6) && Math.abs(Number(s[5]) - 300) <= 6), 8000), JSON.stringify(uiCalls('swipe')));
    await page.keyboard.type('hi');
    check('typing is idb text', await until(() => uiCalls('text').map((t) => t[2]).join('') === 'hi', 8000), JSON.stringify(uiCalls('text')));
    await page.keyboard.press('Enter');
    check('...and Enter its HID key', await until(() => uiCalls('key').some((k) => k[2] === '40'), 8000), JSON.stringify(uiCalls('key')));
    await page.click('#sd-keys');
    check('the keys menu has the iPhone\'s buttons', await until(() => page.isVisible('#sd-keys-menu .menu-item:has-text("Home")'), 3000) && (await page.isVisible('#sd-keys-menu .menu-item:has-text("Lock")')) && !(await page.isVisible('#sd-keys-menu .menu-item:has-text("Back")')));
    await page.screenshot({ path: path.join(SHOTS, 'ios-sim-keys.png') });
    await page.click('#sd-keys-menu .menu-item:has-text("Home")');
    check('...and Home presses it', await until(() => uiCalls('button').some((k) => k[2] === 'HOME'), 8000), JSON.stringify(uiCalls('button')));

    // ---- 4. Claude: attach, screenshot, tap; the pane follows ----
    await page.click('#sd-close');
    const before = uiCalls('tap').length;
    // The button's middle, (600, 1320) on the screen, in the 540-wide picture Claude gets.
    const k = 540 / 1206;
    await page.fill('#input', `[ios:${Math.round(600 * k)},${Math.round(1320 * k)}] press the button`);
    await page.press('#input', 'Enter');
    check('Claude\'s attach opens the pane on the simulator', await until(() => page.$eval('#sd-stage', (s) => !s.closest('.hidden') && s.classList.contains('live')), 60000));
    check('...its tap lands on the button, in points', await until(() => uiCalls('tap').slice(before).some((t) => near(t, 200, 440)), 60000), JSON.stringify(uiCalls('tap').slice(before)));
    check('...without asking: a simulator is a sandbox', !(await page.isVisible('.permission')));
    check('...and the turn ends with Claude saying so', await until(async () => /Clicked the button\. Tapped/.test(await page.$eval('#thread', (t) => t.innerText)), 30000));
    check('...its steps read as "Used the device"', /Used .*device/i.test(await page.$eval('#thread', (t) => t.innerText)));
    await page.screenshot({ path: path.join(SHOTS, 'ios-sim-claude.png') });
    check('no page errors with idb', !errors.length, errors.join(' | '));
    await app.stop(); apps.splice(apps.indexOf(app), 1);

    // ---- 5. without idb: the pane says how to get it, and still streams ----
    const bare = await start(fakeEnv({ CLAUDE_ANYWHERE_IDB: path.join(simDir, 'no-such-idb') }), 'noidb');
    check('without idb the status says input is off, in a sentence', await (async () => { const s = await get(bare, '/api/ios/status'); return s.input === false && /brew install facebook\/fb\/idb-companion/.test(s.message); })());
    const nb = await open(bare);
    await nb.page.click('#session-menu-btn');
    await nb.page.click('#session-menu .menu-item:has-text("iOS Simulator")');
    check('the booted simulator still streams', await until(() => nb.page.$eval('#sd-stage', (s) => s.classList.contains('live')), 20000));
    check('...under the install sentence, its commands as code, said once', (await nb.page.isHidden('#sd-note')) &&await until(async () => /install idb: brew install facebook\/fb\/idb-companion and pip3 install fb-idb\./.test(await nb.page.textContent('#sd-ios-note')) && (await nb.page.$$('#sd-ios-note code')).length === 2 && (await nb.page.isVisible('#sd-ios-note')), 5000));
    const taps = uiCalls('tap').length;
    p = await inPane(nb.page, 600, 1320);
    await nb.page.mouse.click(p.x, p.y);
    await wait(800);
    check('...and a click taps nothing, nor repeats the sentence', uiCalls('tap').length === taps && (await nb.page.isHidden('#sd-note')));
    await until(async () => (await nb.page.$eval('.sd-img', (i) => i.naturalWidth)) > 0, 5000);
    await nb.page.screenshot({ path: path.join(SHOTS, 'ios-sim-no-idb.png') });
    check('no page errors without idb', !nb.errors.length, nb.errors.join(' | '));

    // ---- 6. a phone, 390 wide ----
    const ph = await open(bare, { width: 390, height: 844 });
    await ph.page.click('#session-menu-btn');
    await ph.page.click('#session-menu .menu-item:has-text("iOS Simulator")');
    check('on a phone the simulator streams too', await until(() => ph.page.$eval('#sd-stage', (s) => s.classList.contains('live')), 20000));
    const box = await ph.page.$eval('#sd-panel', (n) => [n.getBoundingClientRect().width, window.innerWidth]);
    check('...full width', box[0] >= box[1] - 1, JSON.stringify(box));
    await until(async () => (await ph.page.$eval('.sd-img', (i) => i.naturalWidth)) > 0, 5000);
    await ph.page.screenshot({ path: path.join(SHOTS, 'ios-sim-phone.png') });
    check('no page errors on the phone', !ph.errors.length, ph.errors.join(' | '));
  } finally {
    for (const b of browsers) await b.close().catch(() => {});
    for (const a of apps) await a.stop();
    await api.close();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
