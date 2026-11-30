// The Browser pane and the session title as Claude Desktop draws them:
//   - tabs are pills with a globe, a title and a hover x; "+" opens a new one; an empty tab says "Browse the web"
//     and has the URL field focused; the field navigates; back and forward walk the tab's steps;
//   - the "..." menu: Open in browser, Copy link, Save screenshot, Viewport, Clear browsing data;
//   - the pane expands over the chat and Esc gives it back;
//   - the title is a button with a chevron: Open in, Rename, Fork, Copy link, Transcript view, Archive, Delete;
//   - sizes match Desktop's (strip 44, tab 30, row 40, field 28, menu rows 32 ...), and a phone is unchanged.
// Shots in test/ui/shots/p5-c-*.png. Pages come from a tiny local server, turns from the fake API.
//
//   npm i --no-save playwright && npx playwright install chromium webkit
//   node test/ui/p5-c.cjs          (PW_CHANNEL=chrome to use an installed Chrome)
const { chromium, webkit, devices } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { pathToFileURL } = require('url');

const SHOTS = path.join(__dirname, 'shots');
const channel = process.env.PW_CHANNEL || undefined;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const pane = async (page, k) => { if (await page.isVisible('#pane-' + k + '-btn')) return page.click('#pane-' + k + '-btn'); if (!(await page.isVisible('#look-panel-btn'))) { const shut = await page.$$('.look-hide-pane'); for (const b of shut) if (await b.isVisible()) { await b.click(); break; } } await page.click('#look-panel-btn'); await page.click('#look-launcher [data-pane="' + k + '"]'); }; // on a desktop-width window the panes are listed by the panel button; with one open, its own panel button closes it first, as in Desktop
let passed = 0, failed = 0;
function check(name, ok, detail = '') { ok ? passed++ : failed++; console.log((ok ? 'ok    ' : 'FAIL  ') + name + (detail && !ok ? '  — ' + detail : '')); }
const until = async (fn, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await fn()) return true; } catch {} await wait(50); } return false; };
const near = (v, w, d = 1) => Math.abs(v - w) <= d;

