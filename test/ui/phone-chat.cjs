// The chat screen on a phone, as the Claude iOS app draws a Claude Code session: a floating glass
// bar over the thread (the menu, the title over its project, the usage ring with its number, •••
// and the panes), one line per step with a sheet that lists a group's steps on a timeline, the
// "··· Processing… · 1 running task" line, a pill composer with + / hold-to-talk / send, the
// "Add context" sheet behind +, and the Usage sheet behind the ring - all one shared bottom sheet.
// Checked on an iPhone (WebKit) and an Android-size Chromium, with the desktop width left alone.
// Shots in test/ui/shots/phone-chat-*.png.
//
//   npm i --no-save playwright && npx playwright install chromium webkit
//   node test/ui/phone-chat.cjs          (PW_CHANNEL=chrome to use an installed Chrome)
const { chromium, webkit, devices } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const SHOTS = path.join(__dirname, 'shots');
const channel = process.env.PW_CHANNEL || undefined;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0, failed = 0;
function check(name, ok, detail = '') { ok ? passed++ : failed++; console.log((ok ? 'ok    ' : 'FAIL  ') + name + (detail && !ok ? '  — ' + detail : '')); }
const until = async (fn, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await fn()) return true; } catch {} await wait(50); } return false; };

// A session with what the phone draws differently: a group of commands and tools, a single
// command, a file read, and an answer with its copy / read-aloud row.
function makeToolSession(configDir, cwd, id) {
  const dir = path.join(configDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  const at = (s) => new Date(Date.now() - s * 1000).toISOString();
  let n = 0;
  const L = [];
  const user = (text) => L.push({ type: 'user', uuid: id.slice(0, 30) + String(++n).padStart(6, '0'), timestamp: at(300 - n), cwd, message: { role: 'user', content: [{ type: 'text', text }] } });
  const tool = (name, input, out) => {
    const tid = 'toolu_' + (++n);
    L.push({ type: 'assistant', uuid: id.slice(0, 30) + String(n).padStart(6, '0'), timestamp: at(300 - n), cwd, message: { id: 'msg_' + n, role: 'assistant', model: 'claude-haiku-4-5-20251001', content: [{ type: 'tool_use', id: tid, name, input }] } });
    L.push({ type: 'user', uuid: id.slice(0, 30) + String(++n).padStart(6, '0'), timestamp: at(300 - n), cwd, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tid, content: out }] } });
  };
  const say = (text) => L.push({ type: 'assistant', uuid: id.slice(0, 30) + String(++n).padStart(6, '0'), timestamp: at(300 - n), cwd, message: { id: 'msg_' + n, role: 'assistant', model: 'claude-haiku-4-5-20251001', content: [{ type: 'text', text }] } });
  L[0] = null; L.length = 0;
  user('Plan the three garden beds for this week.');
  tool('Bash', { command: 'node plan.js basil --bed 2', description: 'Plan the basil bed for Tuesday' }, 'planned basil for Tue 18:00');
  tool('mcp__example__lookup', { query: 'frost dates' }, '[3 dates]');
  tool('mcp__example__wait_for_job', { id: 'j1' }, 'done');
  tool('Bash', { command: 'node mark.js --all', description: 'Mark the three beds as planned in the sheet' }, 'ok');
  say('All three are planned:\n\n1. **tomatoes** on Monday\n2. **basil** on Tuesday\n3. **beans** on Wednesday\n\nThe notes are in `beds/`.');
  user('Check the seed list too.');
  tool('Read', { file_path: path.join(cwd, 'seeds.md') }, '# seeds');
  say('The seed list is fine.');
  const file = path.join(dir, id + '.jsonl');
  fs.writeFileSync(file, L.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const then = new Date(Date.now() - 10 * 60 * 1000); fs.utimesSync(file, then, then);
  return id;
}

// Plan limits as Claude's usage endpoint reports them - the fake API account has none, so the
// page is handed a week a sixth used, as the person's own screenshot shows.
const WEEK = 7 * 86400000;
const LIMITS = () => ({
  subscription_type: 'max',
  rate_limits: {
    five_hour: { utilization: 9, resets_at: new Date(Date.now() + 3 * 3600000).toISOString() },
    seven_day: { utilization: 16, resets_at: new Date(Date.now() + 3 * 86400000).toISOString() },
    model_scoped: [{ display_name: 'Fable', utilization: 3, resets_at: new Date(Date.now() + 3 * 86400000).toISOString() }],
  },
  at: Date.now(),
});

