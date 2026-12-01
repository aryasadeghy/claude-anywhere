// Claude's two places, Chat and Code:
//   - the sidebar has a Chat | Code switch; Code lists the sessions in a folder, Chat the chats with none;
//   - New in Chat is a chat with no folder ("How can I help you today?", no folder chips), in Code a
//     session in the folder picked; the first message of a new chat makes a no-folder chat;
//   - opening a session moves to its place, and the place picked survives a reload;
//   - on a phone the drawer's Chats and Code rows are the switch (phone-nav.cjs walks those).
// Shots in test/ui/shots/chat-code-*.png. Turns go to the fake API: no account, nothing real.
//
//   npm i --no-save playwright && npx playwright install chromium webkit
//   node test/ui/chat-code.cjs          (PW_CHANNEL=chrome to use an installed Chrome)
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
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-ui-chatcode-'));
  const dataDir = path.join(tmp, 'data'), configDir = path.join(tmp, 'claude'), chats = path.join(tmp, 'chats');
  const project = path.join(tmp, 'garden'); fs.mkdirSync(project, { recursive: true });
  const fake = await fx.startFakeApi();
  const app = await fx.startApp({ port: await fx.freePort(), dataDir, configDir, env: { ...fx.fakeApiEnv(fake), CLAUDE_ANYWHERE_CHATS_DIR: chats } });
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
  fs.mkdirSync(path.join(chats, 'c1'), { recursive: true }); fs.mkdirSync(path.join(chats, 'c2'), { recursive: true });
  const s1 = mk(1, 'Plant the tomatoes', project, 5);
  const s2 = mk(2, 'Ideas for a reading nook', path.join(chats, 'c1'), 10);
  mk(3, 'Translate a recipe', path.join(chats, 'c2'), 20);
  mk(4, 'Water the herbs', project, 30);
  await until(async () => (await call('/sessions')).length >= 4, 8000);
  // The drawer follows Group by now; these checks are about its flat Recents, which is None.
  await call('/sidebar/prefs', { method: 'POST', body: JSON.stringify({ groupBy: 'none' }) });

  const titles = (page) => page.$$eval('#session-list .session-item .t', (ns) => ns.map((n) => n.textContent.trim()));
  async function launch(browserType, opts) {
    const browser = await browserType.launch(channel && browserType === chromium ? { channel } : {});
    const ctx = await browser.newContext(opts);
    await ctx.addInitScript((token) => { if (window.top === window) { localStorage.setItem('cr.accountChosen', '1'); localStorage.setItem('cr.token', token); } }, app.token);
    const page = await ctx.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    return { browser, page, errors };
  }

  // ---- desktop, dark then light
  for (const scheme of ['dark', 'light']) {
    const label = 'desktop-' + scheme;
    const { browser, page, errors } = await launch(chromium, { viewport: { width: 1380, height: 860 }, colorScheme: scheme });
    const shot = (n) => page.screenshot({ path: path.join(SHOTS, `chat-code-${label}-${n}.png`) });
    await page.goto(app.base + '/#/s/' + s1);
    await page.waitForSelector('#thread .msg'); await wait(400);
    check(label + ': the switch shows Chat and Code', (await page.$$eval('#place-switch button', (bs) => bs.map((b) => b.title))).join('|') === 'Chat|Code' && await page.isVisible('#place-switch'));
    check(label + ': a folder session is in Code', await page.$eval('#place-switch [data-place="code"]', (b) => b.classList.contains('on')));
    let t = await titles(page);
    check(label + ': Code lists the folder sessions only', t.includes('Plant the tomatoes') && t.includes('Water the herbs') && !t.includes('Ideas for a reading nook'), t.join('|'));
    await shot('code');

    await page.click('#place-switch [data-place="chat"]');
    check(label + ': Chat goes to a new chat', await until(async () => (await page.evaluate(() => location.hash)) === '#/' && await page.isVisible('#empty.show')));
    t = await titles(page);
    check(label + ': Chat lists the chats only', t.includes('Ideas for a reading nook') && t.includes('Translate a recipe') && !t.some((x) => /tomatoes|herbs/.test(x)), t.join('|'));
    check(label + ': ...asks "How can I help you today?"', (await page.getAttribute('#input', 'placeholder')) === 'How can I help you today?');
    check(label + ': ...with no folder chips', !(await page.isVisible('#new-bar')));
    check(label + ': ...and says New chat', (await page.textContent('#new-chat-label')).trim() === 'New chat' && (await page.textContent('#chat-title')).trim() === 'New chat');
    await shot('chat-new');

    if (scheme === 'dark') {
      // The first message of a new chat makes a chat with no folder, listed under Chat.
      const before = (await call('/sessions')).length;
      await page.fill('#input', 'Say hi in five words');
      await page.keyboard.press('Enter');
      check(label + ': sending makes a new chat', await until(async () => (await call('/sessions')).length > before, 20000));
      const made = (await call('/sessions')).find((s) => !['Plant the tomatoes', 'Water the herbs', 'Ideas for a reading nook', 'Translate a recipe'].includes(s.title));
      check(label + ': ...with no folder', !!made?.chat, JSON.stringify(made && { chat: made.chat, cwd: made.cwd }));
      const listed = await until(async () => (await titles(page)).length === 3, 15000);
      check(label + ': ...listed under Chat', listed, 'list: ' + (await titles(page)).join('|') + ' / html: ' + (await page.$eval('#session-list', (n) => n.innerText.slice(0, 200))));
      await until(async () => !(await page.$eval('#app', (a) => a.classList.contains('running'))), 15000);
      await wait(600);
      await shot('chat-turn');
    }

    // A reload keeps the place; opening a session from the other place moves there.
    await page.reload(); await page.waitForSelector('#session-list .session-item'); await wait(300);
    check(label + ': the place survives a reload', await page.$eval('#place-switch [data-place="chat"]', (b) => b.classList.contains('on')));
    await page.evaluate((id) => { location.hash = '#/s/' + id; }, s1);
    check(label + ': opening a folder session moves to Code', await until(() => page.$eval('#place-switch [data-place="code"]', (b) => b.classList.contains('on'))));
    check(label + ': ...and lists Code beside it', (await titles(page)).includes('Plant the tomatoes') && !(await titles(page)).includes('Translate a recipe'));
    await page.evaluate((id) => { location.hash = '#/s/' + id; }, s2);
    check(label + ': opening a chat moves to Chat', await until(() => page.$eval('#place-switch [data-place="chat"]', (b) => b.classList.contains('on'))));

    await page.click('#place-switch [data-place="code"]');
    check(label + ': New in Code has the folder chips back', await until(() => page.isVisible('#new-bar')) && (await page.getAttribute('#input', 'placeholder')) === 'Describe a task or ask a question');
    await page.evaluate(() => document.querySelector('#search-btn').click()); await page.fill('#search-input', 'recipe'); await wait(200);
    check(label + ': a search looks in both places', (await titles(page)).includes('Translate a recipe'), (await titles(page)).join('|'));
    await page.evaluate(() => document.querySelector('#search-btn').click()); await wait(150);
    await shot('code-new');
    // The place is its own setting: the permission mode next to the box is untouched by it.
    const pm = await page.evaluate(() => [localStorage.getItem('cr.place'), localStorage.getItem('cr.mode'), document.querySelector('#mode-name')?.textContent]);
    check(label + ': the permission mode is left alone', pm[0] === 'code' && !['chat', 'code'].includes(pm[1]) && !/chat|code/i.test(pm[2] || ''), pm.join(' / '));
    check(label + ': no errors in the app', !errors.length, errors.join(' | '));
    await browser.close();
  }

  // ---- phone (iPhone, WebKit): the drawer's Chats and Code rows
  {
    const label = 'iphone';
    const { browser, page, errors } = await launch(webkit, { ...devices['iPhone 15 Pro Max'], colorScheme: 'dark' });
    await page.goto(app.base + '/#/s/' + s1);
    await page.waitForSelector('#thread .msg'); await wait(400);
    await page.click('#sidebar-open'); await wait(400);
    check(label + ': the desktop switch is not on a phone', !(await page.isVisible('#place-switch')));
    await page.screenshot({ path: path.join(SHOTS, 'chat-code-iphone-code.png') });
    await page.click('#ph-nav [data-nav="chat"]'); await wait(300);
    const t = await page.$$eval('.project-group.ph-recents .session-item .t', (ns) => ns.map((n) => n.textContent.trim()));
    check(label + ': Chats lists the chats', t.length >= 2 && t.every((x) => !/tomatoes|herbs/.test(x)), t.join('|'));
    check(label + ': the pill says New chat', (await page.textContent('#ph-new')).trim() === 'New chat');
    await page.screenshot({ path: path.join(SHOTS, 'chat-code-iphone-chats.png') });
    await page.click('#ph-new'); await wait(500);
    check(label + ': New chat opens a chat with no folder', (await page.getAttribute('#input', 'placeholder')) === 'How can I help you today?' && !(await page.isVisible('#new-bar')));
    await page.screenshot({ path: path.join(SHOTS, 'chat-code-iphone-new-chat.png') });
    check(label + ': no errors in the app', !errors.length, errors.join(' | '));
    await browser.close();
  }

  await app.stop(); await fake.stop?.();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
