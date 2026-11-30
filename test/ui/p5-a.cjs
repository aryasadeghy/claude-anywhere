// The desktop sidebar's list (New, Search, Artifacts, Plugins, More) and the search window:
//   - the rows exist in order, light up with the page, and have Claude Desktop's sizes;
//   - More holds Scheduled, Group/sort/filter and Deleted sessions;
//   - Ctrl+K opens the window: Recents, tabs, filtering, transcript hits, artifacts, projects, keys;
//   - the phone's drawer is unchanged and has neither the list nor the window.
// Shots in test/ui/shots/p5-a-*.png. Turns would go to the fake API; none are needed here.
//
//   node test/ui/p5-a.cjs          (PW_CHANNEL=chrome to use an installed Chrome)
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
const until = async (fn, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await fn()) return true; } catch {} await wait(50); } return false; };

async function main() {
  const fx = await import(pathToFileURL(path.join(__dirname, '..', 'fixtures', 'index.mjs')).href);
  const arts = await import(pathToFileURL(path.join(__dirname, '..', '..', 'lib', 'artifacts.mjs')).href);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-ui-p5a-'));
  const dataDir = path.join(tmp, 'data'), configDir = path.join(tmp, 'claude'), chats = path.join(tmp, 'chats');
  const project = path.join(tmp, 'garden'); fs.mkdirSync(project, { recursive: true });
  const fake = await fx.startFakeApi();
  const app = await fx.startApp({ port: await fx.freePort(), dataDir, configDir, env: { ...fx.fakeApiEnv(fake), CLAUDE_ANYWHERE_CHATS_DIR: chats } });
  fs.mkdirSync(SHOTS, { recursive: true });
  const call = async (p, opts = {}) => (await fetch(app.base + '/api' + p, { ...opts, headers: { authorization: 'Bearer ' + app.token, 'content-type': 'application/json' } })).json();

  const mk = (n, title, cwd, ago, said = '') => {
    const sid = 'aaaaaaaa-0000-4000-8000-00000000000' + n;
    const dir = path.join(configDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-')); fs.mkdirSync(dir, { recursive: true });
    const at = new Date(Date.now() - ago * 60000).toISOString();
    const file = path.join(dir, sid + '.jsonl');
    fs.writeFileSync(file, [
      { type: 'user', uuid: 'bbbbbbbb-0000-4000-8000-00000000000' + n, timestamp: at, cwd, customTitle: title, message: { role: 'user', content: [{ type: 'text', text: 'hello ' + title }] } },
      { type: 'assistant', uuid: 'cccccccc-0000-4000-8000-00000000000' + n, timestamp: at, cwd, message: { role: 'assistant', model: 'claude-haiku-4-5-20251001', content: [{ type: 'text', text: 'hi ' + said }] } },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n');
    const t = new Date(Date.now() - ago * 60000); fs.utimesSync(file, t, t);
    return sid;
  };
  fs.mkdirSync(path.join(chats, 'c1'), { recursive: true }); fs.mkdirSync(path.join(chats, 'c2'), { recursive: true });
  const s1 = mk(1, 'Plant the tomatoes', project, 5, 'Sow the zucchini seeds in May.');
  mk(2, 'Ideas for a reading nook', path.join(chats, 'c1'), 10);
  mk(3, 'Translate a recipe', path.join(chats, 'c2'), 20);
  mk(4, 'Water the herbs', project, 30);
  arts.configure(path.join(dataDir, 'artifacts'));
  arts.create(s1, { id: 'bed-plan', title: 'Bed plan', type: 'html', content: '<h1>Raised beds</h1>' });
  await call('/routines', { method: 'POST', body: JSON.stringify({ name: 'Weekly compost check', prompt: 'Remind me to turn the compost', folder: project, model: 'claude-haiku-4-5-20251001', permissionMode: 'default', schedule: { type: 'daily', time: '09:00' } }) });
  await until(async () => (await call('/sessions')).length >= 4, 8000);

  async function launch(browserType, opts) {
    const browser = await browserType.launch(channel && browserType === chromium ? { channel } : {});
    const ctx = await browser.newContext(opts);
    await ctx.addInitScript((token) => { if (window.top === window) { localStorage.setItem('cr.accountChosen', '1'); localStorage.setItem('cr.token', token); } }, app.token);
    const page = await ctx.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    return { browser, page, errors };
  }
  const rect = (page, sel) => page.$eval(sel, (n) => { const r = n.getBoundingClientRect(); const c = getComputedStyle(n); return { w: Math.round(r.width), h: Math.round(r.height), fs: c.fontSize, br: c.borderTopLeftRadius, ff: c.fontFamily, fw: c.fontWeight }; });
  const winRows = (page) => page.$$eval('#search-win .sw-row .sw-title', (ns) => ns.map((n) => n.textContent.trim()));
  const ctrlK = async (page) => { await page.keyboard.press('Control+k'); };

  for (const [vw, vh] of [[1380, 860], [1000, 650]]) for (const scheme of ['dark', 'light']) {
    const label = `desktop-${vw}-${scheme}`, big = vw === 1380;
    const { browser, page, errors } = await launch(chromium, { viewport: { width: vw, height: vh }, colorScheme: scheme });
    const shot = (n) => page.screenshot({ path: path.join(SHOTS, `p5-a-${label}-${n}.png`) });
    page.on('dialog', (d) => d.accept('Plant the tomatoes, again'));
    await page.goto(app.base + '/#/');
    await page.waitForSelector('#session-list .session-item'); await wait(400);

    // ---- the list
    const rows = await page.$$eval('#side-nav .side-row', (bs) => bs.map((b) => b.textContent.trim()));
    check(label + ': rows in order', rows.join('|') === 'New|Search|Artifacts|Plugins|More', rows.join('|'));
    check(label + ': the old New row and scheduled clock are gone from view', !(await page.isVisible('.new-row')) && !(await page.isVisible('#search-btn')) && !(await page.isVisible('#filter-btn')));
    const r0 = await rect(page, '#side-nav .side-row'), ic = await rect(page, '#side-nav .side-row svg');
    check(label + ': a row is 28px tall, 12.5px text (measured against Desktop), 8px radius', r0.h === 28 && r0.fs === '12.5px' && r0.br === '8px', JSON.stringify(r0));
    check(label + ': its icon is 16px', ic.w === 16 && ic.h === 16, JSON.stringify(ic));
    const strip = await rect(page, '.sidebar-top'), sw28 = await rect(page, '#place-switch button');
    check(label + ': the title strip is 40px and the switch buttons 28x24', strip.h === 40 && sw28.w === 28 && sw28.h === 24, JSON.stringify([strip, sw28]));
    check(label + ': New is lit on the new-session page', await page.$eval('[data-row="new"]', (b) => b.classList.contains('on')));
    check(label + ': Search has the shortcut in its tooltip', /Ctrl\+K|⌘K/.test(await page.getAttribute('[data-row="search"]', 'title')));
    if (big) await shot('sidebar');

    await page.click('[data-row="artifacts"]');
    check(label + ': Artifacts sets the hash and lights up', (await page.evaluate(() => location.hash)) === '#/artifacts' && await until(() => page.$eval('[data-row="artifacts"]', (b) => b.classList.contains('on'))) && await page.$eval('[data-row="new"]', (b) => !b.classList.contains('on')));
    await page.click('[data-row="plugins"]');
    check(label + ': Plugins sets the hash and lights up', (await page.evaluate(() => location.hash)) === '#/plugins' && await until(() => page.$eval('[data-row="plugins"]', (b) => b.classList.contains('on'))));
    await page.click('[data-row="new"]');
    check(label + ': New goes back to the new page', await until(async () => (await page.evaluate(() => location.hash)) === '#/' && await page.$eval('[data-row="new"]', (b) => b.classList.contains('on'))));
    await page.evaluate((id) => { location.hash = '#/s/' + id; }, s1); await page.waitForSelector('#thread .msg');
    check(label + ': a session unlights New', await page.$eval('[data-row="new"]', (b) => !b.classList.contains('on')));
    await page.click('[data-row="new"]');
    check(label + ': New leaves the session', await until(() => page.isVisible('#empty.show')));
    await page.click('#place-switch [data-place="chat"]'); await page.click('[data-row="new"]');
    check(label + ': New in Chat is a new chat', (await page.getAttribute('#input', 'placeholder')) === 'How can I help you today?');
    await page.click('#place-switch [data-place="code"]');

    // ---- More
    await page.click('[data-row="more"]');
    const more = await page.$$eval('#more-menu .menu-item .menu-label', (ns) => ns.map((n) => n.textContent.trim()));
    check(label + ': More lists three things', more.join('|') === 'Scheduled|Group, sort and filter…|Deleted sessions…', more.join('|'));
    if (big) await shot('more');
    await page.click('#more-menu .menu-item:nth-child(1)');
    check(label + ': Scheduled opens the scheduled tasks', await until(() => page.isVisible('#sch-list-view')));
    await page.keyboard.press('Escape'); await page.evaluate(() => document.querySelector('#sch-close, #sch-modal .icon-btn')?.click()); await page.evaluate(() => document.querySelectorAll('.modal').forEach((m) => m.classList.add('hidden')));
    await page.click('[data-row="more"]'); await page.click('#more-menu .menu-item:nth-child(2)');
    check(label + ': Group, sort and filter opens the filter menu', await until(() => page.isVisible('#filter-menu')));
    await page.mouse.click(900, 90); // an empty spot: the middle of a new page holds the start card now
    await page.click('[data-row="more"]'); await page.click('#more-menu .menu-item:nth-child(3)');
    check(label + ': Deleted sessions opens the trash', await until(() => page.evaluate(() => { const c = document.querySelector('#ctx-menu'); return !c.classList.contains('hidden') && /Deleted sessions|in the trash/.test(c.textContent); })));
    await page.keyboard.press('Escape'); await page.mouse.click(900, 90);

    // ---- the window
    await ctrlK(page);
    check(label + ': Ctrl+K opens the search window', await until(() => page.isVisible('#search-win')) && await page.$eval('#sw-input', (n) => document.activeElement === n));
    check(label + ': ...not the command palette', !(await page.isVisible('#palette')));
    const ov = await page.$eval('#search-win', (n) => { const r = n.getBoundingClientRect(); return [getComputedStyle(n).position, Math.round(r.width), Math.round(r.height), getComputedStyle(n).backgroundColor]; });
    check(label + ': the window is a full-screen dimmed overlay', ov[0] === 'fixed' && ov[1] === vw && ov[2] === vh && ov[3] === 'rgba(0, 0, 0, 0.45)', JSON.stringify(ov));
    const card = await rect(page, '.sw-card'), head = await rect(page, '.sw-head'), tab = await rect(page, '.sw-tab'), srow = await rect(page, '.sw-row'), foot = await rect(page, '.sw-foot');
    check(label + ': card is 540px (Desktop: about 54% of a 1000px window), 16px radius', card.w >= Math.min(540, vw * 0.9) - 2 && card.w <= 542 && card.br === '16px', JSON.stringify(card));
    check(label + ': input row 52px, tab 13px/8px radius, row 26px/13px, footer 40px', head.h === 52 && tab.fs === '13px' && tab.br === '8px' && srow.h === 26 && srow.fs === '13px' && foot.h === 40, JSON.stringify([head, tab, srow, foot]));
    check(label + ': the tabs are All, Artifacts, Sessions, Code, Projects, Scheduled', (await page.$$eval('.sw-tab', (ns) => ns.map((n) => n.textContent))).join('|') === 'All|Artifacts|Sessions|Code|Projects|Scheduled');
    const recents = await winRows(page);
    check(label + ': Recents lists sessions of both places, newest first, then the action', recents[0] === 'Plant the tomatoes' && recents.includes('Ideas for a reading nook') && recents.includes('Translate a recipe') && recents.at(-1) === 'New session', recents.join('|'));
    check(label + ': a folder session shows its project, a chat none', (await page.$$eval('.sw-row', (rs) => rs.map((r) => r.textContent))).some((t) => /Plant the tomatoes · garden/.test(t)) && !(await page.$$eval('.sw-row', (rs) => rs.map((r) => r.textContent))).some((t) => /reading nook ·/.test(t)));
    check(label + ': the selected row has the ⋯ and ↵', await page.isVisible('.sw-row.on .sw-more') && (await page.textContent('.sw-row.on .sw-enter')) === '↵');
    check(label + ': the footer shows the keys', /Close\s*Esc/.test(await page.textContent('.sw-foot')) && /Compose\s*Tab/.test(await page.textContent('.sw-foot')) && /Actions\s*⌥↵/.test(await page.textContent('.sw-foot')));
    if (big || scheme === 'dark') await shot('window');

    await page.keyboard.type('herb');
    check(label + ': typing filters at once', await until(async () => (await winRows(page)).join('|').startsWith('Water the herbs')) && !(await winRows(page)).includes('Translate a recipe'), (await winRows(page)).join('|'));
    await page.fill('#sw-input', 'zucchini');
    check(label + ': a word only in a transcript finds that session', await until(async () => (await winRows(page)).includes('Plant the tomatoes'), 8000), (await winRows(page)).join('|'));
    check(label + ': ...under In transcripts', (await page.$$eval('.sw-label', (ns) => ns.map((n) => n.textContent))).includes('In transcripts'));
    if (big) await shot('transcript');
    await page.keyboard.press('Enter');
    check(label + ': Enter opens it', await until(async () => (await page.evaluate(() => location.hash)).includes(s1)) && !(await page.isVisible('#search-win')));

    await page.waitForSelector('#thread .msg'); await wait(600); // the session opening finishes by focusing the composer
    await ctrlK(page); await until(() => page.isVisible('#search-win'));
    await page.keyboard.press('ArrowRight');
    check(label + ': → changes the tab with an empty box', (await page.$eval('.sw-tab.on', (n) => n.textContent)) === 'Artifacts');
    check(label + ': the Artifacts tab lists artifacts', await until(async () => (await winRows(page)).includes('Bed plan')));
    await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
    check(label + ': Code lists folder sessions only', await until(async () => (await page.$eval('.sw-tab.on', (n) => n.textContent)) === 'Code' && !(await winRows(page)).includes('Translate a recipe') && (await winRows(page)).includes('Water the herbs')), (await page.$eval('.sw-tab.on', (n) => n.textContent)) + ' ' + (await winRows(page)).join('|'));
    await page.click('.sw-tab[data-tab="projects"]');
    check(label + ': Projects lists the folders', (await winRows(page)).includes('garden'), (await winRows(page)).join('|'));
    await page.keyboard.press('Enter');
    check(label + ': a project opens New in Code with that folder', await until(() => page.isVisible('#empty.show')) && await until(() => page.$eval('#nb-folder-name', (n) => /garden/.test(n.textContent))));
    await ctrlK(page); await until(() => page.isVisible('#search-win')); await page.click('.sw-tab[data-tab="scheduled"]');
    check(label + ': Scheduled lists the tasks', await until(async () => (await winRows(page)).includes('Weekly compost check')));
    await page.keyboard.press('Enter');
    check(label + ': one opens the scheduled page', await until(() => page.isVisible('#sch-list-view')));
    await page.evaluate(() => document.querySelectorAll('.modal').forEach((m) => m.classList.add('hidden')));

    await ctrlK(page); await until(() => page.isVisible('#search-win'));
    await page.keyboard.type('tomato'); await wait(200);
    await page.keyboard.press('ArrowLeft'); // caret at the end: moves the caret, not the tab
    check(label + ': ← with text and the caret inside moves the caret', (await page.$eval('.sw-tab.on', (n) => n.textContent)) === 'All');
    await page.keyboard.press('Alt+Enter');
    check(label + ': Alt+Enter opens the row actions', await until(() => page.isVisible('.sw-menu')) && (await page.$$eval('.sw-menu .menu-label', (ns) => ns.map((n) => n.textContent.trim()))).join('|') === 'Rename|Pin|Archive');
    await page.click('.sw-menu .menu-item:nth-child(2)');
    check(label + ': Pin pins the session', await until(async () => (await call('/sessions')).find((s) => s.id === s1)?.pinned === true));
    await page.keyboard.press('Escape');
    check(label + ': Esc closes', await until(async () => !(await page.isVisible('#search-win'))));
    await ctrlK(page); await until(() => page.isVisible('#search-win'));
    await page.keyboard.type('Water'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowUp');
    check(label + ': ↑/↓ move the selection', (await page.$eval('.sw-row.on .sw-title', (n) => n.textContent)) === 'Water the herbs');
    await page.keyboard.press('Tab');
    check(label + ': Tab composes: the query lands in a new session', await until(async () => (await page.inputValue('#input')) === 'Water' && !(await page.isVisible('#search-win'))));
    await page.click('[data-row="search"]');
    check(label + ': the Search row opens the window too', await until(() => page.isVisible('#search-win')));
    await page.click('.sw-x');
    check(label + ': × closes', await until(async () => !(await page.isVisible('#search-win'))));
    check(label + ': no errors in the app', !errors.length, errors.join(' | '));
    await call('/sessions/' + s1 + '/pin', { method: 'POST', body: JSON.stringify({ pinned: false }) });
    await browser.close();
  }

  // ---- phone: the drawer is the iOS app's, with no list and no window
  {
    const label = 'iphone';
    const { browser, page, errors } = await launch(webkit, { ...devices['iPhone 15 Pro Max'], colorScheme: 'dark' });
    await page.goto(app.base + '/#/s/' + s1);
    await page.waitForSelector('#thread .msg'); await wait(400);
    await page.click('#sidebar-open'); await wait(400);
    check(label + ': the desktop list is not on a phone', !(await page.isVisible('#side-nav')));
    check(label + ': the drawer keeps its rows and round buttons', (await page.$$eval('#ph-nav .ph-nav-item', (ns) => ns.map((n) => n.dataset.nav))).join('|') === 'chat|projects|artifacts|code|scheduled' && await page.isVisible('#search-btn') && await page.isVisible('#filter-btn'));
    await page.click('#search-btn'); await wait(300);
    check(label + ': the round search button still searches the list, with no window', await page.isVisible('#search-input') && !(await page.isVisible('#search-win')));
    await page.screenshot({ path: path.join(SHOTS, 'p5-a-iphone-drawer.png') });
    check(label + ': no errors in the app', !errors.length, errors.join(' | '));
    await browser.close();
  }

  await app.stop?.();
  await fake.stop?.();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