async function main() {
  const fx = await import(pathToFileURL(path.join(__dirname, '..', 'fixtures', 'index.mjs')).href);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-ui-phonechat-'));
  const cwd = path.join(tmp, 'garden-site');
  fs.mkdirSync(cwd, { recursive: true });
  const api = await fx.startFakeApi();
  const app = await fx.startApp({ port: await fx.freePort(), dataDir: path.join(tmp, 'data'), configDir: path.join(tmp, 'claude'), env: fx.fakeApiEnv(api) });
  fs.mkdirSync(SHOTS, { recursive: true });
  const sid = makeToolSession(path.join(tmp, 'claude'), cwd, 'aaaaaaaa-1111-2222-3333-444444444444');
  const stopAll = [];

  async function open(type, opts, { scheme = 'dark', init = null } = {}) {
    const browser = await type.launch({ headless: true, ...(type === chromium && channel ? { channel } : {}) });
    stopAll.push(() => browser.close());
    const ctx = await browser.newContext({ colorScheme: scheme, ...opts });
    await ctx.addInitScript((token) => { if (window.top === window) { localStorage.setItem('cr.accountChosen', '1'); localStorage.setItem('cr.token', token); } }, app.token);
    if (init) await ctx.addInitScript(init);
    await ctx.route('**/api/sessions/*/usage', (route) => route.fulfill({ json: { context: { totalTokens: 41000, maxTokens: 200000, percentage: 20.5, at: Date.now() }, limits: LIMITS() } }));
    const page = await ctx.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(app.base + '/#/s/' + sid);
    await page.waitForSelector('#thread .msg');
    await wait(900);
    return { browser, page, errors };
  }
  const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, 'phone-chat-' + name + '.png') });

  // A stand-in for the Web Speech API (WebKit and headless Chromium have none that hears anything):
  // it "hears" a fixed sentence as soon as it starts, the way a real engine sends its final result.
  const fakeSpeech = () => {
    window.__recStarts = 0;
    window.SpeechRecognition = window.webkitSpeechRecognition = class { start() { window.__recStarts++; setTimeout(() => this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: 'water the basil bed' }], { isFinal: true })] }), 60); } stop() { setTimeout(() => this.onend?.(), 10); } };
  };
  const visible = (page, sel) => page.isVisible(sel).catch(() => false);
  const sheetTitle = (page) => page.$eval('.ph-sheet-title', (n) => n.textContent);
  const sheetOpen = (page) => page.evaluate(() => { const w = document.querySelector('.ph-sheet-wrap'); return !!w && !w.classList.contains('hidden') && !w.classList.contains('closing'); });
  const sheetShut = (page) => until(() => page.evaluate(() => document.querySelector('.ph-sheet-wrap').classList.contains('hidden')), 3000);
  const settle = () => wait(350); // the sheet's slide

  async function phone(label, type, opts, { scheme = 'dark', live = false } = {}) {
    const { browser, page, errors } = await open(type, opts, { scheme, init: fakeSpeech });
    const tag = label + (scheme === 'light' ? '-light' : '');

    // 1. The floating glass bar: ☰, the title over its project, the ring with a number, •••, panes.
    const bar = await page.evaluate(() => {
      const t = document.querySelector('.main > .topbar'), cs = getComputedStyle(t), pill = getComputedStyle(document.querySelector('.topbar-title'));
      const r = (s) => document.querySelector(s)?.getBoundingClientRect();
      return { pos: cs.position, blur: pill.backdropFilter || pill.webkitBackdropFilter || '', scrollPad: parseFloat(getComputedStyle(document.querySelector('#scroll')).paddingTop), meta: document.querySelector('#chat-meta').textContent, metaShown: r('#chat-meta').height > 0, ring: document.querySelector('#ph-usage .ph-ring-n').textContent, menu: r('#sidebar-open'), ringBox: r('#ph-usage'), more: r('#session-menu-btn'), panes: r('#ph-panes'), title: r('.topbar-title'), right: r('.topbar-right') };
    });
    check(`${tag}: the top bar floats over the thread`, bar.pos === 'absolute' && bar.scrollPad >= 60, JSON.stringify(bar));
    check(`${tag}: the bar's pills are glass`, /blur/.test(bar.blur), bar.blur);
    check(`${tag}: the title pill says the project under it`, bar.meta === 'garden-site' && bar.metaShown);
    check(`${tag}: the usage ring shows a number`, bar.ring === '16', bar.ring);
    check(`${tag}: ☰, title, then ring · ••• · panes on one line`, bar.menu.right <= bar.title.left && bar.title.right <= bar.right.left && bar.ringBox.right <= bar.more.left + 1 && bar.more.right <= bar.panes.left + 1 && Math.abs((bar.menu.top + bar.menu.height / 2) - (bar.right.top + bar.right.height / 2)) < 2, JSON.stringify(bar));
    // Not see-through: the pills cover what scrolls under them even where the blur does not render
    // (headless WebKit on Windows draws none), and the first message starts below the bar.
    const frost = await page.evaluate(() => {
      const a = (n) => { const c = getComputedStyle(n).backgroundColor; const slash = c.match(/\/\s*([\d.]+)\s*\)$/), rgba = c.match(/^rgba\([^)]*,\s*([\d.]+)\)$/); return slash ? Number(slash[1]) : rgba ? Number(rgba[1]) : /transparent/.test(c) ? 0 : 1; };
      const pills = ['#sidebar-open', '.topbar-title', '.topbar-right'].map((s) => document.querySelector(s));
      const wk = getComputedStyle(pills[1]).webkitBackdropFilter;
      document.querySelector('#scroll').scrollTop = 0;
      const first = document.querySelector('#thread .msg').getBoundingClientRect().top, barBottom = Math.max(...pills.map((p) => p.getBoundingClientRect().bottom));
      return { alpha: Math.min(...pills.map(a)), wk: wk === undefined ? 'n/a' : wk, first, barBottom };
    });
    check(`${tag}: the pills cover what scrolls under them (opaque tint, -webkit-backdrop-filter too)`, frost.alpha >= 0.99 && (frost.wk === 'n/a' || /blur/.test(frost.wk)), JSON.stringify(frost));
    check(`${tag}: the first message starts below the bar`, frost.first >= frost.barBottom + 4, JSON.stringify(frost));
    await wait(150);
    await shot(page, tag + '-chat-top');
    await page.evaluate(() => { const s = document.querySelector('#scroll'); s.scrollTop = s.scrollHeight; });
    await wait(150);
    await shot(page, tag + '-chat');
    if (scheme === 'light') { check(`${tag}: no errors in the app`, !errors.length, errors.join(' | ')); return browser.close(); }

    // 2. The Usage sheet behind the ring.
    await page.click('#ph-usage'); await settle();
    check(`${tag}: the ring opens the Usage sheet`, await sheetOpen(page) && (await sheetTitle(page)) === 'Usage');
    const u = await page.$eval('.ph-sheet-body', (n) => n.innerText);
    check(`${tag}: it forecasts the week`, /On track\. You should reach \w+’s reset with room to spare\./.test(u), u);
    check(`${tag}: Weekly limits, all models and the per-model row, with their resets`, /Weekly limits/.test(u) && /All models\s*16% used/.test(u) && /Fable only\s*3% used/.test(u) && /Resets \w+/.test(u), u);
    check(`${tag}: the 5-hour window and the context window are there too`, /Current session\s*5-hour limit\s*9% used/.test(u) && /41k of 200k tokens/.test(u), u);
    check(`${tag}: nothing it cannot know (no "Limit resets")`, !/Limit resets/.test(u));
    await page.click('.ph-sheet-tools [aria-label="About these numbers"]');
    check(`${tag}: ⓘ says what the ring's number is`, /The number on the ring is your weekly limit/.test(await page.$eval('.ph-sheet-body', (n) => n.innerText)));
    await shot(page, tag + '-usage');
    await page.click('.ph-sheet-x');
    check(`${tag}: × closes it`, await sheetShut(page));

    // 3. A step a line, an icon by kind, a sheet with the steps on a timeline.
    const g = await page.$$eval('details.tool-group', (gs) => gs.map((x) => ({ kind: x.dataset.kind, text: x.querySelector('summary').textContent, icon: getComputedStyle(x.querySelector('summary'), '::before').maskImage || getComputedStyle(x.querySelector('summary'), '::before').webkitMaskImage })));
    check(`${tag}: each group is a line with its kind's icon`, g.length === 2 && g[0].kind === 'command' && g[1].kind === 'read' && /svg/.test(g[0].icon) && g[0].icon !== g[1].icon, JSON.stringify(g));
    await page.click('details.tool-group >> nth=0 >> summary'); await settle();
    check(`${tag}: a tap opens the group's sheet, titled like the group`, (await sheetTitle(page)) === 'Ran 2 commands, used 2 tools');
    check(`${tag}: ...and the group does not open in place`, !(await page.$eval('details.tool-group', (x) => x.open)));
    const rows = await page.$$eval('.ph-timeline .ph-step', (rs) => rs.map((r) => r.querySelector('.ph-row-label').textContent));
    check(`${tag}: its four steps, in order`, rows.length === 4 && rows[0] === 'Plan the basil bed for Tuesday' && /example: lookup/.test(rows[1]) && rows[3] === 'Mark the three beds as planned in the sheet', JSON.stringify(rows));
    const line = await page.$eval('.ph-timeline .ph-step', (r) => { const s = getComputedStyle(r, '::after'); return s.content !== 'none' && parseFloat(s.height) > 10; });
    check(`${tag}: a timeline joins the icons`, line);
    await shot(page, tag + '-steps');
    await page.click('.ph-timeline .ph-step >> nth=0');
    const det = await page.$eval('.ph-sheet-body', (n) => n.innerText);
    check(`${tag}: a step opens its input and output in the same sheet`, /node plan\.js basil/.test(det) && /planned basil for Tue 18:00/.test(det), det);
    await shot(page, tag + '-step');
    await page.click('.ph-sheet-x');
    check(`${tag}: ‹ goes back to the list`, (await sheetTitle(page)) === 'Ran 2 commands, used 2 tools');
    // Swipe it down by its handle.
    const h = await page.$eval('.ph-sheet-grab', (n) => { const r = n.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    await page.mouse.move(h.x, h.y); await page.mouse.down(); for (let i = 1; i <= 8; i++) await page.mouse.move(h.x, h.y + i * 30); await page.mouse.up();
    check(`${tag}: swiping the sheet down closes it`, await sheetShut(page));
    await page.click('details.tool-group >> nth=1 >> summary'); await settle();
    check(`${tag}: a one-step line opens straight to its detail`, (await sheetTitle(page)) === 'Read seeds.md' && /# seeds/.test(await page.$eval('.ph-sheet-body', (n) => n.innerText)));
    await page.click('.ph-sheet-backdrop', { position: { x: 20, y: 20 } });
    check(`${tag}: a tap outside closes it`, await sheetShut(page));

    // 7. Under an answer: copy and play, plain icons, always there.
    const acts = await page.$eval('.msg.assistant .msg-actions:not(.user-actions)', (r) => ({ op: getComputedStyle(r).opacity, copy: !!r.querySelector('button[title="Copy"]'), play: !!r.querySelector('.speak .ic-play') && getComputedStyle(r.querySelector('.speak .ic-play')).display !== 'none', speech: 'speechSynthesis' in window, time: r.querySelector('.time') ? getComputedStyle(r.querySelector('.time')).display : 'none' }));
    check(`${tag}: the action row is copy and ▷, shown without hovering`, acts.op === '1' && acts.copy && (acts.play || !acts.speech) && acts.time === 'none', JSON.stringify(acts));

    // 5. The composer pill: + · box · microphone · send, on one line.
    const c = await page.evaluate(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); return { ph: document.querySelector('#input').placeholder, plus: r('#attach-btn'), box: r('#input'), mic: r('#dictate-btn'), send: r('#send'), comp: r('#composer'), radius: parseFloat(getComputedStyle(document.querySelector('#composer')).borderTopLeftRadius), foot: getComputedStyle(document.querySelector('#mode-btn')).display }; });
    const mid = (b) => b.top + b.height / 2;
    check(`${tag}: the box says "Reply to Claude or hold to talk"`, c.ph === 'Reply to Claude or hold to talk', c.ph);
    check(`${tag}: +, the box, the mic and send sit in one pill`, c.plus.right <= c.box.left && c.box.right <= c.mic.left && c.mic.right <= c.send.left && Math.abs(mid(c.plus) - mid(c.send)) < 2 && Math.abs(mid(c.plus) - mid(c.mic)) < 2 && c.radius >= 24, JSON.stringify(c));
    check(`${tag}: the mode / model row under the box is gone from view`, c.foot === 'none');
    // Hold to talk: press, hold, let go - the words are in the box.
    const m = { x: c.mic.left + c.mic.width / 2, y: mid(c.mic) };
    await page.mouse.move(m.x, m.y); await page.mouse.down(); await wait(700);
    check(`${tag}: holding the mic records`, await page.$eval('#dictate-btn', (b) => b.classList.contains('recording')));
    await page.mouse.up();
    check(`${tag}: letting go puts the words in the box and stops`, await until(async () => (await page.inputValue('#input')).includes('water the basil bed') && !(await page.$eval('#dictate-btn', (b) => b.classList.contains('recording'))), 3000), await page.inputValue('#input'));
    await page.fill('#input', '');
    await page.click('#dictate-btn'); await wait(150);
    const tapRec = await page.$eval('#dictate-btn', (b) => b.classList.contains('recording'));
    await page.click('#dictate-btn'); await wait(100);
    check(`${tag}: a tap still starts dictation, and a second tap stops it`, tapRec && !(await page.$eval('#dictate-btn', (b) => b.classList.contains('recording'))));
    await page.fill('#input', '');

    // 6. + opens Add context: Photos, Camera, Add files, Permission, Model, Connectors.
    await page.click('#attach-btn'); await settle();
    check(`${tag}: + opens the Add context sheet`, (await sheetTitle(page)) === 'Add context' && !(await visible(page, '#attach-menu')));
    const add = await page.$eval('.ph-sheet', (n) => n.innerText);
    check(`${tag}: Photos, Camera, Add files, Permission, Model, Connectors`, ['Photos', 'Camera', 'Add files', 'Permission', 'Model', 'Connectors'].every((w) => add.includes(w)), add);
    const modeNow = await page.$eval('#mode-name', (n) => n.textContent);
    check(`${tag}: Permission shows the mode`, (await page.$eval('.ph-perm .ph-row-value', (n) => n.textContent)) === modeNow);
    await shot(page, tag + '-add');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }).catch(() => null), page.click('.ph-sheet-text:has-text("Photos")')]);
    check(`${tag}: Photos opens the photo picker`, !!chooser && chooser.isMultiple() && (await chooser.element().getAttribute('accept')) === 'image/*');
    check(`${tag}: ...and the camera row asks for the camera`, await page.evaluate(() => [...document.querySelectorAll('body > input[type=file]')].some((i) => i.getAttribute('capture') === 'environment')));
    await page.click('#attach-btn'); await settle();
    await page.click('.ph-perm');
    check(`${tag}: Permission opens the modes in the sheet`, (await sheetTitle(page)) === 'Permission' && (await page.$$('.ph-mode')).length === 5);
    await shot(page, tag + '-permission');
    await page.click('.ph-mode:has-text("Plan")');
    check(`${tag}: picking one sets it and goes back`, (await sheetTitle(page)) === 'Add context' && (await page.$eval('.ph-perm .ph-row-value', (n) => n.textContent)) === 'Plan' && (await page.$eval('#mode-name', (n) => n.textContent)) === 'Plan');
    await page.click('.ph-model');
    check(`${tag}: Model opens the model menu`, await until(() => visible(page, '#modeleffort-menu'), 3000));
    await page.click('#thread', { position: { x: 200, y: 300 } }).catch(() => {});
    await page.click('#attach-btn'); await settle();
    await page.click('.ph-connectors');
    check(`${tag}: Connectors opens the connectors list`, await until(() => visible(page, '#settings-modal'), 5000));
    await page.keyboard.press('Escape'); await page.evaluate(() => document.querySelector('#settings-modal').classList.add('hidden'));
    // ••• keeps the model too.
    await page.click('#session-menu-btn');
    check(`${tag}: ••• has the model`, await until(() => page.isVisible('#session-menu .menu-item:has-text("Model")'), 3000));
    await page.click('#thread', { position: { x: 200, y: 300 } }).catch(() => {});

    // ••• and the panes button: the panes in a sheet.
    await page.click('#ph-panes'); await settle();
    const panes = await page.$eval('.ph-sheet-body', (n) => n.innerText);
    check(`${tag}: the panes button lists the panes`, ['Artifacts', 'Files', 'Changes', 'Terminal', 'Browser'].every((w) => panes.includes(w)), panes);
    await page.click('.ph-sheet-x'); await sheetShut(page);

    // 4. The working line, with its running task a tap from the Tasks pane.
    if (live) {
      await page.fill('#input', '[background] render it'); await page.click('#send');
      await until(() => visible(page, '#tasks-bar'), 20000);
      await until(async () => (await page.$eval('#send', (b) => b.title)) === 'Send', 30000);
      await page.fill('#input', '[slow] how is the render going, tell me in a few more words than usual please'); await page.click('#send');
      const shown = await until(() => page.evaluate(() => { const s = document.querySelector('.status-line'); return s && s.isConnected && !s.querySelector('.status-tasks').classList.contains('hidden'); }), 15000);
      const sl = await page.evaluate(() => { const s = document.querySelector('.status-line'); if (!s) return {}; return { dots: getComputedStyle(s.querySelector('.status-dots')).display, spark: getComputedStyle(s.querySelector('.spark')).display, color: getComputedStyle(s.querySelector('.shimmer')).color, tasks: s.querySelector('.status-tasks').textContent }; });
      check(`${tag}: "··· Working… · 1 running task" while Claude works`, shown && sl.dots !== 'none' && sl.spark === 'none' && sl.tasks === '· 1 running task', JSON.stringify(sl));
      check(`${tag}: ...in the accent colour`, /217, 119, 87|d97757/i.test(sl.color || ''), sl.color);
      await shot(page, tag + '-working');
      check(`${tag}: the send button is a stop square while it works`, await page.$eval('#send', (b) => b.classList.contains('running') && getComputedStyle(b.querySelector('.ic-stop')).display !== 'none'));
      await page.click('.status-line .status-tasks');
      check(`${tag}: tapping the running task opens the Tasks pane`, await until(() => visible(page, '#tasks-panel'), 5000));
      await page.click('#tp-close').catch(() => {});
    }
    check(`${tag}: no errors in the app`, !errors.length, errors.join(' | '));
    await browser.close();
  }

  try {
    if (process.env.BASELINE) {
      const { page } = await open(webkit, { ...devices['iPhone 15 Pro Max'] });
      await shot(page, 'baseline');
      return;
    }
    // The live turn goes last: its own context and limits replace the ones handed to the page.
    await phone('iphone', webkit, { ...devices['iPhone 15 Pro Max'] }, { scheme: 'light' });
    await phone('android', chromium, { viewport: { width: 412, height: 915 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true });
    await phone('iphone', webkit, { ...devices['iPhone 15 Pro Max'] }, { live: true });

    // The desktop width: none of it.
    {
      const { browser, page, errors } = await open(chromium, { viewport: { width: 1380, height: 860 } });
      const d = await page.evaluate(() => {
        const cs = (s, p) => getComputedStyle(document.querySelector(s), p);
        return { bar: cs('.main > .topbar').position, ring: cs('#ph-usage').display, panes: cs('#ph-panes').display, foot: cs('#mode-btn').display, model: cs('#model-btn').display, composer: cs('#composer').display, time: cs('.msg-actions .time').display, sheet: cs('.ph-sheet-wrap').display, ph: document.querySelector('#input').placeholder, summaryBefore: cs('details.tool-group > summary', '::before').content };
      });
      check('desktop: the bar and the row under the box stay as they were (the box itself is one row since v97)', d.bar !== 'absolute' && d.ring === 'none' && d.panes === 'none' && d.foot !== 'none' && d.model !== 'none' && d.sheet === 'none' && d.ph === 'Type / for commands' && d.summaryBefore === 'none', JSON.stringify(d));
      await page.click('details.tool-group >> nth=0 >> summary');
      check('desktop: a group still opens in place', await page.$eval('details.tool-group', (x) => x.open) && !(await sheetOpen(page)));
      await page.click('#attach-btn');
      check('desktop: + is still its menu', await until(() => visible(page, '#attach-menu'), 2000) && !(await sheetOpen(page)));
      await shot(page, 'desktop');
      check('desktop: no errors in the app', !errors.length, errors.join(' | '));
      await browser.close();
    }
  } finally {
    for (const f of stopAll) await f().catch(() => {});
    await app.stop?.().catch?.(() => {});
    await api.close().catch(() => {});
  }
  console.log(`\n${passed} passed, ${failed} failed`);
}
main().then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1); });
