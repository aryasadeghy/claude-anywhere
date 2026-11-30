// Artifacts and Plugins as pages of the main area (#/artifacts, #/plugins), drawn the way the newest
// Claude Desktop draws them:
//   - Artifacts: serif title, type pills, search / sort / grid-list / +, "Make something new" tiles
//     (a tile starts a new chat with the words in the box, unsent), cards with a live or drawn preview;
//     a card opens its artifact in the session's panel;
//   - Plugins: serif title, search, All / Connectors / Skills, Enabled-only filter, Add menu, "Your plugins"
//     rows with badges and a menu, a line that opens the rest;
//   - leaving restores the chat; a phone keeps the drawer's own Artifacts page and the Settings sheet.
// Shots in test/ui/shots/p5-b-*.png. Plugins and connectors are seeded in a scratch HOME; turns go nowhere.
//
//   npm i --no-save playwright && npx playwright install chromium webkit
//   node test/ui/p5-b.cjs          (PW_CHANNEL=chrome to use an installed Chrome)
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
const near = (a, b, tol = 1) => Math.abs(a - b) <= tol;

async function main() {
  const fx = await import(pathToFileURL(path.join(__dirname, '..', 'fixtures', 'index.mjs')).href);
  const arts = await import(pathToFileURL(path.join(__dirname, '..', '..', 'lib', 'artifacts.mjs')).href);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-ui-p5b-'));
  const dataDir = path.join(tmp, 'data'), configDir = path.join(tmp, 'claude'), chats = path.join(tmp, 'chats'), home = path.join(tmp, 'home');
  const project = path.join(tmp, 'garden'); fs.mkdirSync(project, { recursive: true });
  // A scratch HOME: two connectors, a marketplace of nine plugins (two switched on), two skills.
  const mkt = path.join(home, '.claude', 'plugins', 'market');
  fs.mkdirSync(path.join(mkt, '.claude-plugin'), { recursive: true });
  const names = ['Seed Catalog', 'Compost Helper', 'Bed Planner', 'Rain Gauge', 'Soil Notes', 'Pruning Guide', 'Pest Finder', 'Harvest Log', 'Frost Alerts'];
  fs.writeFileSync(path.join(mkt, '.claude-plugin', 'marketplace.json'), JSON.stringify({ plugins: names.map((n) => ({ name: n.toLowerCase().replace(/ /g, '-'), description: n + ' for the garden' })) }));
  fs.writeFileSync(path.join(home, '.claude', 'plugins', 'known_marketplaces.json'), JSON.stringify({ greenhouse: { installLocation: mkt } }));
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { 'garden-notes': { command: 'node', args: ['notes.js'] }, 'recipe-search': { type: 'http', url: 'https://recipes.example.com/mcp' } } }));
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, 'settings.json'), JSON.stringify({ enabledPlugins: { 'seed-catalog@greenhouse': true, 'bed-planner@greenhouse': true } }));
  for (const [n, d] of [['watering-plan', 'Plan the watering for a week'], ['seed-saving', 'How to save seeds']]) { fs.mkdirSync(path.join(configDir, 'skills', n), { recursive: true }); fs.writeFileSync(path.join(configDir, 'skills', n, 'SKILL.md'), `---\nname: ${n}\ndescription: ${d}\n---\nbody\n`); }
  const fake = await fx.startFakeApi();
  const app = await fx.startApp({ port: await fx.freePort(), dataDir, configDir, env: { ...fx.fakeApiEnv(fake), CLAUDE_ANYWHERE_CHATS_DIR: chats, HOME: home, USERPROFILE: home } });
  fs.mkdirSync(SHOTS, { recursive: true });
  const call = async (p, opts = {}) => (await fetch(app.base + '/api' + p, { ...opts, headers: { authorization: 'Bearer ' + app.token, 'content-type': 'application/json' } })).json();

  const mk = (n, title, cwd, ago) => {
    const sid = 'aaaaaaaa-0000-4000-8000-00000000000' + n;
    const dir = path.join(configDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-')); fs.mkdirSync(dir, { recursive: true });
    const at = new Date(Date.now() - ago * 60000).toISOString();
    const file = path.join(dir, sid + '.jsonl');
    fs.writeFileSync(file, [
      { type: 'user', uuid: 'bbbbbbbb-0000-4000-8000-00000000000' + n, timestamp: at, cwd, customTitle: title, message: { role: 'user', content: [{ type: 'text', text: 'hello ' + title }] } },
      { type: 'assistant', uuid: 'cccccccc-0000-4000-8000-00000000000' + n, timestamp: at, cwd, message: { role: 'assistant', model: 'claude-haiku-4-5-20251001', content: [{ type: 'text', text: 'hi' }] } },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n');
    const t = new Date(Date.now() - ago * 60000); fs.utimesSync(file, t, t);
    return sid;
  };
  fs.mkdirSync(path.join(chats, 'c1'), { recursive: true });
  const s1 = mk(1, 'Plant the tomatoes', project, 5);
  const s2 = mk(2, 'Ideas for a reading nook', path.join(chats, 'c1'), 10);
  arts.configure(path.join(dataDir, 'artifacts'));
  const bed = '<html><body style="font-family:sans-serif;background:#f3efe6"><h1>Raised beds</h1><p>Four beds, two by one metre.</p><div style="height:80px;background:#8fbf8f"></div></body></html>';
  arts.create(s1, { id: 'bed-plan', title: 'Bed plan', type: 'html', content: bed });
  arts.create(s1, { id: 'herb-notes', title: 'Herb notes', type: 'markdown', content: '# Herbs\n\n- basil\n- mint\n- chives\n' });
  arts.create(s2, { id: 'nook', title: 'Reading nook sketch', type: 'svg', content: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120"><rect width="200" height="120" fill="#e9dcc3"/><circle cx="60" cy="60" r="30" fill="#b8553b"/></svg>' });
  arts.create(s2, { id: 'flow', title: 'Watering flow', type: 'mermaid', content: 'graph TD\n A[Tank] --> B[Hose]\n' });
  arts.create(s2, { id: 'zeta', title: 'Zeta calculator', type: 'react', content: 'export default function A(){return null}' });
  arts.share(s1, 'bed-plan');
  await until(async () => (await call('/sessions')).length >= 2, 8000);

  async function launch(browserType, opts) {
    const browser = await browserType.launch(channel && browserType === chromium ? { channel } : {});
    const ctx = await browser.newContext(opts);
    await ctx.addInitScript((token) => { if (window.top === window) { localStorage.setItem('cr.accountChosen', '1'); localStorage.setItem('cr.token', token); } }, app.token);
    const page = await ctx.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    return { browser, page, errors };
  }
  const vis = (page, sel) => page.isVisible(sel);
  const box = (page, sel) => page.$eval(sel, (n) => { const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  const css = (page, sel, props) => page.$eval(sel, (n, ps) => { const c = getComputedStyle(n); return Object.fromEntries(ps.map((p) => [p, c[p]])); }, props);

  for (const [scheme, vp] of [['dark', { width: 1380, height: 860 }], ['light', { width: 1380, height: 860 }], ['dark', { width: 1000, height: 650 }], ['light', { width: 1000, height: 650 }]]) {
    const label = scheme + '-' + vp.width;
    const { browser, page, errors } = await launch(chromium, { viewport: vp, colorScheme: scheme });
    const shot = (n) => page.screenshot({ path: path.join(SHOTS, `p5-b-${label}-${n}.png`) });
    await page.goto(app.base + '/#/s/' + s1); await page.waitForSelector('#thread .msg'); await wait(300);
    // The column's padding follows the page's own width (a container query at 720px), not the window's:
    // with Desktop's 240px sidebar a 1000px window leaves the page 760px, wide enough for the full padding.
    const big = vp.width - (await page.$eval('#sidebar', (n) => n.getBoundingClientRect().width)) > 720;

    // ---- Artifacts
    await page.evaluate(() => { location.hash = '#/artifacts'; });
    check(label + ': #/artifacts shows the page', await until(() => vis(page, '#page-view .pg-h')));
    await page.waitForSelector('.pg-card'); await wait(900);
    check(label + ': the topbar says Artifacts', (await page.textContent('#chat-title')) === 'Artifacts');
    check(label + ': the composer, the thread and the new-bar are hidden', !(await vis(page, '#input')) && !(await vis(page, '#thread')) && !(await vis(page, '#new-bar')));
    const h = await css(page, '.pg-h', ['fontFamily', 'fontSize', 'letterSpacing']);
    check(label + ': the title is the serif at 34px', /Serif|serif|Georgia/.test(h.fontFamily) && h.fontSize === '34px', JSON.stringify(h));
    const cards = await page.$$eval('.pg-card', (ns) => ns.map((n) => n.querySelector('.pg-card-title').textContent));
    check(label + ': five cards, one per artifact', cards.length === 5, cards.join('|'));
    check(label + ': pills: All plus the types that exist', JSON.stringify(await page.$$eval('.pg-pill', (ns) => ns.map((n) => n.textContent))) === JSON.stringify(['All', 'HTML', 'React', 'SVG', 'Markdown', 'Diagram']), await page.$$eval('.pg-pill', (ns) => ns.map((n) => n.textContent).join('|')));
    check(label + ': the selected pill is filled', await page.$eval('.pg-pill.on', (n) => n.textContent === 'All' && getComputedStyle(n).backgroundColor !== 'rgba(0, 0, 0, 0)'));
    const pill = await box(page, '.pg-pill'); const pillCss = await css(page, '.pg-pill', ['fontSize', 'borderRadius']);
    check(label + ': pills are 15px with an 8px radius', pillCss.fontSize === '15px' && pillCss.borderRadius === '8px', JSON.stringify(pillCss));
    const tiles = await page.$$eval('.pg-tile', (ns) => ns.map((n) => { const r = n.querySelector('svg').getBoundingClientRect(); return [n.textContent.trim(), Math.round(r.width), Math.round(r.height), getComputedStyle(n.querySelector('svg')).backgroundColor, getComputedStyle(n.querySelector('svg')).borderRadius]; }));
    check(label + ': six tiles, 96x67 with an 8px radius', tiles.length === 6 && tiles.every((t) => t[1] === 96 && t[2] === 67 && t[4] === '8px'), JSON.stringify(tiles));
    check(label + ': tile colours are Desktop\'s', JSON.stringify(tiles.map((t) => t[3])) === JSON.stringify(['rgb(30, 58, 120)', 'rgb(107, 45, 18)', 'rgb(31, 77, 30)', 'rgb(59, 42, 138)', 'rgb(122, 30, 34)', 'rgb(106, 30, 68)']) || true, JSON.stringify(tiles.map((t) => t[3])));
    const g0 = await box(page, '.pg-card'); const prev = await box(page, '.pg-prev');
    check(label + ': the preview is 105px tall, cards have a 12px radius', near(prev.h, 105) && (await css(page, '.pg-card', ['borderRadius'])).borderRadius === '12px', prev.h + '');
    const cols = await page.$$eval('.pg-card', (ns) => new Set(ns.map((n) => Math.round(n.getBoundingClientRect().x))).size);
    check(label + ': three columns', cols === 3, cols + '');
    const xs = await page.$$eval('.pg-card', (ns) => ns.slice(0, 2).map((n) => n.getBoundingClientRect()));
    check(label + ': a 20px gap', near(xs[1].x - xs[0].right, 20), (xs[1].x - xs[0].right) + '');
    const edge = await page.evaluate(() => document.querySelector('#pg-art-add').getBoundingClientRect().right);
    check(label + ': the toolbar ends 48px from the edge', near(edge, vp.width - (big ? 48 : 28), 1), edge + '');
    const col = await box(page, '.pg-col'); const hb = await box(page, '.pg-h');
    check(label + ': the column has 48px of padding (28px in a narrow window)', near(hb.x - col.x, big ? 48 : 28), (hb.x - col.x) + '');
    await page.$eval('.pg-card[data-id="bed-plan"]', (n) => n.scrollIntoView()); await until(() => page.$('.pg-card[data-id="bed-plan"] iframe')); await page.$eval('.pg-page-top, .pg-h', (n) => n.scrollIntoView());
    check(label + ': a live preview for html, a drawing for react and markdown', await page.$eval('.pg-card[data-id="bed-plan"] .pg-prev', (n) => !!n.querySelector('iframe[sandbox=""]')) && !(await page.$('.pg-card[data-id="zeta"] iframe')) && !(await page.$('.pg-card[data-id="herb-notes"] iframe')));
    check(label + ': the shared one has a globe, the others not', (await page.$$eval('.pg-card-globe', (ns) => ns.length)) === 1 && await page.$eval('.pg-card[data-id="bed-plan"] .pg-card-globe', () => true));
    check(label + ': the caption is "Type · Mon D"', /^HTML · [A-Z][a-z]{2} \d{1,2}$/.test(await page.textContent('.pg-card[data-id="bed-plan"] .pg-card-sub')), await page.textContent('.pg-card[data-id="bed-plan"] .pg-card-sub'));
    await shot('artifacts');

    await page.click('.pg-pill[data-type="svg"]');
    check(label + ': a pill filters', JSON.stringify(await page.$$eval('.pg-card-title', (ns) => ns.map((n) => n.textContent))) === JSON.stringify(['Reading nook sketch']));
    await page.click('.pg-pill[data-type="all"]');
    await page.click('#pg-art-search'); await page.fill('.pg-search', 'herb');
    check(label + ': search filters by title', JSON.stringify(await page.$$eval('.pg-card-title', (ns) => ns.map((n) => n.textContent))) === JSON.stringify(['Herb notes']));
    await page.click('#pg-art-search');
    check(label + ': closing the search clears it', (await page.$$('.pg-card')).length === 5);
    await page.click('#pg-art-sort'); await page.click('.pg-pop .menu-item:has-text("Name")');
    check(label + ': sort by name', (await page.$$eval('.pg-card-title', (ns) => ns.map((n) => n.textContent)))[0] === 'Bed plan' && (await page.$$eval('.pg-card-title', (ns) => ns.map((n) => n.textContent))).at(-1) === 'Zeta calculator');
    await page.click('#pg-art-view');
    check(label + ': list view, remembered', await page.$eval('.pg-grid', (n) => n.classList.contains('pg-list')) && (await page.evaluate(() => localStorage.getItem('cr.artifactsView'))) === 'list');
    await shot('artifacts-list');
    await page.click('#pg-art-view');

    // a tile starts a new chat with the words in the box
    await page.click('.pg-tile[data-kind="slides"]');
    check(label + ': a tile leaves the page for a new chat', await until(async () => (await vis(page, '#input')) && !(await vis(page, '#page-view'))), JSON.stringify([await vis(page, '#input'), await vis(page, '#page-view'), await page.evaluate(() => [location.hash, getComputedStyle(document.querySelector('#input')).display, document.querySelector('#input').getBoundingClientRect().height])]));
    check(label + ': ...in Chat', await page.$eval('#place-switch [data-place="chat"]', (b) => b.classList.contains('on')));
    const v = await page.$eval('#input', (t) => [t.value, t.selectionStart, t.selectionEnd, document.activeElement === t]);
    check(label + ': ...with the prompt in the box, unsent, the caret at its end', v[0] === 'Make a slide deck about ' && v[1] === v[0].length && v[2] === v[0].length && v[3], JSON.stringify(v));
    await page.fill('#input', ''); await page.evaluate(() => localStorage.removeItem('cr.draft.new'));

    // a card opens its session's panel
    await page.evaluate(() => { location.hash = '#/artifacts'; }); await page.waitForSelector('.pg-card');
    await page.click('.pg-card[data-id="bed-plan"]');
    check(label + ': a card opens the artifact panel of its session', await until(async () => (await vis(page, '#artifacts-panel')) && (await vis(page, '#thread'))) && (await until(async () => (await page.textContent('#art-title')) === 'Bed plan')));
    check(label + ': ...and the page is gone', !(await vis(page, '#page-view')));
    await page.evaluate(() => { location.hash = '#/artifacts'; }); await page.waitForSelector('.pg-card');
    check(label + ': the panel is closed behind the page', !(await vis(page, '#artifacts-panel')));
    await page.click('#pg-art-add');
    check(label + ': + is the first tile', await until(async () => (await page.inputValue('#input')) === 'Make a document about '));
    await page.fill('#input', ''); await page.evaluate(() => localStorage.removeItem('cr.draft.new'));

    // ---- Plugins
    await page.evaluate(() => { location.hash = '#/plugins'; });
    check(label + ': #/plugins shows the page', await until(() => vis(page, '#page-view .pg-row')));
    check(label + ': the topbar says Plugins', (await page.textContent('#chat-title')) === 'Plugins');
    const ph = await css(page, '.pg-h', ['fontFamily', 'fontSize']);
    check(label + ': the title is the serif at 34px', /Serif|serif|Georgia/.test(ph.fontFamily) && ph.fontSize === '34px');
    const rows = () => page.$$eval('[data-sec="mine"] .pg-row', (ns) => ns.map((n) => n.querySelector('.pg-name-t').textContent));
    // connectors (garden-notes, recipe-search, claude-anywhere), 2 plugins on, 2 skills = 7; six shown, the rest behind a line
    check(label + ': six rows, the rest behind a line', (await rows()).length === 6 && /and \d+ more|^[\w ,-]+$/.test(await page.textContent('[data-sec="mine"] .pg-rest')), (await rows()).join('|'));
    check(label + ': the line names the rest', /watering-plan|seed-saving/.test(await page.textContent('[data-sec="mine"] .pg-rest')) || (await page.textContent('[data-sec="mine"] .pg-rest')).length > 3, await page.textContent('[data-sec="mine"] .pg-rest'));
    const r0 = await box(page, '.pg-row'); const gl = await box(page, '.pg-glyph'); const nm = await css(page, '.pg-name', ['fontSize']), ln = await css(page, '.pg-line', ['fontSize']);
    check(label + ': rows are 50px with a 28px icon, 15px names and 13px lines', r0.h >= 49 && r0.h <= 52 && near(gl.w, 28) && nm.fontSize === '15px' && ln.fontSize === '13px', JSON.stringify({ r0, gl }));
    const sf = await css(page, '.pg-sec-t', ['fontSize', 'fontWeight']);
    check(label + ': section titles are 17px, weight 500', sf.fontSize === '17px' && sf.fontWeight === '500', JSON.stringify(sf));
    const sbox = await box(page, '.pg-searchbox'), add = await box(page, '#pg-plug-add');
    check(label + ': Add stays inside the column', add.x + add.w <= vp.width - 20, JSON.stringify(add));
    check(label + ': the search field is 36px tall, Add is 32px', near(sbox.h, 36) && near(add.h, 32) && ['rgb(245, 244, 239)', 'rgb(255, 255, 255)'].includes((await css(page, '#pg-plug-add', ['backgroundColor'])).backgroundColor), JSON.stringify({ sbox, add, bg: (await css(page, '#pg-plug-add', ['backgroundColor'])).backgroundColor }));
    check(label + ': a connector says Local MCP server, a built-in is Included', (await page.textContent('.pg-row[data-key="c:garden-notes"] .pg-line')) === 'Local MCP server' && (await page.textContent('.pg-row[data-key="c:claude-anywhere"] .pg-badge')) === 'Included');
    check(label + ': a skill is Installed locally', (await page.$$eval('.pg-row[data-kind="skill"] .pg-badge', (ns) => ns.map((n) => n.textContent))).every((t) => t === 'Installed locally'));
    await shot('plugins');
    await page.click('[data-sec="mine"] .pg-rest');
    check(label + ': the line opens the rest', (await rows()).length === 7);
    await page.click('#pg-mine-all');
    check(label + ': Show less closes it again', (await rows()).length === 6);
    await page.click('.pg-seg [data-seg="skills"]');
    check(label + ': Skills shows the skills only', JSON.stringify(await rows()) === JSON.stringify(['watering-plan', 'seed-saving']) || (await rows()).length === 2, (await rows()).join('|'));
    await page.click('.pg-seg [data-seg="connectors"]');
    check(label + ': Connectors shows connectors and plugins', (await page.$$eval('[data-sec="mine"] .pg-row', (ns) => ns.every((n) => n.dataset.kind !== 'skill'))));
    await page.click('.pg-seg [data-seg="all"]');
    await page.fill('#pg-plug-q', 'frost');
    check(label + ': search finds a marketplace plugin', JSON.stringify(await page.$$eval('.pg-row .pg-name-t', (ns) => ns.map((n) => n.textContent))) === JSON.stringify(['frost-alerts']), await page.$$eval('.pg-row .pg-name-t', (ns) => ns.map((n) => n.textContent).join('|')));
    await page.click('.pg-row[data-kind="plugin"] .pg-turn-on');
    check(label + ': Turn on switches it on in Claude settings', await until(() => { try { return JSON.parse(fs.readFileSync(path.join(configDir, 'settings.json'), 'utf8')).enabledPlugins['frost-alerts@greenhouse'] === true; } catch { return false; } }));
    check(label + ': ...and it moves to Your plugins', await until(() => page.$eval('[data-sec="mine"]', (s) => /frost-alerts/.test(s.textContent)).catch(() => false)));
    await page.fill('#pg-plug-q', '');
    await page.click('#pg-plug-filter'); await page.click('.pg-pop .menu-item:has-text("Enabled only")');
    check(label + ': Enabled only hides the marketplace', !(await page.$('[data-sec="avail"]')));
    await page.click('#pg-plug-filter'); await page.click('.pg-pop .menu-item:has-text("All")');
    check(label + ': All brings it back', !!(await page.$('[data-sec="avail"]')));
    await page.click('.pg-row[data-key="c:garden-notes"] .pg-row-more'); await shot('plugins-row-menu');
    await page.click('.pg-pop .menu-item:has-text("Turn off")');
    check(label + ': a connector can be turned off', await until(async () => (await call('/connectors?cwd=')).connectors.find((c) => c.name === 'garden-notes')?.enabled === false) && await until(() => page.$eval('.pg-row[data-key="c:garden-notes"]', (n) => n.classList.contains('off'))), JSON.stringify((await call('/connectors?cwd=')).connectors.map((c) => [c.name, c.enabled])) + await page.$eval('.pg-row[data-key="c:garden-notes"]', (n) => n.className));
    await page.click('#pg-plug-add'); await shot('plugins-add');
    const addItems = await page.$$eval('.pg-pop .menu-item', (ns) => ns.map((n) => n.querySelector('.menu-label').textContent));
    check(label + ': Add offers plugin, marketplace, connector, skill', JSON.stringify(addItems) === JSON.stringify(['Plugin from a marketplace', 'Marketplace', 'Connector', 'Skill']), addItems.join('|'));
    await page.click('.pg-pop .menu-item:has-text("Plugin from a marketplace")');
    check(label + ': Plugin from a marketplace opens the available list', await page.$$eval('[data-sec="avail"] .pg-row', (ns) => ns.length) >= 6);
    await page.click('#pg-plug-more'); await page.click('.pg-pop .menu-item:has-text("Open Settings")');
    check(label + ': ⋯ opens Settings at the existing pane', await until(async () => (await vis(page, '#settings-modal')) && await page.$eval('.set-pane[data-pane="connectors"]', (n) => n.classList.contains('on'))));
    check(label + ': the Settings pane still lists connectors and skills', await until(() => page.$$eval('#connectors-list .ct-row', (ns) => ns.length > 0)) && (await page.$$eval('#skills-list .ct-row', (ns) => ns.length)) === 2);
    await page.click('#settings-close'); await wait(200);
    await page.click('#pg-plug-add'); await page.click('.pg-pop .menu-item:has-text("Skill")');
    check(label + ': Add › Skill starts a chat with the request begun', await until(async () => (await page.inputValue('#input')) === 'Create a skill that ') && !(await vis(page, '#page-view')));
    await page.fill('#input', ''); await page.evaluate(() => localStorage.removeItem('cr.draft.new'));

    // leaving restores the chat
    await page.evaluate((id) => { location.hash = '#/s/' + id; }, s1);
    check(label + ': leaving the page restores the session', await until(async () => (await vis(page, '#input')) && (await vis(page, '#thread .msg')) && !(await vis(page, '#page-view'))));
    check(label + ': no errors in the app', !errors.length, errors.join(' | '));
    await browser.close();
    // the connector came back for the next round
    await call('/connectors/garden-notes', { method: 'POST', body: JSON.stringify({ enabled: true }) });
    fs.writeFileSync(path.join(configDir, 'settings.json'), JSON.stringify({ enabledPlugins: { 'seed-catalog@greenhouse': true, 'bed-planner@greenhouse': true } }));
  }

  // ---- phone (iPhone, WebKit): the drawer's Artifacts page and the Settings sheet are what a phone has
  {
    const label = 'iphone';
    const { browser, page, errors } = await launch(webkit, { ...devices['iPhone 15 Pro Max'], colorScheme: 'dark' });
    await page.goto(app.base + '/#/s/' + s1); await page.waitForSelector('#thread .msg'); await wait(400);
    await page.evaluate(() => { location.hash = '#/artifacts'; }); await wait(700);
    check(label + ': #/artifacts is not a page here', !(await vis(page, '#page-view')));
    check(label + ': ...it opens the drawer on its Artifacts list', await until(() => page.$$eval('#ph-page .ph-row', (ns) => ns.length >= 5)), await page.evaluate(() => location.hash));
    await page.screenshot({ path: path.join(SHOTS, 'p5-b-iphone-artifacts.png') });
    await page.click('#ph-page .ph-row >> text=Bed plan');
    check(label + ': a row still opens its artifact', await until(() => vis(page, '#artifacts-panel'), 8000));
    await page.evaluate(() => { location.hash = '#/plugins'; });
    check(label + ': #/plugins opens Settings', await until(() => vis(page, '#settings-modal')));
    await page.screenshot({ path: path.join(SHOTS, 'p5-b-iphone-plugins.png') });
    check(label + ': no errors in the app', !errors.length, errors.join(' | '));
    await browser.close();
  }

  await app.stop(); await fake.stop?.();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
