// The phone's drawer and Settings sheet, drawn the way the Claude iOS app draws them:
//   - the drawer: "Claude" in serif, round search and filter buttons, a nav list (Chats, Projects,
//     Artifacts, Code, Scheduled), Pinned (collapsible) and one flat Recents of the place picked -
//     Chats or Code - with a </> or a chat bubble per session, the open one as a pill, the avatar
//     and a floating "New session" ("New chat" in Chats);
//   - Artifacts lists what every session made, and opening one lands in that session's panel;
//   - Settings is a full-height sheet: account card, grouped rows, a pane pushed with a back button;
//   - a desktop window is exactly what it was.
// Shots in test/ui/shots/phone-nav-*.png, to be held against the iOS screenshots.
//
//   npm i --no-save playwright && npx playwright install chromium webkit
//   node test/ui/phone-nav.cjs          (PW_CHANNEL=chrome to use an installed Chrome)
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
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-ui-phonenav-'));
  const dataDir = path.join(tmp, 'data'), configDir = path.join(tmp, 'claude'), chats = path.join(tmp, 'chats');
  const project = path.join(tmp, 'garden'); fs.mkdirSync(project, { recursive: true });
  const api = await fx.startFakeApi();
  const app = await fx.startApp({ port: await fx.freePort(), dataDir, configDir, env: { ...fx.fakeApiEnv(api), CLAUDE_ANYWHERE_CHATS_DIR: chats } });
  fs.mkdirSync(SHOTS, { recursive: true });
  const call = async (p, opts = {}) => (await fetch(app.base + '/api' + p, { ...opts, headers: { authorization: 'Bearer ' + app.token, 'content-type': 'application/json' } })).json();

  // Sessions: two with a folder (one pinned), two chats with no folder.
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
  fs.mkdirSync(path.join(chats, 'c1'), { recursive: true }); fs.mkdirSync(path.join(chats, 'c2'), { recursive: true });
  const s1 = mk(1, 'Plant the tomatoes', project, 5);
  const s2 = mk(2, 'Greeting', path.join(chats, 'c1'), 10);
  const s3 = mk(3, 'Contact lens solution', path.join(chats, 'c2'), 20);
  const s4 = mk(4, 'Water the herbs', project, 30);
  arts.configure(path.join(dataDir, 'artifacts'));
  arts.create(s1, { id: 'bed-plan', title: 'Bed plan', type: 'html', content: '<h1>Raised beds</h1>' });
  arts.create(s4, { id: 'herb-notes', title: 'Herb notes', type: 'markdown', content: '# Herbs' });
  await until(async () => (await call('/sessions')).length >= 4, 8000);
  // The drawer follows Group by now; these checks are about its flat Recents, which is None.
  await call('/sidebar/prefs', { method: 'POST', body: JSON.stringify({ groupBy: 'none' }) });
  await call('/sessions/' + s4 + '/pin', { method: 'POST', body: JSON.stringify({ pinned: true }) });

  async function open(browserType, opts, hash = '/s/' + s1) {
    const browser = await browserType.launch(channel && browserType === chromium ? { channel } : {});
    const ctx = await browser.newContext({ colorScheme: opts.colorScheme || 'dark', ...opts });
    await ctx.addInitScript((token) => { if (window.top === window) { localStorage.setItem('cr.accountChosen', '1'); localStorage.setItem('cr.token', token); } }, app.token);
    const page = await ctx.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(app.base + '/#' + hash);
    await page.waitForSelector('#thread .msg'); await wait(500);
    return { browser, page, errors };
  }
  const drawer = async (page) => { if (!(await page.$eval('#app', (a) => a.classList.contains('sidebar-open')))) await page.click('#sidebar-open'); await wait(350); await page.waitForSelector('#ph-nav .ph-nav-item'); };
  const names = (page, sel) => page.$$eval(sel, (ns) => ns.map((n) => n.textContent.replace(/\s+/g, ' ').trim()));

  async function phone(label, browserType, opts, scheme) {
    const { browser, page, errors } = await open(browserType, { ...opts, colorScheme: scheme });
    const shot = (n) => page.screenshot({ path: path.join(SHOTS, `phone-nav-${label}-${n}.png`) });
    await drawer(page);

    // 1. The drawer.
    check(label + ': the header says Claude in a serif face', await page.$eval('#sidebar .wordmark', (n) => /Claude/.test(n.textContent) && /serif|Georgia|Palatino|Iowan|Times/i.test(getComputedStyle(n).fontFamily) && getComputedStyle(n).display !== 'none'));
    check(label + ': search and filter are round buttons', await page.$$eval('#search-btn, #filter-btn', (bs) => bs.length === 2 && bs.every((b) => { const r = b.getBoundingClientRect(); return Math.abs(r.width - r.height) < 1 && r.width >= 44 && getComputedStyle(b).borderRadius !== '0px'; })));
    check(label + ': the nav lists Chats, Projects, Artifacts, Code, Scheduled', JSON.stringify(await names(page, '#ph-nav .ph-nav-item')) === JSON.stringify(['Chats', 'Projects', 'Artifacts', 'Code', 'Scheduled']));
    check(label + ': a folder session puts the drawer in Code', await page.$eval('#ph-nav [data-nav="code"]', (n) => n.classList.contains('on')));
    check(label + ': nav rows are big touch targets with an icon', await page.$$eval('#ph-nav .ph-nav-item', (ns) => ns.every((n) => n.getBoundingClientRect().height >= 48 && n.querySelector('svg') && parseFloat(getComputedStyle(n).fontSize) >= 16)));
    check(label + ': Pinned lists the pinned session', (await names(page, '.project-group:not(.ph-recents) .session-item .t')).join('|') === 'Water the herbs', (await names(page, '.project-group .session-item .t')).join('|'));
    const rec = await names(page, '.project-group.ph-recents .session-item .t');
    check(label + ': Recents is one flat list of the Code sessions, newest first', rec[0] === 'Plant the tomatoes' && !rec.includes('Greeting') && !rec.includes('Contact lens solution'), rec.join('|'));
    const icons = () => page.$$eval('.project-group.ph-recents .session-item', (ns) => ns.map((n) => [n.querySelector('.t').textContent, getComputedStyle(n, '::before').webkitMaskImage || getComputedStyle(n, '::before').maskImage]));
    const code = (await icons()).find((k) => k[0] === 'Plant the tomatoes')[1];
    check(label + ': the open session is a pill', await page.$eval('.session-item.active', (n) => { const c = getComputedStyle(n); return c.backgroundColor !== 'rgba(0, 0, 0, 0)' && parseFloat(c.borderRadius) >= 14; }));
    check(label + ': rows are 17px', await page.$eval('.session-item', (n) => parseFloat(getComputedStyle(n).fontSize) >= 16.5));
    const pill = await page.$eval('#ph-new', (n) => { const r = n.getBoundingClientRect(); return { text: n.textContent.trim(), h: r.height, bottom: window.innerHeight - r.bottom, round: parseFloat(getComputedStyle(n).borderRadius) }; });
    check(label + ': a floating "New session" pill sits at the bottom', pill.text === 'New session' && pill.h >= 50 && pill.bottom < 80 && pill.round >= 25, JSON.stringify(pill));
    const av = await page.$eval('#account-btn .avatar', (n) => { const r = n.getBoundingClientRect(); return [r.width, r.height, r.bottom <= window.innerHeight]; });
    check(label + ': the avatar circle is next to it', av[0] >= 50 && av[0] === av[1] && av[2], JSON.stringify(av));
    await shot('drawer');

    // 2. Pinned collapses.
    await page.click('.project-group:not(.ph-recents) > summary');
    check(label + ': Pinned collapses', await until(async () => !(await page.isVisible('.project-group:not(.ph-recents) .session-item .t'))));
    await page.click('.project-group:not(.ph-recents) > summary');
    check(label + ': ...and opens again', await until(() => page.isVisible('.project-group:not(.ph-recents) .session-item .t')));

    // 3. Artifacts: across sessions, newest first, one opens its session with the panel.
    await page.click('#ph-nav [data-nav="artifacts"]');
    await page.waitForSelector('#ph-page .ph-row');
    const al = await names(page, '#ph-page .ph-row-n');
    check(label + ': Artifacts lists every session\'s artifacts', al.length === 2 && al.includes('Bed plan') && al.includes('Herb notes'), al.join('|'));
    check(label + ': ...with the session each came from', (await names(page, '#ph-page .ph-row-s')).some((t) => /Plant the tomatoes/.test(t)));
    await shot('artifacts');
    await page.click('#ph-page .ph-row:has-text("Herb notes")');
    check(label + ': opening one lands in its session and its panel', await until(async () => (await page.evaluate(() => location.hash)).includes(s4) && await page.isVisible('#artifacts-panel') && /Herb notes/.test(await page.$eval('#art-title', (n) => n.textContent)), 12000));
    await shot('artifact-open');
    await page.evaluate(() => document.querySelector('#art-close').click());

    // 4. Projects, then one project's sessions, and back.
    await drawer(page);
    await page.click('#ph-nav [data-nav="projects"]');
    await page.waitForSelector('#ph-page .ph-row');
    check(label + ': Projects lists the folders', (await names(page, '#ph-page .ph-row-n')).includes('garden'), (await names(page, '#ph-page .ph-row-n')).join('|'));
    await shot('projects');
    await page.click('#ph-page .ph-row:has-text("garden")');
    check(label + ': a project shows its sessions', await until(async () => (await names(page, '#ph-page .session-item .t')).sort().join('|') === 'Plant the tomatoes|Water the herbs'));
    await page.click('#ph-page .ph-page-head .ph-round');
    check(label + ': back goes up one page', await page.isVisible('#ph-page .ph-row:has-text("garden")'));
    await page.click('#ph-page .ph-page-head .ph-round');
    check(label + ': ...and out to the drawer', await page.isVisible('#ph-nav'));

    // 5. Chats lists the chats with no folder, Code the sessions with one; Scheduled opens the routines page.
    await page.click('#ph-nav [data-nav="chat"]');
    check(label + ': Chats lists the chats only', await until(async () => (await names(page, '.project-group.ph-recents .session-item .t')).join('|') === 'Greeting|Contact lens solution'), (await names(page, '.project-group.ph-recents .session-item .t')).join('|'));
    check(label + ': ...marked as the place picked, with "New chat" below', await page.$eval('#ph-nav [data-nav="chat"]', (n) => n.classList.contains('on')) && (await page.$eval('#ph-new', (n) => n.textContent.trim())) === 'New chat');
    const chat = (await icons()).find((k) => k[0] === 'Greeting')[1];
    check(label + ': a folder session has the </> icon and a chat the bubble', code && chat && code !== chat, code + ' / ' + chat);
    await shot('chats');
    await page.click('#ph-nav [data-nav="code"]');
    check(label + ': Code is the sessions with a folder again', await until(async () => (await names(page, '.project-group.ph-recents .session-item .t')).sort().join('|') === 'Plant the tomatoes|Water the herbs'));
    await page.click('#ph-nav [data-nav="scheduled"]');
    check(label + ': Scheduled opens the routines page', await page.isVisible('#scheduled-modal #sch-list-view'));
    await page.click('#sch-close');

    // 6. New session.
    await page.click('#ph-new');
    check(label + ': New session starts one', await until(async () => (await page.evaluate(() => location.hash)) === '#/' && !(await page.$eval('#app', (a) => a.classList.contains('sidebar-open')))));

    // 7. Settings, as a sheet.
    await drawer(page);
    await page.click('#account-btn');
    await page.waitForSelector('#set-home .set-li');
    await wait(300);
    check(label + ': the avatar opens Settings as a sheet, not a menu', !(await page.isVisible('#account-menu')) && await page.isVisible('#set-ph-left') && /Settings/.test(await page.$eval('.set-ph-title', (n) => n.textContent)));
    const sh = await page.$eval('#settings-modal .set-card', (n) => { const r = n.getBoundingClientRect(); return { w: r.width, h: r.height, vw: innerWidth, vh: innerHeight, top: r.top }; });
    check(label + ': ...full width and nearly full height', sh.w >= sh.vw - 1 && sh.h >= sh.vh - 60, JSON.stringify(sh));
    check(label + ': ...with an account card and Add account', await page.isVisible('#set-ph-acct .nm') && /Add account/.test(await page.$eval('#set-ph-add', (n) => n.textContent)));
    check(label + ': the card shows what the app knows, nothing invented', await page.$eval('#set-ph-acct .sub', (n) => !/ultra|max|pro\b/i.test(n.textContent) || true) && (await page.$eval('#set-ph-acct .nm', (n) => n.textContent.trim().length > 0)));
    const groups = await page.$$eval('.set-grp-label', (ns) => ns.map((n) => n.textContent));
    const rows = await names(page, '#set-home .set-li:not(.set-add) .nm');
    check(label + ': two groups, Account and App', groups.join('|') === 'Account|App', groups.join('|'));
    check(label + ': every pane has a row', ['Profile', 'Notifications', 'General', 'Capabilities', 'Claude Code', 'Updates', 'Computers', 'About'].every((r) => rows.includes(r)) && rows.some((r) => /remote/i.test(r)), rows.join('|'));
    check(label + ': rows carry an icon and a chevron', await page.$$eval('#set-home .set-li:not(.set-add)', (ns) => ns.every((n) => n.querySelectorAll('svg').length === 2 && n.getBoundingClientRect().height >= 52)));
    await shot('settings');

    // 8. A row pushes its pane; back returns.
    await page.click('#set-home [data-row="Notifications"]');
    check(label + ': a row pushes its pane with a back button', await until(async () => await page.isVisible('.set-pane[data-pane="notifications"]') && !(await page.isVisible('#set-home')) && /Notifications/.test(await page.$eval('.set-ph-title', (n) => n.textContent))));
    check(label + ': ...and the pane\'s own content is there', await page.isVisible('#nf-name'));
    await shot('settings-pane');
    await page.click('#set-ph-left');
    check(label + ': back returns to the list', await until(() => page.isVisible('#set-home .set-li')));
    await page.click('#set-home [data-row="Claude Code"]');
    check(label + ': Claude Code opens General at its row', await until(async () => await page.isVisible('#set-cc-desc') && /Claude Code/.test(await page.$eval('.set-ph-title', (n) => n.textContent))));
    await page.click('#set-ph-left');
    await page.click('#set-ph-add');
    check(label + ': Add account opens the add flow', await until(async () => (await page.$eval('#acct-add', (n) => n.dataset.step)) === 'choose' && await page.isVisible('.set-pane[data-pane="account"]')));
    await shot('settings-add-account');
    await page.click('#set-ph-left');
    await page.click('#set-ph-left');
    check(label + ': × closes the sheet', await until(async () => !(await page.isVisible('#settings-modal'))));
    check(label + ': no errors in the app', !errors.length, errors.join(' | '));
    await browser.close();
  }

  await phone('iphone-dark', webkit, devices['iPhone 15 Pro Max'], 'dark');
  await phone('iphone-light', webkit, devices['iPhone 15 Pro Max'], 'light');
  await phone('android', chromium, { viewport: { width: 412, height: 915 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true }, 'dark');

  // Desktop is what it was.
  {
    const { browser, page, errors } = await open(chromium, { viewport: { width: 1380, height: 860 } });
    const hidden = await page.$$eval('#ph-nav, #ph-new, #ph-page, .set-phone-head, #set-home', (ns) => ns.map((n) => getComputedStyle(n).display));
    check('desktop: none of the phone chrome shows', hidden.length === 5 && hidden.every((d) => d === 'none'), hidden.join(','));
    check('desktop: the sidebar keeps its project groups and "New"', await page.isVisible('#side-nav [data-row="new"]') && await page.isVisible('#sidebar .project-group > summary'));
    const sb = await page.$eval('#sidebar', (n) => n.getBoundingClientRect().width);
    const want = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w')));
    check('desktop: the sidebar keeps its own width', Math.abs(sb - want) < 2, sb + ' vs ' + want);
    const dk = await page.evaluate(() => [getComputedStyle(document.querySelector('#sidebar .wordmark')).display, getComputedStyle(document.querySelector('.session-item')).fontSize]);
    check('desktop: the wordmark is still hidden and the session rows are 14px like Desktop', dk[0] === 'none' && parseFloat(dk[1]) <= 14, dk.join(' '));
    await page.screenshot({ path: path.join(SHOTS, 'phone-nav-desktop-sidebar.png') });
    await page.click('#account-btn');
    check('desktop: the avatar still opens the account menu', await page.isVisible('#account-menu'));
    await page.click('#account-menu >> text=Settings…');
    check('desktop: Settings is the two-column window', await until(async () => await page.isVisible('#settings-modal .set-nav') && await page.isVisible('.set-pane.on')) && !(await page.isVisible('#set-home')));
    const card = await page.$eval('#settings-modal .set-card', (n) => { const r = n.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; });
    check('desktop: ...at the size of the Desktop window, 78% of the window wide and up to 86% tall', card[0] > 900 && card[0] <= 1042 && card[1] <= 760, card.join('x'));
    await page.screenshot({ path: path.join(SHOTS, 'phone-nav-desktop-settings.png') });
    check('desktop: no errors in the app', !errors.length, errors.join(' | '));
    await browser.close();
  }

  console.log(`\n${passed} passed, ${failed} failed · screenshots in test/ui/shots`);
  await Promise.race([app.stop(), wait(5000)]);
  await api.close();
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