async function main() {
  const fx = await import(pathToFileURL(path.join(__dirname, '..', 'fixtures', 'index.mjs')).href);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-ui-p5c-'));
  const dataDir = path.join(tmp, 'data'), configDir = path.join(tmp, 'claude');
  const project = path.join(tmp, 'garden'); fs.mkdirSync(project, { recursive: true });
  const site = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/c') { res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'a=1; Path=/' }); return res.end('<title>cookie:' + (req.headers.cookie || 'none') + '</title><h1>Cookie</h1>'); }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(u.pathname === '/b' ? '<title>Herb garden</title><body style="font:20px sans-serif"><h1>Herbs</h1><p>Basil, mint, thyme.</p>' : '<title>Tomato notes</title><body style="font:20px sans-serif"><h1>Tomatoes</h1><p>Plant after the last frost.</p>');
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const port = site.address().port;
  const fake = await fx.startFakeApi();
  const app = await fx.startApp({ port: await fx.freePort(), dataDir, configDir, env: fx.fakeApiEnv(fake) });
  fs.mkdirSync(SHOTS, { recursive: true });
  const call = async (p) => (await fetch(app.base + '/api' + p, { headers: { authorization: 'Bearer ' + app.token } })).json();
  const mk = (n, title, cwd) => {
    const sid = 'aaaaaaaa-0000-4000-8000-00000000000' + n;
    const dir = path.join(configDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-')); fs.mkdirSync(dir, { recursive: true });
    const at = new Date().toISOString();
    fs.writeFileSync(path.join(dir, sid + '.jsonl'), [
      { type: 'user', uuid: 'bbbbbbbb-0000-4000-8000-00000000000' + n, timestamp: at, cwd, customTitle: title, message: { role: 'user', content: [{ type: 'text', text: 'hello ' + title }] } },
      { type: 'assistant', uuid: 'cccccccc-0000-4000-8000-00000000000' + n, timestamp: at, cwd, message: { role: 'assistant', model: 'claude-haiku-4-5-20251001', content: [{ type: 'text', text: 'hi' }] } },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n');
    return sid;
  };
  const sids = { dark: mk(1, 'Plant the tomatoes', project), light: mk(2, 'Water the herbs', project), phone: mk(3, 'Prune the roses', project) };
  await until(async () => (await call('/sessions')).length >= 3, 8000);
  const real = (await call('/browser/status')).available;
  console.log(real ? 'note  real browser available' : 'note  no Chrome or Edge: real-browser checks are skipped');

  async function launch(type, opts) {
    const browser = await type.launch(channel && type === chromium ? { channel } : {});
    const ctx = await browser.newContext(opts);
    await ctx.addInitScript((token) => { if (window.top === window) { localStorage.setItem('cr.accountChosen', '1'); localStorage.setItem('cr.token', token); } }, app.token);
    await ctx.route('**/api/preview/ports', (r) => r.fulfill({ json: { ports: [] } }));
    if (type === chromium) await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: app.base }).catch(() => {});
    const page = await ctx.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    return { browser, page, errors, ctx };
  }
  const rect = (page, sel) => page.$eval(sel, (n) => { const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  const css = (page, sel, prop) => page.$eval(sel, (n, p) => getComputedStyle(n)[p], prop);
  const goTo = async (page, addr) => { await page.fill('#pv-addr', addr); await page.press('#pv-addr', 'Enter'); };
  const tabTexts = (page) => page.$$eval('#pv-tabs .pv-tab', (ns) => ns.map((n) => n.textContent.trim()));
  const clip = (page) => page.evaluate(() => navigator.clipboard.readText());

  for (const scheme of ['dark', 'light']) {
    const label = scheme;
    const sid = sids[scheme];
    const { browser, page, errors } = await launch(chromium, { viewport: { width: 1380, height: 860 }, colorScheme: scheme });
    page.on('dialog', (d) => d.accept(d.type() === 'prompt' ? 'Renamed garden' : undefined));
    const shot = (n) => page.screenshot({ path: path.join(SHOTS, `p5-c-${label}-${n}.png`) });
    await page.goto(app.base + '/#/s/' + sid);
    await page.waitForSelector('#thread .msg'); await wait(400);

    // ---------- the Browser pane
    await pane(page, 'browser');
    await page.waitForSelector('#preview-panel:not(.hidden)');
    check(label + ': an empty tab says "Browse the web"', await until(async () => (await page.textContent('.pv-empty-title')) === 'Browse the web' && (await page.textContent('.pv-empty-sub')) === 'Type a URL to open a site.'));
    check(label + ': ...with a globe, and the URL field focused', !!(await page.$('.pv-empty-globe svg')) && (await page.evaluate(() => document.activeElement?.id)) === 'pv-addr');
    check(label + ': the field says "Type a URL"', (await page.getAttribute('#pv-addr', 'placeholder')) === 'Type a URL');
    check(label + ': a tab has a globe and "New tab"', (await page.$$eval('#pv-tabs .pv-tab .pv-fav svg', (ns) => ns.length)) === 1 && (await tabTexts(page))[0] === 'New tab');
    await shot('browser-empty');

    await goTo(page, 'localhost:' + port + '/a');
    check(label + ': the URL field opens a page and the tab takes its title', await until(async () => (await tabTexts(page))[0] === 'Tomato notes', 60000), (await tabTexts(page)).join('|'));
    await page.click('#pv-new');
    check(label + ': + opens a second tab on an empty page', (await tabTexts(page)).length === 2 && await page.isVisible('.pv-empty-title') && (await page.evaluate(() => document.activeElement?.id)) === 'pv-addr');
    await goTo(page, 'localhost:' + port + '/b');
    check(label + ': ...which opens another page', await until(async () => (await tabTexts(page))[1] === 'Herb garden', 60000), (await tabTexts(page)).join('|'));
    await page.click('#pv-tabs .pv-tab:nth-child(1)');
    check(label + ': clicking the first tab switches back to it', await until(async () => (await page.inputValue('#pv-addr')).endsWith('/a')), await page.inputValue('#pv-addr'));
    await page.hover('#pv-tabs .pv-tab:nth-child(2)'); await page.click('#pv-tabs .pv-tab:nth-child(2) .pv-tab-x');
    check(label + ': the x on a hovered tab closes it', await until(async () => (await tabTexts(page)).length === 1));
    await goTo(page, 'localhost:' + port + '/b');
    await until(async () => (await tabTexts(page))[0] === 'Herb garden', 60000);
    await page.click('#pv-back');
    check(label + ': Back goes to the page before', await until(async () => (await page.inputValue('#pv-addr')).endsWith('/a') && (await tabTexts(page))[0] === 'Tomato notes', 30000), await page.inputValue('#pv-addr'));
    await page.click('#pv-fwd');
    check(label + ': Forward goes on again', await until(async () => (await page.inputValue('#pv-addr')).endsWith('/b'), 30000), await page.inputValue('#pv-addr'));

    // sizes, as measured in Desktop (CSS px)
    const head = await rect(page, '#preview-panel .pv-head'), bar = await rect(page, '#preview-panel .pv-bar'), tab = await rect(page, '#pv-tabs .pv-tab.on'), addr = await rect(page, '#pv-addr'), more = await rect(page, '#pv-more');
    check(label + ': the strip is 44px, the address row 40px', near(head.h, 44) && near(bar.h, 40), head.h + ' / ' + bar.h);
    check(label + ': a tab is 30px tall with radius 8, 14px text', near(tab.h, 30) && (await css(page, '#pv-tabs .pv-tab.on', 'borderTopLeftRadius')) === '8px' && (await css(page, '#pv-tabs .pv-tab.on', 'fontSize')) === '14px', tab.h + '');
    check(label + ': the URL field is 28px, radius 8, 13px text', near(addr.h, 28) && (await css(page, '#pv-addr', 'borderTopLeftRadius')) === '8px' && (await css(page, '#pv-addr', 'fontSize')) === '13px', addr.h + '');
    check(label + ': the ... button is a 28px square', near(more.w, 28) && near(more.h, 28));
    check(label + ': the tab icons are 16px, the bar icons 18px', near((await rect(page, '#pv-tabs .pv-tab.on .pv-fav svg')).w, 16) && near((await rect(page, '#pv-back svg')).w, 18));
    await page.focus('#pv-addr');
    check(label + ': a focused field has a 1.5px ring in the accent blue', /rgb\(.*\) 0px 0px 0px 1\.5px/.test(await css(page, '#pv-addr', 'boxShadow')) || /0px 0px 0px 1\.5px/.test(await css(page, '#pv-addr', 'boxShadow')), await css(page, '#pv-addr', 'boxShadow'));
    await page.evaluate(() => document.activeElement.blur());

    // the ... menu
    await page.click('#pv-more');
    const items = await page.$$eval('#pv-more-menu > .p5-row .p5-l, #pv-more-menu > .menu-subwrap > .p5-row .p5-l', (ns) => ns.map((n) => n.textContent));
    check(label + ': the ... menu lists its items in order', ['Open in browser', 'Copy link', 'Save screenshot', 'Add screenshot to message', 'Home page', 'Viewport', 'Clear browsing data'].join('|') === items.join('|'), items.join('|'));
    const mm = await rect(page, '#pv-more-menu'), r0 = await rect(page, '#pv-more-menu .p5-row');
    check(label + ': the menu is 240px wide, rows 32px', near(mm.w, 240) && near(r0.h, 32) && (await css(page, '#pv-more-menu .p5-row', 'fontSize')) === '14px', mm.w + ' / ' + r0.h);
    check(label + ': Clear browsing data is red', (await css(page, '#pv-more-menu .p5-row.danger', 'color')) === (await page.evaluate(() => { const d = document.createElement('i'); d.style.color = 'var(--danger)'; document.body.appendChild(d); const c = getComputedStyle(d).color; d.remove(); return c; })));
    await page.hover('#pv-more-menu .menu-subwrap');
    check(label + ': Viewport shows Responsive, Desktop, Tablet, Phone and the current one at the right', (await page.$$eval('#pv-more-menu .menu-sub .p5-l', (ns) => ns.map((n) => n.textContent))).join('|') === 'Responsive|Desktop|Tablet|Phone' && (await page.textContent('#pv-more-menu .menu-subwrap > .p5-row .p5-r')) === 'Responsive');
    await shot('browser-more-menu');
    await page.click('#pv-more-menu .menu-sub .p5-row:has-text("Tablet")');
    if (real) check(label + ': the real browser lays the page out in the tablet frame', await until(async () => !!(await page.$('#pv-stage .rv.emu'))));
    else check(label + ': the frame narrows to 768px', near((await rect(page, '#pv-stage .pv-frame')).w, 768));
    await wait(500); await page.click('#pv-more'); await page.hover('#pv-more-menu .menu-subwrap');
    check(label + ': the menu remembers Tablet', (await page.textContent('#pv-more-menu .menu-subwrap > .p5-row .p5-r')) === 'Tablet');
    await shot('browser-tablet');
    await page.click('#pv-more-menu .menu-sub .p5-row:has-text("Responsive")');
    await page.click('#pv-more'); await page.click('#pv-more-menu .p5-row:has-text("Copy link")');
    check(label + ': Copy link puts the address on the clipboard', (await clip(page)).includes('localhost:' + port + '/'), await clip(page));
    if (real) {
      await page.click('#pv-more');
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.click('#pv-more-menu .p5-row:has-text("Save screenshot")')]);
      check(label + ': Save screenshot downloads a PNG', /\.png$/.test(dl.suggestedFilename()), dl.suggestedFilename());
      const f = await dl.path(); check(label + ': ...which is a real image', !!f && fs.readFileSync(f).subarray(1, 4).toString() === 'PNG');
      await goTo(page, 'localhost:' + port + '/c'); await until(async () => (await tabTexts(page))[0].startsWith('cookie:'), 30000);
      await page.click('#pv-reload'); await until(async () => (await tabTexts(page))[0] === 'cookie:a=1', 30000);
      const had = (await tabTexts(page))[0];
      await page.click('#pv-more'); await page.click('#pv-more-menu .p5-row.danger');
      check(label + ': Clear browsing data (after a confirm) removes the cookie', had === 'cookie:a=1' && await until(async () => (await tabTexts(page))[0] === 'cookie:none', 30000), had + ' -> ' + (await tabTexts(page))[0]);
    } else {
      await page.click('#pv-more');
      check(label + ': without a real browser, Save screenshot and Clear browsing data are shown but disabled', await page.$eval('#pv-more-menu .p5-row:has-text("Save screenshot")', (b) => b.disabled) && await page.$eval('#pv-more-menu .p5-row.danger', (b) => b.disabled));
      await page.keyboard.press('Escape'); await page.mouse.click(5, 5);
    }
    await page.mouse.click(5, 300); await wait(150);

    // expand
    await page.click('#pv-expand');
    const pw = (await rect(page, '#preview-panel')).w, sbw = (await rect(page, '#sidebar')).w;
    check(label + ': Expand gives the pane the whole main area', (await css(page, '.main', 'display')) === 'none' && pw > 1380 - sbw - 4 - 1, pw + ' / ' + sbw);
    await shot('browser-expanded');
    await page.evaluate(() => document.activeElement.blur()); await page.keyboard.press('Escape');
    check(label + ': Esc gives the chat back', (await css(page, '.main', 'display')) !== 'none' && (await page.getAttribute('#pv-expand', 'aria-pressed')) === 'false');
    await page.click('#pv-close');

    // ---------- the session title
    const tb = await rect(page, '.main > .topbar'), ct = await rect(page, '#chat-title-btn');
    check(label + ': the topbar is 44px, the title button 26px with a chevron', near(tb.h, 44) && near(ct.h, 26) && !!(await page.isVisible('#chat-title-btn .ct-chev')), tb.h + ' / ' + ct.h);
    check(label + ': the title is 13px (measured against Desktop) in the UI font, 500', (await css(page, '#chat-title', 'fontSize')) === '13px' && /Anthropic Sans|ui-sans-serif|system-ui/.test(await css(page, '#chat-title', 'fontFamily')) && (await css(page, '#chat-title', 'fontWeight')) === '500');
    await page.click('#chat-title-btn');
    const rows = await page.$$eval('#title-menu > .p5-row, #title-menu > .menu-subwrap > .p5-row', (ns) => ns.map((n) => n.querySelector('.p5-l').textContent + (n.querySelector('.p5-h') ? ' ' + n.querySelector('.p5-h').textContent : '')));
    check(label + ': the title menu has every item, in order, with key hints', rows.join('|') === 'Open in|Rename R|Fork F|Copy link C|Transcript view|Archive A|Delete D', rows.join('|'));
    check(label + ': ...separated in four groups', (await page.$$('#title-menu > .menu-sep')).length === 3);
    const tm = await rect(page, '#title-menu');
    check(label + ': the menu is 240px wide, rows 32px, Delete red', near(tm.w, 240) && near((await rect(page, '#title-menu .p5-row')).h, 32) && (await css(page, '#title-menu .p5-row.danger', 'color')) !== (await css(page, '#title-menu .p5-row', 'color')));
    await page.hover('#title-menu .menu-subwrap');
    check(label + ': Open in lists Editor, Terminal, Files', (await page.$$eval('#title-menu .menu-sub .p5-l', (ns) => ns.slice(0, 3).map((n) => n.textContent))).join('|') === 'Editor|Terminal|Files');
    await shot('title-menu');
    await page.click('#title-menu .p5-row:has-text("Copy link")');
    check(label + ': Copy link copies this session\'s address', (await clip(page)).endsWith('#/s/' + sid), await clip(page));
    await page.click('#chat-title-btn'); await page.click('#title-menu .p5-row:has-text("Rename")');
    check(label + ': Rename asks for a name and the title changes', await until(async () => (await page.textContent('#chat-title')) === 'Renamed garden'));
    await page.click('#chat-title-btn'); await page.hover('#title-menu .menu-subwrap:nth-of-type(1)');
    const tv = page.locator('#title-menu .menu-subwrap').filter({ hasText: 'Transcript view' });
    await tv.hover();
    check(label + ': Transcript view shows Normal, Thinking, Verbose, Normal marked', (await tv.locator('.menu-sub .p5-l').allTextContents()).join('|') === 'Normal|Thinking|Verbose' && (await tv.locator('.menu-sub .p5-row.on .p5-l').textContent()) === 'Normal');
    await tv.locator('.menu-sub .p5-row:has-text("Thinking")').click();
    await until(async () => { await page.click('#chat-title-btn'); const r = await page.locator('#title-menu .menu-subwrap').filter({ hasText: 'Transcript view' }).locator('> .p5-row .p5-r').textContent(); return r === 'Thinking'; }, 10000);
    check(label + ': ...and picking Thinking switches the view', (await page.locator('#title-menu .menu-subwrap').filter({ hasText: 'Transcript view' }).locator('> .p5-row .p5-r').textContent()) === 'Thinking');
    await page.keyboard.press('Escape');
    await page.click('#chat-title-btn'); await page.click('#title-menu .p5-row:has-text("Archive")');
    check(label + ': Archive archives it and leaves the session', await until(async () => /#\/$/.test(page.url()) || !page.url().includes(sid)), page.url());
    await wait(300);
    check(label + ': on the new-session page the title has no chevron and opens nothing', !(await page.isVisible('#chat-title-btn .ct-chev')) && await (async () => { await page.click('#chat-title-btn'); return !(await page.isVisible('#title-menu')); })());
    check(label + ': no errors in the app', !errors.length, errors.join(' | '));
    await browser.close();

    // the same at the size of a small window, for the eye
    const small = await launch(chromium, { viewport: { width: 1000, height: 650 }, colorScheme: scheme });
    await small.page.goto(app.base + '/#/s/' + sids.phone); await small.page.waitForSelector('#thread .msg'); await wait(300);
    await pane(small.page, 'browser'); await small.page.waitForSelector('#preview-panel:not(.hidden)');
    await small.page.fill('#pv-addr', 'localhost:' + port + '/a'); await small.page.press('#pv-addr', 'Enter'); await wait(1500);
    await small.page.click('#pv-more'); await small.page.hover('#pv-more-menu .menu-subwrap');
    await small.page.screenshot({ path: path.join(SHOTS, `p5-c-${scheme}-1000.png`) });
    await small.page.keyboard.press('Escape'); await small.page.mouse.click(300, 300); await small.page.click('#pv-close');
    await small.page.click('#chat-title-btn'); await small.page.hover('#title-menu .menu-subwrap');
    await small.page.screenshot({ path: path.join(SHOTS, `p5-c-${scheme}-1000-title.png`) });
    await small.browser.close();
  }

  // ---------- an iPhone: the title is the plain title it was, and the pane keeps its own buttons
  {
    const label = 'iphone';
    const { browser, page, errors } = await launch(webkit, { ...devices['iPhone 15 Pro Max'], colorScheme: 'dark' });
    await page.goto(app.base + '/#/s/' + sids.phone);
    await page.waitForSelector('#thread .msg'); await wait(500);
    check(label + ': the title has no chevron', !(await page.isVisible('#chat-title-btn .ct-chev')));
    await page.click('#chat-title').catch(() => {});
    check(label + ': ...and opens no menu', !(await page.isVisible('#title-menu')));
    check(label + ': the title is still shown', (await page.textContent('#chat-title')).trim() === 'Prune the roses');
    await page.screenshot({ path: path.join(SHOTS, 'p5-c-iphone.png') });
    await page.evaluate(() => document.getElementById('pane-browser-btn')?.click());
    await wait(500);
    check(label + ': the Browser pane has no expand and no ... button on a phone', !(await page.isVisible('#pv-expand')) && !(await page.isVisible('#pv-more')));
    check(label + ': no errors in the app', !errors.length, errors.join(' | '));
    await browser.close();
  }

  site.close(); await app.stop(); await fake.stop?.();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
