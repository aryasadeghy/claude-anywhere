/* claude-anywhere client. Plain JS, no build step. */
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

  const state = {
    token: null, userName: '', host: '',
    sessions: [], projects: [], cwd: localStorage.getItem('cr.cwd') || '',
    current: null,       // session id or null for "new chat"
    running: false,      // a live run of ours is open (its SSE): a send is queued into it, not started fresh
    answering: false,    // Claude is actively producing this turn: the "Working" pill, the status line, the Stop button
    es: null, lastEventId: -1,
    live: null,          // streaming assistant message being built
    transcriptView: 'normal', // this session's: Normal, Thinking (reads it) or Verbose (+ tool detail)
  };
  try { state.token = localStorage.getItem('cr.token'); } catch {}
  // The desktop app opens its own window already signed in.
  try {
    const u = new URL(location.href);
    if (u.searchParams.get('auto')) { state.token = u.searchParams.get('auto'); localStorage.setItem('cr.token', state.token); u.searchParams.delete('auto'); history.replaceState(null, '', u.pathname + u.search + u.hash); }
  } catch {}

  // ---------- api ----------
  async function api(path, opts = {}) {
    const res = await fetch('/api' + path, { ...opts, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + state.token, ...(opts.headers || {}) } });
    if (res.status === 401) { logout(); throw new Error('Unauthorized'); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { status: res.status });
    return data;
  }

  // ---------- markdown ----------
  marked.setOptions({ breaks: true, gfm: true });
  // Images in an answer that point at files on the PC (`![card](out/share.png)`,
  // `C:\...\shot.png`) are fetched through the server, so they show like in Desktop.
  // `sid`: the session whose conversation shows the file - the server serves a file outside every
  // session's folder (a picture in Downloads) when that session names it.
  const localFileUrl = (href) => `/api/file?token=${encodeURIComponent(state.token || '')}&cwd=${encodeURIComponent(state.cwd || '')}&sid=${encodeURIComponent(state.current || '')}&path=${encodeURIComponent(href)}`;
  const isWebUrl = (h) => /^(https?:|data:|blob:)/i.test(h || '');
  const escapeAttr = (s) => String(s || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const isVideo = (h) => /\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(h || ''), isAudio = (h) => /\.(mp3|m4a|wav|ogg)(\?|#|$)/i.test(h || '');
  const mediaSrc = (href) => isWebUrl(href) ? href : localFileUrl(href.replace(/^file:\/\/\/?/i, ''));
  // Video and audio files an answer points at play inline (Desktop shows a player); images show as images.
  // A video sits in a rounded frame with one big play button, like Desktop; the native
  // controls appear once it plays.
  const videoHtml = (src) => `<div class="video-frame"><video preload="metadata" playsinline class="md-video" src="${escapeAttr(src)}"></video><button type="button" class="video-play" aria-label="Play"><svg viewBox="0 0 24 24" width="26" height="26"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg></button></div>`;
  function videoEl(src) { const t = document.createElement('template'); t.innerHTML = videoHtml(src); return t.content.firstElementChild; }
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('.video-play'); if (!btn) return;
    const v = btn.parentElement.querySelector('video'); if (!v) return;
    v.controls = true; btn.parentElement.classList.add('playing'); v.play().catch(() => {});
  });
  document.addEventListener('pause', (e) => { if (e.target.tagName === 'VIDEO' && e.target.ended) e.target.parentElement?.classList.remove('playing'); }, true);
  const COPY_SVG = '<svg viewBox="0 0 20 20" width="14" height="14"><rect x="7" y="7" width="9" height="9" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M13 7V5.5A1.5 1.5 0 0 0 11.5 4h-6A1.5 1.5 0 0 0 4 5.5v6A1.5 1.5 0 0 0 5.5 13H7" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>';
  marked.use({ renderer: {
    image({ href, title, text }) {
      if (isVideo(href)) return videoHtml(mediaSrc(href));
      if (isAudio(href)) return `<audio controls class="md-audio" src="${escapeAttr(mediaSrc(href))}"></audio>`;
      return `<img src="${escapeAttr(mediaSrc(href))}" alt="${escapeAttr(text)}"${title ? ` title="${escapeAttr(title)}"` : ''} loading="lazy" class="md-img">`;
    },
    // A link stays a link, as it does in Desktop. `![...](clip.mp4)` is how you ask for
    // a player; `[clip](clip.mp4)` is how you point at one, and clicking opens it here
    // rather than embedding it in the middle of a sentence.
    link({ href, title, tokens }) {
      const inner = this.parser.parseInline(tokens);
      // lib/app-prompt.mjs asks Claude to link what it points at: a terminal tab, another session.
      const tab = /^#terminal\/([\w-]+)$/.exec(href || '');
      if (tab) return `<a href="#" class="term-link" data-tab="${escapeAttr(tab[1])}">${inner}</a>`;
      if (/^#\/s\/[\w-]+$/.test(href || '')) return `<a href="${escapeAttr(href)}">${inner}</a>`;
      if (!isWebUrl(href)) return `<a href="#" class="file-link" data-path="${escapeAttr(href)}"${title ? ` title="${escapeAttr(title)}"` : ''}>${inner}</a>`;
      return `<a href="${escapeAttr(href)}"${title ? ` title="${escapeAttr(title)}"` : ''} target="_blank" rel="noopener">${inner}</a>`;
    },
    codespan({ text }) {
      const raw = String(text ?? '');
      const shown = escapeAttr(raw).replace(/&quot;/g, '"');
      return looksLikePath(raw)
        ? `<a href="#" class="file-link code" data-path="${escapeAttr(raw)}">${shown}</a>`
        : `<code>${shown}</code>`;
    },
    // A copy button on every fenced block; the language shows if the fence named one.
    code({ text, lang }) {
      const language = String(lang || '').trim().split(/\s+/)[0] || '';
      return `<div class="code-block"><div class="code-head"><span class="code-lang">${escapeAttr(language)}</span><button type="button" class="code-copy" title="Copy code">${COPY_SVG}</button></div><pre><code${language ? ` class="language-${escapeAttr(language)}"` : ''}>${escapeAttr(String(text ?? ''))}</code></pre></div>`;
    },
  } });
  // Math: $...$ and \(...\) inline, $$...$$ and \[...\] as their own block, rendered with KaTeX.
  // The inline $ rule is Pandoc's: the opening $ needs a non-space right after it, the closing
  // one a non-space right before and no digit right after - "$5 and $10" is two prices, read as
  // plain text, not a range read as one formula ("5 and $10").
  const katexHtml = (tex, displayMode) => { try { return katex.renderToString(tex, { throwOnError: false, displayMode }); } catch { return escapeAttr(tex); } };
  marked.use({ extensions: [
    {
      name: 'mathBlock', level: 'block',
      start(src) { const m = /\${2}|\\\[/.exec(src); return m?.index; },
      tokenizer(src) {
        const m = /^\$\$([\s\S]+?)\$\$/.exec(src) || /^\\\[([\s\S]+?)\\\]/.exec(src);
        if (m) return { type: 'mathBlock', raw: m[0], text: m[1].trim() };
      },
      renderer(token) { return `<p>${katexHtml(token.text, true)}</p>`; },
    },
    {
      name: 'mathInline', level: 'inline',
      start(src) { const m = /\$(?!\s)|\\\(/.exec(src); return m?.index; },
      tokenizer(src) {
        let m = /^\\\(([\s\S]+?)\\\)/.exec(src);
        if (!m) m = /^\$(?!\s)([^\n$]+?)(?<!\\)(?<!\s)\$(?!\d)/.exec(src);
        if (m) return { type: 'mathInline', raw: m[0], text: m[1].trim() };
      },
      renderer(token) { return katexHtml(token.text, false); },
    },
  ] });
  const md = (text) => DOMPurify.sanitize(marked.parse(text || ''), { USE_PROFILES: { html: true, svg: true, mathMl: true }, ADD_TAGS: ['video', 'audio', 'button', 'svg', 'path'], ADD_ATTR: ['loading', 'controls', 'preload', 'target', 'playsinline', 'aria-label', 'viewBox', 'fill', 'd'] });
  const stripHarness = (t) => String(t || '')
    .replace(/<(system-reminder|ide_opened_file|ide_selection|local-command-stdout|local-command-stderr|command-name|command-message|command-args|task-notification|function_results)[\s\S]*?<\/\1>/g, '')
    .replace(/<local-command-caveat>[\s\S]*?<\/local-command-caveat>/g, '')
    .trim();

  // Desktop draws an inline-code file path as a link and a bare file name as plain code:
  // `out/molavi.mp4` is clickable, `check-farsi.py` is not. The separator is the whole
  // rule — a name on its own is being talked about, a path is being pointed at.
  const CODE_PATH = /^(?:[A-Za-z]:[\\/]|[~.]{0,2}[\\/])?(?:[^\s\\/:*?"<>|]+[\\/])+[^\s\\/:*?"<>|]+$/;
  const looksLikePath = (s) => {
    const t = String(s || '').trim();
    if (!t || t.length > 300 || /\s/.test(t)) return false;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return false; // a URL is already a link
    return CODE_PATH.test(t);
  };

  // ---------- login ----------
  function showLogin(err) {
    $('#app').classList.add('hidden');
    $('#login').classList.remove('hidden');
    const e = $('#login-error'); e.hidden = !err; e.textContent = err || '';
    // Asked for a password by a computer whose password you got wrong: the list of the
    // others is the only useful thing on this screen, so it is on it.
    $('#login-computers').classList.toggle('hidden', !window.__TAURI__?.core?.invoke);
    $('#login-password').focus();
  }
  function logout() { try { localStorage.removeItem('cr.token'); } catch {} state.token = null; showLogin(); }
  async function login(password) {
    const res = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Wrong password');
    state.token = data.token; try { localStorage.setItem('cr.token', data.token); } catch {}
  }
  $('#login-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = $('#login-submit');
    btn.classList.add('busy'); btn.textContent = 'Signing in…';
    try { await login($('#login-password').value); boot(); }
    catch (e) { showLogin(e.message); }
    finally { btn.classList.remove('busy'); btn.textContent = 'Continue'; }
  });

  // ---------- one Settings window ----------
  // Account, computers and connectors were three modals opened from three different
  // places. They are the same kind of thing — what this app is pointed at rather than
  // what it is doing — so they are panes of one window now, as they are in Claude
  // Desktop. Each pane keeps the ids it had, so everything that filled them still does.
  const settingsModal = $('#settings-modal');
  let lastVersion = null; // the last /version answer, shared by the General and About panes
  function openSettings(pane = 'general') {
    settingsModal.classList.remove('hidden');
    if (phoneUI()) phSettingsShow(pane);
    settingsModal.querySelectorAll('.set-pane').forEach((p) => p.classList.toggle('on', p.dataset.pane === pane));
    settingsModal.querySelectorAll('.set-tab').forEach((t) => t.classList.toggle('sel', t.dataset.pane === pane));
    if (pane === 'general') paintGeneral();
    if (pane === 'about') paintAbout();
    if (pane === 'account') loadAccountPane();
    if (pane === 'computers') openComputers();
    if (pane === 'remote') { paintRemote(); paintScreenSettings(); }
    if (pane === 'notifications') paintNotifications();
    if (pane === 'connectors') { openConnectors(); paintVersion(); }
  }
  settingsModal.querySelectorAll('.set-tab').forEach((t) => t.addEventListener('click', () => openSettings(t.dataset.pane)));
  $('#settings-close').addEventListener('click', () => { settingsModal.classList.add('hidden'); localStorage.setItem('cr.accountChosen', '1'); });
  settingsModal.addEventListener('click', (e) => { if (e.target === settingsModal) $('#settings-close').click(); });

  // ---------- routines: scheduled tasks, customize, output styles, environments ----------
  // Scheduled tasks: Claude running itself on a clock. One modal, three views inside it
  // (list / create-edit form / run history), the same "one window, several panes" shape
  // as Settings above - a second top-level modal for the same feature would be one more
  // thing to find.
  const schModal = $('#scheduled-modal');
  let schRoutines = [], schEditingId = null, schRunsFor = null;
  function schShowView(name) {
    $('#sch-list-view').classList.toggle('hidden', name !== 'list');
    $('#sch-edit-view').classList.toggle('hidden', name !== 'edit');
    $('#sch-runs-view').classList.toggle('hidden', name !== 'runs');
  }
  async function openScheduled() {
    schModal.classList.remove('hidden');
    schShowView('list');
    await loadRoutines();
  }
  async function loadRoutines() {
    const list = $('#sch-list');
    try { schRoutines = (await api('/routines')).routines; }
    catch (e) { list.innerHTML = ''; list.appendChild(el('div', 'note error', e.message)); return; }
    list.innerHTML = '';
    if (!schRoutines.length) { list.appendChild(el('div', 'muted small pad', 'No scheduled tasks yet. "New scheduled task" runs a prompt on this computer, on its own schedule.')); return; }
    for (const r of schRoutines) list.appendChild(schCard(r));
  }
  function schCard(r) {
    const card = el('div', 'sch-card-row' + (r.enabled ? '' : ' off'));
    const info = el('div', 'sch-card-info');
    info.appendChild(el('div', 'sch-card-name', r.name));
    info.appendChild(el('div', 'sch-card-desc', describeSchedule(r.schedule) + ' · ' + (r.folder.split(/[\\/]/).pop() || r.folder)));
    const status = el('div', 'sch-card-status');
    if (r.missedAtStartup) status.appendChild(el('span', 'tag', 'Ran at startup — missed while this computer was off'));
    if (r.nextRunAt) status.appendChild(el('span', 'muted small', 'Next run: ' + fmtWhen(r.nextRunAt)));
    if (r.lastRunAt) status.appendChild(el('span', 'muted small', (r.lastRunStatus === 'failed' ? 'Last run failed' : 'Last run') + ': ' + fmtWhen(r.lastRunAt)));
    info.appendChild(status);
    card.appendChild(info);
    const actions = el('div', 'sch-card-actions');
    const sw = toggleEl(r.enabled, async (on) => { try { await api('/routines/' + r.id, { method: 'PUT', body: JSON.stringify({ enabled: on }) }); loadRoutines(); } catch (e) { alert(e.message); } });
    actions.appendChild(sw);
    const runBtn = el('button', 'btn btn-ghost small', 'Run now'); runBtn.type = 'button';
    runBtn.addEventListener('click', async () => { runBtn.disabled = true; try { await api('/routines/' + r.id + '/run', { method: 'POST' }); await loadSessions(); toast('Started "' + r.name + '"'); } catch (e) { alert(e.message); } finally { runBtn.disabled = false; loadRoutines(); } });
    actions.appendChild(runBtn);
    const histBtn = el('button', 'btn btn-ghost small', 'History'); histBtn.type = 'button';
    histBtn.addEventListener('click', () => openRunsFor(r));
    actions.appendChild(histBtn);
    const editBtn = el('button', 'btn btn-ghost small', 'Edit'); editBtn.type = 'button';
    editBtn.addEventListener('click', () => openScheduledForm(r));
    actions.appendChild(editBtn);
    const delBtn = el('button', 'btn btn-ghost small danger', 'Delete'); delBtn.type = 'button';
    delBtn.addEventListener('click', async () => { if (!confirm('Delete "' + r.name + '"? Its past runs stay in the sidebar.')) return; await api('/routines/' + r.id, { method: 'DELETE' }); loadRoutines(); });
    actions.appendChild(delBtn);
    card.appendChild(actions);
    return card;
  }
  const fmtWhen = (ms) => { const d = new Date(ms); const now = Date.now(); const day = Math.abs(d - now) < 86400000 && d.getDate() === new Date(now).getDate(); return (day ? '' : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ') + d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };
  function describeSchedule(s) {
    if (s.type === 'hourly') return 'Every hour';
    if (s.type === 'custom') return 'Custom: ' + s.cron;
    const time = s.time ? new Date(2000, 0, 1, +s.time.split(':')[0], +s.time.split(':')[1]).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
    if (s.type === 'daily') return 'Daily at ' + time;
    if (s.type === 'weekdays') return 'Weekdays at ' + time;
    if (s.type === 'weekly') return 'Weekly on ' + ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][Number(s.day) || 0] + ' at ' + time;
    return s.cron || '';
  }
  function schScheduleFields() {
    const type = $('#sch-sched-type').value;
    $('#sch-time-row').classList.toggle('hidden', !['daily', 'weekdays', 'weekly'].includes(type));
    $('#sch-day-row').classList.toggle('hidden', type !== 'weekly');
    $('#sch-cron-row').classList.toggle('hidden', type !== 'custom');
  }
  $('#sch-sched-type').addEventListener('change', schScheduleFields);
  function openScheduledForm(r) {
    schEditingId = r ? r.id : null;
    $('#sch-id').value = r ? r.id : '';
    $('#sch-name').value = r ? r.name : '';
    $('#sch-prompt').value = r ? r.prompt : '';
    $('#sch-folder').value = r ? r.folder : (state.cwd || '');
    const sel = $('#sch-model'); sel.innerHTML = '';
    for (const m of MODELS) sel.appendChild(new Option(m.displayName, m.value));
    sel.value = r && r.model ? r.model : 'default';
    $('#sch-permission').value = r ? r.permissionMode : 'default';
    const s = r ? r.schedule : { type: 'daily' };
    $('#sch-sched-type').value = s.type === 'custom' ? 'custom' : s.type;
    $('#sch-time').value = s.time || '09:00';
    $('#sch-day').value = String(s.day ?? 1);
    $('#sch-cron').value = s.cron || '';
    schScheduleFields();
    $('#sch-error').hidden = true;
    schShowView('edit');
  }
  $('#sch-new').addEventListener('click', () => openScheduledForm(null));
  $('#sch-cancel').addEventListener('click', () => schShowView('list'));
  $('#sch-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const type = $('#sch-sched-type').value;
    const schedule = type === 'custom' ? { type, cron: $('#sch-cron').value.trim() }
      : type === 'weekly' ? { type, time: $('#sch-time').value, day: Number($('#sch-day').value) }
      : type === 'hourly' ? { type } : { type, time: $('#sch-time').value };
    const body = { name: $('#sch-name').value.trim(), prompt: $('#sch-prompt').value, folder: $('#sch-folder').value.trim(), model: $('#sch-model').value, permissionMode: $('#sch-permission').value, schedule };
    $('#sch-error').hidden = true;
    try {
      if (schEditingId) await api('/routines/' + schEditingId, { method: 'PUT', body: JSON.stringify(body) });
      else await api('/routines', { method: 'POST', body: JSON.stringify(body) });
      schShowView('list'); await loadRoutines();
    } catch (err) { $('#sch-error').hidden = false; $('#sch-error').textContent = err.message; }
  });
  async function openRunsFor(r) {
    schRunsFor = r; $('#sch-runs-title').textContent = r.name; schShowView('runs');
    const list = $('#sch-runs-list'); list.innerHTML = '<div class="muted small pad">Loading…</div>';
    try {
      const { runs } = await api('/routines/' + r.id + '/runs');
      list.innerHTML = '';
      if (!runs.length) { list.appendChild(el('div', 'muted small pad', 'No runs yet.')); return; }
      for (const run of runs) {
        const row = el('div', 'sch-card-row');
        const info = el('div', 'sch-card-info');
        info.appendChild(el('div', 'sch-card-name', fmtWhen(run.startedAt)));
        info.appendChild(el('div', 'sch-card-desc', run.status === 'failed' ? 'Failed to start' : run.status === 'missed-at-startup' ? 'Ran at startup (missed while off)' : 'Started'));
        row.appendChild(info);
        if (run.sessionId) { const open = el('a', 'btn btn-ghost small', 'Open'); open.href = '#/s/' + run.sessionId; open.addEventListener('click', () => schModal.classList.add('hidden')); row.appendChild(open); }
        list.appendChild(row);
      }
    } catch (e) { list.innerHTML = ''; list.appendChild(el('div', 'note error', e.message)); }
  }
  $('#sch-runs-back').addEventListener('click', () => schShowView('list'));
  $('#scheduled-btn').addEventListener('click', () => openScheduled());
  $('#sch-close').addEventListener('click', () => schModal.classList.add('hidden'));
  schModal.addEventListener('click', (e) => { if (e.target === schModal) schModal.classList.add('hidden'); });

  // ---------- output styles: the session menu's submenu and /output-style ----------
  let schOutputStyles = [], schOutputStyleCurrent = '', schOutputStyleDefault = 'default';
  const styleLabel = (id) => (schOutputStyles.find((s) => s.id === id) || {}).name || id;
  async function loadOutputStyles() {
    try {
      const r = await api('/output-styles?cwd=' + encodeURIComponent(state.cwd || '') + '&sessionId=' + encodeURIComponent(state.current || ''));
      schOutputStyles = r.styles; schOutputStyleCurrent = r.current; schOutputStyleDefault = r.default;
    } catch { schOutputStyles = []; }
  }
  async function setOutputStyle(id) {
    schOutputStyleCurrent = id;
    if (state.current) { try { await api(`/sessions/${state.current}/controls`, { method: 'POST', body: JSON.stringify({ outputStyle: id }) }); toast('Output style: ' + styleLabel(id)); } catch (e) { alert(e.message); } }
  }
  async function renderOutputStyleMenu(m) {
    await loadOutputStyles();
    m.innerHTML = '';
    m.appendChild(item('‹ Back', '', false, () => renderSessionMenu(m)));
    m.appendChild(el('div', 'menu-sep'));
    for (const s of schOutputStyles) m.appendChild(item(s.name, s.source === 'built-in' ? '' : s.source, s.id === schOutputStyleCurrent, async () => { m.classList.add('hidden'); await setOutputStyle(s.id); }));
  }
  // ---------- saved environments: "Save as environment" and the new-session banner ----------
  const envModal = $('#env-modal');
  function openSaveEnvironment() {
    $('#env-name').value = folderName(state.cwd) || 'Environment';
    $('#env-folder').value = state.cwd || '';
    $('#env-worktree-on').checked = false; $('#env-branch').value = ''; $('#env-vars').value = '';
    $('#env-branch-row').classList.add('hidden');
    $('#env-error').hidden = true;
    envModal.classList.remove('hidden');
  }
  $('#env-worktree-on').addEventListener('change', () => $('#env-branch-row').classList.toggle('hidden', !$('#env-worktree-on').checked));
  $('#env-close').addEventListener('click', () => envModal.classList.add('hidden'));
  $('#env-cancel').addEventListener('click', () => envModal.classList.add('hidden'));
  envModal.addEventListener('click', (e) => { if (e.target === envModal) envModal.classList.add('hidden'); });
  $('#env-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const env = {};
    for (const line of $('#env-vars').value.split('\n')) { const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line); if (m) env[m[1]] = m[2]; }
    const body = { name: $('#env-name').value.trim(), folder: $('#env-folder').value, env, worktree: $('#env-worktree-on').checked ? { branch: $('#env-branch').value.trim() } : null };
    try { await api('/environments', { method: 'POST', body: JSON.stringify(body) }); await loadEnvironments(); envModal.classList.add('hidden'); toast('Saved environment "' + body.name + '"'); }
    catch (err) { $('#env-error').hidden = false; $('#env-error').textContent = err.message; }
  });

  // ---------- accounts: this computer's login or a token, switchable any time ----------
  const acctModal = settingsModal;
  let accounts = null;
  const describe = (a) => a ? [a.email || (a.auth === 'oauth_token' ? 'Signed in with a token' : a.loggedIn === false ? 'Not signed in' : 'Signed in'), a.plan, a.org && a.org !== a.email + "'s Organization" ? a.org : ''].filter(Boolean).join(' · ') : '';
  function openAccounts() { openSettings('account'); }
  async function loadAccountPane() {
    // Opening the pane again starts adding from the top, not halfway through a step.
    $('#acct-add').dataset.step = 'closed'; $('#hy24-key').value = '';
    $('#acct-error').hidden = true;
    try { accounts = await api('/accounts'); } catch (e) { $('#acct-error').hidden = false; $('#acct-error').textContent = e.message; return; }
    renderAccounts();
  }
  function renderAccounts() {
    if (!accounts) return;
    // These are one computer's accounts — the one answering this window. Saying "this
    // computer" from a Mac that is driving the PC named the wrong machine.
    const on = state.host ? ' on ' + state.host : '';
    $('#acct-local-title').textContent = 'Claude Code login' + on;
    $('#acct-hint').textContent = 'Everything this app sends to Claude is billed to the account you pick here. These are the accounts of ' + (state.host || 'the computer this window is showing') + '; its sessions and code stay there.';
    $('#acct-local-desc').textContent = describe(accounts.local) || 'No Claude Code login found on ' + (state.host || 'that computer');
    $('#acct-token-desc').textContent = accounts.token ? describe(accounts.token) + ' · paste a new token below to replace it' : 'Not added yet';
    // Only what is actually connected is listed; adding one is the section below.
    const connected = { local: !!accounts.local && accounts.local.loggedIn !== false, token: !!accounts.token, provider: !!accounts.provider };
    for (const card of acctModal.querySelectorAll('.account-card[data-which]')) {
      const w = card.dataset.which;
      card.classList.toggle('active', accounts.active === w);
      card.classList.toggle('hidden', !connected[w]);
    }
    $('#acct-empty').classList.toggle('hidden', Object.values(connected).some(Boolean));
    $('#acct-token-remove').classList.toggle('hidden', !accounts.token);
    const prov = accounts.provider;
    $('#acct-provider-title').textContent = prov?.name || 'Another provider';
    $('#acct-provider-desc').textContent = prov ? [prov.baseUrl, prov.model, prov.keyKind === 'apikey' ? 'x-api-key' : 'Bearer'].filter(Boolean).join(' · ') : 'A gateway, a reseller, your own proxy — an address that answers the Anthropic API.';
    $('#prov-remove').classList.toggle('hidden', !prov);
    if (prov && !isHy24(prov)) { $('#prov-name').value = prov.name || ''; $('#prov-url').value = prov.baseUrl || ''; $('#prov-model').value = prov.model || ''; $('#prov-kind').value = prov.keyKind || 'bearer'; }
    $('#acct-token-input').placeholder = accounts.token ? 'Paste a different token to replace it' : 'Paste a token from claude setup-token, or a Console API key';
  }
  // One provider slot holds either hy24 or any other address; a saved hy24 is known by
  // its address, so the generic form is not filled with it.
  const HY24 = { name: 'هوشیار۲۴', baseUrl: 'https://houshyar24.ir/api/anthropic', keyKind: 'bearer' };
  const isHy24 = (p) => /houshyar24\.ir/i.test(p?.baseUrl || '');
  const ADD_FOCUS = { token: '#acct-token-input', hy24: '#hy24-key', provider: '#prov-url' };
  function addStep(step) {
    $('#acct-add').dataset.step = step; $('#acct-error').hidden = true;
    if (ADD_FOCUS[step]) $(ADD_FOCUS[step]).focus();
  }
  $('#acct-add-start').addEventListener('click', () => addStep('choose'));
  $('#acct-add-back').addEventListener('click', () => addStep($('#acct-add').dataset.step === 'choose' ? 'closed' : 'choose'));
  acctModal.querySelectorAll('.add-choice').forEach((b) => b.addEventListener('click', () => addStep(b.dataset.add)));
  acctModal.querySelectorAll('.account-card[data-which]').forEach((card) => card.addEventListener('click', async () => {
    const which = card.dataset.which;
    // Nothing to switch to until there is one: the card starts adding one instead.
    if (which === 'token' && !accounts?.token) { addStep('token'); return; }
    if (which === 'provider' && !accounts?.provider) { addStep('choose'); return; }
    try { await api('/accounts/active', { method: 'POST', body: JSON.stringify({ which }) }); localStorage.setItem('cr.accountChosen', '1'); acctModal.classList.add('hidden'); await refreshMe(); await loadModels(true); }
    catch (e) { $('#acct-error').hidden = false; $('#acct-error').textContent = e.message; }
  }));
  $('#acct-token-add').addEventListener('click', async () => {
    const token = $('#acct-token-input').value.trim(); if (!token) return $('#acct-token-input').focus();
    const btn = $('#acct-token-add'); btn.classList.add('busy'); btn.textContent = 'Checking…'; $('#acct-error').hidden = true;
    try { await api('/accounts/token', { method: 'POST', body: JSON.stringify({ token }) }); $('#acct-token-input').value = ''; localStorage.setItem('cr.accountChosen', '1'); addStep('closed'); accounts = await api('/accounts'); renderAccounts(); await refreshMe(); await loadModels(true); }
    catch (e) { $('#acct-error').hidden = false; $('#acct-error').textContent = e.message; }
    finally { btn.classList.remove('busy'); btn.textContent = 'Add'; }
  });
  $('#acct-token-remove').addEventListener('click', async () => {
    try { await api('/accounts/token', { method: 'DELETE' }); accounts = await api('/accounts'); renderAccounts(); await refreshMe(); }
    catch (e) { $('#acct-error').hidden = false; $('#acct-error').textContent = e.message; }
  });
  menuFor('#account-btn', '#account-menu', (m) => {
    m.innerHTML = '';
    m.appendChild(el('div', 'menu-title', $('#sidebar-account').textContent || 'Account'));
    m.appendChild(item('Settings…', '', false, () => { m.classList.add('hidden'); openSettings('general'); }, { hint: isMac ? '⌘,' : 'Ctrl+,', icon: "<svg viewBox=\"0 0 20 20\" width=\"15\" height=\"15\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.4\"><circle cx=\"10\" cy=\"10\" r=\"2.7\"/><path d=\"M10 1.9l1.1 2a6 6 0 0 1 1.7.7l2.2-.5 1.4 2.4-1.5 1.7a6 6 0 0 1 0 1.6l1.5 1.7-1.4 2.4-2.2-.5a6 6 0 0 1-1.7.7l-1.1 2h-2.8l-1.1-2a6 6 0 0 1-1.7-.7l-2.2.5-1.4-2.4 1.5-1.7a6 6 0 0 1 0-1.6L3.4 6.5l1.4-2.4 2.2.5a6 6 0 0 1 1.7-.7l1.1-2z\" stroke-linejoin=\"round\"/></svg>" }));
    m.appendChild(item('Which computer…', '', false, () => { m.classList.add('hidden'); openSettings('computers'); }, { icon: "<svg viewBox=\"0 0 20 20\" width=\"15\" height=\"15\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.5\"><rect x=\"4\" y=\"4\" width=\"12\" height=\"8\" rx=\"1.4\"/><path d=\"M2.5 15h15\" stroke-linecap=\"round\"/></svg>" }));
    m.appendChild(item('Connectors & plugins…', '', false, () => { m.classList.add('hidden'); openSettings('connectors'); }, { icon: "<svg viewBox=\"0 0 20 20\" width=\"15\" height=\"15\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.5\"><path d=\"M7.5 3v4M12.5 3v4M5 7.5h10v2a5 5 0 0 1-5 5 5 5 0 0 1-5-5z\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/><path d=\"M10 14.5V18\" stroke-linecap=\"round\"/></svg>" }));
    m.appendChild(item('Keyboard shortcuts', '', false, () => { m.classList.add('hidden'); openShortcuts(); }, { hint: isMac ? '⌘/' : 'Ctrl+/', icon: "<svg viewBox=\"0 0 20 20\" width=\"15\" height=\"15\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.5\"><rect x=\"2.5\" y=\"5\" width=\"15\" height=\"10\" rx=\"1.6\"/><path d=\"M5.5 8h1M8.5 8h1M11.5 8h1M14 8h.5M6 12h8\" stroke-linecap=\"round\"/></svg>" }));
    m.appendChild(item('Notifications…', '', false, () => { m.classList.add('hidden'); openSettings('notifications'); }, { icon: "<svg viewBox=\"0 0 20 20\" width=\"15\" height=\"15\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.5\"><path d=\"M5 14V9a5 5 0 0 1 10 0v5l1.5 1.5h-13z\" stroke-linejoin=\"round\"/><path d=\"M8.5 17.5a1.6 1.6 0 0 0 3 0\" stroke-linecap=\"round\"/></svg>" }));
    m.appendChild(el('div', 'menu-sep'));
    m.appendChild(item('Switch Claude account…', '', false, () => { m.classList.add('hidden'); openSettings('account'); }, { icon: "<svg viewBox=\"0 0 20 20\" width=\"15\" height=\"15\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.5\"><circle cx=\"10\" cy=\"7\" r=\"3\"/><path d=\"M3.8 16.5a6.4 6.4 0 0 1 12.4 0\" stroke-linecap=\"round\"/></svg>" }));
    m.appendChild(item('Keep this computer awake', (AWAKE.find((x) => x[0] === awakeMode) || AWAKE[0])[1], false, () => { m.classList.add('hidden'); setAwake(AWAKE[(AWAKE.findIndex((x) => x[0] === awakeMode) + 1) % AWAKE.length][0]); }, { icon: "<svg viewBox=\"0 0 20 20\" width=\"15\" height=\"15\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.5\"><path d=\"M2.4 10S5.2 5.6 10 5.6 17.6 10 17.6 10 14.8 14.4 10 14.4 2.4 10 2.4 10z\" stroke-linejoin=\"round\"/><circle cx=\"10\" cy=\"10\" r=\"2.1\"/></svg>" }));
    m.appendChild(item('Check for updates', '', false, async () => { m.classList.add('hidden'); openSettings('general'); await checkUpdateNow(); paintGeneral(); }, { icon: "<svg viewBox=\"0 0 20 20\" width=\"15\" height=\"15\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.5\"><path d=\"M10 3.5v9M6.5 9.5L10 13l3.5-3.5M4 16.5h12\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/></svg>" }));
    m.appendChild(el('div', 'menu-sep'));
    m.appendChild(item('About Claude Anywhere', ($('#sidebar-host').textContent || '').split(' · ').pop(), false, () => { m.classList.add('hidden'); openSettings('about'); }, { icon: "<svg viewBox=\"0 0 20 20\" width=\"15\" height=\"15\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.5\"><circle cx=\"10\" cy=\"10\" r=\"7\"/><path d=\"M10 9v4.5\" stroke-linecap=\"round\"/><circle cx=\"10\" cy=\"6.6\" r=\".9\" fill=\"currentColor\" stroke=\"none\"/></svg>" }));
  });

  // ---------- what the General and About panes say ----------
  async function paintGeneral() {
    if (!lastVersion) { try { lastVersion = await api('/version'); } catch {} }
    const seg = $('#set-awake'); seg.innerHTML = '';
    for (const [id, name] of AWAKE) {
      const b = el('button', 'set-opt' + (awakeMode === id ? ' on' : ''), name); b.type = 'button';
      b.addEventListener('click', async () => { await setAwake(id); paintGeneral(); });
      seg.appendChild(b);
    }
    const v = lastVersion;
    $('#set-update-desc').textContent = v
      ? 'You have ' + v.version + (v.commit ? ' · ' + v.commit : '') + (v.update?.newer ? ' — ' + v.update.latest + ' is out' : ' — up to date')
      : 'Claude Anywhere updates itself from GitHub.';
    claudeCodeRow();
    paintChrome();
    paintConvSettings(); paintAside();
    await paintOutputStyleDefault();
    paintEnvironmentsList();
  }
  async function paintOutputStyleDefault() {
    if (!schOutputStyles.length) await loadOutputStyles();
    const sel = $('#set-output-style'); sel.innerHTML = '';
    for (const s of schOutputStyles) sel.appendChild(new Option(s.name, s.id));
    sel.value = schOutputStyleDefault;
    sel.onchange = async () => { try { await api('/output-style-default', { method: 'POST', body: JSON.stringify({ style: sel.value }) }); schOutputStyleDefault = sel.value; } catch (e) { alert(e.message); } };
  }
  function paintEnvironmentsList() {
    const list = $('#set-environments'); list.innerHTML = '';
    if (!savedEnvironments.length) { list.appendChild(el('div', 'muted small pad', 'None saved yet. "Save as environment" is in a session\'s menu.')); return; }
    for (const e of savedEnvironments) {
      const row = el('div', 'ct-row');
      const info = el('div', 'ct-info');
      info.appendChild(el('div', 'ct-name', e.name));
      info.appendChild(el('div', 'ct-desc', e.folder + (e.worktree?.prefer ? ' · fresh worktree each time' : '') + (Object.keys(e.env || {}).length ? ' · ' + Object.keys(e.env).length + ' variable' + (Object.keys(e.env).length === 1 ? '' : 's') : '')));
      row.appendChild(info);
      const del = el('button', 'btn btn-ghost small danger', 'Delete'); del.type = 'button';
      del.addEventListener('click', async () => { await api('/environments/' + e.id, { method: 'DELETE' }); await loadEnvironments(); paintEnvironmentsList(); });
      row.appendChild(del);
      list.appendChild(row);
    }
  }
  // ---------- Claude Code: the one that computer runs, and a newer one from npm ----------
  // The app carries a Claude Code of its own, and a model or a fix newer than it used to wait
  // for a release. The server can take the newest from npm instead (lib/claude-code.mjs); this
  // row says which one runs, and takes the newer one when asked - from any device, for that
  // computer.
  const ccApi = (p = '', opts) => api('/claude-code' + p, opts).catch((e) => { if (e.status === 404) return null; throw e; });
  let ccTimer = null, ccWasWorking = false;
  async function claudeCodeRow() {
    let s;
    try {
      paintClaudeCode(s = await ccApi());
      // npm is asked on opening at most every five minutes; the server keeps the answer.
      if (s && !(s.job && !['done', 'failed'].includes(s.job.phase))) paintClaudeCode(await ccApi('/check', { method: 'POST', body: JSON.stringify({ force: false }) }));
    } catch (e) { $('#set-cc-desc').textContent = e.message; }
  }
  function paintClaudeCode(s) {
    const desc = $('#set-cc-desc'), more = $('#set-cc-more'), btn = $('#set-cc-btn'), bar = $('#set-cc-bar');
    clearTimeout(ccTimer); more.innerHTML = ''; bar.classList.add('hidden'); btn.hidden = false; btn.disabled = false;
    // A page newer than its server: the checkout's pages change before the server restarts.
    if (!s) { desc.textContent = 'Restart server to update Claude Code from here.'; btn.hidden = true; return; }
    const j = s.job;
    if (j && !['done', 'failed'].includes(j.phase)) {
      desc.textContent = j.phase === 'download' ? 'Downloading ' + j.version + (j.total ? ' · ' + (mb(j.got) || '0 MB') + ' of ' + mb(j.total) : '…') : j.phase === 'unpack' ? 'Unpacking ' + j.version + '…' : 'Checking that ' + j.version + ' starts…';
      bar.classList.remove('hidden'); bar.firstElementChild.style.width = (j.phase === 'download' && j.total ? Math.round((j.got / j.total) * 100) : 100) + '%';
      btn.textContent = 'Updating…'; btn.disabled = true;
      ccWasWorking = true;
      // Only while Settings is open; opening it again picks the download up where it is.
      ccTimer = setTimeout(async () => { if (!settingsModal.classList.contains('hidden')) paintClaudeCode(await ccApi().catch(() => s)); }, 700);
      return;
    }
    // The model menu is that Claude Code's answer, so it can change with it.
    if (ccWasWorking) { ccWasWorking = false; lastVersion = null; loadModels(true); }
    const failed = j?.phase === 'failed' && s.newer;
    desc.textContent = failed ? 'Could not update to ' + j.version + ': ' + j.error + '. ' + s.version + ' is still the one in use.'
      : s.newer ? s.version + ' · ' + s.latest + ' is out'
      : s.latest ? s.version + ' · up to date' + (s.checkedAt ? ' · checked ' + ago(s.checkedAt) : '')
      : s.error ? s.version + ' · npm could not be asked: ' + s.error
      : s.version;
    if (j?.phase === 'done' && s.using === 'download' && !s.newer) more.appendChild(el('div', '', 'New messages use it. A turn already running finishes on the one it began with.'));
    if (s.using === 'download') {
      const back = el('button', 'link-btn small', 'Go back to ' + s.bundled + ', the one this app came with'); back.type = 'button';
      back.addEventListener('click', async () => { back.disabled = true; try { paintClaudeCode(await ccApi('/bundled', { method: 'POST', body: '{}' })); lastVersion = null; loadModels(true); } catch (e) { desc.textContent = e.message; } });
      more.appendChild(back);
    }
    btn.textContent = s.newer ? (failed ? 'Try again' : 'Update to ' + s.latest) : 'Check now';
    btn.onclick = async () => {
      btn.disabled = true; btn.textContent = s.newer ? 'Updating…' : 'Checking…';
      try { paintClaudeCode(await ccApi(s.newer ? '/update' : '/check', { method: 'POST', body: '{}' })); }
      catch (e) { btn.disabled = false; btn.textContent = 'Try again'; desc.textContent = e.message; }
    };
  }
  // ---------- Claude in Chrome: Claude's tools in your own Chrome, and what this computer has ready ----------
  // Three pieces have to be in place on the computer that runs Claude: a browser, Anthropic's extension in
  // it, and the native host that links the extension to Claude Code (lib/chrome.mjs). The card says which
  // are, and Connect registers the host - the one piece this app can do for you.
  let chromeReason = ''; // why Chrome cannot be used under the account in use now, when it cannot
  let chromeOn = false; // whether the open session starts Claude Code with Chrome (its own switch, else the setting)
  const chromeApi = (p = '', opts) => api('/chrome' + p, opts).catch((e) => { if (e.status === 404) return null; throw e; });
  function chromeMenuRow() {
    const row = el('div', 'menu-item menu-switch'); row.title = 'Claude can use the tabs and sign-ins of your own Chrome';
    row.appendChild(el('span', 'menu-label', 'Use your Chrome'));
    row.appendChild(el('span', 'desc', 'Takes effect when Claude Code next starts for this session.'));
    const sw = toggleEl(chromeOn, async (on) => { chromeOn = on; await api(`/sessions/${state.current}/prefs`, { method: 'POST', body: JSON.stringify({ chrome: on }) }); });
    sw.setAttribute('aria-label', 'Use your Chrome'); row.appendChild(sw);
    if (chromeReason) { row.classList.add('chrome-blocked'); row.querySelector('.desc').textContent = chromeReason; }
    return row;
  }
  const CHROME_SAYS = {
    unsupported: 'Claude in Chrome does not work where this computer runs Claude (under WSL).',
    'no-browser': 'Chrome is not installed on this computer.',
    'no-extension': 'The Claude extension is not in Chrome yet.',
    'no-host': 'Chrome is not connected to Claude Code yet.',
    stale: 'Chrome is connected to a Claude Code that is no longer there. Connect again.',
    ready: 'Ready. Claude can use Chrome in new sessions.',
  };
  async function paintChrome() {
    const card = $('#set-chrome-card'), sw = $('#set-chrome-switch'); if (!card) return;
    let s;
    try { s = await chromeApi(); } catch (e) { card.textContent = e.message; return; }
    card.innerHTML = ''; sw.innerHTML = '';
    if (!s) { card.textContent = 'Restart server to use Chrome from here.'; return; }
    chromeOn = state.current ? chromeOn : s.enabled;
    const t = toggleEl(s.enabled, async (on) => { await api('/chrome', { method: 'POST', body: JSON.stringify({ enabled: on }) }); });
    t.setAttribute('aria-label', 'Use your Chrome (Claude in Chrome)'); sw.appendChild(t);
    const here = s.browsers.filter((b) => b.found);
    const line = (ok, label, detail) => { const r = el('div', 'chrome-line ' + (ok ? 'ok' : 'todo')); r.appendChild(el('span', 'chrome-dot')); r.appendChild(el('span', 'chrome-label', label)); if (detail) r.appendChild(el('span', 'chrome-detail', detail)); card.appendChild(r); };
    line(here.length > 0, 'Chrome', here.length ? here.map((b) => b.name).join(', ') + ' on this computer' : 'Not found');
    const ext = s.browsers.find((b) => b.extension);
    line(!!ext, 'Claude extension', ext ? ext.name + (ext.profiles.length > 1 ? ' · ' + ext.profiles.length + ' profiles' : '') : 'Not installed');
    const reg = s.browsers.find((b) => b.registered && b.found);
    const dead = reg && !reg.targetExists;
    line(s.host === 'ok', 'Connected to Claude Code', s.host === 'ok' ? reg.name : dead ? 'Points at a Claude Code that is gone' : s.host === 'stale' ? 'Needs repair' : 'Not connected');
    chromeReason = s.account?.reason || '';
    line(s.account?.ok !== false, 'Signed in for Chrome', s.account?.ok !== false ? "This computer's Claude login" : 'Not with this account');
    if (!s.account?.ok) {
      const why = el('div', 'chrome-says chrome-why', s.account.reason); card.appendChild(why);
      const sw2 = el('button', 'btn btn-primary', 'Switch to This computer'); sw2.type = 'button';
      sw2.addEventListener('click', async () => { sw2.disabled = true; try { await api('/accounts/active', { method: 'POST', body: JSON.stringify({ which: 'local' }) }); } catch (e) { why.textContent = e.message; } paintChrome(); });
      card.appendChild(sw2);
    } else card.appendChild(el('div', 'chrome-says', CHROME_SAYS[s.state] || ''));
    const bar = el('div', 'chrome-actions');
    const btn = (text, fn, primary) => { const b = el('button', 'btn ' + (primary ? 'btn-primary' : 'btn-ghost'), text); b.type = 'button'; b.addEventListener('click', fn); bar.appendChild(b); return b; };
    if (s.state !== 'unsupported' && s.state !== 'no-browser') {
      if (!s.extension) btn('Get the extension', () => openExternal(s.storeUrl), s.state === 'no-extension');
      if (s.host !== 'ok') { const c = btn('Connect', async () => { c.disabled = true; c.textContent = 'Connecting…'; try { await chromeApi('/connect', { method: 'POST', body: '{}' }); } catch (e) { card.appendChild(el('div', 'note error', e.message)); } paintChrome(); }, s.extension); }
    }
    const again = btn('Check again', async () => { again.disabled = true; again.textContent = 'Checking…'; await paintChrome(); });
    if (s.host === 'ok' || s.extension) bar.appendChild(el('span', 'chrome-hint', 'Chrome reads a new connection when it starts: restart it once if the extension does not answer.'));
    card.appendChild(bar);
  }
  async function paintAbout() {
    const box = $('#set-about'); box.innerHTML = '';
    let me = null, v = lastVersion;
    try { me = await api('/me'); } catch {}
    try { if (!v) v = lastVersion = await api('/version'); } catch {}
    const line = (k, val) => { const r = el('div', 'set-about-row'); r.appendChild(el('span', 'set-about-k', k)); r.appendChild(el('span', 'set-about-v', val)); box.appendChild(r); };
    line('Version', v ? v.version + (v.devBuild ? ' (checkout build)' : '') : '—');
    line('Commit', v?.commit || '—');
    line('Claude Code', v?.claudeCode ? v.claudeCode.version + (v.claudeCode.using === 'download' ? ' (taken from npm)' : '') : '—');
    line('Platform', v?.platform || '—');
    line('This computer', me?.host || state.host || '—');
    line('Sessions', me?.account?.projectsDir || '~/.claude/projects');
    if (me) box.appendChild(addressBlock(me));
  }
  $('#set-update-check').addEventListener('click', async () => { await checkUpdateNow(); paintGeneral(); });

  // ---------- which computer this window is showing ----------
  // The list of your computers belongs to this device, not to any server, so it comes
  // from the shell. A browser is by definition looking at exactly one: the one that
  // served it.
  const bridge = () => window.__TAURI__?.core?.invoke;
  const cmptModal = settingsModal;
  let activeComputer = null; // { id, name, remote } once the shell has been asked

  // Two fields and no network: this runs on every repaint. The list of computers is
  // the shell's, but the page is served over http and may not read the part of it
  // that holds passwords — see src-tauri/permissions/computers.toml.
  async function whichComputer() {
    const invoke = bridge();
    if (!invoke) return null;
    try { return await invoke('active_computer'); } catch { return null; }
  }

  function computerRow(c, me) {
    const r = el('div', 'ct-row');
    const info = el('div', 'ct-info');
    const name = el('div', 'ct-name');
    name.appendChild(document.createTextNode(c.name || c.url || 'Computer'));
    if (c.active) name.appendChild(el('span', 'tag', 'Showing'));
    if (c.local) name.appendChild(el('span', 'tag', 'Here'));
    info.appendChild(name);
    const bits = c.online === false
      ? [c.error || 'Not answering', c.url]
      : [c.host !== c.name && c.host, c.version && 'v' + c.version, c.account, c.plan, c.liveRuns ? c.liveRuns + (c.liveRuns === 1 ? ' turn running' : ' turns running') : '', !c.local && c.url];
    info.appendChild(el('div', 'ct-desc', bits.filter(Boolean).join(' · ') || (c.online === null ? '' : 'Ready')));
    // Only the computer that is answering can be asked for its own addresses.
    if (c.active && me) info.appendChild(addressBlock(me));
    r.appendChild(info);
    const btn = el('button', 'btn btn-ghost', c.active ? 'Reload' : 'Open');
    btn.type = 'button';
    btn.addEventListener('click', async () => {
      btn.disabled = true; btn.textContent = 'Opening…';
      // The window navigates to that computer; this page is replaced by its own.
      try { await bridge()('connection_use', { id: c.id }); }
      catch (e) { btn.disabled = false; btn.textContent = 'Open'; $('#computers-error').hidden = false; $('#computers-error').textContent = String(e?.message || e); }
    });
    r.appendChild(btn);
    return r;
  }

  // What to type on the phone or the Mac to reach the computer that is answering.
  // Nobody should have to go looking for an IP address in Windows settings.
  function addressBlock(me) {
    const box = el('div', 'addresses');
    if (!me?.addresses?.length) return box;
    box.appendChild(el('span', 'muted', me.listensEverywhere ? 'Reachable from another device at' : 'Only this computer can reach it — set HOST=0.0.0.0 in .env for'));
    for (const a of me.addresses) {
      const b = el('button', 'addr ' + a.kind, a.url); b.type = 'button';
      b.title = (a.kind === 'tailscale' ? 'Over Tailscale, from anywhere' : a.kind === 'virtual' ? 'A virtual adapter (' + a.nic + ') — other devices cannot reach this one' : 'On this network (' + a.nic + ')') + ' · click to copy';
      b.addEventListener('click', async () => { try { await navigator.clipboard.writeText(a.url); b.textContent = 'Copied'; setTimeout(() => { b.textContent = a.url; }, 1200); } catch {} });
      box.appendChild(b);
    }
    if (!me.passwordRequired) {
      const w = el('span', 'muted warn-plain', 'No app password, so remote access is off: only this computer can use it. ');
      const set = el('button', 'link-btn small', 'Set a password'); set.type = 'button'; set.onclick = () => openSettings('remote');
      w.appendChild(set); box.appendChild(w);
    }
    return box;
  }

  // ---------- remote access: the password, the devices signed in with it ----------
  async function paintRemote() {
    $('#ra-error').hidden = true;
    let a, me;
    try { [a, me] = await Promise.all([api('/access'), api('/me')]); } catch (e) { $('#ra-error').hidden = false; $('#ra-error').textContent = e.message; return; }
    $('#ra-reach').hidden = a.listensEverywhere; // the address block says it then
    $('#ra-reach').textContent = 'Only ' + (state.host || 'this computer') + ' itself can reach it (HOST is 127.0.0.1 in .env), unless something like Tailscale forwards to it.';
    const ab = $('#ra-addresses'); ab.innerHTML = '';
    if (a.listensEverywhere) { const blk = addressBlock({ ...me, passwordRequired: true }); if (!a.remoteOpen && blk.firstChild) blk.firstChild.textContent = 'With a password set, other devices reach it at'; ab.appendChild(blk); }
    // The switch: off until it is turned on, and never on without a password. Turning it
    // on with none set asks for one first, and the save turns it on.
    $('#ra-switch-desc').textContent = a.remoteOpen ? 'On: your phone and other computers can use this app after signing in with the app password.' : 'Off: only this computer can use the app.';
    $('#ra-switch').innerHTML = '';
    $('#ra-switch').appendChild(toggleEl(a.remoteOpen, async (on) => {
      if (on && a.source === 'none') { enableAfterSave = true; $('#ra-warn').hidden = false; $('#ra-new').focus(); throw new Error('password first'); }
      await api('/access/remote', { method: 'POST', body: JSON.stringify({ on }) }); paintRemote(); refreshMe().catch(() => {});
    }));
    $('#ra-warn').hidden = !enableAfterSave;
    const env = a.source === 'env';
    $('#ra-pw-state').textContent = env ? 'Set in .env (REMOTE_PASSWORD) on this computer — change it there.' : a.source === 'app' ? 'Set. Other devices sign in with it; changing it signs them all out.' : 'Not set. At least ' + a.minLength + ' characters; setting one opens remote access, and every other device signs in once.';
    $('#ra-pw-form').hidden = env;
    // The desktop app is the person at this computer: it is never asked for the old one.
    $('#ra-current').hidden = a.source !== 'app' || a.fromApp;
    $('#ra-remove').hidden = a.source !== 'app';
    $('#ra-save').textContent = a.source === 'app' ? 'Change password' : 'Set password';
    $('#ra-new').placeholder = 'New password (' + a.minLength + '+ characters)';
    const list = $('#ra-devices'); list.innerHTML = '';
    if (!a.devices.length) list.appendChild(el('div', 'muted small pad', a.source === 'none' ? 'No password, so no other device can connect.' : 'No devices signed in with the password yet.'));
    for (const d of a.devices) {
      const r = el('div', 'ct-row'); const info = el('div', 'ct-info');
      const n = el('div', 'ct-name'); n.appendChild(document.createTextNode(d.name)); if (d.current) n.appendChild(el('span', 'tag', 'This device')); info.appendChild(n);
      info.appendChild(el('div', 'ct-desc', [d.ip, 'signed in ' + ago(d.createdAt), 'last seen ' + ago(d.lastSeen)].filter(Boolean).join(' · ')));
      r.appendChild(info);
      const b = el('button', 'btn btn-ghost small', d.current ? 'Sign out' : 'Revoke'); b.type = 'button';
      b.onclick = async () => { await api('/access/devices/' + d.id, { method: 'DELETE' }); if (d.current) return logout(); paintRemote(); };
      r.appendChild(b); list.appendChild(r);
    }
    $('#ra-failures-box').hidden = !a.failures.length;
    $('#ra-failures').innerHTML = ''; for (const f of a.failures) $('#ra-failures').appendChild(el('div', 'ct-desc', f.ip + ' · ' + ago(f.at)));
  }
  let enableAfterSave = false; // the switch was turned on before there was a password
  async function savePassword(password) {
    $('#ra-error').hidden = true;
    try {
      const r = await api('/access/password', { method: 'POST', body: JSON.stringify({ current: $('#ra-current').value, password }) });
      // The server signed every device out and gave this one a new token.
      state.token = r.token; try { localStorage.setItem('cr.token', r.token); } catch {}
      if (password && enableAfterSave) await api('/access/remote', { method: 'POST', body: JSON.stringify({ on: true }) });
      enableAfterSave = false;
      $('#ra-current').value = ''; $('#ra-new').value = ''; $('#ra-new').type = 'password';
      paintRemote(); refreshMe().catch(() => {});
    } catch (e) { $('#ra-error').hidden = false; $('#ra-error').textContent = e.message; }
  }
  $('#ra-save').addEventListener('click', () => { const p = $('#ra-new').value; if (!p) return $('#ra-new').focus(); savePassword(p); });
  $('#ra-remove').addEventListener('click', () => { if (confirm('Remove the app password?\n\nRemote access closes: only this computer will be able to use the app. Every other device — phones, browsers, other computers, a tunnel — is disconnected until a password is set again.')) savePassword(''); });
  // Readable, long, and shown once so it can be written down or saved in a password manager.
  $('#ra-generate').addEventListener('click', () => {
    const words = 'amber,birch,cobalt,delta,ember,fjord,garnet,harbor,indigo,juniper,krypton,lagoon,meadow,nectar,onyx,prairie,quartz,raven,sierra,tundra,umber,velvet,willow,xenon,yonder,zephyr'.split(',');
    const pick = () => words[crypto.getRandomValues(new Uint32Array(1))[0] % words.length];
    const n = crypto.getRandomValues(new Uint32Array(1))[0] % 900 + 100;
    $('#ra-new').value = [pick(), pick(), pick(), pick()].join('-') + '-' + n; $('#ra-new').type = 'text'; $('#ra-new').select();
  });

  async function openComputers() {
    if (settingsModal.classList.contains('hidden') || !$('.set-pane[data-pane="computers"]').classList.contains('on')) return openSettings('computers');
    $('#computers-error').hidden = true;
    const list = $('#computers-list');
    const invoke = bridge();
    // The computer answering this window is the only one that can be asked where it
    // can be reached from; the others answer that question about themselves.
    let me = null; try { me = await api('/me'); } catch {}
    if (!invoke) {
      list.innerHTML = '';
      list.appendChild(computerRow({ id: 'local', name: state.host || 'This computer', active: true, host: state.host, account: $('#sidebar-account').textContent, online: true }, me));
      list.appendChild(el('div', 'muted small pad', 'A browser talks to one computer: the one that served this page. The desktop app is what keeps a list of them and switches between them.'));
      $('#computers-edit').classList.add('hidden');
      return;
    }
    $('#computers-edit').classList.remove('hidden');
    list.innerHTML = ''; list.appendChild(el('div', 'muted small pad', 'Looking…'));
    let items = [];
    try {
      items = await invoke('computers');
    } catch (e) {
      // A shell built before this command says "not allowed. Plugin not found".
      $('#computers-error').hidden = false;
      $('#computers-error').textContent = /not allowed|not found/i.test(String(e?.message || e))
        ? 'This app was built before it could list your computers. Rebuild it (Connectors & plugins → App) and they appear here.'
        : String(e?.message || e);
    }
    list.innerHTML = '';
    items.forEach((c) => list.appendChild(computerRow(c, me)));
    if (items.length === 1) list.appendChild(el('div', 'muted small pad', 'No other computers yet. Add one and this window can show it instead.'));
  }

  $('#sidebar-host').addEventListener('click', (e) => { e.stopPropagation(); openComputers(); });
  $('#login-computers').addEventListener('click', openComputers);
  $('#topbar-computer').addEventListener('click', openComputers);
  $('#acct-computers').addEventListener('click', () => openSettings('computers'));
  // A provider is saved the way a token is: proven with one turn, then it becomes the
  // account that answers. Everything else in the app carries on as before.
  async function saveProvider(btn, keyInput, body) {
    const was = btn.textContent;
    btn.disabled = true; btn.textContent = 'Testing…'; $('#acct-error').hidden = true;
    try {
      await api('/accounts/provider', { method: 'POST', body: JSON.stringify(body) });
      keyInput.value = ''; localStorage.setItem('cr.accountChosen', '1'); addStep('closed');
      accounts = await api('/accounts'); renderAccounts(); await refreshMe(); await loadModels(true);
    } catch (e) { $('#acct-error').hidden = false; $('#acct-error').textContent = e.message; }
    finally { btn.disabled = false; btn.textContent = was; }
  }
  $('#prov-save').addEventListener('click', () => {
    const body = { name: $('#prov-name').value.trim(), baseUrl: $('#prov-url').value.trim(), key: $('#prov-key').value.trim(), keyKind: $('#prov-kind').value, model: $('#prov-model').value.trim() };
    if (!body.baseUrl || !body.key) { $('#acct-error').hidden = false; $('#acct-error').textContent = 'An address and a key, at least.'; return; }
    saveProvider($('#prov-save'), $('#prov-key'), body);
  });
  $('#hy24-add').addEventListener('click', () => {
    const key = $('#hy24-key').value.trim(); if (!key) return $('#hy24-key').focus();
    saveProvider($('#hy24-add'), $('#hy24-key'), { ...HY24, key });
  });
  $('#hy24-key').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#hy24-add').click(); });
  $('#prov-remove').addEventListener('click', async () => {
    try { await api('/accounts/provider', { method: 'DELETE' }); accounts = await api('/accounts'); renderAccounts(); await refreshMe(); await loadModels(true); }
    catch (e) { $('#acct-error').hidden = false; $('#acct-error').textContent = e.message; }
  });
  $('#computers-refresh').addEventListener('click', openComputers);
  cmptModal.addEventListener('click', (e) => { if (e.target === cmptModal) cmptModal.classList.add('hidden'); });
  $('#computers-edit').addEventListener('click', () => { const invoke = bridge(); if (invoke) invoke('open_picker').catch(() => {}); });

  acctModal.addEventListener('click', (e) => { if (e.target === acctModal) { acctModal.classList.add('hidden'); localStorage.setItem('cr.accountChosen', '1'); } });

  async function refreshMe() {
    const me = await api('/me');
    state.userName = me.userName; state.host = me.host;
    state.signInEnds = Date.parse(me.credentialExpiresAt || '') || 0;
    if (typeof paintLimitBanner === 'function') try { paintLimitBanner(); } catch {}
    const acc = me.account || {};
    $('#sidebar-name').textContent = me.userName;
    $('#sidebar-account').innerHTML = '';
    $('#sidebar-account').appendChild(document.createTextNode(acc.email || (acc.auth === 'oauth_token' ? 'Token account' : acc.loggedIn === false ? 'Not signed in' : 'Signed in')));
    if (acc.plan) { $('#sidebar-account').appendChild(document.createTextNode(' · ')); $('#sidebar-account').appendChild(el('span', 'plan', acc.plan)); }
    // Which machine is answering, said plainly: "This computer" only when it is.
    activeComputer = await whichComputer();
    const named = activeComputer?.remote ? activeComputer.name + ' · ' + me.host : activeComputer ? 'This computer · ' + me.host : me.host;
    // The version belongs where you already look to see which machine you are on.
    $('#sidebar-host').textContent = named + (me.version ? ' · ' + me.version : '');
    $('#sidebar-host').title = 'Which computer this window is showing' + (me.version ? ' — Claude Anywhere ' + me.version : '');
    const chip = $('#topbar-computer');
    chip.classList.toggle('hidden', !activeComputer?.remote);
    chip.textContent = activeComputer?.remote ? activeComputer.name : '';
    $('#sidebar-user').title = 'Click to switch account\n' + [acc.name, acc.email, acc.org, acc.plan && 'Plan: ' + acc.plan, 'Auth: ' + (acc.auth || '?'), 'Source: ' + (acc.source || '?'), acc.projectsDir && 'Sessions: ' + acc.projectsDir].filter(Boolean).join('\n');
    $('#sidebar-avatar').textContent = (me.userName || 'U')[0].toUpperCase(); if (phoneUI()) phPaintAccount(); $('#foot-host').textContent = me.host;
    return me;
  }

  // ---------- sidebar ----------
  const app = $('#app');
  $('#sidebar-open').addEventListener('click', () => app.classList.add('sidebar-open'));
  $('#sidebar-close').addEventListener('click', () => app.classList.remove('sidebar-open'));
  $('#scrim').addEventListener('click', () => app.classList.remove('sidebar-open'));

  function relTime(ms) {
    const d = Date.now() - ms, m = Math.round(d / 60000), h = Math.round(m / 60), dd = Math.round(h / 24);
    if (m < 1) return 'now'; if (m < 60) return m + 'm'; if (h < 24) return h + 'h'; if (dd < 7) return dd + 'd';
    return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  // ---------- how the list is grouped, sorted and filtered ----------
  // By project, in the order you dragged things into, is the default and the only
  // view drag-and-drop applies to; the others are read-only ways of looking at the
  // same sessions. Kept per device, like the collapsed groups.
  state.view = { group: 'project', sort: 'manual', archived: false, showEmpty: false };
  try { Object.assign(state.view, JSON.parse(localStorage.getItem('cr.view') || '{}')); } catch {}
  const manualOrder = () => state.view.group === 'project' && state.view.sort === 'manual';
  const DAY = 86400000;
  // Desktop's buckets: today, yesterday, the last week, the last month, then by month and year.
  function dateBucket(ms) {
    const now = new Date(); const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    if (ms >= midnight) return 'Today';
    if (ms >= midnight - DAY) return 'Yesterday';
    if (ms >= midnight - 7 * DAY) return 'Previous 7 days';
    if (ms >= midnight - 30 * DAY) return 'Previous 30 days';
    const d = new Date(ms);
    return d.getFullYear() === now.getFullYear() ? d.toLocaleDateString(undefined, { month: 'long' }) : String(d.getFullYear());
  }
  const STATES = ['Needs your input', 'Working', 'Failed', 'Unread', 'Archived', 'Idle'];
  // `busy`, not `live`: Claude Code can rest between turns, ready for the next message, and that is not working.
  const working = (s) => (s.busy ?? s.live) || s.working;
  const stateBucket = (s) => s.needsInput ? STATES[0] : working(s) ? STATES[1] : s.failed ? STATES[2] : s.unread ? STATES[3] : s.archived ? STATES[4] : STATES[5];
  // Desktop's own three: Project, Status, None (none groups by nothing - just Pinned and Recents).
  // "Date" stays too (useful, nobody asked for it to go) but is not one of the three the menu's
  // own "Group by" section highlights first.
  const GROUPS = [['project', 'Project', 'Your own order, drag to arrange'], ['state', 'Status', 'Needs input, working, unread'], ['none', 'None', 'Pinned and Recents only'], ['date', 'Date', 'Today, yesterday, this month']];
  const SORTS = [['manual', 'Manual', 'The order you dragged them into'], ['recent', 'Recent', 'Recently active first'], ['created', 'Created', 'Newest first'], ['name', 'A→Z', '']];
  function setView(patch) {
    const reload = 'archived' in patch && patch.archived !== state.view.archived;
    Object.assign(state.view, patch);
    try { localStorage.setItem('cr.view', JSON.stringify(state.view)); } catch {}
    // Shared across devices (lib/sessions-net.mjs's sidebar prefs) so the phone and desktop agree
    // on how the list is grouped - localStorage alone left the phone looking like a different app.
    api('/sidebar/prefs', { method: 'POST', body: JSON.stringify({ groupBy: state.view.group, sortBy: state.view.sort, showEmptyGroups: state.view.showEmpty }) }).catch(() => {});
    $('#filter-btn').classList.toggle('on', state.view.group !== 'project' || state.view.sort !== 'manual' || state.view.archived);
    if (reload) loadSessions().catch(() => {}); else renderSessions();
  }
  // The server's copy of the same prefs wins at boot (a phone picking up what the desktop set
  // last), but only once - after that this device's own clicks are the ones that count.
  async function loadSidebarPrefsFromServer() {
    try {
      const p = await api('/sidebar/prefs');
      if (!localStorage.getItem('cr.view') && (p.groupBy || p.sortBy)) {
        Object.assign(state.view, { group: p.groupBy || state.view.group, sort: p.sortBy || state.view.sort, showEmpty: !!p.showEmptyGroups });
        try { localStorage.setItem('cr.view', JSON.stringify(state.view)); } catch {}
      }
    } catch {}
  }
  // The menu belongs to whichever button opened it: the one in the top bar on a phone,
  // or the row's own on a desktop, where the top bar does not carry it any more.
  let filterAnchor = null;
  menuFor('#filter-btn', '#filter-menu', (m) => {
    const anchor = filterAnchor || $('#filter-btn');
    const r = anchor.getBoundingClientRect(), s = $('#sidebar').getBoundingClientRect();
    // Across the sidebar under the row, rather than hung off the button: on a phone the
    // button sits near the left edge, and a menu right-aligned to it opened 150px off
    // screen. The base .menu also opens upward with a bottom offset, which a top alone
    // does not cancel - both together squeezed it to 14px tall.
    m.style.top = Math.round(r.bottom - s.top + 4) + 'px';
    m.style.bottom = 'auto';
    m.style.insetInlineStart = '6px';
    m.style.insetInlineEnd = '6px';
    m.style.minWidth = '0';
    filterAnchor = null;
    m.innerHTML = '';
    m.appendChild(el('div', 'menu-title', 'Group by'));
    for (const [id, name, desc] of GROUPS) m.appendChild(item(name, desc, state.view.group === id, () => { m.classList.add('hidden'); setView({ group: id }); }));
    m.appendChild(el('div', 'menu-sep'));
    m.appendChild(el('div', 'menu-title', 'Sort'));
    // Manual only means anything inside a project group; the other groupings fall back to recent.
    for (const [id, name, desc] of SORTS) m.appendChild(item(name, id === 'manual' && state.view.group !== 'project' ? 'Only when grouped by project' : desc, state.view.sort === id, () => { m.classList.add('hidden'); setView({ sort: id }); }));
    m.appendChild(el('div', 'menu-sep'));
    m.appendChild(item('Show empty groups', '', state.view.showEmpty, () => { m.classList.add('hidden'); setView({ showEmpty: !state.view.showEmpty }); }));
    m.appendChild(item('View all archived sessions', '', state.view.archived, () => { m.classList.add('hidden'); setView({ archived: !state.view.archived }); }));
    m.appendChild(el('div', 'menu-sep'));
    m.appendChild(item('New section', '', false, () => { m.classList.add('hidden'); newSectionPrompt(); }));
    m.appendChild(el('div', 'menu-sep'));
    m.appendChild(item('Deleted sessions…', 'Put one back', false, () => { m.classList.add('hidden'); openTrash(); }));
  });

  $('#filter-btn').classList.toggle('on', state.view.group !== 'project' || state.view.sort !== 'manual' || state.view.archived);

  state.sessionsLimit = 200;
  async function loadSessions() {
    state.sessions = await api(`/sessions?limit=${state.sessionsLimit}` + (state.view.archived ? '&archived=1' : ''));
    renderSessions();
    paintSessionCards(); // a nested session's status dot (running/done/needs-you) tracks the fresh list
  }
  // A long list (every archived session, say) comes a page at a time; the bottom row asks for more
  // rather than the first load fetching everything the server has.
  async function loadMoreSessions() { state.sessionsLimit += 200; await loadSessions(); }
  let collapsed = new Set();
  try { collapsed = new Set(JSON.parse(localStorage.getItem('cr.collapsed') || '[]')); } catch {}
  const PIN_SVG = '<svg viewBox="0 0 20 20" width="14" height="14"><path d="M12.5 2.5l5 5-2.2.7-3.1 3.1.4 3.6-1.4 1.4L8 13.1l-4.6 4.6-.7-.7L7.3 12.4 4.1 9.2l1.4-1.4 3.6.4 3.1-3.1z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>';
  const KEBAB_SVG = '<svg viewBox="0 0 20 20" width="14" height="14" fill="currentColor"><circle cx="10" cy="4.5" r="1.4"/><circle cx="10" cy="10" r="1.4"/><circle cx="10" cy="15.5" r="1.4"/></svg>';
  const CHEV_SVG = '<svg class="chev" viewBox="0 0 20 20" width="12" height="12"><path d="M5 8l5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';

  // Right-click on a session row: the Desktop context menu.
  const ctx = $('#ctx-menu');
  function showCtxMenu(s, x, y, kind = 'session', group = null) {
    ctx.innerHTML = '';
    const add = (label, hint, fn, cls) => { const b = item(label, '', false, () => { ctx.classList.add('hidden'); fn(); }, { hint }); if (cls) b.classList.add(cls); ctx.appendChild(b); };
    const place = () => {
      ctx.classList.remove('hidden');
      if (window.matchMedia('(max-width: 860px)').matches) { ctx.style.left = ctx.style.top = ''; return; } // a bottom sheet on the phone
      const r = ctx.getBoundingClientRect();
      ctx.style.left = Math.min(x, window.innerWidth - r.width - 8) + 'px'; ctx.style.top = Math.min(y, window.innerHeight - r.height - 8) + 'px';
    };
    // Right-click on one of several picked rows: the menu acts on all of them.
    if (selected.has(s.id) && selected.size > 1) {
      const n = selected.size, all = selectedSessions();
      ctx.appendChild(el('div', 'menu-title', n + ' selected'));
      add('Move up', '', () => nudgeSelected(-1));
      add('Move down', '', () => nudgeSelected(1));
      ctx.appendChild(el('div', 'menu-sep'));
      add(all.every((x) => x.pinned) ? 'Unpin' : 'Pin', 'P', pinSelected);
      add(all.every((x) => x.archived) ? 'Unarchive' : 'Archive', 'A', archiveSelected);
      add('Delete ' + n + ' sessions', 'D', deleteSelected, 'danger');
      ctx.appendChild(el('div', 'menu-sep'));
      add('Clear selection', '', clearSelection);
      place(); return;
    }
    add('Open', '', () => { location.hash = '#/s/' + s.id; });
    if (!embedded && s.id !== state.current) add('Open in split view', '', () => openSplit(s.id));
    add('Select', '', () => { selectMode = true; pick(s.id); }); // the way in on the phone: taps then pick rows
    ctx.appendChild(el('div', 'menu-sep'));
    const gk = group || groupKey(s); const lk = kind === 'pinned' ? 'pinned' : 'session';
    add('Move up', '', () => nudge(lk, gk, s.id, -1));
    add('Move down', '', () => nudge(lk, gk, s.id, 1));
    ctx.appendChild(el('div', 'menu-sep'));
    add(s.unread || s.failed ? 'Mark as read' : 'Mark as unread', '', async () => { try { await api(`/sessions/${s.id}/${s.unread || s.failed ? 'read' : 'unread'}`, { method: 'POST' }); loadSessions(); } catch {} });
    add(s.pinned ? 'Unpin' : 'Pin', 'P', () => togglePin(s.id, !s.pinned));
    add('Rename', 'R', async () => { const t = prompt('Session name', s.title || ''); if (t && t.trim()) { try { await api(`/sessions/${s.id}/rename`, { method: 'POST', body: JSON.stringify({ title: t.trim() }) }); if (state.current === s.id) $('#chat-title').textContent = t.trim(); loadSessions(); } catch (e) { alert(e.message); } } });
    add('Fork', 'F', async () => { try { const r = await api(`/sessions/${s.id}/fork`, { method: 'POST', body: JSON.stringify({}) }); await loadSessions(); location.hash = '#/s/' + r.sessionId; } catch (e) { alert(e.message); } });
    ctx.appendChild(el('div', 'menu-sep'));
    if (state.sections.length) for (const sec of state.sections) add('Move to “' + sec.name + '”', '', () => moveToSection(s.id, sec.id));
    if (state.sections.some((sec) => sec.sessionIds.includes(s.id))) add('Remove from section', '', () => moveToSection(s.id, null));
    add('New section…', '', async () => { await newSectionPrompt(); const sec = state.sections[state.sections.length - 1]; if (sec) moveToSection(s.id, sec.id); });
    ctx.appendChild(el('div', 'menu-sep'));
    add(s.archived ? 'Unarchive' : 'Archive', 'A', async () => { try { await api(`/sessions/${s.id}/archive`, { method: 'POST', body: JSON.stringify({ archived: !s.archived }) }); await loadSessions(); if (state.current === s.id && !s.archived) location.hash = '#/'; } catch (e) { alert(e.message); } });
    add('Delete', 'D', async () => { if (!confirm(`Delete "${s.title}"? It moves to the trash and can be put back from Deleted sessions.`)) return; try { await api(`/sessions/${s.id}`, { method: 'DELETE' }); await loadSessions(); if (state.current === s.id) location.hash = '#/'; } catch (e) { alert(e.message); } }, 'danger');
    place();
  }
  document.addEventListener('click', (e) => { if (!ctx.contains(e.target)) ctx.classList.add('hidden'); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { ctx.classList.add('hidden'); clearSelection(); } });
  // Delete with rows picked asks, then deletes them; not while typing somewhere.
  document.addEventListener('keydown', (e) => { if (e.key === 'Delete' && selected.size && !/^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName || '') && !document.activeElement?.isContentEditable) { e.preventDefault(); deleteSelected(); } });

  // ---------- picking several sessions ----------
  // Shift+click takes a range, Ctrl/Cmd+click adds or removes one; on the phone "Select"
  // in the long-press menu turns taps into picks. Picked rows delete, archive, pin and
  // move together, and drag as one block within their project.
  const selected = new Set();
  let selectAnchor = null, selectMode = false;
  const selectedSessions = () => state.sessions.filter((s) => selected.has(s.id));
  function pick(id, { range = false, toggle = false } = {}) {
    const ranged = range && selectAnchor; // a Shift+click with nothing picked yet is the first pick
    if (ranged) {
      // The range stays inside the group it started in. Sweeping across every project
      // at once is how a Shift+click takes far more than it looks like it is taking.
      const from = $('#session-list').querySelector('.session-item[data-id="' + selectAnchor + '"]');
      const scope = from ? from.closest('.project-group') || $('#session-list') : $('#session-list');
      const ids = [...scope.querySelectorAll('.session-item')].map((n) => n.dataset.id);
      let a = ids.indexOf(selectAnchor), b = ids.indexOf(id);
      if (b < 0) { selected.add(id); selectAnchor = id; renderSessions(); return; } // another project: start again there
      if (a < 0) a = b;
      if (a > b) [a, b] = [b, a];
      for (const x of ids.slice(a, b + 1)) selected.add(x);
    } else if (toggle && selected.has(id)) selected.delete(id);
    else selected.add(id);
    if (!ranged) selectAnchor = id;
    renderSessions();
  }
  function clearSelection() { if (!selected.size && !selectMode) return; selected.clear(); selectMode = false; selectAnchor = null; renderSessions(); }
  function paintSelectBar() {
    for (const id of selected) if (!state.sessions.some((s) => s.id === id)) selected.delete(id);
    const bar = $('#select-bar'), n = selected.size, all = selectedSessions();
    bar.classList.toggle('hidden', !n && !selectMode);
    $('#select-count').textContent = n === 1 ? '1 selected' : n + ' selected';
    $('#select-pin').textContent = n && all.every((s) => s.pinned) ? 'Unpin' : 'Pin';
    $('#select-archive').textContent = n && all.every((s) => s.archived) ? 'Unarchive' : 'Archive';
    for (const b of bar.querySelectorAll('button[data-needs]')) b.disabled = !n;
  }
  function sessionRow(s, kind = 'session', group = null) {
    const onBranch = s.branch && !/^(main|master)$/i.test(s.branch);
    const attn = s.needsInput ? 'needs-input' : s.failed ? 'failed' : s.unread ? 'unread' : '';
    const a = el('a', 'session-item' + (s.id === state.current ? ' active' : '') + (s.pinned ? ' pinned' : '') + (onBranch ? ' on-branch' : '') + (working(s) ? ' working' : '') + (attn ? ' ' + attn : '') + (s.parentId ? ' session-child' : '') + (s.chat ? ' is-chat' : ''));
    a.href = '#/s/' + s.id; a.title = s.title + (s.branch ? '\nBranch: ' + s.branch : '') + (s.archived ? '\nArchived' : '') + (s.parentId ? '\nStarted by Claude, nested under its parent session' : ''); a.dataset.id = s.id;
    if (selected.has(s.id)) a.classList.add('selected');
    if (s.archived) a.classList.add('is-archived');
    a.addEventListener('contextmenu', (e) => { e.preventDefault(); showCtxMenu(s, e.clientX, e.clientY, kind, group); });
    // Long-press on the phone opens the same menu; the tap that ends it must not open the session.
    let pressTimer = null, pressed = false;
    a.addEventListener('touchstart', (e) => { pressed = false; const t = e.touches[0]; pressTimer = setTimeout(() => { pressed = true; showCtxMenu(s, t.clientX, t.clientY, kind, group); if (navigator.vibrate) navigator.vibrate(10); }, 450); }, { passive: true });
    for (const evn of ['touchend', 'touchmove', 'touchcancel']) a.addEventListener(evn, () => clearTimeout(pressTimer), { passive: true });
    a.addEventListener('click', (e) => {
      if (pressed) { e.preventDefault(); e.stopPropagation(); pressed = false; return; }
      // Alt+click opens it beside whatever is already open, the same shortcut Desktop uses.
      if (e.altKey && !embedded && s.id !== state.current) { e.preventDefault(); e.stopPropagation(); openSplit(s.id); return; }
      // Shift / Ctrl / Cmd (or select mode on the phone) picks the row instead of opening
      // it; left alone, the browser would open the link in a new window or tab.
      if (e.shiftKey || e.ctrlKey || e.metaKey || selectMode) { e.preventDefault(); e.stopPropagation(); pick(s.id, { range: e.shiftKey, toggle: e.ctrlKey || e.metaKey || selectMode }); return; }
      if (selected.size) clearSelection();
    });
    if (attn) { const d = el('span', 'dot ' + attn); d.title = attn === 'needs-input' ? 'Needs your input' : attn === 'failed' ? 'The last turn failed' : 'Finished while you were away'; a.appendChild(d); }
    else if (working(s)) { const d = el('span', 'dot'); d.title = (s.busy ?? s.live) ? 'Working (started here)' : 'Working in another window'; a.appendChild(d); }
    const t = el('span', 't', s.title); t.dir = 'auto'; a.appendChild(t);
    const badge = statusBadge(s.status); if (badge) a.appendChild(badge);
    // Found inside the transcript: the row grows a second line with what was found there.
    const found = hits.get(s.id);
    if (found && searchingInside) {
      a.classList.add('with-hit');
      const h = el('span', 'hit'); h.dir = 'auto';
      h.appendChild(el('span', 'hit-n', found.count + (found.more ? '+' : '')));
      h.appendChild(document.createTextNode(found.snippets[0]?.text || ''));
      a.appendChild(h);
    }
    a.appendChild(el('span', 'muted small', relTime(s.lastModified)));
    const pin = el('button', 'pin'); pin.type = 'button'; pin.title = s.pinned ? 'Unpin' : 'Pin'; pin.innerHTML = PIN_SVG;
    pin.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); togglePin(s.id, !s.pinned); });
    a.appendChild(pin);
    // Claude Desktop puts one ⋮ on the row rather than a pin of its own, and everything
    // that button offers is already in the menu a right-click opens — including Pin.
    const more = el('button', 'row-more'); more.type = 'button'; more.title = 'More'; more.innerHTML = KEBAB_SVG;
    more.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); const r = more.getBoundingClientRect(); showCtxMenu(s, r.right, r.bottom + 4, kind, group); });
    a.appendChild(more);
    return a;
  }
  // One request per picked row, all at once; what failed is said once (a session
  // mid-turn refuses to be deleted).
  async function bulk(label, fn, confirmText) {
    const ids = [...selected]; if (!ids.length) return null;
    if (confirmText && !confirm(confirmText)) return null;
    const results = await Promise.allSettled(ids.map(fn));
    const failed = results.filter((r) => r.status === 'rejected');
    clearSelection();
    await loadSessions().catch(() => {});
    if (failed.length) alert(`${label}: ${failed.length} of ${ids.length} did not work. ${failed[0].reason?.message || ''}`.trim());
    return ids;
  }
  // Say which sessions, not just how many: a range that quietly crossed a project is
  // the way to delete far more than you meant to.
  function deletePrompt(all) {
    const names = all.slice(0, 6).map((s) => '  • ' + (s.title || 'Untitled') + (s.project ? '  (' + s.project + ')' : ''));
    if (all.length > names.length) names.push('  … and ' + (all.length - names.length) + ' more');
    const projects = [...new Set(all.map((s) => s.project).filter(Boolean))];
    return `Delete ${all.length === 1 ? 'this session' : all.length + ' sessions'}`
      + (projects.length > 1 ? ` across ${projects.length} projects` : '') + '?\n\n'
      + names.join('\n')
      + '\n\nThey move to the trash and can be put back from Deleted sessions.';
  }
  async function deleteSelected() {
    const all = selectedSessions(); if (!all.length) return;
    const ids = await bulk('Delete', (id) => api(`/sessions/${id}`, { method: 'DELETE' }), deletePrompt(all));
    if (ids && ids.includes(state.current) && !state.sessions.some((s) => s.id === state.current)) location.hash = '#/';
  }

  // ---------- deleted sessions ----------
  async function openTrash() {
    ctx.innerHTML = '';
    ctx.appendChild(el('div', 'menu-title', 'Deleted sessions'));
    ctx.appendChild(el('div', 'muted small pad', 'Reading…'));
    ctx.classList.remove('hidden');
    let items = [];
    try { items = (await api('/trash')).items || []; } catch (e) { ctx.innerHTML = ''; ctx.appendChild(el('div', 'note error', e.message)); return; }
    // The search window may have opened while the list was read: it is in front now, and the trash list
    // came back over it (and over its search box).
    if (document.querySelector('#search-win:not(.hidden)')) return;
    ctx.innerHTML = '';
    ctx.classList.remove('hidden'); // the opening click has been and gone by now
    ctx.appendChild(el('div', 'menu-title', items.length ? items.length + ' in the trash' : 'Deleted sessions'));
    if (!items.length) ctx.appendChild(el('div', 'muted small pad', 'Nothing has been deleted.'));
    for (const it of items.slice(0, 40)) {
      const row = el('div', 'wt-row');
      const nm = el('span', 'nm', it.title || 'Untitled'); nm.title = it.from || ''; row.appendChild(nm);
      if (it.project) row.appendChild(el('span', 'tag', it.project));
      row.appendChild(el('span', 'tag', ago(it.at)));
      const back = el('button', 'link-btn small', 'Restore'); back.type = 'button';
      back.addEventListener('click', async () => { try { await api(`/trash/${it.id}/restore`, { method: 'POST' }); await loadSessions(); openTrash(); } catch (e) { alert(e.message); } });
      row.appendChild(back);
      ctx.appendChild(row);
    }
    if (items.length) {
      ctx.appendChild(el('div', 'menu-sep'));
      const empty = item('Empty the trash', 'Removes ' + items.length + ' for good', false, async () => {
        if (!confirm('Remove ' + items.length + ' deleted ' + (items.length === 1 ? 'session' : 'sessions') + ' for good? This one really cannot be undone.')) return;
        try { await api('/trash', { method: 'DELETE' }); ctx.classList.add('hidden'); toast('Trash emptied.'); } catch (e) { alert(e.message); }
      });
      empty.classList.add('danger');
      ctx.appendChild(empty);
    }
    if (!isPhone()) { const r = ctx.getBoundingClientRect(); ctx.style.left = Math.max(8, Math.min(320, window.innerWidth - r.width - 24)) + 'px'; ctx.style.top = '64px'; }
  }
  async function archiveSelected() {
    const all = selectedSessions(); if (!all.length) return;
    const archived = !all.every((s) => s.archived);
    const ids = await bulk(archived ? 'Archive' : 'Unarchive', (id) => api(`/sessions/${id}/archive`, { method: 'POST', body: JSON.stringify({ archived }) }));
    if (ids && archived && ids.includes(state.current)) location.hash = '#/';
  }
  async function pinSelected() {
    const all = selectedSessions(); if (!all.length) return;
    const pinned = !all.every((s) => s.pinned);
    await bulk(pinned ? 'Pin' : 'Unpin', (id) => api(`/sessions/${id}/pin`, { method: 'POST', body: JSON.stringify({ pinned }) }));
  }
  // Every picked row steps one place within its own list; a row already at the edge,
  // or behind another picked row that is, stays where it is.
  function nudgeSelected(dir) {
    for (const list of [state.order.pinned, ...Object.values(state.order.sessions)]) {
      const idx = list.map((_, i) => i); if (dir > 0) idx.reverse();
      for (const i of idx) { const j = i + dir; if (!selected.has(list[i]) || j < 0 || j >= list.length || selected.has(list[j])) continue; [list[i], list[j]] = [list[j], list[i]]; }
    }
    saveOrder(); renderSessions();
  }
  $('#select-pin').addEventListener('click', pinSelected);
  $('#select-archive').addEventListener('click', archiveSelected);
  $('#select-delete').addEventListener('click', deleteSelected);
  $('#select-done').addEventListener('click', clearSelection);
  // ---------- a sidebar that keeps its order ----------
  // Nothing re-sorts itself when a session is written to. New projects go to the bottom,
  // new sessions to the top of their project, once; after that only drag-and-drop
  // (or Move up / Move down on the phone) changes the order. Saved on the server.
  state.order = { projects: [], sessions: {}, pinned: [] };
  // "No folder" chats each have a folder of their own (named by id); they group as one, Chats.
  const groupKey = (s) => (s.chat ? '__chats' : (s.cwd || s.project || 'Other').replace(/[\\/]+$/, '').toLowerCase());
  // ---------- Chat and Code, Claude's two places ----------
  // A chat with no folder belongs to Chat, a session in a project to Code; the sidebar lists one
  // place at a time and New starts the kind of session the place is for. Opening a session moves
  // to its place, so the list beside it is always the one it is in.
  state.place = localStorage.getItem('cr.place') === 'chat' ? 'chat' : 'code';
  const inPlace = (s) => (s.chat ? 'chat' : 'code') === state.place;
  function setPlace(mode, { fromSession } = {}) {
    mode = mode === 'chat' ? 'chat' : 'code';
    const changed = mode !== state.place; state.place = mode;
    try { localStorage.setItem('cr.place', mode); } catch {}
    paintPlace();
    if (!changed) return;
    renderSessions();
    if (!fromSession && !state.current) openNew(); // the new-session page is the place's own
  }
  function paintPlace() {
    const chat = state.place === 'chat';
    app.classList.toggle('place-chat', chat);
    for (const b of document.querySelectorAll('[data-place]')) { const on = b.dataset.place === state.place; b.classList.toggle('on', on); b.setAttribute('aria-selected', on ? 'true' : 'false'); }
    $('#new-chat-label').textContent = chat ? 'New chat' : 'New session';
    if (typeof paintStart === 'function') try { paintStart(); } catch {} // declared further down; the first paint runs before it exists
    const pn = document.querySelector('#ph-new span'); if (pn) pn.textContent = chat ? 'New chat' : 'New session';
  }
  for (const b of document.querySelectorAll('#place-switch [data-place]')) b.addEventListener('click', () => { const m = b.dataset.place; if (m === state.place && !state.current) return; setPlace(m); if (state.current) location.hash = '#/'; });
  function applyOrder() {
    const o = state.order; let changed = false;
    const groups = new Map();
    for (const s of state.sessions) { const k = groupKey(s); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(s); }
    for (const k of groups.keys()) if (!o.projects.includes(k)) { o.projects.push(k); changed = true; }
    for (const [k, items] of groups) {
      const known = o.sessions[k] || (o.sessions[k] = []);
      const fresh = items.filter((s) => !known.includes(s.id)).sort((a, b) => (b.createdAt || b.lastModified) - (a.createdAt || a.lastModified)).map((s) => s.id);
      if (fresh.length) { known.unshift(...fresh); changed = true; }
    }
    const pinnedNow = state.sessions.filter((s) => s.pinned).map((s) => s.id);
    for (const id of pinnedNow) if (!o.pinned.includes(id)) { o.pinned.push(id); changed = true; }
    if (changed) saveOrder();
  }
  let saveTimer = null;
  function saveOrder() { clearTimeout(saveTimer); saveTimer = setTimeout(() => api('/order', { method: 'POST', body: JSON.stringify(state.order) }).catch(() => {}), 400); }
  const byOrder = (list, order, key) => list.slice().sort((a, b) => { const ia = order.indexOf(key(a)), ib = order.indexOf(key(b)); return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib); });

  // drag & drop (mouse): rows within their group, project headers among projects
  let drag = null;
  function makeDraggable(node, kind, id, group) {
    node.draggable = true;
    node.addEventListener('dragstart', (e) => {
      // a picked row takes every picked row of its list along, in their current order
      const ids = selected.has(id) ? orderList(kind, group).filter((x) => selected.has(x)) : [id];
      drag = { kind, id, group, ids }; e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', id); } catch {}
      for (const n of ids.length > 1 ? $('#session-list').querySelectorAll('.session-item.selected') : [node]) n.classList.add('dragging');
    });
    node.addEventListener('dragend', () => { drag = null; document.querySelectorAll('.dragging, .drop-before, .drop-after').forEach((x) => x.classList.remove('dragging', 'drop-before', 'drop-after')); });
    node.addEventListener('dragover', (e) => {
      if (!drag || drag.kind !== kind || drag.group !== group || drag.ids.includes(id)) return;
      e.preventDefault(); e.dataTransfer.dropEffect = 'move';
      const r = node.getBoundingClientRect(); const after = e.clientY > r.top + r.height / 2;
      node.classList.toggle('drop-before', !after); node.classList.toggle('drop-after', after);
    });
    node.addEventListener('dragleave', () => node.classList.remove('drop-before', 'drop-after'));
    node.addEventListener('drop', (e) => {
      if (!drag || drag.kind !== kind || drag.group !== group || drag.ids.includes(id)) return;
      e.preventDefault();
      const r = node.getBoundingClientRect(); const after = e.clientY > r.top + r.height / 2;
      moveInOrder(kind, group, drag.ids, id, after); drag = null;
    });
  }
  function orderList(kind, group) { return kind === 'project' ? state.order.projects : kind === 'pinned' ? state.order.pinned : (state.order.sessions[group] || (state.order.sessions[group] = [])); }
  function moveInOrder(kind, group, ids, targetId, after) {
    const list = orderList(kind, group);
    const moving = list.filter((x) => ids.includes(x)); if (!moving.length) return;
    for (const x of moving) list.splice(list.indexOf(x), 1);
    let to = list.indexOf(targetId); if (to < 0) to = list.length; if (after) to += 1;
    list.splice(to, 0, ...moving); saveOrder(); renderSessions();
  }
  function nudge(kind, group, id, dir) {
    const list = orderList(kind, group); const i = list.indexOf(id); const j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) return;
    list.splice(i, 1); list.splice(j, 0, id); saveOrder(); renderSessions();
  }

  // ---------- sessions: nested sessions, side chat, sidebar sections ----------
  // A session Claude starts with start_session (lib/tools-sessions.mjs) is recorded server-side
  // as a child of the one that started it (lib/sessions-net.mjs). The sidebar nests it under its
  // parent wherever that parent lands in the current grouping; the parent's chat shows the call as
  // a card, and the child's own chat opens with a "Started by Claude from …" header and task card,
  // matching Desktop (cd-shots/web/eat-08b, eat-17b).
  // Puts a child directly after its parent, in place, when both are in the same group. A parent
  // in another folder (a worktree, say) still shows its child - just without a parent beside it.
  function nestChildren(items) {
    const byParent = new Map();
    for (const s of items) if (s.parentId) { if (!byParent.has(s.parentId)) byParent.set(s.parentId, []); byParent.get(s.parentId).push(s); }
    if (!byParent.size) return items;
    const seen = new Set(), out = [];
    for (const s of items) {
      if (seen.has(s.id)) continue;
      out.push(s); seen.add(s.id);
      for (const kid of byParent.get(s.id) || []) if (!seen.has(kid.id)) { out.push(kid); seen.add(kid.id); }
    }
    return out;
  }

  // The parent-folder cache a session card's click target and status come from: title -> child id,
  // refreshed each time a session is opened (a card only needs to resolve once per view).
  let childMeta = { forSession: null, byTitle: new Map() };
  async function loadChildMeta(sessionId) {
    try {
      const r = await api('/sessions/' + sessionId + '/children');
      childMeta = { forSession: sessionId, byTitle: new Map((r.children || []).map((c) => [c.title, c.id])), parent: r.parent };
      paintSessionCards();
    } catch { childMeta = { forSession: sessionId, byTitle: new Map(), parent: null }; }
  }
  // Repaints every session card already drawn for this chat once childMeta (or the session list,
  // for status dots) is fresh - a card is drawn before its child id or status is known.
  function paintSessionCards() {
    for (const node of thread.querySelectorAll('.session-card-btn')) {
      const title = node.dataset.title; const id = childMeta.byTitle.get(title);
      const row = id && state.sessions.find((x) => x.id === id);
      node.dataset.childId = id || '';
      const dot = node.querySelector('.dot');
      dot.className = 'dot ' + (!row ? 'running' : row.needsInput ? 'needs-you' : working(row) ? 'running' : 'done');
      dot.title = !row ? 'Starting…' : row.needsInput ? 'Needs your input' : working(row) ? 'Running' : 'Done';
    }
  }
  function renderSessionTool(msg, index, block) {
    if (toolNamed(block.name, 'start_session')) {
      let node = msg.blocks.get(index);
      if (!node) {
        node = el('div', 'session-card'); node._toolId = block.id; msg.body.appendChild(node); msg.blocks.set(index, node); msg.group = null;
        const b = el('button', 'session-card-btn'); b.type = 'button';
        b.appendChild(el('span', 't', 'Session'));
        b.appendChild(el('span', 'dot running'));
        b.appendChild(el('span', 'chev', '›'));
        b.addEventListener('click', () => { if (b.dataset.childId) location.hash = '#/s/' + b.dataset.childId; });
        node.appendChild(b);
      }
      // The title streams in as its own input_json_delta (block_start fires with input: {}, same
      // as any tool call) - keep the button's title and lookup key current on every call, not
      // only when the card is first drawn, or a live start_session never learns its own title.
      const title = block.input?.title; const b = node.querySelector('.session-card-btn');
      if (title) { b.dataset.title = title; b.querySelector('.t').textContent = title; }
      if (childMeta.forSession === state.current) paintSessionCards();
      return true;
    }
    return false;
  }
  // The child's own chat opens with Desktop's "Started by Claude from <parent>" line, the Task
  // card (title + the prompt it was given) and a collapsed Context row - net.linkFor's record,
  // read back through GET /api/sessions/:id/children (the "parent" half of that response).
  function paintParentHeader(info) {
    const parent = info?.parent;
    if (!parent) return;
    // The task prompt is already in the Task card below; the plain first user bubble for it
    // (the real turn the child's CLI was given) would just repeat that, where Desktop shows
    // nothing until Claude's own first answer.
    thread.querySelector('.msg.user')?.remove();
    const header = el('div', 'parent-header');
    const from = el('span', null, 'Started by Claude from ');
    const link = el('a', 'link', parent.parentTitle || 'the parent session'); link.href = '#/s/' + parent.parentId;
    header.appendChild(from); header.appendChild(link); header.appendChild(document.createTextNode(' ' + ago(parent.startedAt)));
    const card = el('div', 'task-card');
    const head = el('div', 'task-card-head'); head.appendChild(el('span', 'label', 'Task')); head.appendChild(el('span', 't', parent.title || '')); card.appendChild(head);
    card.appendChild(el('div', 'task-card-prompt', parent.prompt || ''));
    const ctx = el('details', 'task-card-context'); ctx.appendChild(el('summary', null, 'Context'));
    const lines = [];
    if (parent.worktree) lines.push('Worktree: ' + parent.worktree.branch + ' (' + parent.worktree.path + ')');
    ctx.appendChild(el('div', 'muted small', lines.join('\n') || 'No extra context was attached.'));
    card.appendChild(ctx);
    thread.insertBefore(header, thread.firstChild);
    thread.insertBefore(card, header.nextSibling);
  }
  // A relayed answer from a child session folds behind a count, cleared once looked at - the
  // counter itself lives server-side (lib/sessions-net.mjs's noteReceived) so it survives a reload.
  function paintReceivedFold(count) {
    thread.querySelectorAll('.received-fold').forEach((n) => n.remove());
    if (!count) return;
    const n = el('details', 'received-fold');
    const s = el('summary', null, `Received ${count} message${count === 1 ? '' : 's'}`); n.appendChild(s);
    n.addEventListener('toggle', () => { if (n.open && state.current) { api(`/sessions/${state.current}/received/clear`, { method: 'POST' }).catch(() => {}); } });
    thread.appendChild(n); autoscroll();
  }

  // ---------- sidebar sections (server-side store: lib/sessions-net.mjs) ----------
  // Additive, like Pinned already is here: a session in a section still shows in its normal
  // Project/Status/Date group too, rather than being pulled out of it - one list, several lenses.
  state.sections = [];
  async function loadSections() { try { state.sections = (await api('/sidebar/sections')).sections || []; renderSessions(); } catch {} }
  async function newSectionPrompt() {
    const name = prompt('Name this section'); if (!name || !name.trim()) return;
    try { await api('/sidebar/sections', { method: 'POST', body: JSON.stringify({ name: name.trim() }) }); await loadSections(); } catch (e) { alert(e.message); }
  }
  async function renameSectionPrompt(sec) {
    const name = prompt('Rename section', sec.name); if (!name || !name.trim()) return;
    try { await api(`/sidebar/sections/${sec.id}/rename`, { method: 'POST', body: JSON.stringify({ name: name.trim() }) }); await loadSections(); } catch (e) { alert(e.message); }
  }
  async function deleteSectionPrompt(sec) {
    if (!confirm(`Delete the "${sec.name}" section? The sessions in it are not deleted - only the section.`)) return;
    try { await api(`/sidebar/sections/${sec.id}`, { method: 'DELETE' }); await loadSections(); } catch (e) { alert(e.message); }
  }
  async function moveToSection(sessionId, sectionId) {
    try {
      if (sectionId) await api(`/sidebar/sections/${sectionId}/move`, { method: 'POST', body: JSON.stringify({ sessionId }) });
      else await api('/sidebar/move-out', { method: 'POST', body: JSON.stringify({ sessionId }) });
      await loadSections();
    } catch (e) { alert(e.message); }
  }
  function showSectionMenu(sec, x, y) {
    ctx.innerHTML = '';
    const add = (label, hint, fn) => { const b = item(label, '', false, () => { ctx.classList.add('hidden'); fn(); }, { hint }); ctx.appendChild(b); };
    ctx.appendChild(el('div', 'menu-title', sec.name));
    add('Rename', '', () => renameSectionPrompt(sec));
    add('Delete section', '', () => deleteSectionPrompt(sec), 'danger');
    ctx.classList.remove('hidden');
    if (isPhone()) { ctx.style.left = ctx.style.top = ''; return; }
    const r = ctx.getBoundingClientRect();
    ctx.style.left = Math.min(x, window.innerWidth - r.width - 8) + 'px'; ctx.style.top = Math.min(y, window.innerHeight - r.height - 8) + 'px';
  }
  function renderSectionGroups(list) {
    for (const sec of state.sections) {
      const rows = sec.sessionIds.map((id) => state.sessions.find((s) => s.id === id)).filter(Boolean);
      // A section is deliberate, not a computed bucket - it stays even at zero so there is
      // somewhere to move a session into; "show empty groups" is about Project/Status/Date only.
      const g = el('details', 'project-group section-group'); g.open = !collapsed.has('sec:' + sec.id);
      const sm = el('summary'); sm.innerHTML = CHEV_SVG; sm.appendChild(el('span', null, sec.name)); sm.appendChild(el('span', 'cnt', String(rows.length)));
      const more = el('button', 'proj-act'); more.type = 'button'; more.title = 'Section options'; more.innerHTML = KEBAB_SVG;
      more.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); const r = more.getBoundingClientRect(); showSectionMenu(sec, r.right, r.bottom + 4); });
      sm.appendChild(more);
      g.appendChild(sm);
      for (const s of rows) g.appendChild(sessionRow(s, 'section', sec.id));
      g.addEventListener('toggle', () => rememberCollapsed('sec:' + sec.id, !g.open));
      list.appendChild(g);
    }
  }

  // ---------- /btw: a side chat beside the session, one tab per question ----------
  // Each tab is a real session underneath (lib/sessions-net.mjs's openSideChat, a forked,
  // hidden session) - sent to and read back with the same /send and /messages routes any
  // session uses, just never added to the main thread and never listed in the sidebar. No
  // live SSE stream of its own: a short poll while it is busy is simpler and plenty for an
  // aside, and nothing here competes with the main session's own stream for events.
  const btwPanel = $('#btw-panel'), btwTabsEl = $('#btw-tabs'), btwStage = $('#btw-stage');
  let btwOpen = false;
  state.btw = { forSession: null, tabs: [], active: null }; // tabs: [{id, question, el, pollTimer}]
  function openBtwPanel() { closeArtifacts();
    if (changesOpen) closeChanges(); if (previewOpen) closePreview(); if (filesOpen) closeFiles(); if (terminalOpen) closeTerminal(); if (tasksOpen) closeTasks();
    btwOpen = true; btwPanel.classList.remove('hidden'); app.classList.add('panel-open');
  }
  function closeBtwPanel() { btwOpen = false; btwPanel.classList.add('hidden'); app.classList.remove('panel-open'); }
  function btwTabView(tab) {
    const root = el('div', 'btw-tab-view hidden');
    const head = el('div', 'btw-tab-head');
    head.appendChild(el('div', 'btw-question', tab.question));
    root.appendChild(head);
    const msgs = el('div', 'btw-messages'); root.appendChild(msgs);
    const box = el('div', 'btw-compose');
    const ta = el('textarea', 'btw-input'); ta.placeholder = 'Ask a follow-up…'; ta.rows = 1;
    const send = el('button', 'btn btn-ghost small', 'Send'); send.type = 'button';
    const go = async () => { const v = ta.value.trim(); if (!v) return; ta.value = ''; send.disabled = true; try { await api(`/sessions/${tab.id}/send`, { method: 'POST', body: JSON.stringify({ text: v }) }); pollBtwTab(tab); } catch (e) { toast(e.message); } finally { send.disabled = false; } };
    send.addEventListener('click', go);
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); go(); } });
    box.appendChild(ta); box.appendChild(send); root.appendChild(box);
    tab.el = root; tab.msgsEl = msgs;
    return root;
  }
  function paintBtwTabs() {
    btwTabsEl.innerHTML = '';
    for (const tab of state.btw.tabs) {
      const b = el('div', 'pv-tab' + (tab.id === state.btw.active ? ' on' : ''));
      b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(tab.id === state.btw.active)); b.title = tab.question;
      b.appendChild(el('span', 'pv-tab-name', tab.question));
      const x = el('button', 'pv-tab-x'); x.type = 'button'; x.title = 'Close tab (discards it)'; x.setAttribute('aria-label', 'Close tab');
      x.innerHTML = '<svg viewBox="0 0 20 20" width="11" height="11"><path d="M5 5l10 10M15 5L5 15" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
      x.addEventListener('click', (e) => { e.stopPropagation(); closeBtwTab(tab.id); });
      b.appendChild(x);
      b.addEventListener('click', () => showBtwTab(tab.id));
      btwTabsEl.appendChild(b);
    }
  }
  function showBtwTab(id) {
    state.btw.active = id;
    for (const t of state.btw.tabs) t.el.classList.toggle('hidden', t.id !== id);
    paintBtwTabs();
  }
  async function paintBtwMessages(tab) {
    let rows = [];
    try { rows = await api(`/sessions/${tab.id}/messages`); } catch { return; }
    tab.msgsEl.innerHTML = '';
    // A fork's history is a full copy of the parent's, not a clean slate - only turns from the
    // moment this side chat was opened (tab.startedAt, lib/sessions-net.mjs's own clock) are the
    // side chat's own; everything older is the parent's conversation showing up again.
    for (const m of rows) {
      if (m.timestamp && Date.parse(m.timestamp) < tab.startedAt) continue;
      const text = (m.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      if (!text) continue;
      const row = el('div', 'btw-msg ' + (m.role === 'user' ? 'user' : 'assistant')); row.innerHTML = md(text);
      tab.msgsEl.appendChild(row);
    }
    tab.msgsEl.scrollTop = tab.msgsEl.scrollHeight;
  }
  async function pollBtwTab(tab) {
    clearTimeout(tab.pollTimer);
    await paintBtwMessages(tab);
    try {
      const info = await api(`/sessions/${tab.id}`);
      if (info.busy) { tab.pollTimer = setTimeout(() => pollBtwTab(tab), 700); return; }
    } catch {}
    await paintBtwMessages(tab); // the last word, once it has stopped being busy
  }
  async function askBtw(parentId, question) {
    let id, startedAt; try { ({ id, startedAt } = await api(`/sessions/${parentId}/side-chats`, { method: 'POST', body: JSON.stringify({ text: question }) })); }
    catch (e) { toast(e.message); return; }
    if (state.btw.forSession !== parentId) { state.btw.tabs = []; state.btw.forSession = parentId; }
    const tab = { id, question, startedAt: startedAt || 0, pollTimer: null };
    state.btw.tabs.push(tab);
    btwStage.appendChild(btwTabView(tab));
    openBtwPanel();
    showBtwTab(id);
    pollBtwTab(tab);
  }
  async function closeBtwTab(id) {
    const tab = state.btw.tabs.find((t) => t.id === id); if (!tab) return;
    clearTimeout(tab.pollTimer);
    try { await api(`/sessions/${state.btw.forSession}/side-chats/${id}`, { method: 'DELETE' }); } catch {}
    tab.el.remove();
    state.btw.tabs = state.btw.tabs.filter((t) => t.id !== id);
    if (!state.btw.tabs.length) closeBtwPanel();
    else showBtwTab(state.btw.tabs[state.btw.tabs.length - 1].id);
  }
  function resetBtwForSession(sessionId) {
    for (const t of state.btw.tabs) clearTimeout(t.pollTimer);
    state.btw = { forSession: sessionId, tabs: [], active: null };
    btwStage.innerHTML = ''; closeBtwPanel();
  }
  $('#btw-close').addEventListener('click', closeBtwPanel);

  // ---------- present_options / request_secret (Desktop's elicit) ----------
  // Both wait on a click or a typed value the same way AskUserQuestion does, but as this app's
  // own tools rather than a built-in the permission dialog already renders, so they draw their
  // own small card in the thread and answer over POST /api/elicit/:reqId (lib/tools-sessions.mjs).
  function answerElicitRequest(reqId, value) { return api(`/elicit/${reqId}`, { method: 'POST', body: JSON.stringify({ value }) }).catch(() => {}); }
  function showOptionsCard(ev) {
    const card = el('div', 'options-card');
    card.appendChild(el('div', 'options-question', ev.question));
    const row = el('div', 'options-row');
    ev.options.forEach((o, i) => {
      const b = el('button', 'btn btn-ghost small', o.label); b.type = 'button';
      if (o.description) b.title = o.description;
      b.addEventListener('click', () => {
        for (const x of row.querySelectorAll('button')) x.disabled = true;
        card.classList.add('answered'); b.classList.add('picked');
        answerElicitRequest(ev.reqId, i);
      });
      row.appendChild(b);
    });
    card.appendChild(row);
    thread.appendChild(card); autoscroll();
  }
  function showSecretCard(ev) {
    const card = el('div', 'secret-card');
    card.appendChild(el('div', 'secret-prompt', ev.prompt));
    const row = el('div', 'secret-row');
    const input = el('input', 'secret-field'); input.type = 'password'; input.placeholder = 'Paste or type it here';
    const eye = el('button', 'icon-btn small', ''); eye.type = 'button'; eye.title = 'Show'; eye.innerHTML = EYE_SVG;
    eye.addEventListener('click', () => { input.type = input.type === 'password' ? 'text' : 'password'; });
    const go = el('button', 'btn btn-primary small', 'Send'); go.type = 'button';
    const skip = el('button', 'btn btn-ghost small', 'Skip'); skip.type = 'button';
    const done = (value) => { input.disabled = true; go.disabled = true; skip.disabled = true; eye.disabled = true; card.classList.add('answered'); answerElicitRequest(ev.reqId, value); };
    go.addEventListener('click', () => done(input.value));
    skip.addEventListener('click', () => done(null));
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); done(input.value); } });
    row.appendChild(input); row.appendChild(eye); row.appendChild(go); row.appendChild(skip);
    card.appendChild(row);
    // Never logged, never sent anywhere but the answer itself: not attachContext, not stored
    // in localStorage, no console.log on the way - the card forgets it the moment it is sent.
    thread.appendChild(card); autoscroll(); input.focus();
  }

  function renderSessions() {
    applyOrder();
    const list = $('#session-list'); const scrolled = list.scrollTop; list.innerHTML = '';
    renderSectionGroups(list); // user sections (lib/sessions-net.mjs) sit above Pinned, like Desktop's own
    const q0 = (state.search || '').trim();
    const shown = q0 ? state.sessions : state.sessions.filter(inPlace);
    const pinned = byOrder(shown.filter((s) => s.pinned), state.order.pinned, (s) => s.id);
    if (pinned.length) {
      const g = el('details', 'project-group'); g.open = !collapsed.has('__pinned');
      const sm = el('summary'); sm.innerHTML = CHEV_SVG; sm.appendChild(el('span', null, 'Pinned')); sm.appendChild(el('span', 'cnt', String(pinned.length))); g.appendChild(sm);
      for (const s of pinned) { const row = sessionRow(s, 'pinned', '__pinned'); if (manualOrder()) makeDraggable(row, 'pinned', s.id, '__pinned'); g.appendChild(row); }
      g.addEventListener('toggle', () => rememberCollapsed('__pinned', !g.open));
      list.appendChild(g);
    }
    const q = (state.search || '').trim().toLowerCase();
    // The phone's drawer is one flat Recents like the Claude app; the project view is its Projects page.
    // The phone's drawer follows the Group by menu too (it showed a flat Recents whatever was ticked);
    // None is its flat list, the iOS app's own.
    const phoneFlat = phoneUI() && state.view.group === 'none';
    const byProject = !phoneFlat && state.view.group === 'project';
    const byNone = phoneFlat || state.view.group === 'none';
    const manual = manualOrder();
    const groups = new Map();
    for (const s of shown) {
      if (q && !(s.title + ' ' + s.project + ' ' + s.branch).toLowerCase().includes(q) && !hits.has(s.id)) continue;
      // "None" groups by nothing at all: one heading, Desktop's own "Recents" (Pinned is above).
      const k = byNone ? 'Recents' : byProject ? groupKey(s) : state.view.group === 'date' ? dateBucket(s.lastModified) : stateBucket(s);
      if (!groups.has(k)) groups.set(k, []); groups.get(k).push(s);
    }
    const newest = (k) => Math.max(...(groups.get(k) || [{ lastModified: 0 }]).map((s) => s.lastModified));
    const keys = byNone ? (groups.has('Recents') || state.view.showEmpty ? ['Recents'] : [])
      : byProject ? byOrder([...groups.keys()], state.order.projects, (k) => k)
      : state.view.group === 'state' ? (state.view.showEmpty ? STATES : STATES.filter((x) => groups.has(x)))
      : [...groups.keys()].sort((a, b) => newest(b) - newest(a));
    for (const k of keys) {
      if (!groups.has(k)) groups.set(k, []); // "Show empty groups": an empty Status bucket still gets its heading
      let items = state.view.sort === 'name' ? groups.get(k).slice().sort((a, b) => a.title.localeCompare(b.title))
        : manual ? byOrder(groups.get(k), state.order.sessions[k] || [], (s) => s.id)
        : groups.get(k).slice().sort((a, b) => b.lastModified - a.lastModified);
      items = nestChildren(items); // a session start_session made slots in right under its parent, indented
      const name = byProject ? (items[0].project || 'Other') : k;
      const memo = byProject ? name : state.view.group + ':' + name; // a date bucket and a project can share a name
      const g = el('details', 'project-group' + (phoneFlat ? ' ph-recents' : '')); g.open = q ? true : !collapsed.has(memo);
      const sm = el('summary'); sm.innerHTML = CHEV_SVG; sm.appendChild(el('span', null, name)); sm.appendChild(el('span', 'cnt', String(items.length)));
      if (byProject) {
        // "+" on the project row: a new session in that folder, like Desktop
        const add = el('button', 'proj-add'); add.type = 'button'; add.title = 'New session in ' + name;
        add.innerHTML = '<svg viewBox="0 0 20 20" width="14" height="14"><path d="M10 4v12M4 10h12" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
        // On Chats, "+" is a new chat of its own - not one more in an earlier chat's folder.
        add.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); state.cwd = items[0].chat ? '' : items[0].cwd; if (state.cwd) localStorage.setItem('cr.cwd', state.cwd); else localStorage.removeItem('cr.cwd'); location.hash = '#/'; renderProjectChip(); });
        sm.appendChild(add);
        sm.title = items[0].cwd + (manual ? '\nDrag to reorder projects' : '');
      }
      // Searching the list and deciding how it is grouped belong to the list, so they sit
      // on its rows rather than in the strip at the top — which is where Claude Desktop
      // puts them. There is one menu for the whole sidebar, so it is told which row
      // opened it and shows up under that one.
      {
        const act = (title, svg, onClick) => {
          const b = el('button', 'proj-act'); b.type = 'button'; b.title = title; b.setAttribute('aria-label', title); b.innerHTML = svg;
          b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); onClick(b); });
          return b;
        };
        sm.appendChild(act('Search sessions', "<svg viewBox=\"0 0 20 20\" width=\"13\" height=\"13\"><circle cx=\"9\" cy=\"9\" r=\"5.5\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.6\"/><path d=\"M13.5 13.5L17 17\" stroke=\"currentColor\" stroke-width=\"1.6\" stroke-linecap=\"round\"/></svg>", () => $('#search-btn').click()));
        sm.appendChild(act('Group and sort', "<svg viewBox=\"0 0 20 20\" width=\"13\" height=\"13\"><path d=\"M3 5.5h14M6 10h8M8.5 14.5h3\" stroke=\"currentColor\" stroke-width=\"1.6\" stroke-linecap=\"round\" fill=\"none\"/></svg>", (b) => { filterAnchor = b; $('#filter-btn').click(); }));
      }
      g.appendChild(sm);
      if (manual) {
        makeDraggable(sm, 'project', k, '__projects');
        sm.addEventListener('contextmenu', (e) => { e.preventDefault(); showProjectMenu(k, name, e.clientX, e.clientY); });
      }
      // Outside the manual order there is nothing to drop a row onto, and a link drags
      // itself by default, so the ghost has to be turned off rather than just ignored.
      for (const s of items) { const row = sessionRow(s, 'session', k); if (manual) makeDraggable(row, 'session', s.id, k); else row.draggable = false; g.appendChild(row); }
      g.addEventListener('toggle', () => { if (!q) rememberCollapsed(memo, !g.open); });
      list.appendChild(g);
    }
    if (!shown.length && !q) list.appendChild(el('div', 'muted small pad', state.place === 'chat' ? 'No chats yet.' : 'No sessions yet.'));
    if (q && !groups.size) list.appendChild(el('div', 'muted small pad', searchingInside ? 'Nothing found in any transcript.' : 'No sessions match.'));
    if (!q && state.sessions.length >= state.sessionsLimit) {
      const more = el('button', 'link-btn small load-more', 'Load more'); more.type = 'button';
      more.addEventListener('click', () => loadMoreSessions().catch(() => {}));
      list.appendChild(more);
    }
    list.scrollTop = scrolled; // rebuilt in place on every refresh and every pick: it must not jump to the top
    updatePinButton(); paintSelectBar();
  }
  function showProjectMenu(k, name, x, y) {
    ctx.innerHTML = '';
    const add = (label, hint, fn) => { const b = item(label, '', false, () => { ctx.classList.add('hidden'); fn(); }, { hint }); ctx.appendChild(b); };
    ctx.appendChild(el('div', 'menu-title', name));
    add('Move up', '', () => nudge('project', '__projects', k, -1));
    add('Move down', '', () => nudge('project', '__projects', k, 1));
    ctx.classList.remove('hidden');
    if (isPhone()) { ctx.style.left = ctx.style.top = ''; return; }
    const r = ctx.getBoundingClientRect();
    ctx.style.left = Math.min(x, window.innerWidth - r.width - 8) + 'px'; ctx.style.top = Math.min(y, window.innerHeight - r.height - 8) + 'px';
  }
  // search (magnifier in the sidebar), back / forward
  // Titles are matched here as you type. "Search inside" also asks the server to read
  // the transcripts themselves, which is a gigabyte of JSON on this machine — so it
  // waits for a pause in the typing, and says when it ran out of time before the
  // oldest sessions.
  let hits = new Map();          // session id -> { count, snippets }
  let searchingInside = false, searchTimer = null, searchSeq = 0;
  const insideOn = () => $('#search-inside').checked;
  function clearHits() { if (hits.size || searchingInside) { hits = new Map(); searchingInside = false; } $('#search-note').classList.add('hidden'); }
  async function searchInside() {
    const q = (state.search || '').trim();
    if (!insideOn() || q.length < 2) { clearHits(); renderSessions(); return; }
    const seq = ++searchSeq;
    const note = $('#search-note'); note.classList.remove('hidden'); note.textContent = 'Reading transcripts…';
    try {
      const r = await api('/search?q=' + encodeURIComponent(q));
      if (seq !== searchSeq) return; // a later keystroke already went out
      hits = new Map(r.hits.map((h) => [h.id, h]));
      searchingInside = true;
      note.textContent = `${r.hits.length} ${r.hits.length === 1 ? 'session' : 'sessions'} contain it` + (r.truncated ? ` · ${r.scanned} of ${r.total} read` : '');
      renderSessions();
    } catch (e) { if (seq === searchSeq) note.textContent = e.message; }
  }
  $('#search-btn').addEventListener('click', () => {
    const sb = $('#sidebar'); sb.classList.toggle('searching');
    if (sb.classList.contains('searching')) $('#search-input').focus(); else { state.search = ''; $('#search-input').value = ''; clearHits(); renderSessions(); }
  });
  $('#search-input').addEventListener('input', () => {
    state.search = $('#search-input').value; renderSessions();
    clearTimeout(searchTimer); searchTimer = setTimeout(searchInside, 450);
  });
  $('#search-input').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') $('#search-btn').click();
    if (e.key === 'Enter') { clearTimeout(searchTimer); searchInside(); }
  });
  $('#search-inside').addEventListener('change', () => { try { localStorage.setItem('cr.searchInside', insideOn() ? '1' : ''); } catch {} clearTimeout(searchTimer); searchInside(); });
  try { $('#search-inside').checked = !!localStorage.getItem('cr.searchInside'); } catch {}
  $('#nav-back').addEventListener('click', () => history.back());
  $('#nav-fwd').addEventListener('click', () => history.forward());
  function rememberCollapsed(name, isCollapsed) {
    if (isCollapsed) collapsed.add(name); else collapsed.delete(name);
    try { localStorage.setItem('cr.collapsed', JSON.stringify([...collapsed])); } catch {}
  }
  async function togglePin(id, pinned) {
    const s = state.sessions.find((x) => x.id === id); if (s) s.pinned = pinned;
    renderSessions();
    try { await api(`/sessions/${id}/pin`, { method: 'POST', body: JSON.stringify({ pinned }) }); } catch (e) { if (s) s.pinned = !pinned; renderSessions(); }
  }
  function updatePinButton() {
    const b = $('#pin-btn'); const s = state.sessions.find((x) => x.id === state.current);
    b.classList.toggle('hidden', !state.current);
    b.classList.toggle('on', !!s?.pinned); b.title = s?.pinned ? 'Unpin' : 'Pin';
  }
  $('#pin-btn').addEventListener('click', () => { const s = state.sessions.find((x) => x.id === state.current); if (state.current) togglePin(state.current, !s?.pinned); });

  // ---------- projects (for new chats) ----------
  async function loadProjects() {
    state.projects = await api('/projects');
    if (!state.cwd && state.projects[0]) state.cwd = state.projects[0].cwd;
    renderProjectChip();
  }
  let savedEnvironments = [];
  async function loadEnvironments() { try { savedEnvironments = (await api('/environments')).environments; } catch { savedEnvironments = []; } }
  const folderName = (p) => (p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
  async function renderProjectChip() {
    const p = state.projects.find((x) => x.cwd === state.cwd);
    const name = state.cwdIsChat ? 'Chats' : state.cwd ? (p ? p.name : folderName(state.cwd)) : 'No folder';
    $('#project-name').textContent = name;
    $('#nb-folder-name').textContent = name + (state.cwdWorktreePending ? ' · Worktree' : '');
    // branch of the chosen folder, for the chip next to it
    const br = $('#nb-branch'); br.classList.add('hidden');
    state.cwdIsGit = false;
    if (state.cwd) {
      try {
        const g = await api('/git?cwd=' + encodeURIComponent(state.cwd));
        state.cwdIsGit = g.git;
        if (g.git && !state.current) { br.textContent = state.cwdWorktreePending ? 'new worktree' : g.branch; br.classList.remove('hidden'); }
      } catch {}
    }
  }
  function pickFolder(cwd) { state.cwd = cwd || ''; state.cwdWorktreePending = false; state.envPending = null; localStorage.setItem('cr.cwd', state.cwd); renderProjectChip(); pvFollow(); }
  // An environment carries its own worktree preference along with the folder - the one thing
  // Worktree (below) sets for a Git folder picked by hand, just saved for next time too.
  function pickEnvironment(e) {
    state.cwd = e.folder; state.envPending = e.id; state.cwdWorktreePending = !!e.worktree?.prefer;
    localStorage.setItem('cr.cwd', state.cwd); renderProjectChip(); pvFollow();
  }
  // Desktop's folder menu: No folder / Recent / Open folder… / (a Git folder) Worktree
  function renderProjectMenu(menu) {
    menu.innerHTML = '';
    menu.appendChild(item('No folder', '', !state.cwd, () => { pickFolder(''); menu.classList.add('hidden'); }));
    menu.appendChild(el('div', 'menu-sep'));
    menu.appendChild(el('div', 'menu-title', 'Recent'));
    for (const p of state.projects.slice(0, 8)) menu.appendChild(item(p.name, '', p.cwd === state.cwd, () => { pickFolder(p.cwd); menu.classList.add('hidden'); }));
    if (savedEnvironments.length) {
      menu.appendChild(el('div', 'menu-sep'));
      menu.appendChild(el('div', 'menu-title', 'Environments'));
      for (const e of savedEnvironments) menu.appendChild(item(e.name, e.worktree?.prefer ? 'Worktree' : '', state.envPending === e.id, () => { pickEnvironment(e); menu.classList.add('hidden'); }));
    }
    menu.appendChild(el('div', 'menu-sep'));
    menu.appendChild(item('Open folder…', '', false, () => { menu.classList.add('hidden'); openFolderBrowser(state.cwd); }));
    // "For a Git folder, Branch and Worktree are at the bottom of the folder menu" (Desktop) -
    // only before a session exists: once started, the folder (and any worktree) is fixed.
    if (state.cwd && state.cwdIsGit && !state.current) {
      menu.appendChild(el('div', 'menu-sep'));
      menu.appendChild(item('Worktree', 'A fresh branch for this session, named from what you ask', !!state.cwdWorktreePending, () => {
        state.cwdWorktreePending = !state.cwdWorktreePending; renderProjectChip(); menu.classList.add('hidden');
      }));
    }
  }
  menuFor('#project-btn', '#project-menu', renderProjectMenu);
  menuFor('#nb-folder', '#nb-folder-menu', renderProjectMenu);

  // Folder browser (the browser cannot open the OS folder dialog): drives → folders → Use this folder.
  const fb = $('#folder-modal');
  async function openFolderBrowser(start) {
    fb.classList.remove('hidden');
    await browseTo(start || '');
  }
  let fbDir = ''; // the folder being looked at, which is not the same as the one selected in it
  async function browseTo(p) {
    const list = $('#fb-list'); list.innerHTML = '<div class="muted small pad">Loading…</div>';
    try {
      const d = await api('/browse?path=' + encodeURIComponent(p || ''));
      fbDir = d.path || '';
      $('#fb-path').value = d.path || '';
      $('#fb-use').disabled = !d.path;
      list.innerHTML = '';
      if (d.path) { const up = el('button', 'fb-row up'); up.type = 'button'; up.textContent = '..'; up.addEventListener('click', () => browseTo(d.parent || '')); list.appendChild(up); }
      for (const dir of d.dirs) {
        const b = el('button', 'fb-row'); b.type = 'button';
        b.innerHTML = '<svg viewBox="0 0 20 20" width="15" height="15"><path d="M3 5.5A1.5 1.5 0 0 1 4.5 4h3.2l1.6 1.8h6.2A1.5 1.5 0 0 1 17 7.3v7.2a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 14.5z" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>';
        b.appendChild(document.createTextNode(dir.name));
        // click selects (the path box and "Use this folder" follow it); double-click opens it
        b.addEventListener('click', () => { list.querySelectorAll('.fb-row.sel').forEach((x) => x.classList.remove('sel')); b.classList.add('sel'); $('#fb-path').value = dir.path; $('#fb-use').disabled = false; });
        b.addEventListener('dblclick', () => browseTo(dir.path));
        list.appendChild(b);
      }
      if (!d.dirs.length) list.appendChild(el('div', 'muted small pad', 'No subfolders'));
    } catch (e) {
      list.innerHTML = '';
      list.appendChild(el('div', 'note error', e.message));
      // Typing the folder you are about to start is the normal way to begin a project,
      // so a path that is not there yet is an offer, not a dead end.
      const wanted = $('#fb-path').value.trim();
      if (wanted) {
        const make = el('button', 'btn btn-ghost fb-make', 'Create ' + wanted.split(/[\\/]/).filter(Boolean).pop());
        make.type = 'button';
        make.addEventListener('click', () => makeFolder(wanted));
        list.appendChild(make);
      }
    }
  }
  // `path` is created whole; with `name` it is a new folder inside the one being looked at.
  async function makeFolder(p, name) {
    try {
      const r = await api('/browse/mkdir', { method: 'POST', body: JSON.stringify({ path: p, name }) });
      await browseTo(r.path);
      $('#fb-path').value = r.path; $('#fb-use').disabled = false;
    } catch (e) { alert(e.message); }
  }
  $('#fb-new').addEventListener('click', () => {
    const here = fbDir || $('#fb-path').value.trim();
    if (!here) return alert('Open a folder first, then make one inside it.');
    const name = prompt('Name for the new folder in\n' + here, 'new-project');
    if (name && name.trim()) makeFolder(here, name.trim());
  });
  $('#fb-path').addEventListener('keydown', (e) => { if (e.key === 'Enter') browseTo($('#fb-path').value.trim()); });
  $('#fb-home').addEventListener('click', async () => { try { const d = await api('/browse'); browseTo(d.home); } catch {} });
  $('#fb-use').addEventListener('click', () => { const p = $('#fb-path').value.trim(); if (p) { pickFolder(p); fb.classList.add('hidden'); } });
  $('#fb-close').addEventListener('click', () => fb.classList.add('hidden'));
  fb.addEventListener('click', (e) => { if (e.target === fb) fb.classList.add('hidden'); });

  // ---------- model / permission mode ----------
  // The models come from the CLI (GET /api/models) — the same list Claude Code and
  // Claude Desktop show, with the same names and the same effort levels per model.
  // This is only what to draw before that answer arrives.
  let MODELS_AT = 0; // when the CLI last answered, shown at the foot of the menu
  let MODELS_FROM = ''; // 'provider' when the list is the provider's own, not the CLI's
  let MODELS = [{ value: 'default', displayName: 'Default (recommended)', description: '', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] }];
  let DEFAULT_EFFORT = 'high';
  // Claude's own words for the levels, and the warning it puts on the last one.
  const EFFORT_NAMES = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra', max: 'Max', ultracode: 'Ultracode' };
  const EFFORT_HINT = {
    max: 'May use excessive tokens resulting in long response times and may hit token limits. Use sparingly for the hardest tasks.',
    ultracode: 'Extra effort and standing workflow orchestration: Claude spreads the work over agents. The most it can bring, and the most it can spend.',
  };
  // Ultracode is not an effort level but a flag of its own (xhigh plus workflows), and
  // only a model that takes Extra can take it — which is exactly how Claude stacks them.
  const effortStops = (id) => { const lv = effortsFor(id); return lv.includes('xhigh') ? [...lv, 'ultracode'] : lv; };
  const stopOf = (id) => (state.ultracode ? 'ultracode' : state.effort || DEFAULT_EFFORT);
  const EFFORT_ABOUT = 'Higher effort means more thorough responses, but takes longer and uses your limits faster.';
  const modelRow = (id) => MODELS.find((m) => m.value === id) || MODELS.find((m) => m.resolvedModel === id) || MODELS[0];
  const effortsFor = (id) => { const r = modelRow(id); return r && r.supportsEffort !== false ? r.supportedEffortLevels || [] : []; };
  // The Claude Desktop mode picker, word for word, in its order (1–5 are its shortcuts).
  const MODES = [
    { id: 'auto', name: 'Auto', desc: 'Claude handles permission decisions' },
    { id: 'default', name: 'Manual', desc: 'Always ask before making changes' },
    { id: 'acceptEdits', name: 'Accept edits', desc: 'Automatically accept all file edits' },
    { id: 'plan', name: 'Plan', desc: 'Create a plan before making changes' },
    { id: 'bypassPermissions', name: 'Bypass permissions', desc: 'Accepts all permissions' },
  ];
  state.model = localStorage.getItem('cr.model') || MODELS[0].value;
  state.effort = localStorage.getItem('cr.effort') || '';
  state.ultracode = !!localStorage.getItem('cr.ultracode');
  state.fast = !!localStorage.getItem('cr.fast');
  state.mode = localStorage.getItem('cr.mode') || 'default';
  // Fast mode is the model's to offer (Opus 5.5 does), and a switch of its own in the model menu.
  const fastFor = (id) => !!modelRow(id)?.supportsFastMode;
  const FAST_ABOUT = 'Fast mode has the same intelligence with significantly faster output. It uses more credits and is billed via usage credits.';

  // A saved `claude-sonnet-5` is the wire id of the CLI's `sonnet` row; the CLI wants
  // its own value back, so the answer is also a migration of what this device saved.
  async function loadModels(force) {
    let r; try { r = await api('/models' + (force ? '?refresh=1' : '')); } catch { return false; }
    if (!r.models?.length) return false;
    const changed = JSON.stringify(r.models) !== JSON.stringify(MODELS);
    MODELS_AT = r.at || 0;
    MODELS_FROM = r.from || '';
    MODELS = r.models;
    DEFAULT_EFFORT = r.defaultEffort || 'high';
    const row = modelRow(state.model);
    if (row && row.value !== state.model) { state.model = row.value; if (localStorage.getItem('cr.model')) localStorage.setItem('cr.model', row.value); }
    if (state.effort && !effortsFor(state.model).includes(state.effort)) { state.effort = ''; localStorage.removeItem('cr.effort'); }
    renderModelChip(); renderEffortChip();
    return changed;
  }

  function menuFor(btnId, menuId, render) {
    const btn = $(btnId), m = $(menuId);
    btn.addEventListener('click', (e) => { e.stopPropagation(); const open = m.classList.contains('hidden'); document.querySelectorAll('.menu').forEach((x) => x.classList.add('hidden')); if (open) { render(m); m.classList.remove('hidden'); } });
    document.addEventListener('click', (e) => { if (!m.contains(e.target)) m.classList.add('hidden'); });
  }
  function item(label, desc, selected, onPick, { hint = '', tag = '', icon = '' } = {}) {
    const b = el('button', 'menu-item' + (selected ? ' sel' : '') + (icon ? ' with-icon' : '')); b.type = 'button';
    if (icon) { const i = el('span', 'menu-icon'); i.innerHTML = icon; b.appendChild(i); }
    const t = el('span', 'menu-label'); t.appendChild(document.createTextNode(label)); if (tag) t.appendChild(el('span', 'tag', tag)); b.appendChild(t);
    if (desc) b.appendChild(el('span', 'desc', desc));
    if (hint) b.appendChild(el('span', 'hint', hint));
    b.addEventListener('click', onPick); return b;
  }
  function renderModelChip() {
    // The chip takes the short half of the name, the way Claude's does: the menu says
    // "Opus (1M context)" and "Default (recommended)", the chip says Opus and Default.
    const name = (modelRow(state.model)?.displayName || 'Model').replace(/\s*\([^)]*\)\s*$/, '');
    // The effort only when the model has levels and this is not its default one. One
    // chip for both, since the row under the box gives model and effort one menu, not two.
    const shown = effortsFor(state.model).includes(state.effort) && state.effort !== DEFAULT_EFFORT ? state.effort : '';
    const lab = $('#model-label'); lab.textContent = name;
    // Desktop's chip always names the effort beside the model, in the quieter colour ("Opus 5.5 Extra").
    const eff = effortsFor(state.model).length ? (state.effort || DEFAULT_EFFORT) : '';
    if (eff) lab.appendChild(el('span', 'model-eff', ' ' + (EFFORT_NAMES[eff] || eff)));
    if (state.fast && fastFor(state.model)) lab.appendChild(el('span', 'model-eff', ' · Fast'));
    void shown;
  }
  function renderModeChip() { $('#mode-name').textContent = (MODES.find((x) => x.id === state.mode) || MODES[0]).name; }
  // Model, mode and effort belong to the session, like Desktop: a change is remembered for
  // this session, and pushed to the running process so it takes effect for the next tool
  // call / model request (Shift+Tab in the CLI). With no session open it is the default
  // for new sessions on this device.
  async function pushControls(patch) {
    if (!state.current) return;
    api(`/sessions/${state.current}/prefs`, { method: 'POST', body: JSON.stringify(patch) }).catch(() => {});
    if (!state.running) return;
    try { await api(`/sessions/${state.current}/controls`, { method: 'POST', body: JSON.stringify(patch) }); }
    catch (e) { thread.appendChild(el('div', 'note error', e.message)); }
  }
  function applySessionSettings(s) {
    restoreDeviceDefaults(); // unknown values fall back to this device's defaults, never to the previous session's
    if (!s) return;
    if (s.model && modelRow(s.model)) state.model = modelRow(s.model).value;
    if (s.permissionMode && MODES.some((m) => m.id === s.permissionMode)) state.mode = s.permissionMode;
    state.effort = s.effort || '';
    state.ultracode = !!s.ultracode;
    if (s.fast !== undefined) state.fast = !!s.fast;
    if (s.chrome !== undefined) chromeOn = !!s.chrome;
    chromeReason = s.chromeReason || '';
    renderModelChip(); renderModeChip(); renderEffortChip();
  }
  function restoreDeviceDefaults() {
    state.model = modelRow(localStorage.getItem('cr.model')).value;
    state.effort = localStorage.getItem('cr.effort') || '';
    state.ultracode = !!localStorage.getItem('cr.ultracode');
    state.fast = !!localStorage.getItem('cr.fast');
    state.mode = localStorage.getItem('cr.mode') || 'default';
    renderModelChip(); renderModeChip(); renderEffortChip();
  }
  // A provider's discount (lib/models.mjs) is a chip on the name; what it is off, on hover.
  function discounted(x, b) {
    const tag = x.discount && b.querySelector('.tag');
    if (tag) { tag.classList.add('discount'); tag.title = x.discountNote || ''; b.title = x.discountNote || ''; }
    return b;
  }
  // The button opens #modeleffort-menu (one menu); this draws the model list into the
  // nested #model-menu, leaving the effort section (a sibling, not cleared here) alone.
  menuFor('#model-btn', '#modeleffort-menu', function render() {
    const m = $('#model-menu');
    m.innerHTML = '';
    // A provider's rows come grouped by family (lib/models.mjs); the CLI's have no group.
    MODELS.forEach((x, i) => (x.group && x.group !== MODELS[i - 1]?.group && (i && m.appendChild(el('div', 'menu-sep')), m.appendChild(el('div', 'menu-title', x.group))), m.appendChild(discounted(x, item(x.displayName, x.description || '', x.value === state.model, () => {
      state.model = x.value; localStorage.setItem('cr.model', x.value);
      // Haiku has no effort levels, and Opus 4.6 has no Extra: a level the new model
      // does not take goes back to its default rather than travelling along unused.
      const patch = { model: x.value };
      if (state.effort && !effortsFor(x.value).includes(state.effort)) { state.effort = ''; localStorage.removeItem('cr.effort'); patch.effort = ''; }
      if (state.ultracode && !effortStops(x.value).includes('ultracode')) { state.ultracode = false; localStorage.removeItem('cr.ultracode'); patch.ultracode = false; }
      if (state.fast && !fastFor(x.value)) { state.fast = false; localStorage.removeItem('cr.fast'); patch.fast = false; }
      renderModelChip(); renderEffortChip(); $('#modeleffort-menu').classList.add('hidden'); pushControls(patch);
    }, { hint: x.value === state.model ? '' : String(i + 1), tag: x.discount ? '−' + x.discount + '%' : '' })))));
    // Desktop's model menu lists the first few and puts the rest under "More models ›": with every model
    // Claude Code offers in one column (fourteen, some days) the menu ran off the top of the window.
    if (!phoneUI()) {
      const rows = [...m.children].filter((c) => c.classList.contains('menu-item'));
      if (rows.length > 5) {
        const keep = new Set(rows.slice(0, 4)); const cur = rows.find((r) => r.classList.contains('sel')); if (cur) keep.add(cur);
        const rest = rows.filter((r) => !keep.has(r));
        m.querySelectorAll('.menu-title').forEach((t) => t.remove()); m.querySelectorAll('.menu-sep').forEach((t) => t.remove());
        m.appendChild(el('div', 'menu-sep'));
        m.appendChild(p5Sub('More models', '', (sub) => { sub.classList.add('more-models-sub'); for (const r of rest) sub.appendChild(r); }));
      }
    }
    if (fastFor(state.model)) {
      m.appendChild(el('div', 'menu-sep'));
      const row = el('div', 'menu-item menu-switch'); row.title = FAST_ABOUT;
      const t = el('span', 'menu-label'); t.appendChild(document.createTextNode('Fast mode')); row.appendChild(t);
      row.appendChild(el('span', 'desc', FAST_ABOUT));
      const sw = toggleEl(state.fast, async (on) => { state.fast = on; try { if (on) localStorage.setItem('cr.fast', '1'); else localStorage.removeItem('cr.fast'); } catch {} renderModelChip(); await pushControls({ fast: on }); });
      sw.setAttribute('aria-label', 'Toggle fast mode'); row.appendChild(sw);
      m.appendChild(row);
    }
    // Where the list came from, and how to ask again. A model can arrive between two
    // page loads — Claude publishes it, and the CLI offers it as soon as it is new
    // enough — so opening the menu is itself a reason to re-ask.
    m.appendChild(el('div', 'menu-sep'));
    const foot = el('div', 'menu-foot');
    foot.appendChild(el('span', '', MODELS_AT ? 'From ' + (MODELS_FROM === 'provider' ? accounts?.provider?.name || 'the provider' : 'Claude Code') + ' · ' + ago(MODELS_AT) : 'Asking Claude Code…'));
    const again = el('button', 'link-btn', 'Refresh'); again.type = 'button';
    again.addEventListener('click', async (e) => { e.stopPropagation(); again.disabled = true; again.textContent = 'Asking…'; await loadModels(true); render(); });
    foot.appendChild(again);
    m.appendChild(foot);
    // Desktop's menu puts effort one row down, "Effort  Max ›", and lists the levels beside it with a line
    // on what effort costs; the slider below stays for the phone's sheet.
    if (!phoneUI() && effortStops(state.model).length >= 2) {
      m.appendChild(el('div', 'menu-sep'));
      const cur = state.ultracode ? 'ultracode' : (state.effort || DEFAULT_EFFORT);
      m.appendChild(p5Sub('Effort', EFFORT_NAMES[cur] || cur, (sub) => {
        sub.classList.add('effort-sub');
        sub.appendChild(el('div', 'effort-sub-note', 'Higher effort means more thorough responses, but takes longer and uses your limits faster.'));
        for (const id of effortStops(state.model)) {
          const r = p5Row(EFFORT_NAMES[id] || id, { sel: id === cur, onPick: () => { pickEffort(id); $('#modeleffort-menu').classList.add('hidden'); } });
          if (id === DEFAULT_EFFORT) r.querySelector('.p5-l').appendChild(el('span', 'tag', 'Recommended'));
          if (id === 'ultracode') r.classList.add('effort-ultra');
          sub.appendChild(r);
        }
      }));
    }
    // Effort lives in the same menu, under a divider, when this model takes levels.
    const stops = effortStops(state.model), pop = $('#effort-pop');
    pop.classList.toggle('hidden', stops.length < 2);
    if (stops.length >= 2) paintEffortPop();
    if (!MODELS_AT || Date.now() - MODELS_AT > 60 * 60 * 1000) loadModels().then((changed) => { if (changed && !$('#modeleffort-menu').classList.contains('hidden')) render(); });
  });

  // ---------- effort: a section inside the model menu, and a slider from Faster to Smarter ----
  // Claude Desktop puts effort and model in one menu, not two chips: the section below
  // the model list, shown only when the chosen model takes levels.
  function renderEffortChip() {
    const pop = $('#effort-pop');
    if (!pop) return; // an older page being served a newer script
    const stops = effortStops(state.model);
    pop.classList.toggle('hidden', stops.length < 2);
    if (stops.length < 2) return;
    const at = stopOf(state.model);
    pop.classList.toggle('ultra', at === 'ultracode'); // the level itself is #ef-level, inside the slider head
    pop.title = 'Effort: ' + (EFFORT_NAMES[at] || at) + (EFFORT_HINT[at] ? ' — ' + EFFORT_HINT[at] : '');
  }

  function paintEffortPop() {
    const stops = effortStops(state.model);
    const at = stopOf(state.model);
    const i = Math.max(0, stops.indexOf(at));
    const pop = $('#effort-pop');
    pop.classList.toggle('ultra', at === 'ultracode');
    const level = $('#ef-level');
    level.textContent = EFFORT_NAMES[at] || at;
    // Restarting the animation is what makes the name look like it followed the knob.
    level.classList.remove('changed'); void level.offsetWidth; level.classList.add('changed');
    $('#ef-note').textContent = EFFORT_HINT[at] || EFFORT_ABOUT;
    const track = $('#ef-track');
    // A fraction, not a percentage: the knob and the fill are placed by the same
    // calc() so the dots line up with where the knob actually stops.
    const fraction = (n) => (stops.length > 1 ? n / (stops.length - 1) : 0.5);
    track.style.setProperty('--ef-f', String(fraction(i)));
    track.setAttribute('aria-valuemin', '1');
    track.setAttribute('aria-valuemax', String(stops.length));
    track.setAttribute('aria-valuenow', String(i + 1));
    track.setAttribute('aria-valuetext', EFFORT_NAMES[at] || at);
    const dots = $('#ef-dots'); dots.innerHTML = '';
    stops.forEach((id, n) => {
      const d = el('button', 'ef-dot' + (id === DEFAULT_EFFORT ? ' default' : ''));
      d.type = 'button'; d.tabIndex = -1;
      d.setAttribute('aria-label', EFFORT_NAMES[id] || id); // a native tooltip here floats over the panel
      d.style.setProperty('--ef-f', String(fraction(n)));
      d.addEventListener('click', (e) => { e.stopPropagation(); pickEffort(id); });
      dots.appendChild(d);
    });
  }

  function pickEffort(id, push = true) {
    const stops = effortStops(state.model);
    if (!stops.includes(id)) return;
    const wasUltra = !!state.ultracode;
    state.ultracode = id === 'ultracode';
    // Ultracode rides on Extra; every other stop is the level itself.
    state.effort = id === 'ultracode' ? 'xhigh' : id;
    try {
      if (state.ultracode) localStorage.setItem('cr.ultracode', '1'); else localStorage.removeItem('cr.ultracode');
      localStorage.setItem('cr.effort', state.effort);
    } catch {}
    renderEffortChip(); paintEffortPop();
    if (!push) return; // mid-drag: show it, tell the session when the finger lifts
    const patch = { effort: state.effort };
    if (state.ultracode || wasUltra) patch.ultracode = state.ultracode;
    pushControls(patch);
  }

  // Click anywhere on the track, or drag the knob: the nearest stop wins, the way a
  // slider with stops behaves everywhere else.
  function stopFromPointer(e) {
    const stops = effortStops(state.model);
    if (stops.length < 2) return null;
    const r = $('#ef-track').getBoundingClientRect();
    // The knob's middle never reaches the ends of the bar — it stops 12px in — so the
    // pointer is measured against the travel, not the width, or the ends never pick.
    const x = Math.min(Math.max((e.clientX - r.left - 12) / Math.max(r.width - 24, 1), 0), 1);
    return stops[Math.round(x * (stops.length - 1))];
  }
  (function effortSlider() {
    const track = $('#ef-track');
    // This checkout is live for a running app: a window that loaded the page a minute
    // ago can meet a newer script, and a missing element must not take the whole client
    // down with it — a thrown TypeError here leaves a white window.
    if (!track) return;
    let dragging = false;
    const commit = () => { if (!dragging) return; dragging = false; pickEffort(stopOf(state.model)); };
    track.addEventListener('pointerdown', (e) => { dragging = true; track.setPointerCapture && track.setPointerCapture(e.pointerId); const id = stopFromPointer(e); if (id) pickEffort(id, false); });
    track.addEventListener('pointermove', (e) => { if (!dragging) return; const id = stopFromPointer(e); if (id && id !== stopOf(state.model)) pickEffort(id, false); });
    track.addEventListener('pointerup', commit);
    track.addEventListener('pointercancel', commit);
    track.addEventListener('lostpointercapture', commit);
    track.addEventListener('keydown', (e) => {
      const stops = effortStops(state.model);
      const i = stops.indexOf(stopOf(state.model));
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { e.preventDefault(); pickEffort(stops[Math.min(i + 1, stops.length - 1)]); }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { e.preventDefault(); pickEffort(stops[Math.max(i - 1, 0)]); }
      if (e.key === 'Home') { e.preventDefault(); pickEffort(stops[0]); }
      if (e.key === 'End') { e.preventDefault(); pickEffort(stops[stops.length - 1]); }
    });
    $('#ef-help')?.addEventListener('click', (e) => { e.stopPropagation(); $('#ef-note')?.classList.toggle('open'); });
  })();

  menuFor('#mode-btn', '#mode-menu', (m) => {
    m.innerHTML = ''; m.appendChild(el('div', 'menu-title', 'Mode'));
    MODES.forEach((x, i) => m.appendChild(item(x.name, x.desc, x.id === state.mode, () => { state.mode = x.id; localStorage.setItem('cr.mode', x.id); renderModeChip(); m.classList.add('hidden'); pushControls({ permissionMode: x.id }); }, { hint: String(i + 1) })));
  });
  // 1–5 while the mode menu is open, like Desktop
  document.addEventListener('keydown', (e) => {
    if ($('#mode-menu').classList.contains('hidden') || !/^[1-5]$/.test(e.key)) return;
    const x = MODES[Number(e.key) - 1]; if (!x) return;
    e.preventDefault(); state.mode = x.id; localStorage.setItem('cr.mode', x.id); renderModeChip(); $('#mode-menu').classList.add('hidden'); pushControls({ permissionMode: x.id });
  });
  // Shift+Tab cycles the mode, as in the CLI and Desktop.
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && e.shiftKey && !$('#app').classList.contains('hidden')) {
      e.preventDefault();
      const i = MODES.findIndex((x) => x.id === state.mode);
      state.mode = MODES[(i + 1) % MODES.length].id; localStorage.setItem('cr.mode', state.mode); renderModeChip(); pushControls({ permissionMode: state.mode });
    }
  });
  renderModelChip(); renderModeChip();
  const turnOptions = () => ({ model: state.model, permissionMode: state.mode, ...(state.effort ? { effort: state.effort } : {}), ...(state.ultracode ? { ultracode: true } : {}), ...(state.fast && fastFor(state.model) ? { fast: true } : {}) });

  // ---------- session bar (project · branch · +added −removed · Create PR), session ⋮ menu, usage popover ----------
  async function refreshGit() {
    const bar = $('#session-bar'); if (!state.current) { bar.classList.add('hidden'); return; }
    try {
      const g = await api(`/sessions/${state.current}/git`);
      if (!g.git) { bar.classList.add('hidden'); return; }
      bar.classList.remove('hidden');
      $('#sb-project').textContent = state.cwd ? state.cwd.split(/[\\/]/).pop() : '';
      $('#sb-branch').textContent = g.branch;
      // Desktop counts the lines this session wrote, not just what is uncommitted.
      const add = g.sessionAdded ?? g.added, del = g.sessionRemoved ?? g.removed;
      $('#sb-added').textContent = '+' + Number(add).toLocaleString(); $('#sb-removed').textContent = '−' + Number(del).toLocaleString();
      $('#sb-diff').classList.toggle('hidden', !(add || del));
      $('#sb-pr').classList.toggle('hidden', !g.dirty || !!prData?.has); // there already is one: no point offering to make another
    } catch { bar.classList.add('hidden'); }
  }
  $('#sb-close').addEventListener('click', () => $('#session-bar').classList.add('hidden'));
  $('#sb-pr').addEventListener('click', () => { input.value = 'Create a pull request for the current changes: commit what is uncommitted with a clear message, push the branch, and open the PR with a title and a short description.'; input.dispatchEvent(new Event('input')); submit(); });

  // The ⋮ menu and the title's menu do the same four things; one copy each.
  async function sessionRename(s) { const t = prompt('Session name', s?.title || ''); if (t && t.trim()) { try { await api(`/sessions/${state.current}/rename`, { method: 'POST', body: JSON.stringify({ title: t.trim() }) }); $('#chat-title').textContent = t.trim(); loadSessions(); } catch (e) { alert(e.message); } } }
  async function sessionFork() { try { const r = await api(`/sessions/${state.current}/fork`, { method: 'POST', body: JSON.stringify({}) }); await loadSessions(); location.hash = '#/s/' + r.sessionId; } catch (e) { alert(e.message); } }
  async function sessionArchive(s) { try { await api(`/sessions/${state.current}/archive`, { method: 'POST', body: JSON.stringify({ archived: !s?.archived }) }); await loadSessions(); if (!s?.archived) location.hash = '#/'; } catch (e) { alert(e.message); } }
  async function sessionDelete() { if (!confirm('Delete this session? It moves to the trash and can be put back from Deleted sessions.')) return; try { await api(`/sessions/${state.current}`, { method: 'DELETE' }); await loadSessions(); location.hash = '#/'; } catch (e) { alert(e.message); } }
  function renderSessionMenu(m) {
    m.innerHTML = '';
    const s = state.sessions.find((x) => x.id === state.current) || {};
    // The phone has no row under the box: the model is picked from here (permission mode from +).
    if (window.matchMedia('(max-width: 860px)').matches) m.appendChild(item('Model', $('#model-label').textContent, false, () => { m.classList.add('hidden'); setTimeout(() => $('#model-btn').click()); }));
    m.appendChild(item('Rename', '', false, () => { m.classList.add('hidden'); sessionRename(s); }, { hint: 'R' }));
    m.appendChild(item('Fork', '', false, () => { m.classList.add('hidden'); sessionFork(); }, { hint: 'F' }));
    m.appendChild(item('Changes', '', false, () => { m.classList.add('hidden'); openChanges(); }));
    m.appendChild(item('Files', 'Look through this session\'s folder', false, () => { m.classList.add('hidden'); openFiles(); }));
    m.appendChild(item('Artifacts', 'Pages and documents Claude made, with their versions', artOpen, () => { m.classList.add('hidden'); openArtifacts(); }));
    m.appendChild(item('Browser', 'Dev servers and the project\'s pages and PDFs, here and on your phone', false, () => { m.classList.add('hidden'); openPreview(); }));
    m.appendChild(item('Terminal', 'PowerShell or your shell, right here', false, () => { m.classList.add('hidden'); toggleTerminal(); }, { hint: 'Ctrl+`' }));
    m.appendChild(item('Remote desktop', 'This PC\'s screen, mouse and keyboard, when you need them', sdOpen && sd.src.startsWith('pc'), () => { m.classList.add('hidden'); openScreen('pc:1'); }));
    m.appendChild(item('Android emulator', 'An emulator on this PC, to watch and use', sdOpen && sd.src.startsWith('android'), () => { m.classList.add('hidden'); openScreen('android:' + (sd.droid?.devices?.find((d) => d.state === 'device')?.serial || '')); }));
    // Only where the server is a Mac with Xcode: anywhere else there is nothing to offer, not an error.
    if (typeof sdPeek === 'function') sdPeek();
    if (sd.status?.ios) m.appendChild(item('iOS Simulator', 'A simulator on this Mac, to watch and use', sdOpen && sd.src.startsWith('ios'), () => { m.classList.add('hidden'); openScreen('ios:' + (sd.ios?.devices?.find((d) => d.booted)?.udid || '')); }));
    // The rail itself is desktop-width only, but its cards (as a sheet) reach the phone from here.
    m.appendChild(item('Session rail', '', railOpen, () => { m.classList.add('hidden'); toggleRail(); }));
    // Session chapters: MarkChapter, or a message pinned from its own menu.
    m.appendChild(item('Chapters', chapters.length ? String(chapters.length) : 'None yet', false, (e) => { e.stopPropagation(); renderChaptersMenu(m); }));
    m.appendChild(chromeMenuRow());
    m.appendChild(item('Transcript view', TRANSCRIPT_VIEWS.find((v) => v[0] === state.transcriptView)?.[1] || 'Normal', false, (e) => { e.stopPropagation(); renderTranscriptMenu(m); }));
    m.appendChild(item('Output style', schOutputStyleCurrent ? styleLabel(schOutputStyleCurrent) : 'Default', false, (e) => { e.stopPropagation(); renderOutputStyleMenu(m); }));

    if (state.cwd) m.appendChild(item('Open in editor', '', false, () => { m.classList.add('hidden'); openInEditor(state.cwd); }));
    m.appendChild(item('Worktrees…', 'A second checkout on its own branch', false, () => { m.classList.add('hidden'); showWorktrees(state.cwd); }));
    m.appendChild(item('Save as environment', 'This folder, its worktree preference and variables, for next time', false, () => { m.classList.add('hidden'); openSaveEnvironment(); }));
    m.appendChild(item('Keep computer awake', (AWAKE.find((a) => a[0] === awakeMode) || AWAKE[0])[1], false, () => {
      m.classList.add('hidden');
      setAwake(AWAKE[(AWAKE.findIndex((a) => a[0] === awakeMode) + 1) % AWAKE.length][0]);
    }));
    m.appendChild(el('div', 'menu-sep'));
    m.appendChild(item(s.archived ? 'Unarchive' : 'Archive', '', false, () => { m.classList.add('hidden'); sessionArchive(s); }, { hint: 'A' }));
    const del = item('Delete', '', false, () => { m.classList.add('hidden'); sessionDelete(); }, { hint: 'D' });
    del.classList.add('danger'); m.appendChild(del);
  }
  menuFor('#session-menu-btn', '#session-menu', renderSessionMenu);
  // "Chapters" redraws the same popover with the list, and "Back" redraws the menu above -
  // one menu element, two views, like the model menu reusing itself after Refresh.
  function renderChaptersMenu(m) {
    m.innerHTML = '';
    m.appendChild(item('‹ Back', '', false, () => renderSessionMenu(m)));
    m.appendChild(el('div', 'menu-sep'));
    if (!chapters.length) m.appendChild(el('div', 'menu-empty', 'No chapters yet. Ask Claude to mark one, or pin a message from its menu.'));
    for (const c of chapters) m.appendChild(item(c.title, c.at ? relTime(c.at) : '', false, async () => { m.classList.add('hidden'); await jumpToMessage(c.uuid); }));
  }
  // Changing it here is for this open session; Settings' General pane sets what the next one
  // opens to. Either way a plain reopen is the simplest correct redraw: Normal never fetched the
  // thinking a switch to Thinking or Verbose now needs.
  function renderTranscriptMenu(m) {
    m.innerHTML = '';
    m.appendChild(item('‹ Back', '', false, () => renderSessionMenu(m)));
    m.appendChild(el('div', 'menu-sep'));
    for (const [id, name] of TRANSCRIPT_VIEWS) {
      m.appendChild(item(name, '', id === state.transcriptView, () => { m.classList.add('hidden'); if (id !== state.transcriptView) { explicitTranscriptView = id; openSession(state.current); } }));
    }
  }

  // ---------- connectors & plugins (Desktop's panel) ----------
  const ctModal = settingsModal;
  const STATUS_WORD = { connected: 'Connected', failed: 'Failed', 'needs-auth': 'Needs sign-in', pending: 'Connecting…', disabled: 'Off' };
  function toggleEl(on, onChange) {
    const t = el('button', 'toggle' + (on ? ' on' : '')); t.type = 'button'; t.setAttribute('role', 'switch'); t.setAttribute('aria-checked', String(on));
    t.appendChild(el('i'));
    t.addEventListener('click', async () => { const next = !t.classList.contains('on'); t.classList.toggle('on', next); t.setAttribute('aria-checked', String(next)); try { await onChange(next); } catch (e) { t.classList.toggle('on', !next); $('#connectors-error').hidden = false; $('#connectors-error').textContent = e.message; } });
    return t;
  }
  async function openConnectors() {
    if (settingsModal.classList.contains('hidden') || !$('.set-pane[data-pane="connectors"]').classList.contains('on')) return openSettings('connectors');
    $('#connectors-error').hidden = true;
    $('#connectors-list').innerHTML = '<div class="muted small pad">Loading…</div>'; $('#plugins-list').innerHTML = ''; $('#skills-list').innerHTML = '';
    let data;
    try { data = await api('/connectors?cwd=' + encodeURIComponent(state.cwd || '') + '&sessionId=' + encodeURIComponent(state.current || '')); }
    catch (e) { $('#connectors-error').hidden = false; $('#connectors-error').textContent = e.message; return; }
    const sl = $('#skills-list'); sl.innerHTML = '';
    for (const sk of data.skills || []) {
      const row = el('div', 'ct-row');
      const info = el('div', 'ct-info');
      const name = el('div', 'ct-name'); name.appendChild(document.createTextNode(sk.name)); name.appendChild(el('span', 'tag', sk.source));
      info.appendChild(name);
      if (sk.description) info.appendChild(el('div', 'ct-desc', sk.description.slice(0, 160)));
      row.appendChild(info); sl.appendChild(row);
    }
    if (!(data.skills || []).length) sl.appendChild(el('div', 'muted small pad', 'No skills found in .claude/skills.'));
    const cl = $('#connectors-list'); cl.innerHTML = '';
    for (const c of data.connectors) {
      const row = el('div', 'ct-row');
      const info = el('div', 'ct-info');
      const name = el('div', 'ct-name'); name.appendChild(document.createTextNode(c.name)); name.appendChild(el('span', 'tag', c.scope));
      if (c.status) { const st = el('span', 'ct-status ' + c.status, STATUS_WORD[c.status] || c.status); if (c.tools) st.textContent += ' · ' + c.tools + ' tools'; name.appendChild(st); }
      info.appendChild(name); info.appendChild(el('div', 'ct-desc', (c.type + ' · ' + (c.target || '')).slice(0, 120)));
      if (c.error) info.appendChild(el('div', 'ct-desc error', c.error.slice(0, 160)));
      row.appendChild(info);
      if (!c.builtin) row.appendChild(toggleEl(c.enabled, (on) => api('/connectors/' + encodeURIComponent(c.name), { method: 'POST', body: JSON.stringify({ enabled: on, sessionId: state.current }) })));
      cl.appendChild(row);
    }
    if (!data.connectors.length) cl.appendChild(el('div', 'muted small pad', 'No MCP servers configured on this computer.'));
    // Enabled plugins first; the rest of the marketplace behind a search box, like /plugin's Discover.
    const pl = $('#plugins-list'); pl.innerHTML = '';
    const pluginRow = (p) => {
      const row = el('div', 'ct-row');
      const info = el('div', 'ct-info');
      const name = el('div', 'ct-name'); name.appendChild(document.createTextNode(p.name)); name.appendChild(el('span', 'tag', p.marketplace)); info.appendChild(name);
      if (p.description) info.appendChild(el('div', 'ct-desc', p.description.slice(0, 140)));
      row.appendChild(info);
      row.appendChild(toggleEl(p.enabled, (on) => api('/plugins/' + encodeURIComponent(p.id), { method: 'POST', body: JSON.stringify({ enabled: on }) })));
      return row;
    };
    const on = data.plugins.filter((p) => p.enabled), off = data.plugins.filter((p) => !p.enabled);
    for (const p of on) pl.appendChild(pluginRow(p));
    if (!on.length) pl.appendChild(el('div', 'muted small pad', 'No plugins enabled.'));
    if (off.length) {
      const d = el('details', 'ct-more'); const s = el('summary', null, `Available in the marketplace (${off.length})`); d.appendChild(s);
      const search = el('input', 'ct-search'); search.placeholder = 'Search plugins'; search.type = 'search'; d.appendChild(search);
      const box = el('div', 'ct-list'); d.appendChild(box);
      const paint = () => { const q = search.value.trim().toLowerCase(); box.innerHTML = ''; off.filter((p) => !q || (p.name + ' ' + p.description).toLowerCase().includes(q)).slice(0, 40).forEach((p) => box.appendChild(pluginRow(p))); };
      search.addEventListener('input', paint); paint(); pl.appendChild(d);
    }
    if (!data.plugins.length) pl.appendChild(el('div', 'muted small pad', 'No plugin marketplaces installed.'));
  }
  // A link that leaves the app has to leave the window too: inside Tauri, window.open
  // navigates the webview and there is no way back to the session you were in.
  function openExternal(url) {
    const T = window.__TAURI__;
    if (T?.opener?.openUrl) { T.opener.openUrl(url).catch(() => window.open(url, '_blank', 'noopener')); return; }
    window.open(url, '_blank', 'noopener');
  }
  // Every link written in a message, every file chip, every "open in a tab": they are
  // all anchors with target="_blank", which the native window quietly ignores. One
  // listener sends them all through the shell instead, so a link is a link again.
  document.addEventListener('click', (e) => {
    if (!window.__TAURI__?.opener?.openUrl) return; // a browser needs no help
    const a = e.target?.closest?.('a[href]');
    if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey) return;
    const href = a.getAttribute('href') || '';
    if (!/^https?:\/\//i.test(href)) return; // our own routes, and the preview's paths
    e.preventDefault();
    openExternal(href);
  });

  const mb = (bytes) => (bytes > 0 ? Math.round(bytes / 1048576) + ' MB' : '');
  // relTime says "now" for the last minute, and "now ago" is not a thing.
  // relTime gives a date once a week has passed ("Nov 22"), and a date takes no "ago".
  const ago = (ms) => { const r = relTime(ms); return r === 'now' ? 'just now' : /^\d+[mhd]$/.test(r) ? r + ' ago' : r; };

  // Two apps can be out of date at once, and they are not the same app: the one in your
  // hands, and the one on the computer answering this window. From a Mac driving the PC,
  // "Download" used to hand you the PC's Windows installer.
  let deviceApp = null; // { version, commit, platform } when a shell is there
  // The window program is behind only if it changed since its version, not when a release bumped
  // the number alone (every release does): asked once per pair, unknown counts as changed.
  const shellAsked = new Map();
  async function windowBehind(latest) {
    if (!deviceApp || !newerThanMine(latest, deviceApp.version)) return false;
    const key = deviceApp.version + '>' + latest;
    if (!shellAsked.has(key)) shellAsked.set(key, api('/update/shell?from=' + encodeURIComponent(deviceApp.version)).then((r) => r.changed !== false).catch(() => true));
    return shellAsked.get(key);
  }
  const PLATFORM_OF = { windows: 'win32', macos: 'darwin', linux: 'linux' };
  const PLATFORM_NAME = { win32: 'Windows', darwin: 'Mac', linux: 'Linux' };
  async function whatAmI() {
    const invoke = bridge();
    if (invoke) {
      try {
        const a = await invoke('app_version');
        // The phone app is built from the repository, not downloaded from a release, so
        // a newer release is nothing this device can fetch — only the computer it shows
        // can. Counting it as "this app is out of date" nagged with no button to press.
        if (a.platform === 'android' || a.platform === 'ios') return null;
        return { ...a, platform: PLATFORM_OF[a.platform] || a.platform };
      } catch {}
    }
    return null;
  }
  // In a browser there is no app to update, but there is still a machine that could
  // install one — a Mac in Safari can take the .dmg.
  function devicePlatform() {
    if (deviceApp?.platform) return deviceApp.platform;
    const ua = navigator.userAgent;
    if (/iPhone|iPad|Android/i.test(ua)) return null; // nothing here to install
    if (/Macintosh|Mac OS X/i.test(ua)) return 'darwin';
    if (/Windows/i.test(ua)) return 'win32';
    if (/Linux/i.test(ua)) return 'linux';
    return null;
  }
  const onThisComputer = () => (activeComputer ? !activeComputer.remote : /^(127\.0\.0\.1|localhost|\[::1\])$/.test(location.hostname));
  // Same rule as the server's, for the copy of the app this device is running.
  function newerThanMine(latest, mine) {
    const n = (v) => String(v || '').replace(/^v/, '').split(/[.-]/).slice(0, 3).map((x) => Number(x) || 0);
    const [a, b] = [n(latest), n(mine)];
    for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
    return false;
  }

  // What this build is, and whether GitHub has a newer one. A released app has no
  // checkout to ask, so the version and the commit come from the shell that was built.
  async function paintUpdate(v, checking) {
    const box = $('#app-update'); box.innerHTML = '';
    const u = v.update || {};
    const again = (label) => { const b = el('button', 'link-btn small'); b.type = 'button'; b.textContent = label; b.addEventListener('click', checkUpdateNow); return b; };
    if (u.off) { box.appendChild(el('span', 'muted', 'Update checks are off.')); return; }
    if (checking) { box.appendChild(el('span', 'muted', 'Asking GitHub…')); return; }
    const mine = devicePlatform();
    const deviceOld = await windowBehind(u.latest);
    if (u.newer || deviceOld) {
      box.appendChild(el('span', 'update-yes', 'Claude Anywhere ' + u.latest + ' is available'));
      const here = onThisComputer();
      // That computer: it can fetch and install its own file, which is the only way to
      // update a machine you are not sitting at.
      if (u.newer && updateAvailable()) {
        // The same state as the title bar's button: this panel only points at it.
        const b = el('button', 'link-btn small strong'); b.type = 'button';
        b.textContent = updateButtonLabel(true);
        b.title = (v.host || 'That computer') + ' downloads it in the background, then closes the window, installs, and opens it again';
        b.addEventListener('click', () => { ctModal.classList.add('hidden'); openUpdatePop(); });
        box.appendChild(b);
      } else if (u.newer && u.download) {
        const b = el('button', 'link-btn small' + (here ? ' strong' : '')); b.type = 'button';
        b.textContent = here ? 'Download ' + (mb(u.download.size) || 'it') : (v.host || 'That computer') + ' needs ' + u.download.name;
        b.addEventListener('click', () => openExternal(u.download.url));
        box.appendChild(b);
      }
      // And the app you are holding, which is a different file on a different machine.
      const forMe = mine && u.downloads?.[mine];
      if (forMe && (!here || !u.newer)) {
        const b = el('button', 'link-btn small strong'); b.type = 'button';
        b.textContent = 'Download for this ' + (PLATFORM_NAME[mine] || 'device') + (mb(forMe.size) ? ' · ' + mb(forMe.size) : '');
        b.addEventListener('click', () => openExternal(forMe.url));
        box.appendChild(b);
      }
      const notes = el('button', 'link-btn small'); notes.type = 'button'; notes.textContent = 'What changed';
      notes.addEventListener('click', () => openExternal(u.url));
      box.appendChild(notes);
      if (deviceApp) box.appendChild(el('span', 'muted warn-plain', 'This app is ' + deviceApp.version + ' on ' + (PLATFORM_NAME[deviceApp.platform] || deviceApp.platform) + (u.newer ? ' · ' + (v.host || 'that computer') + ' runs ' + (u.current || '?') : '')));
      return;
    }
    // Running a checkout is normally ahead of every release, and calling that
    // "up to date" reads as if the newer thing on disk did not count.
    if (u.latest) box.appendChild(el('span', 'muted', (u.latest === u.current ? 'Up to date' : 'Ahead of the latest release (' + u.latest + ')') + (u.checkedAt ? ' · checked ' + ago(u.checkedAt) : '')));
    else if (u.error) box.appendChild(el('span', 'muted', 'Could not reach GitHub: ' + u.error));
    else box.appendChild(el('span', 'muted', 'No release published yet' + (v.repo ? ' for ' + v.repo : '')));
    box.appendChild(again('Check again'));
  }
  async function checkUpdateNow() {
    let v; try { v = await api('/version'); } catch { return; }
    lastVersion = v;
    paintUpdate(v, true);
    try { v.update = await api('/update/check', { method: 'POST', body: JSON.stringify({}) }); } catch (e) { v.update = { error: e.message }; }
    paintUpdate(v);
    checkForUpdate();
  }

  // App section: what is running, restart the server with new code, rebuild the shell.
  async function paintVersion() {
    try {
      const v = lastVersion = await api('/version');
      $('#app-version').textContent = v.version || v.commit || 'unknown';
      const subject = v.subject && v.subject.length > 46 ? v.subject.slice(0, 45) + '…' : v.subject;
      $('#app-version-desc').textContent = [v.commit && 'commit ' + v.commit + (v.dirty ? ' +' + v.dirty + ' uncommitted' : ''), subject, v.appBuiltAt && 'built ' + ago(v.appBuiltAt), 'server up ' + relTime(v.serverStartedAt), v.liveRuns ? v.liveRuns + ' turn running' : ''].filter(Boolean).join(' · ');
      paintUpdate(v);
      $('#app-restart').disabled = !v.inApp;
      // Rebuild app runs a PowerShell script that knows the Windows file locks; off Windows
      // the button would only ever fail. And it compiles into this checkout's target
      // directory and starts what it finds there, so it is only the right button when the
      // window *is* that build — an installed release is replaced by its own installer.
      $('#app-rebuild').classList.toggle('hidden', (v.platform !== undefined && v.platform !== 'win32') || v.devBuild === false);
      // Rust changes in the checkout cannot reach an installed app. Say that, rather than
      // offering a button that would appear to do it.
      $('#app-shell-note').textContent = v.shellStale && v.devBuild === false ? 'The shell changed here (' + v.shellChanged.slice(0, 2).join(', ') + '). An installed app takes that from the next release, not from a rebuild.' : '';
      paintRebuildLog();
    } catch (e) { $('#app-version').textContent = '?'; $('#app-version-desc').textContent = e.message; }
  }
  // The panel is opened long after a rebuild as often as during one.
  async function paintRebuildLog() {
    const log = $('#app-log');
    let j; try { j = await api('/rebuild/log'); } catch { return; }
    if (!j.text || !j.text.trim()) { log.classList.add('hidden'); return; }
    log.classList.remove('hidden');
    if (j.running || j.at === undefined) { log.classList.remove('old'); log.textContent = j.text; if (j.running) followRebuild(); return; } // an older server does not report when it is from
    log.classList.add('old');
    log.textContent = 'Last rebuild · ' + ago(j.at) + (j.failed ? ' · failed' : '') + '\n' + j.text;
  }
  let rebuildPoll = null;
  function followRebuild() {
    if (rebuildPoll) return;
    const log = $('#app-log');
    rebuildPoll = setInterval(async () => {
      try {
        const r = await fetch('/api/rebuild/log', { headers: { Authorization: 'Bearer ' + state.token }, cache: 'no-store' });
        if (!r.ok) throw 0;
        const j = await r.json();
        log.classList.remove('old');
        log.textContent = j.text || 'Starting…';
        log.scrollTop = log.scrollHeight;
        if (j.done) { clearInterval(rebuildPoll); rebuildPoll = null; if (!j.failed) setTimeout(() => location.reload(), 1500); }
      } catch { log.textContent += '\n(the app is restarting…)'; }
    }, 2000);
  }

  async function waitForServer(then, seconds = 900) {
    const log = $('#app-log'); log.classList.remove('hidden');
    if (!log.textContent.startsWith('Claude is working')) log.textContent = 'Restarting the server…';
    const started = Date.now();
    for (let i = 0; i < seconds; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      try { const r = await fetch('/api/version', { headers: { Authorization: 'Bearer ' + state.token }, cache: 'no-store' }); if (r.ok) { const v = await r.json(); if (Date.now() - v.serverStartedAt < 60000) { log.textContent = 'Back. Reloading…'; return then(); } } } catch {}
      if (!log.textContent.startsWith('Claude is working')) log.textContent = 'Restarting the server… ' + (i + 1) + 's';
      else if (i % 10 === 0) log.textContent = 'Claude is working. The server restarts by itself the moment this turn ends, and the window reloads. (' + Math.round((Date.now() - started) / 1000) + 's)';
    }
    log.textContent = 'The server did not come back yet. Reload the page in a moment.';
  }
  $('#app-restart').addEventListener('click', async () => {
    const btn = $('#app-restart'); btn.disabled = true;
    const log = $('#app-log');
    try {
      const r = await api('/restart', { method: 'POST', body: JSON.stringify({}) });
      if (r.queued) {
        log.classList.remove('hidden'); log.classList.remove('old');
        log.textContent = 'Claude is working. The server restarts by itself the moment this turn ends, and the window reloads.';
      }
      await waitForServer(() => location.reload());
    } catch (e) { btn.disabled = false; $('#connectors-error').hidden = false; $('#connectors-error').textContent = e.message; }
  });
  $('#app-rebuild').addEventListener('click', async () => {
    if (!confirm('Rebuild the Windows app now? The window closes and comes back in 1–3 minutes. The chat keeps running while it builds.')) return;
    const log = $('#app-log'); log.classList.remove('hidden'); log.classList.remove('old'); log.textContent = 'Starting…';
    try { await api('/rebuild', { method: 'POST', body: JSON.stringify({}) }); } catch (e) { log.textContent = e.message; return; }
    followRebuild();
  });
  // "A new version is ready" banner: the server notices files newer than what it is running.
  let updateSnoozed = '';
  async function checkForUpdate() {
    let v; try { v = await api('/version'); } catch { return; }
    const bar = $('#update-banner');
    const u = v.update || {};
    const deviceOld = await windowBehind(u.latest);
    // A published release wins over the two development ones: a release is the app
    // everybody has, the others only mean this checkout is ahead of what is running.
    const key = deviceOld ? 'rel:' + u.latest : (v.shellStale && v.devBuild !== false ? 'shell:' + v.shellChanged.join(',') : '') + (v.stale ? 'srv:' + v.changed.join(',') : '');
    if (!key || key === updateSnoozed) { bar.classList.add('hidden'); return; }
    bar.classList.remove('hidden');
    $('#ub-action').disabled = false; // the restart branch below disables it, and the banner outlives that reason
    if (deviceOld) {
      const mine = devicePlatform();
      const forMe = mine && u.downloads?.[mine];
      const here = onThisComputer();
      $('#ub-text').textContent = 'Claude Anywhere ' + u.latest + ' is available';
      $('#ub-detail').textContent = [
        deviceApp ? 'this app is ' + deviceApp.version : u.current && 'you have ' + u.current,
        u.publishedAt && 'published ' + ago(u.publishedAt),
      ].filter(Boolean).join(' · ');
      // Only the app in your hands is old here; this computer's own update is the title bar's button.
      if (forMe) {
        $('#ub-action').textContent = 'Download';
        $('#ub-action').onclick = () => openExternal(forMe.url);
      } else {
        $('#ub-action').textContent = forMe ? 'Download' : 'Open the release';
        $('#ub-action').onclick = () => openExternal(forMe?.url || u.url);
      }
    } else if (v.shellStale && v.devBuild !== false) {
      $('#ub-text').textContent = 'The app shell changed'; $('#ub-detail').textContent = v.shellChanged.slice(0, 3).join(', ') + ' · needs a rebuild (1–3 min)';
      $('#ub-action').textContent = 'Rebuild app'; $('#ub-action').onclick = () => { bar.classList.add('hidden'); openConnectors(); paintVersion(); $('#app-rebuild').click(); };
    } else {
      $('#ub-text').textContent = 'A new version is ready'; $('#ub-detail').textContent = v.changed.length + ' file' + (v.changed.length === 1 ? '' : 's') + ' changed' + (v.liveRuns ? ' · waits until Claude is idle' : '');
      $('#ub-action').textContent = !v.inApp ? 'Reload' : v.restartQueued ? 'Restarting after this turn' : 'Restart now';
      $('#ub-action').disabled = !!v.restartQueued;
      $('#ub-action').onclick = async () => {
        if (!v.inApp) return location.reload();
        try { await api('/restart', { method: 'POST', body: JSON.stringify({}) }); openConnectors(); await waitForServer(() => location.reload()); }
        catch (e) { $('#ub-detail').textContent = e.message; }
      };
    }
    $('#ub-close').onclick = () => { updateSnoozed = key; bar.classList.add('hidden'); };
  }
  setInterval(checkForUpdate, 30000); setTimeout(checkForUpdate, 3000);

  // ---------- updates: "Relaunch to update" in the title bar ----------
  // The server downloads a newer release by itself (lib/updater.mjs); this shows where that
  // stands and is the one place that installs it. Not dismissible: Desktop's isn't, and
  // three banners people closed is how a PC ended up a month behind.
  let upd = null, updTimer = null, updConfirm = false, updPopOpen = false;
  const updateAvailable = () => !!upd?.available;
  const pct = (d) => (d?.total ? Math.min(99, Math.floor((d.got / d.total) * 100)) : 0);
  const chats = (n) => n + (n === 1 ? ' chat' : ' chats');
  function updateButtonLabel(plain) {
    if (!upd?.available) return 'Relaunch to update';
    if (upd.download?.state === 'downloading') return 'Downloading update… ' + pct(upd.download) + '%';
    if (upd.waiting) return 'Waiting for ' + chats(upd.busy || 0) + '…';
    return plain || upd.ready || upd.mode === 'installer' ? 'Relaunch to update' : 'Update available';
  }
  function paintUpdateBtn() {
    const b = $('#update-btn');
    b.classList.toggle('hidden', !upd?.available);
    if (!upd?.available) return;
    const downloading = upd.download?.state === 'downloading';
    b.classList.toggle('busy', downloading || upd.waiting);
    b.querySelector('.ub-long').textContent = updateButtonLabel();
    b.querySelector('.ub-short').textContent = downloading ? pct(upd.download) + '%' : 'Update';
    b.title = 'Update available to v' + upd.latest + '. You are currently on v' + upd.current + '.';
  }
  async function refreshUpdate() {
    clearTimeout(updTimer);
    try { upd = await api('/update/state'); } catch { /* the server may be restarting; keep what we know */ }
    paintUpdateBtn();
    if (updPopOpen) paintUpdatePop();
    // Quick while something is moving, slow otherwise.
    const moving = upd?.available && (upd.waiting || upd.download?.state === 'downloading' || (upd.action?.kind && !upd.action.done));
    updTimer = setTimeout(refreshUpdate, moving || updPopOpen ? 1500 : 20000);
  }
  function closeUpdatePop() { updPopOpen = false; updConfirm = false; const p = $('#update-pop'); if (p) p.remove(); }
  function openUpdatePop() {
    if (!upd?.available) return;
    if (updPopOpen) return closeUpdatePop();
    updPopOpen = true; updConfirm = false;
    const pop = el('div', 'update-pop'); pop.id = 'update-pop'; pop.setAttribute('role', 'dialog');
    document.body.appendChild(pop);
    paintUpdatePop();
    setTimeout(() => document.addEventListener('pointerdown', outsideUpdatePop, true), 0);
    refreshUpdate();
  }
  function outsideUpdatePop(e) {
    const p = $('#update-pop');
    if (!p) return document.removeEventListener('pointerdown', outsideUpdatePop, true);
    if (p.contains(e.target) || $('#update-btn').contains(e.target)) return;
    document.removeEventListener('pointerdown', outsideUpdatePop, true); closeUpdatePop();
  }
  function placeUpdatePop(pop) {
    const r = $('#update-btn').getBoundingClientRect();
    const w = Math.min(340, innerWidth - 20);
    pop.style.top = Math.round(r.bottom + 8) + 'px';
    pop.style.left = Math.max(10, Math.min(innerWidth - w - 10, r.right - w)) + 'px';
  }
  function paintUpdatePop() {
    const pop = $('#update-pop'); if (!pop) return;
    if (!upd?.available) return closeUpdatePop();
    pop.innerHTML = '';
    const act = upd.action || {};
    const d = upd.download || {};
    const running = act.kind && !act.done && !act.error;
    const confirming = updConfirm && !upd.waiting && !running;
    pop.appendChild(el('h4', '', confirming ? 'Relaunch Claude?' : 'Update available to v' + upd.latest + '.'));
    pop.appendChild(el('div', 'up-sub', 'You are currently on v' + upd.current + '.'));
    if (d.state === 'downloading') {
      const bar = el('div', 'up-bar'); const i = el('i'); i.style.width = pct(d) + '%'; bar.appendChild(i); pop.appendChild(bar);
      pop.appendChild(el('div', 'up-sub', 'Downloading in the background · ' + (d.total ? (d.got / 1048576).toFixed(1) + ' of ' + (d.total / 1048576).toFixed(1) + ' MB' : pct(d) + '%')));
    } else if (d.state === 'error') pop.appendChild(el('div', 'up-warn', 'The download stopped: ' + d.error + ' It tries again in a few minutes.'));
    if (upd.notes?.length) { const ul = el('ul'); upd.notes.forEach((n) => ul.appendChild(el('li', '', n))); pop.appendChild(ul); }
    if (upd.url) { const l = el('button', 'up-link', 'Release notes'); l.type = 'button'; l.addEventListener('click', () => openExternal(upd.url)); pop.appendChild(l); }
    if (upd.blocked) pop.appendChild(el('div', 'up-warn', upd.blocked));
    if (act.error) pop.appendChild(el('div', 'up-warn', act.error));
    else if (act.text && (running || act.done)) pop.appendChild(el('div', 'up-warn', act.text));
    if (upd.waiting) pop.appendChild(el('div', 'up-warn', 'Waiting for ' + chats(upd.busy || 0) + ' to finish. It relaunches the moment nothing is working.'));
    if (confirming) pop.appendChild(el('div', 'up-warn', (upd.busy === 1 ? '1 chat is' : (upd.busy || 'Some') + ' chats are') + ' still working. Relaunching stops ' + (upd.busy === 1 ? 'it' : 'them') + '.'));
    const actions = el('div', 'up-actions'); pop.appendChild(actions);
    const btn = (label, cls, fn, off) => { const b = el('button', cls, label); b.type = 'button'; b.disabled = !!off; b.addEventListener('click', fn); actions.appendChild(b); };
    if (running) { /* nothing to press while it happens */ }
    else if (upd.waiting) btn('Cancel', '', () => sendUpdate('cancel'));
    else if (confirming) {
      btn('Relaunch anyway', 'primary', () => sendUpdate('now', true));
      btn('Cancel', '', () => { updConfirm = false; paintUpdatePop(); });
    } else {
      const off = !upd.ready;
      btn('Relaunch now', 'primary', () => { if (upd.busy) { updConfirm = true; paintUpdatePop(); } else sendUpdate('now'); }, off);
      btn('Relaunch when Claude is done', '', () => sendUpdate('idle'), off);
    }
    placeUpdatePop(pop);
  }
  async function sendUpdate(when, force) {
    try {
      upd = await api('/update/install', { method: 'POST', body: JSON.stringify({ when, force: !!force }) });
    } catch (e) {
      if (/Claude is working/.test(e.message)) { updConfirm = true; await refreshUpdate(); return; }
      upd = { ...upd, action: { kind: 'x', text: '', error: e.message, done: true } };
    }
    updConfirm = false;
    paintUpdateBtn(); paintUpdatePop();
    if (when === 'now' && upd.action?.kind && !upd.action.error) followRelaunch();
  }
  // The window or the server goes away and comes back as the new version; follow it and reload.
  let relaunchPoll = null;
  function followRelaunch() {
    if (relaunchPoll) return;
    const t0 = lastVersion?.serverStartedAt;
    let n = 0;
    relaunchPoll = setInterval(async () => {
      if (++n > 120) { clearInterval(relaunchPoll); relaunchPoll = null; return; }
      try {
        const r = await fetch('/api/version', { headers: { Authorization: 'Bearer ' + state.token }, cache: 'no-store' });
        if (r.ok) { const v = await r.json(); if (t0 && v.serverStartedAt !== t0) { clearInterval(relaunchPoll); location.reload(); } }
      } catch {}
    }, 2000);
  }
  $('#update-btn').addEventListener('click', openUpdatePop);
  window.addEventListener('resize', () => { const p = $('#update-pop'); if (p) placeUpdatePop(p); });
  setTimeout(refreshUpdate, 2500);
  // Desktop keeps connectors in the composer's + menu; so do we, and the header stays clean.
  menuFor('#attach-btn', '#attach-menu', (m) => {
    m.innerHTML = '';
    m.appendChild(item('Upload from this computer', 'Images, video, audio, documents. Pasting and dropping work too.', false, () => { m.classList.add('hidden'); $('#file-input').click(); }));
    m.appendChild(el('div', 'menu-sep'));
    m.appendChild(item('Connectors & plugins', 'MCP servers this computer can use, and the app itself.', false, () => { m.classList.add('hidden'); openConnectors(); paintVersion(); }));
  });
  $('#connectors-refresh').addEventListener('click', () => { openConnectors(); paintVersion(); });
  ctModal.addEventListener('click', (e) => { if (e.target === ctModal) ctModal.classList.add('hidden'); });

  const fmtK = (n) => n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'k' : String(n);
  const resetsIn = (iso) => { if (!iso) return ''; const ms = Date.parse(iso) - Date.now(); if (!(ms > 0)) return 'Resets soon'; const h = Math.floor(ms / 3600000), mnt = Math.floor((ms % 3600000) / 60000); return 'Resets in ' + (h >= 24 ? Math.floor(h / 24) + ' d ' + (h % 24) + ' hr' : h ? h + ' hr ' + mnt + ' min' : mnt + ' min'); };
  let usage = { context: null, limits: null };
  function paintUsage() {
    const c = usage.context, ring = $('#usage-btn');
    ring.classList.toggle('hidden', !state.current);
    const pct = c ? Math.round(c.percentage) : 0;
    ring.style.setProperty('--pct', pct);
    ring.title = c ? `Context window ${fmtK(c.totalTokens)} / ${fmtK(c.maxTokens)} (${pct}%)` : 'Context window';
    const pop = $('#usage-pop');
    pop.querySelector('.uc-value').textContent = c ? `${fmtK(c.totalTokens)} / ${fmtK(c.maxTokens)} (${pct}%)` : 'Unknown until this session runs a turn';
    pop.querySelector('.uc-bar > i').style.width = pct + '%';
    const L = usage.limits?.rate_limits; const list = pop.querySelector('.ul-list'); list.innerHTML = '';
    pop.querySelector('.ul-title').textContent = 'Plan usage limits' + (usage.limits?.subscription_type ? ' · ' + usage.limits.subscription_type[0].toUpperCase() + usage.limits.subscription_type.slice(1) : '');
    const row = (name, lim) => { if (!lim || lim.utilization == null) return; const u = Math.round(lim.utilization * (lim.utilization <= 1 ? 100 : 1)); const r = el('div', 'ul-row'); r.innerHTML = `<div class="ul-head"><span>${name}</span><span class="muted">${resetsIn(lim.resets_at)}</span><b>${u}%</b></div><div class="ul-bar${u >= 90 ? ' hot' : ''}"><i style="width:${Math.min(100, u)}%"></i></div>`; list.appendChild(r); };
    if (L) { row('5-hour limit', L.five_hour); row('Weekly · all models', L.seven_day); if (L.seven_day_opus) row('Weekly · Opus', L.seven_day_opus); if (L.seven_day_sonnet) row('Weekly · Sonnet', L.seven_day_sonnet); for (const m of L.model_scoped || []) row('Weekly · ' + m.display_name, m); }
    if (!L) list.appendChild(el('div', 'muted small', 'Limits appear after the first turn from this app.'));
    paintLimitBanner();
    paintPhoneUsage();
  }
  // "Approaching weekly usage limit · Resets Fri, Sep 18, 8:00 PM" above the composer, like Desktop.
  function paintLimitBanner() {
    const L = usage.limits?.rate_limits; const bar = $('#limit-banner');
    let worst = null;
    if (L) for (const [name, lim] of [['weekly', L.seven_day], ['5-hour', L.five_hour], ...((L.model_scoped || []).map((m) => [m.display_name, m]))]) { if (!lim || lim.utilization == null) continue; const u = lim.utilization * (lim.utilization <= 1 ? 100 : 1); if (u >= 85 && (!worst || u > worst.u)) worst = { name, u, resets: lim.resets_at }; }
    // With no limit to warn about, the same strip says when this computer's Claude sign-in ends -
    // three days ahead, because renewing it takes the computer itself (claude login), not a phone.
    const ends = state.signInEnds, soon = ends && ends - Date.now() < 3 * 86400000;
    if (!worst && soon && sessionStorage.getItem('cr.limitDismissed') !== 'signin:' + ends) {
      bar.classList.remove('hidden');
      $('#lb-text').textContent = ends <= Date.now() ? 'The Claude sign-in on this computer has probably ended' : 'The Claude sign-in on this computer ends ' + new Date(ends).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      $('#lb-resets').textContent = 'Sign in again there with claude login';
      $('#lb-close').onclick = () => { try { sessionStorage.setItem('cr.limitDismissed', 'signin:' + ends); } catch {} bar.classList.add('hidden'); };
      return;
    }
    if (!worst || sessionStorage.getItem('cr.limitDismissed') === String(worst.resets)) { bar.classList.add('hidden'); return; }
    bar.classList.remove('hidden');
    $('#lb-text').textContent = (worst.u >= 100 ? 'Reached ' : 'Approaching ') + worst.name + ' usage limit';
    $('#lb-resets').textContent = worst.resets ? 'Resets ' + new Date(worst.resets).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
    $('#lb-close').onclick = () => { try { sessionStorage.setItem('cr.limitDismissed', String(worst.resets)); } catch {} bar.classList.add('hidden'); };
  }
  menuFor('#usage-btn', '#usage-pop', async () => { paintUsage(); try { const u = await api(`/sessions/${state.current}/usage`); usage.context = u.context || usage.context; usage.limits = u.limits || usage.limits; paintUsage(); } catch {} });
  $('#usage-compact').addEventListener('click', () => { $('#usage-pop').classList.add('hidden'); input.value = '/compact'; input.dispatchEvent(new Event('input')); submit(); });

  // ---------- thread rendering ----------
  const thread = $('#thread'), scroll = $('#scroll'), empty = $('#empty');
  let stickToBottom = true, ownTop = NaN;
  // Only the reader's own scrolling decides whether the thread sticks to its end. A scroll the
  // page makes itself (to the end, or past an older page it placed) has its scroll event a frame
  // later, when the pictures and videos just placed may have grown the thread - and that read as
  // "the reader left the end": a tall window opened a long session 1,300 px above its end.
  scroll.addEventListener('scroll', () => { if (Math.abs(scroll.scrollTop - ownTop) < 2) return; ownTop = NaN; stickToBottom = scroll.scrollTop + scroll.clientHeight > scroll.scrollHeight - 80; });
  const scrollThreadTo = (y) => { scroll.scrollTop = y; ownTop = scroll.scrollTop; };
  // Held while a backlog is drawn in one pass: scrolling after every piece of it made the
  // browser lay the whole thread out again each time. It scrolls once, at the end.
  let holdScroll = false;
  const autoscroll = () => { if (stickToBottom && !holdScroll) scrollThreadTo(scroll.scrollHeight); };
  // A transcript keeps growing after it is drawn: pictures arrive, fonts settle, long
  // code blocks reflow. Scrolling to the end once therefore lands somewhere in the
  // middle, which is what opening a session used to look like. Stay pinned while it
  // settles, and let go the moment the reader scrolls away themselves.
  let pinTimer = null, pinWatch = null;
  function pinToBottom(ms = 3000) {
    scrollThreadTo(scroll.scrollHeight);
    clearTimeout(pinTimer); pinWatch?.disconnect();
    if (typeof ResizeObserver !== 'function') return;
    // Both ends move: the thread grows as pictures and fonts arrive, and the window
    // shrinks as the bars below it appear - the git bar, a running task, the update
    // banner. Either one leaves the end off-screen.
    pinWatch = new ResizeObserver(() => { if (stickToBottom) scrollThreadTo(scroll.scrollHeight); });
    pinWatch.observe(thread);
    pinWatch.observe(scroll);
    pinTimer = setTimeout(() => { pinWatch?.disconnect(); pinWatch = null; }, ms);
  }

  function toolSummary(name, input) {
    if (!input || typeof input !== 'object') return '';
    return String(input.command || input.file_path || input.pattern || input.path || input.description || input.url || input.query || input.prompt || input.skill || '').split('\n')[0].slice(0, 200);
  }
  function stepEl(kind, name, arg) {
    const d = el('details', 'step ' + kind);
    d.open = state.transcriptView === 'verbose'; // Verbose: tool inputs and results expanded
    const s = el('summary');
    s.appendChild(el('span', 'name', name));
    s.appendChild(el('span', 'arg', arg || ''));
    const ch = el('span', 'chev'); ch.innerHTML = '<svg viewBox="0 0 20 20" width="12" height="12"><path d="M5 8l5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
    s.appendChild(ch); d.appendChild(s);
    d.appendChild(el('div', 'step-body'));
    return d;
  }
  function resultText(content) {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) return content.map((b) => b.type === 'text' ? b.text : `[${b.type}]`).join('\n');
    return JSON.stringify(content, null, 2);
  }

  // A message element for one assistant turn (text + thinking + tool_use blocks).
  function assistantMsg() {
    const m = el('div', 'msg assistant');
    const av = el('div', 'msg-avatar', '✱'); m.appendChild(av);
    const body = el('div', 'msg-body'); m.appendChild(body);
    return { root: m, body, blocks: new Map(), tools: new Map(), group: null };
  }
  // Consecutive tool calls fold into one "Ran 3 commands ›" line, like Desktop.
  const TASK_STEP = '__task'; // a background task's notice, counted in the group it arrived in
  const TOOL_KIND = { Bash: 'command', PowerShell: 'command', Read: 'read', Glob: 'search', Grep: 'search', Edit: 'edit', MultiEdit: 'edit', Write: 'create', NotebookEdit: 'edit', Agent: 'agent', Task: 'agent', WebFetch: 'fetch', WebSearch: 'browse', SendUserFile: 'sent', [TASK_STEP]: 'finished' };
  const isSendTool = (n) => n === 'SendUserFile' || /__SendUserFile$/.test(n || '');
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
  const baseName = (p) => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop();
  // How one step reads inside an open group, in Desktop's words: a command by its description,
  // "Read thumb.tsx", "Used claude-anywhere: SendUserFile".
  function stepTitle(name, input) {
    const i = input && typeof input === 'object' ? input : {};
    const first = (s) => String(s || '').split('\n')[0].slice(0, 200);
    const file = baseName(i.file_path || i.notebook_path || '');
    switch (name) {
      case 'Bash': case 'PowerShell': return i.description ? [first(i.description), ''] : ['Ran', first(i.command)];
      case 'Read': return ['Read', file];
      case 'Write': return ['Created', file];
      case 'Edit': case 'MultiEdit': case 'NotebookEdit': return ['Edited', file];
      case 'Grep': case 'Glob': return ['Searched', first(i.pattern)];
      case 'WebFetch': return ['Fetched', first(i.url)];
      case 'WebSearch': return ['Searched the web', first(i.query)];
      case 'Agent': case 'Task': return i.description ? [first(i.description), ''] : ['Agent', first(i.prompt)];
      case 'TodoWrite': return ['Updated the task list', ''];
      case 'Skill': return ['Used a skill', first(i.skill)];
    }
    const chromeStep = window.chromeLabel?.(name, i); if (chromeStep) return chromeStep;
    const mcp = /^mcp__(.+?)__(.+)$/.exec(name || '');
    if (mcp) return ['Used', mcp[1].replace(/^claude_ai_/, '').replace(/_/g, ' ') + ': ' + mcp[2]];
    return [name, toolSummary(name, i)];
  }
  const taskFailed = (names, inputs) => names.some((n, i) => n === TASK_STEP && inputs[i]?.status === 'failed');
  // A step that ran into an error, or that was stopped before it finished.
  const STOPPED =/interrupted by user|user doesn.t want to proceed|was stopped|was killed|\bkilled\b/i;
  // Desktop's wording, in the order the tools first happened, "used a tool" after the others:
  // "Ran 3 commands, read _ms_stories.jpg, used a tool, finished a background command".
  // Past four kinds the rest become "and 2 more actions"; one command alone is its description.
  function groupLabel(names, inputs = [], outcome = {}) {
    const order = []; const c = {}; const failed = {}; const stopped = {}; const one = {};
    names.forEach((n, i) => {
      const k = TOOL_KIND[n] || (/^mcp__claude-in-chrome__/.test(n) ? 'chrome' : 'tool'); // a connector's SendUserFile is "used a tool", as Desktop counts it
      if (!c[k]) { c[k] = 0; failed[k] = 0; stopped[k] = 0; order.push(k); one[k] = i; }
      c[k]++;
      if (outcome[i] === 'failed') failed[k]++; else if (outcome[i] === 'stopped') stopped[k]++;
    });
    if (order.includes('tool')) order.push(order.splice(order.indexOf('tool'), 1)[0]);
    // A background command that failed leads the line (its "Finished" in red); one that ended
    // well trails it - which is where Desktop puts each.
    if (order.includes('finished')) { order.splice(order.indexOf('finished'), 1); taskFailed(names, inputs) ? order.unshift('finished') : order.push('finished'); }
    if (!order.length) return 'Worked';
    const soleCall = names.length === 1;
    const said = (k) => {
      const n = c[k], inp = inputs[one[k]] || {}, file = baseName(inp.file_path || inp.notebook_path || '');
      switch (k) {
        case 'fetch': return 'Fetched ' + plural(n, 'page', 'pages');
        case 'browse': return 'Browsed the web';
        case 'command': return soleCall && inp.description ? 'Ran ' + String(inp.description).split('\n')[0] : n === 1 ? 'Ran a command' : 'Ran ' + plural(n, 'command', 'commands');
        case 'create': return n === 1 ? 'Created ' + (order.length === 1 && file ? file : 'a file') : 'Created ' + plural(n, 'file', 'files');
        case 'edit': return n === 1 ? 'Edited ' + (order.length === 1 && file ? file : 'a file') : 'Edited ' + plural(n, 'file', 'files');
        case 'read': return n === 1 && file ? 'Read ' + file : 'Read ' + plural(n, 'file', 'files');
        case 'search': return 'Searched ' + plural(n, 'time', 'times');
        case 'agent': return 'Ran ' + plural(n, 'agent', 'agents');
        case 'sent': return 'Sent';
        case 'chrome': { const l = soleCall && window.chromeLabel?.(names[0], inp); return l ? (l[0] + ' ' + l[1]).trim() : n === 1 ? 'Used Chrome' : 'Used Chrome ' + plural(n, 'time', 'times'); }
        case 'finished': return n === 1 ? 'Finished a background command' : 'Finished ' + plural(n, 'background command', 'background commands');
        case 'computer': return 'Used your computer';
        case 'device': return 'Used the device';
        default: return n === 1 ? 'Used a tool' : 'Used ' + plural(n, 'tool', 'tools');
      }
    };
    const tally = (f, s) => f || s ? ' (' + [f && f + ' failed', s && s + ' stopped'].filter(Boolean).join(', ') + ')' : '';
    const shown = order.length > 4 ? order.slice(0, 3) : order;
    const parts = shown.map((k) => said(k) + (soleCall ? '' : tally(failed[k], stopped[k])));
    if (shown.length < order.length) {
      const rest = order.slice(3);
      const n = rest.reduce((a, k) => a + c[k], 0);
      parts.push('and ' + plural(n, 'more action', 'more actions') + tally(rest.reduce((a, k) => a + failed[k], 0), rest.reduce((a, k) => a + stopped[k], 0)));
    }
    return parts.map((p, i) => i ? p[0].toLowerCase() + p.slice(1) : p).join(', ') + (soleCall && outcome[0] === 'stopped' ? ' · Stopped' : soleCall && outcome[0] === 'failed' ? ' · Failed' : '');
  }
  // Lines a group added / removed, from Write and Edit inputs (the "+137 −0" next to Desktop's group line).
  const lineCount = (s) => { if (!s) return 0; s = String(s); return s.split('\n').length - (s.endsWith('\n') ? 1 : 0); };
  function groupDiff(names, inputs) {
    let add = 0, del = 0;
    names.forEach((n, i) => { const inp = inputs[i] || {}; if (n === 'Write') add += lineCount(inp.content); else if (n === 'Edit') { add += lineCount(inp.new_string); del += lineCount(inp.old_string); } else if (n === 'MultiEdit') { for (const e of inp.edits || []) { add += lineCount(e.new_string); del += lineCount(e.old_string); } } else if (n === 'NotebookEdit') add += lineCount(inp.new_source); });
    return { add, del };
  }
  function paintGroupSummary(g) {
    // A notice with no tool call beside it is a line of its own, as in Desktop: nothing to open.
    const lone = g._names.length === 1 && g._names[0] === TASK_STEP;
    g.dataset.kind = TOOL_KIND[g._names[0]] || (/^mcp__claude-in-chrome__/.test(g._names[0]) ? 'fetch' : 'tool'); // the phone's icon for the line
    g.classList.toggle('lone-task', lone);
    if (lone) { g.querySelector('summary').textContent = g._inputs[0].line; return; }
    if (g._fromCli) return;
    const s = g.querySelector('summary'); s.innerHTML = '';
    const label = groupLabel(g._names, g._inputs, g._outcome || {});
    if (label.startsWith('Finished') && taskFailed(g._names, g._inputs)) { s.appendChild(el('span', 'task-failed', 'Finished')); s.appendChild(document.createTextNode(label.slice(8))); }
    else s.appendChild(document.createTextNode(label));
    const d = groupDiff(g._names, g._inputs);
    if (d.add || d.del) { const st = el('span', 'group-diff'); st.innerHTML = `<span class="add">+${d.add.toLocaleString()}</span> <span class="del">−${d.del.toLocaleString()}</span>`; s.appendChild(st); }
  }
  // A file Claude sent that is not a picture or a recording: a card, as Claude shows one -
  // what it is, and a click that opens it in the side panel, rendered the way it reads.
  // (It was a link to /api/file, which serves pictures only: a sent .html opened to
  // "Not an image on this PC".)
  const FILE_KINDS = [
    [/\.(html?)$/i, 'Web page'], [/\.pdf$/i, 'PDF'], [/\.svg$/i, 'Image'], [/\.(md|markdown|mdx)$/i, 'Document'],
    [/\.(csv|tsv)$/i, 'Table'], [/\.(json|jsonl|ya?ml|toml|xml)$/i, 'Data'], [/\.(txt|log|rtf)$/i, 'Text'],
    [/\.(docx?|odt|pages)$/i, 'Word document'], [/\.(xlsx?|ods|numbers)$/i, 'Spreadsheet'], [/\.(pptx?|odp|key)$/i, 'Presentation'],
    [/\.(zip|tar|gz|tgz|7z|rar)$/i, 'Archive'],
    [/\.(m?[jt]sx?|py|rb|go|rs|java|kt|swift|c|h|cc|cpp|hpp|cs|php|sh|ps1|sql|css|scss|lua|r|dart|vue|svelte)$/i, 'Code'],
  ];
  const fileKind = (p) => (FILE_KINDS.find(([re]) => re.test(p)) || [null, 'File'])[1];
  const fileExt = (p) => (String(p).match(/\.([A-Za-z0-9]{1,8})$/) || [, ''])[1].toUpperCase();
  function fileCard(p) {
    const b = el('button', 'sent-file'); b.type = 'button'; b.title = p;
    const ic = el('span', 'sent-file-ic'); ic.innerHTML = FX_FILE; b.appendChild(ic);
    const tx = el('span', 'sent-file-text');
    tx.appendChild(el('span', 'sent-file-name', baseName(p)));
    tx.appendChild(el('span', 'sent-file-kind', fileKind(p) + (fileExt(p) ? ' · ' + fileExt(p) : '')));
    b.appendChild(tx);
    b.addEventListener('click', () => openSentFile(p));
    return b;
  }
  function openSentFile(p) {
    const sep = String(state.cwd || '').includes('\\') ? '\\' : '/';
    const abs = /^([A-Za-z]:[\\/]|\/)/.test(p) || !state.cwd ? p : state.cwd.replace(/[\\/]+$/, '') + sep + p;
    if (/\.(html?|pdf|svg)$/i.test(abs)) return openFileInBrowser(abs);
    if (!filesOpen) openFiles();
    openFileAt(abs, baseName(p));
  }

  // What SendUserFile delivered, shown the way Desktop shows it: caption, then the files inline.
  function sentCard(input) {
    const card = el('div', 'sent-card');
    const files = Array.isArray(input?.files) ? input.files : (input?.path ? [input.path] : []);
    if (input?.caption) { const cap = el('div', 'prose sent-caption'); cap.dir = 'auto'; cap.innerHTML = md(input.caption); card.appendChild(cap); }
    const media = el('div', 'sent-media');
    for (const p of files) {
      const src = localFileUrl(p);
      if (isVideo(p)) media.appendChild(videoEl(src));
      else if (isAudio(p)) { const a = el('audio', 'md-audio'); a.controls = true; a.src = src; media.appendChild(a); }
      else if (/\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(p)) { const im = el('img', 'md-img sent-img'); im.src = src; im.alt = baseName(p); im.loading = 'lazy'; im.addEventListener('click', () => openImage(src, baseName(p))); media.appendChild(im); }
      else media.appendChild(fileCard(p));
    }
    if (files.length) card.appendChild(media);
    return card;
  }
  function toolGroupFor(msg) {
    // The files a connector's SendUserFile delivered sit under its group without closing it.
    const g0 = msg.group, last = msg.body.lastElementChild;
    if (g0 && (g0 === last || (g0._cards?.length && g0._cards[g0._cards.length - 1] === last))) return g0;
    const g = el('details', 'tool-group'); g.open = state.transcriptView === 'verbose'; g.appendChild(el('summary', null, 'Working')); g.appendChild(el('div', 'group-body'));
    g._names = []; g._inputs = []; msg.body.appendChild(g); msg.group = g; return g;
  }
  function setGroupSummary(g, text) { if (g) g.querySelector('summary').textContent = text; }
  function renderBlock(msg, index, block) {
    let node = msg.blocks.get(index);
    if (block.type === 'text') {
      if (!node) { node = el('div', 'prose'); node.dir = 'auto'; msg.body.appendChild(node); msg.blocks.set(index, node); msg.group = null; }
      // The harness writes its own notes into the stream - reminders, task notices.
      // They are not the answer and Desktop does not show them either.
      const shown = stripHarness(block.text);
      node.innerHTML = md(shown);
      node._raw = shown; // the source Markdown, for "Copy as Markdown" - innerText would be the rendered text
      node.classList.toggle('hidden', !shown);
    } else if (block.type === 'thinking' || block.type === 'redacted_thinking') {
      // Thinking/Verbose only: Normal never lets one of these reach renderBlock at all
      // (asShown, and the server page it came from, both leave it out).
      if (!node) { node = stepEl('thought', 'Thought', ''); msg.body.appendChild(node); msg.blocks.set(index, node); msg.group = null; }
      const text = block.type === 'redacted_thinking' ? '' : String(block.thinking || '');
      node.querySelector('.arg').textContent = text.slice(0, 120);
      const b = node.querySelector('.step-body'); b.innerHTML = '';
      b.appendChild(text ? el('div', 'prose thought-text', text) : el('div', 'muted', 'This part of the thinking is encrypted and not shown.'));
    } else if (block.type === 'tool_use') {
      if (renderConvTool(msg, index, block)) return;
      if (renderArtifactTool(msg, index, block)) return;
      if (renderSessionTool(msg, index, block)) return;
      if (!node) {
        node = stepEl('tool', block.name, ''); node._toolId = block.id; node._toolName = block.name;
        if (block.name === 'SendUserFile') msg.group = null; // Desktop's own: "Sent ›" is a line of its own
        const g = toolGroupFor(msg); g.querySelector('.group-body').appendChild(node); g._names.push(block.name); g._inputs.push(block.input || {}); node._groupIndex = g._names.length - 1;
        paintGroupSummary(g);
        msg.blocks.set(index, node); msg.tools.set(block.id, node);
      } else if (node._groupIndex != null && node.parentElement?.parentElement) { const g = node.parentElement.parentElement; g._inputs[node._groupIndex] = block.input || {}; paintGroupSummary(g); }
      updatePlanFromTool(block.name, block.input);
      const [verb, arg] = stepTitle(block.name, block.input);
      node.querySelector('.name').textContent = verb;
      node.querySelector('.arg').textContent = arg;
      const b = node.querySelector('.step-body'); b.innerHTML = '';
      if (block.name === 'TodoWrite' && block.input?.todos) {
        b.appendChild(el('div', 'label', 'To-dos'));
        b.appendChild(todoChecklist(block.input.todos.map((t) => ({ text: t.content, status: t.status, activeForm: t.activeForm }))));
      } else {
        b.appendChild(el('div', 'label', 'Input'));
        const pre = el('pre', null, typeof block.input === 'string' ? block.input : JSON.stringify(block.input, null, 2)); b.appendChild(pre);
      }
      // A file sent to the user is shown once the input is complete. Desktop's own SendUserFile
      // is a "Sent ›" line with the files under it, and the next tool starts a new group. Through
      // the claude-anywhere connector Desktop counts it in the group ("used a tool"); the group
      // stays whole here too, and the files it sent are shown under its line.
      if (isSendTool(block.name) && block.input && (block.input.files || block.input.path) && !node._sentCard) {
        node._sentCard = sentCard(block.input);
        const g = node.closest('details.tool-group');
        if (!g) msg.body.appendChild(node._sentCard);
        else if (block.name === 'SendUserFile') { g.after(node._sentCard); msg.group = null; }
        else { (g._cards ||= []); (g._cards[g._cards.length - 1] || g).after(node._sentCard); g._cards.push(node._sentCard); }
      }
    }
  }
  // History pages carry a URL for each picture instead of its bytes (they were most of a page).
  const dataUrl = (img) => img?.url ? img.url + '?token=' + encodeURIComponent(state.token || '') : img?.source?.data ? `data:${img.source.media_type || 'image/png'};base64,${img.source.data}` : (img?.dataUrl || '');
  // Desktop shows a player when an answer mentions a video/audio file on the PC, even as a
  // bare path or in backticks (`out/hasanlu.mp4`). Files that do not exist simply drop out.
  // A path that is merely mentioned used to grow a player underneath the message, which
  // is why the same session read differently here and in Desktop: there the path is a
  // link and the message stays a message. The path is a link here now too, and clicking
  // it opens the clip over the page, so nothing is lost and the text is not interrupted.
  // Media still appears inline where it was actually handed over: a sent file, or a
  // picture Claude read.
  function attachResult(toolNode, result) {
    if (!toolNode) return;
    // A card from renderConvTool (a chapter divider, a recap, a suggested task) has no
    // step-body to show a result in - its own card already says what Claude is telling the
    // person, and the result text is just an echo of that.
    const b = toolNode.querySelector('.step-body');
    if (!b) return;
    b.appendChild(el('div', 'label', result.is_error ? 'Error' : 'Result'));
    const blocks = Array.isArray(result.content) ? result.content : [{ type: 'text', text: resultText(result.content) }];
    const text = blocks.filter((x) => x.type === 'text').map((x) => x.text).join('\n');
    if (text) b.appendChild(el('pre', null, text.slice(0, 20000)));
    // TaskCreate only learns its task's id from the result (the call itself does not choose
    // one), so the live plan box adds this task once it reads it back here.
    if (toolNode._toolName === 'TaskCreate' && !result.is_error) planTaskCreated(text);
    // Images Claude looked at (Read on a screenshot, a browser capture…) are shown, like Desktop.
    for (const x of blocks) if (x.type === 'image') { const im = el('img', 'tool-img'); im.src = dataUrl(x); im.alt = 'image'; im.loading = 'lazy'; b.appendChild(im); }
    if (blocks.some((x) => x.type === 'image')) { toolNode.open = true; toolNode.classList.add('has-image'); }
    if (result.is_error) {
      toolNode.classList.add('error');
      // "Ran 12 commands (2 failed)": the group's line counts what went wrong in it.
      const g = toolNode.closest('details.tool-group');
      if (g && toolNode._groupIndex != null) { (g._outcome ||= {})[toolNode._groupIndex] = STOPPED.test(text) ? 'stopped' : 'failed'; paintGroupSummary(g); }
    }
  }

  function userMsg(text, { queued = false, deferred = false, id = null, images = [], uuid = null } = {}) {
    const m = el('div', 'msg user' + (queued ? ' queued' : ''));
    if (id) m.dataset.promptId = id;
    if (uuid) m.dataset.uuid = uuid;
    m.appendChild(el('div', 'msg-avatar', (state.userName || 'U')[0].toUpperCase()));
    const b = el('div', 'msg-body'); b.dir = 'auto';
    if (images.length) {
      const strip = el('div', 'msg-images');
      for (const img of images) { const im = el('img'); im.src = typeof img === 'string' ? img : dataUrl(img); im.alt = 'attachment';  strip.appendChild(im); }
      b.appendChild(strip);
    }
    if (text) b.appendChild(el('div', 'msg-text', text));
    m.appendChild(b);
    // A queued (dashed) bubble gets Desktop's row menu - Edit in composer / Send now / Remove -
    // plus a drag handle once there are several (queueRowActions, below).
    if (queued) { m.appendChild(el('div', 'queued-label', deferred ? 'Queued · sends after this turn' : 'Queued · Claude reads it after the current step')); queueRowActions(m); }
    if (uuid && !queued) rewindRow(m, uuid, text);
    return m;
  }
  // Rewind: a new session that stops just before this message, with the message back in the composer
  // to change and resend. A message sent in this visit gets it as Claude takes it up - the page's id
  // for it is the transcript line's uuid - rather than only after a reload.
  function rewindRow(m, uuid, text) {
    if (m.querySelector('.user-actions')) return;
    m.dataset.uuid = uuid;
    const row = el('div', 'msg-actions user-actions');
    const rw = el('button'); rw.type = 'button'; rw.title = 'Rewind to here'; rw.className = 'rewind';
    rw.innerHTML = '<svg viewBox="0 0 20 20" width="15" height="15"><path d="M4 10a6 6 0 1 1 1.8 4.3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><path d="M4 6v4h4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Rewind to here</span>';
    rw.addEventListener('click', () => openRewindDialog(uuid, text));
    row.appendChild(rw); m.appendChild(row);
  }
  let pendingPrefill = '';
  async function markRead(id) { try { await api(`/sessions/${id}/read`, { method: 'POST' }); const s = state.sessions.find((x) => x.id === id); if (s && (s.unread || s.failed)) { s.unread = false; s.failed = false; renderSessions(); } } catch {} }

  // ---------- conversation: Claude's own tools, chapters, session status ----------
  // lib/tools-conversation.mjs gives Claude SuggestNextSteps, MarkChapter, SuggestTask and
  // (only once Settings allows it) SetSessionStatus. A tool_use block's name arrives either
  // short or mcp__claude-anywhere__-qualified, like every connector tool (see isSendTool above).
  const toolNamed = (name, short) => name === short || new RegExp('__' + short + '$').test(name || '');

  // A chapter's anchor is the uuid of the message it was marked on - MarkChapter's own tool_use
  // block, or one a person pinned from its menu. Registering it here (not in the tool handler)
  // means both paths end up the same way, and a session needs no transcript scan to offer its
  // Chapters menu: whichever messages a page has actually drawn already know the title.
  let chapters = [];                       // {uuid, title, at}, this session's, oldest first
  const registeredChapters = new Set();
  async function registerChapter(uuid, title) {
    if (!state.current || !uuid || registeredChapters.has(uuid)) return;
    registeredChapters.add(uuid);
    try { await api(`/sessions/${state.current}/chapters`, { method: 'POST', body: JSON.stringify({ uuid, title }) }); chapters.push({ uuid, title, at: Date.now() }); renderChaptersBadge(); }
    catch { registeredChapters.delete(uuid); }
  }
  async function loadChapters(id) {
    chapters = []; registeredChapters.clear();
    try { const r = await api(`/sessions/${id}/chapters`); chapters = r.chapters || []; for (const c of chapters) registeredChapters.add(c.uuid); } catch {}
    renderChaptersBadge();
  }
  function renderChaptersBadge() { const b = $('#session-menu-btn'); if (b) b.classList.toggle('has-chapters', chapters.length > 0); }

  // Jump to a message, loading older pages until it is on screen: a deep link, a chapter, and an
  // older find-bar hit all land here. `loadOlder` (below) already guards against a second opening
  // racing it, so a dumb retry loop is safe.
  async function jumpToMessage(uuid) {
    let tries = 0;
    while (!thread.querySelector(`[data-uuid="${CSS.escape(uuid)}"]`) && hist.more && hist.id === state.current && tries++ < 300) await loadOlder();
    const node = thread.querySelector(`[data-uuid="${CSS.escape(uuid)}"]`);
    if (!node) return false;
    stickToBottom = false;
    node.scrollIntoView({ block: 'center' });
    node.classList.add('jump-flash');
    setTimeout(() => node.classList.remove('jump-flash'), 2200);
    return true;
  }

  // paintRecapCard (below, with the plan box it replaces) renders SuggestNextSteps' card now -
  // summary/question/steps, Desktop's wrap_up shape, with the old recap/steps still accepted.
  // SuggestTask's card: the same prompt either goes into this session or starts a new one.
  function paintSuggestedTaskCard(card, inp) {
    card.innerHTML = '';
    card.appendChild(el('div', 'suggest-task-label', 'Suggested task'));
    if (inp.title) card.appendChild(el('div', 'suggest-task-title', String(inp.title)));
    const row = el('div', 'suggest-steps');
    const here = el('button', 'btn btn-ghost', 'Do it here'); here.type = 'button';
    here.addEventListener('click', () => { if (!inp.prompt) return; input.value = inp.prompt; input.dispatchEvent(new Event('input')); submit(); });
    const fresh = el('button', 'btn btn-ghost', 'Start in a new session'); fresh.type = 'button';
    fresh.addEventListener('click', async () => {
      if (!inp.prompt) return;
      fresh.disabled = true; here.disabled = true;
      try { const r = await api('/sessions', { method: 'POST', body: JSON.stringify({ text: inp.prompt, cwd: state.cwd || '~' }) }); location.hash = '#/s/' + r.sessionId; }
      catch (e) { fresh.disabled = false; here.disabled = false; toast(e.message); }
    });
    row.appendChild(here); row.appendChild(fresh);
    card.appendChild(row);
  }
  // Dispatches a tool_use block to one of the three cards above, or a chapter divider - called
  // from renderBlock before its generic "collapsed step" handling; true means it drew the block.
  function renderConvTool(msg, index, block) {
    const inp = block.input && typeof block.input === 'object' ? block.input : {};
    if (toolNamed(block.name, 'MarkChapter')) {
      let node = msg.blocks.get(index);
      if (!node) { node = el('div', 'chapter-divider'); node._toolId = block.id; msg.body.appendChild(node); msg.blocks.set(index, node); msg.group = null; }
      node.textContent = inp.title ? String(inp.title) : 'Chapter';
      const uuid = msg.root?.dataset.uuid;
      if (inp.title && uuid) registerChapter(uuid, String(inp.title));
      return true;
    }
    if (toolNamed(block.name, 'SuggestNextSteps')) {
      let node = msg.blocks.get(index);
      if (!node) { node = el('div', 'suggest-card recap-card'); node._toolId = block.id; msg.body.appendChild(node); msg.blocks.set(index, node); msg.group = null; }
      paintRecapCard(node, inp);
      return true;
    }
    if (toolNamed(block.name, 'SuggestTask')) {
      let node = msg.blocks.get(index);
      if (!node) { node = el('div', 'suggested-task-card'); node._toolId = block.id; msg.body.appendChild(node); msg.blocks.set(index, node); msg.group = null; }
      paintSuggestedTaskCard(node, inp);
      return true;
    }
    return false;
  }

  // The badge SetSessionStatus leaves on a sidebar row.
  const STATUS_LABEL = { blocked: 'Blocked', ready_for_review: 'Ready for review', done: 'Done' };
  function statusBadge(status) {
    if (!status?.status) return null;
    const b = el('span', 'status-badge status-' + status.status, STATUS_LABEL[status.status] || status.status);
    if (status.note) b.title = status.note;
    return b;
  }

  // This app's own small switches: the default Transcript view, and whether Claude's
  // SetSessionStatus tool exists at all (lib/tools-conversation.mjs reads the same setting).
  const TRANSCRIPT_VIEWS = [['normal', 'Normal'], ['thinking', 'Thinking'], ['verbose', 'Verbose']];
  let convSettings = { transcriptView: 'normal', autoClassify: false, showRecap: true };
  let explicitTranscriptView = null; // set by the session menu, consumed once by the next openSession
  async function loadConvSettings() { try { convSettings = { ...convSettings, ...(await api('/conversation/settings')) }; } catch {} }
  function paintConvSettings() {
    const seg = $('#set-transcript-view');
    if (seg) {
      seg.innerHTML = '';
      for (const [id, name] of TRANSCRIPT_VIEWS) {
        const b = el('button', 'set-opt' + (convSettings.transcriptView === id ? ' on' : ''), name); b.type = 'button';
        b.addEventListener('click', async () => { convSettings.transcriptView = id; paintConvSettings(); try { await api('/conversation/settings', { method: 'POST', body: JSON.stringify({ transcriptView: id }) }); } catch {} });
        seg.appendChild(b);
      }
    }
    const wrap = $('#set-auto-classify');
    if (wrap && !wrap.firstChild) wrap.appendChild(toggleEl(convSettings.autoClassify, async (on) => { convSettings.autoClassify = on; try { await api('/conversation/settings', { method: 'POST', body: JSON.stringify({ autoClassify: on }) }); } catch (e) { convSettings.autoClassify = !on; throw e; } }));
    else if (wrap) { const t = wrap.firstChild; t.classList.toggle('on', convSettings.autoClassify); t.setAttribute('aria-checked', String(convSettings.autoClassify)); }
    const recapWrap = $('#set-show-recap');
    if (recapWrap && !recapWrap.firstChild) recapWrap.appendChild(toggleEl(convSettings.showRecap, async (on) => { convSettings.showRecap = on; try { await api('/conversation/settings', { method: 'POST', body: JSON.stringify({ showRecap: on }) }); } catch (e) { convSettings.showRecap = !on; throw e; } }));
    else if (recapWrap) { const t = recapWrap.firstChild; t.classList.toggle('on', convSettings.showRecap); t.setAttribute('aria-checked', String(convSettings.showRecap)); }
  }

  // A floating "Plan comment" button that appears over a selection made inside the plan text,
  // the way Desktop offers one - quoting the selected lines into the feedback box rather than
  // retyping them. Returns a cleanup to run when the card collapses.
  function planCommentButton(planEl, feedback) {
    const btn = el('button', 'plan-comment-btn hidden', 'Plan comment'); btn.type = 'button';
    document.body.appendChild(btn);
    let picked = '';
    const place = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount || !planEl.contains(sel.anchorNode)) { btn.classList.add('hidden'); return; }
      picked = sel.toString().trim();
      if (!picked) { btn.classList.add('hidden'); return; }
      const r = sel.getRangeAt(0).getBoundingClientRect();
      btn.style.left = Math.round(r.left + r.width / 2) + 'px';
      btn.style.top = Math.round(r.top - 8 + window.scrollY) + 'px';
      btn.classList.remove('hidden');
    };
    const onUp = () => setTimeout(place, 0);
    planEl.addEventListener('mouseup', onUp);
    planEl.addEventListener('touchend', onUp);
    const onScroll = () => btn.classList.add('hidden');
    window.addEventListener('scroll', onScroll, true);
    btn.addEventListener('click', () => {
      if (picked) feedback.value = (feedback.value.trim() ? feedback.value.replace(/\s+$/, '') + '\n\n' : '') + picked.split('\n').map((l) => '> ' + l).join('\n') + '\n\n';
      btn.classList.add('hidden');
      feedback.focus();
      window.getSelection()?.removeAllRanges();
    });
    return () => { btn.remove(); window.removeEventListener('scroll', onScroll, true); };
  }
  // ExitPlanMode's own permission card: the plan as Markdown, Desktop's three choices, and a
  // feedback box - "No, keep planning" sends the feedback back as the reason Claude was told no.
  // Approving rides the mode change on the same resolution (PermissionResult.updatedPermissions,
  // a setMode entry) rather than a second round trip through /controls.
  function showPlanApproval(ev) {
    const plan = String(ev.input?.plan ?? '');
    const card = el('div', 'permission plan-card');
    card.dataset.reqId = ev.reqId;
    const head = el('div', 'permission-head');
    head.appendChild(el('span', 'spark', '✱'));
    head.appendChild(el('span', null, 'Ready to code?'));
    card.appendChild(head);
    const planEl = el('div', 'prose plan-text'); planEl.dir = 'auto';
    planEl.innerHTML = plan ? md(plan) : '<p class="muted">No plan found.</p>';
    card.appendChild(planEl);
    const feedback = el('textarea', 'plan-feedback'); feedback.rows = 2; feedback.placeholder = 'Tell Claude what to change (optional)';
    const actions = el('div', 'permission-actions plan-actions');
    const accept = el('button', 'btn btn-primary', 'Yes, and auto-accept edits'); accept.type = 'button';
    const manual = el('button', 'btn btn-ghost', 'Yes, and manually approve edits'); manual.type = 'button';
    const keep = el('button', 'btn btn-ghost', 'No, keep planning'); keep.type = 'button';
    const result = el('div', 'perm-result hidden');
    // Collapses the same way a question card does (resolvePermissionCard calls it with the same
    // (unused, behavior) shape so either card type can answer from another device).
    card.collapse = (_unused, behavior) => {
      if (card.classList.contains('answered')) return;
      card.classList.add('answered');
      head.lastChild.textContent = behavior === 'deny' ? 'Claude kept planning' : 'Plan approved';
      actions.remove(); feedback.remove();
      card._cleanupComment?.(); card._cleanupComment = null;
      result.classList.add('hidden');
    };
    const respond = async (behavior, updatedPermissions) => {
      actions.querySelectorAll('button').forEach((b) => b.disabled = true);
      const body = { behavior, ...(updatedPermissions ? { updatedPermissions } : {}), ...(behavior === 'deny' ? { message: feedback.value.trim() || 'Keep planning.' } : {}) };
      try { await api('/permissions/' + ev.reqId, { method: 'POST', body: JSON.stringify(body) }); card.collapse(null, behavior); }
      catch (e) { result.textContent = e.message; result.classList.remove('hidden'); actions.querySelectorAll('button').forEach((b) => b.disabled = false); }
    };
    accept.addEventListener('click', () => respond('allow', [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }]));
    manual.addEventListener('click', () => respond('allow', [{ type: 'setMode', mode: 'default', destination: 'session' }]));
    keep.addEventListener('click', () => respond('deny'));
    actions.appendChild(accept); actions.appendChild(manual); actions.appendChild(keep);
    card.appendChild(feedback); card.appendChild(actions); card.appendChild(result);
    thread.appendChild(card);
    card._cleanupComment = planCommentButton(planEl, feedback);
    return true;
  }

  // ---------- the live plan box at the end of the conversation (TodoWrite, or TaskCreate/TaskUpdate) ----------
  // Two different shapes feed the same box: TodoWrite replaces its whole list every call (no
  // ids), while TaskCreate/TaskUpdate build one up incrementally by id - normalised to the same
  // {text, status, activeForm} here so one painter and one checklist widget serve both. Desktop
  // draws this as a card at the END of the conversation, scrolling with it, not pinned above the
  // composer - so it lives in `thread` now and shares a "trailing slot" with the recap card
  // below: only one of the two is ever the thread's last word.
  let planTodos = null;              // the latest TodoWrite call's list, or null if never used
  const planTasks = new Map();       // taskId -> {text, status, activeForm}, from TaskCreate/TaskUpdate
  let planFoldOpen = false;          // the "N earlier steps" row, collapsed until clicked open
  let planStopped = false;           // the turn ended mid-step: that item reads "Stopped", not "In progress"
  const TODO_STATUS_WORD = { completed: 'Done', in_progress: 'In progress', pending: 'Not started' };
  // Filled check / spinner ring / dashed circle - Desktop's three glyphs; the spinner only spins
  // via the CSS .todo-spin animation, so a paused tab or a screenshot still reads as "working".
  const TODO_ICON = {
    completed: '<svg viewBox="0 0 16 16" width="15" height="15"><circle cx="8" cy="8" r="7" fill="currentColor"/><path d="M4.8 8.2l2 2 4-4.6" fill="none" stroke="var(--bg-1, #fff)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    in_progress: '<svg class="todo-spin" viewBox="0 0 16 16" width="15" height="15"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="20 18.9" stroke-linecap="round"/></svg>',
    pending: '<svg viewBox="0 0 16 16" width="15" height="15"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-dasharray="2.2 2.2"/></svg>',
  };
  function todoItem(t) {
    const status = t.status || 'pending';
    const li = el('li', 'todo-item status-' + status); li.dir = 'auto';
    const check = el('span', 'todo-check'); check.innerHTML = TODO_ICON[status] || TODO_ICON.pending;
    li.appendChild(check);
    li.appendChild(el('span', 'todo-label', (status === 'in_progress' && t.activeForm) || t.text || ''));
    const stopped = status === 'in_progress' && planStopped;
    li.appendChild(el('span', 'sr-only', stopped ? 'Stopped' : (TODO_STATUS_WORD[status] || 'Not started')));
    // Hover (or focus, for keyboard and touch) reveals a small "comment on this item" button,
    // same affordance as the terminal and diff lines: attachContext does the rest.
    const comment = el('button', 'todo-comment-btn'); comment.type = 'button';
    comment.setAttribute('aria-label', 'Comment on this item'); comment.title = 'Ask a question or recommend a change';
    comment.innerHTML = '<svg viewBox="0 0 20 20" width="13" height="13"><path d="M3 4.5A1.5 1.5 0 0 1 4.5 3h11A1.5 1.5 0 0 1 17 4.5v7a1.5 1.5 0 0 1-1.5 1.5H9l-3.5 3.5V13H4.5A1.5 1.5 0 0 1 3 11.5z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>';
    comment.addEventListener('click', (e) => { e.stopPropagation(); attachContext({ label: 'Todo item', text: `Regarding Todo item: “${t.text || ''}”` }); });
    li.appendChild(comment);
    return li;
  }
  function todoItems(items) {
    const frag = document.createDocumentFragment();
    for (const t of items || []) frag.appendChild(todoItem(t));
    return frag;
  }
  // A checklist of its own (for the TodoWrite step's "Updated the task list" row, expanded).
  function todoChecklist(items) { const ul = el('ul', 'todo-checklist'); ul.appendChild(todoItems(items)); return ul; }
  function planItemsNow() { return planTodos ? planTodos.map((t) => ({ text: t.content, status: t.status, activeForm: t.activeForm })) : [...planTasks.values()]; }
  // The plan box and the recap card never show at once: whichever was asked for most recently
  // sits right in front of the live status line (or at the very end, once that line is gone),
  // so a turn still "Thinking…" never looks like it is happening after its own plan.
  function positionTrailing(node) {
    if (status.el && status.el.isConnected) thread.insertBefore(node, status.el);
    else if (thread.lastElementChild !== node) thread.appendChild(node);
  }
  let planBoxEl = null;
  function buildPlanBox() {
    const box = el('div', 'plan-box');
    const head = el('div', 'plan-box-head');
    head.innerHTML = '<span class="spark">✱</span><span id="plan-box-title">Claude’s plan</span><span id="plan-box-count" class="muted"></span>';
    box.appendChild(head);
    box.appendChild(el('ul', 'todo-checklist'));
    return box;
  }
  function paintPlanBox() {
    const items = planItemsNow();
    if (!items.length) { planBoxEl?.remove(); return; }
    if (!planBoxEl) planBoxEl = buildPlanBox();
    positionTrailing(planBoxEl);
    planBoxEl.querySelector('#plan-box-count').textContent = items.filter((t) => t.status === 'completed').length + ' of ' + items.length;
    const list = planBoxEl.querySelector('.todo-checklist'); list.innerHTML = '';
    // More than ~3 steps already done before the one under way fold into one row, Desktop's own
    // "{n} earlier steps" - without it a long plan is mostly ticked boxes nobody needs again.
    const cursor = items.findIndex((t) => t.status !== 'completed');
    const boundary = cursor === -1 ? items.length : cursor;
    if (boundary > 3) {
      const row = el('li', 'todo-fold-row');
      const btn = el('button', 'todo-fold-btn', planFoldOpen ? 'Hide earlier steps' : (boundary + (boundary === 1 ? ' earlier step' : ' earlier steps')));
      btn.type = 'button';
      btn.addEventListener('click', () => { planFoldOpen = !planFoldOpen; paintPlanBox(); });
      row.appendChild(btn); list.appendChild(row);
      if (planFoldOpen) list.appendChild(todoItems(items.slice(0, boundary)));
      list.appendChild(todoItems(items.slice(boundary)));
    } else list.appendChild(todoItems(items));
    paintPlanChip(items);
  }
  // The title bar chip ("{task} · Step {current} of {total}") while a step is in progress;
  // clicking it scrolls to the box, which is why it needs the item count too, not just the text.
  function paintPlanChip(items) {
    const chip = $('#plan-step-chip'); if (!chip) return;
    const idx = items.findIndex((t) => t.status === 'in_progress');
    if (idx === -1 || planStopped) { chip.classList.add('hidden'); return; }
    chip.textContent = (items[idx].activeForm || items[idx].text || 'Task') + ' · Step ' + (idx + 1) + ' of ' + items.length;
    chip.classList.remove('hidden');
  }
  $('#plan-step-chip')?.addEventListener('click', () => {
    if (!planBoxEl?.isConnected) return;
    planBoxEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
    const active = planBoxEl.querySelector('.todo-item.status-in_progress');
    if (active) { active.classList.add('step-flash'); setTimeout(() => active.classList.remove('step-flash'), 1200); }
  });
  // Called for every tool_use block renderBlock sees (cheap no-op for anything else); reopening a
  // session feeds the same calls from history, in file order, so the box is right from the start.
  function updatePlanFromTool(name, inp) {
    if (!inp || typeof inp !== 'object') return;
    planStopped = false;
    if (name === 'TodoWrite' && Array.isArray(inp.todos)) { planTodos = inp.todos; paintPlanBox(); }
    else if (name === 'TaskUpdate' && inp.taskId) {
      const t = planTasks.get(inp.taskId) || { text: inp.subject || '', status: 'pending', activeForm: '' };
      if (inp.subject) t.text = inp.subject;
      if (inp.status) t.status = inp.status === 'deleted' ? 'completed' : inp.status;
      if (inp.activeForm) t.activeForm = inp.activeForm;
      planTasks.set(inp.taskId, t);
      paintPlanBox();
    }
  }
  // TaskCreate only learns its task's id from the result (the call itself does not choose one).
  function planTaskCreated(resultText) {
    let id, subject;
    try { const j = JSON.parse(resultText); id = j?.task?.id; subject = j?.task?.subject; } catch {}
    if (!id) { const m = /"id"\s*:\s*"([^"]+)"/.exec(resultText || ''); id = m && m[1]; }
    if (!id) return;
    const prev = planTasks.get(id);
    planTasks.set(id, { text: subject || prev?.text || '(task)', status: prev?.status || 'pending', activeForm: prev?.activeForm || '' });
    paintPlanBox();
  }
  // A turn that stops mid-step (the person pressed Stop) reads that item as "Stopped" for a
  // screen reader instead of "In progress" forever; the visible spinner is left alone - Desktop
  // does not swap the glyph either, only what it says it means.
  function planMarkStopped() { if (planItemsNow().some((t) => t.status === 'in_progress')) { planStopped = true; paintPlanBox(); } }

  // ---------- the recap card (SuggestNextSteps' summary, question and next-step buttons) ----------
  // Desktop's "wrap_up": a short summary, an optional question, and buttons - the first shown as
  // primary with the Ctrl/⌘+Enter hint, since pressing it is the one-keystroke answer to that
  // question. SuggestNextSteps renders where its tool_use block naturally falls - the end of the
  // final turn - so this needs no slot of its own; it only has to clear the plan box, since
  // there is nothing left to track once the recap is in.
  const ctrlOrCmd = () => (navigator.platform || navigator.userAgent || '').match(/Mac|iPhone|iPad/) ? '⌘' : 'Ctrl';
  function paintRecapCard(card, inp) {
    card.innerHTML = '';
    planBoxEl?.remove();
    const close = el('button', 'recap-dismiss icon-btn small', ''); close.type = 'button'; close.title = 'Dismiss recap'; close.setAttribute('aria-label', 'Dismiss recap');
    close.innerHTML = '<svg viewBox="0 0 20 20" width="13" height="13"><path d="M5 5l10 10M15 5L5 15" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
    close.addEventListener('click', () => card.classList.add('hidden'));
    card.appendChild(close);
    const summary = inp.summary || inp.recap;
    if (summary) { const s = el('div', 'recap-summary muted'); s.dir = 'auto'; s.innerHTML = md(String(summary)); card.appendChild(s); }
    if (inp.question) { const q = el('div', 'recap-question'); q.dir = 'auto'; q.textContent = inp.question; card.appendChild(q); }
    const row = el('div', 'suggest-steps recap-steps');
    const steps = (Array.isArray(inp.steps) ? inp.steps : []).filter((s) => s?.prompt);
    steps.forEach((step, i) => {
      const b = el('button', 'btn ' + (i === 0 ? 'btn-primary' : 'btn-ghost') + ' suggest-step', step.label || String(step.prompt).slice(0, 40)); b.type = 'button';
      if (i === 0) b.appendChild(el('span', 'recap-hint', ctrlOrCmd() + '↵'));
      b.addEventListener('click', () => { input.value = step.prompt; input.dispatchEvent(new Event('input')); submit(); });
      row.appendChild(b);
    });
    if (row.children.length) card.appendChild(row);
  }

  // ---------- masking API keys and tokens in the transcript, with an eye to reveal ----------
  // A MutationObserver rather than a hook in every place that writes text (renderBlock,
  // attachResult, userMsg, the step input/result dumps…): whatever lands in the thread gets
  // walked once, text node by text node, the moment it arrives - live deltas, a history page,
  // a tool's raw input or result. Masked by default: the dots are what a triple-click or a
  // screenshot gets; the real value sits in a data attribute until the eye is clicked.
  const SECRET_RE = /(sk-ant-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{16,}|gh[po]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|Bearer\s+[A-Za-z0-9._~+/=-]{10,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/g;
  const EYE_SVG = '<svg viewBox="0 0 20 20" width="13" height="13"><path d="M1.5 10S5 4.5 10 4.5 18.5 10 18.5 10 15 15.5 10 15.5 1.5 10 1.5 10z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><circle cx="10" cy="10" r="2.4" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>';
  const maskDots = (v) => '•'.repeat(Math.min(v.length, 24));
  function secretSpan(value) {
    const span = el('span', 'secret-mask');
    const text = el('span', 'secret-mask-text', maskDots(value));
    const eye = el('button', 'secret-eye'); eye.type = 'button'; eye.title = 'Show'; eye.setAttribute('aria-label', 'Show'); eye.innerHTML = EYE_SVG;
    eye.addEventListener('click', (e) => {
      e.stopPropagation();
      const revealed = span.classList.toggle('revealed');
      text.textContent = revealed ? value : maskDots(value);
      eye.title = eye.ariaLabel = revealed ? 'Hide' : 'Show';
    });
    span.appendChild(text); span.appendChild(eye);
    return span;
  }
  function maskTextNode(node) {
    const text = node.nodeValue; SECRET_RE.lastIndex = 0;
    const frag = document.createDocumentFragment();
    let last = 0, m, any = false;
    while ((m = SECRET_RE.exec(text))) {
      any = true;
      if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
      frag.appendChild(secretSpan(m[0]));
      last = m.index + m[0].length;
    }
    if (!any) return;
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    node.parentNode?.replaceChild(frag, node);
  }
  // Never inside a mask already - the eye reveal sets a masked span's own text to the real
  // value, which is itself a mutation this same observer sees; without this guard that text
  // came right back around and got masked again, undoing the click that asked to see it.
  const maskable = (n) => !!n.nodeValue && SECRET_RE.test(n.nodeValue) && !n.parentElement?.closest('.secret-mask, textarea, input, script, style');
  function maskSecretsIn(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode(n) {
      const ok = maskable(n); SECRET_RE.lastIndex = 0;
      return ok ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    } });
    const nodes = []; let n; while ((n = walker.nextNode())) nodes.push(n);
    for (const node of nodes) maskTextNode(node);
  }
  new MutationObserver((muts) => {
    for (const mut of muts) for (const node of mut.addedNodes) {
      if (node.nodeType === Node.TEXT_NODE) { if (maskable(node)) { SECRET_RE.lastIndex = 0; maskTextNode(node); } }
      else if (node.nodeType === Node.ELEMENT_NODE) maskSecretsIn(node);
    }
  }).observe(thread, { childList: true, subtree: true });

  // ---------- find in the session (Ctrl/Cmd+F with a session open) ----------
  // The server reads the whole transcript (lib/history.mjs's searchSession, the same file a
  // history page comes from), not just what this page has loaded - jumpToMessage already knows
  // how to load older pages until a given message is on screen, so an older hit reuses it.
  const findBar = $('#find-bar'), findInput = $('#find-input'), findCountEl = $('#find-count');
  let findQuery = '', findHits = [], findIndex = -1, findSeq = 0;
  function clearFindHighlights() { thread.querySelectorAll('mark.find-hit').forEach((m) => m.replaceWith(document.createTextNode(m.textContent))); }
  function highlightFindIn(root) {
    if (!findQuery) return;
    const needle = findQuery.toLowerCase();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode(n) {
      return n.nodeValue?.toLowerCase().includes(needle) && !n.parentElement?.closest('mark.find-hit, textarea, input, script, style') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    } });
    const nodes = []; let n; while ((n = walker.nextNode())) nodes.push(n);
    for (const node of nodes) {
      const text = node.nodeValue, lower = text.toLowerCase();
      const frag = document.createDocumentFragment();
      let last = 0, idx;
      while ((idx = lower.indexOf(needle, last)) >= 0) {
        if (idx > last) frag.appendChild(document.createTextNode(text.slice(last, idx)));
        frag.appendChild(el('mark', 'find-hit', text.slice(idx, idx + needle.length)));
        last = idx + needle.length;
      }
      if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
      node.parentNode?.replaceChild(frag, node);
    }
  }
  function paintFindCount() { findCountEl.textContent = findHits.length ? (findIndex + 1) + ' of ' + findHits.length : (findQuery ? 'No results' : ''); }
  async function gotoFindHit(i) {
    if (!findHits.length) return;
    findIndex = ((i % findHits.length) + findHits.length) % findHits.length;
    paintFindCount();
    const hit = findHits[findIndex];
    await jumpToMessage(hit.uuid);
    highlightFindIn(thread);
    thread.querySelectorAll('mark.find-hit.current').forEach((m) => m.classList.remove('current'));
    // A message from before a compaction has no uuid to anchor a jump to (the same reason it
    // offers no rewind) - the text is on screen regardless once the page loads, just not
    // addressable by id, so the first mark now in the thread is shown instead of none at all.
    const mark = thread.querySelector(`[data-uuid="${CSS.escape(hit.uuid || '')}"] mark.find-hit`) || thread.querySelector('mark.find-hit');
    if (mark) { mark.classList.add('current'); mark.scrollIntoView({ block: 'center' }); }
  }
  async function runFind(q) {
    const seq = ++findSeq;
    findQuery = q; clearFindHighlights(); highlightFindIn(thread);
    if (!q || !state.current) { findHits = []; findIndex = -1; paintFindCount(); return; }
    try { const r = await api(`/sessions/${state.current}/search?q=${encodeURIComponent(q)}`); if (seq !== findSeq) return; findHits = r.hits || []; }
    catch { if (seq !== findSeq) return; findHits = []; }
    findIndex = findHits.length ? 0 : -1;
    paintFindCount();
    if (findIndex >= 0) await gotoFindHit(findIndex);
  }
  function openFind() {
    if (!state.current) return;
    findBar.classList.remove('hidden');
    findInput.value = findQuery; findInput.focus(); findInput.select();
    if (findQuery) highlightFindIn(thread);
  }
  function closeFind() { findBar.classList.add('hidden'); findQuery = ''; findHits = []; findIndex = -1; findSeq++; clearFindHighlights(); input.focus(); }
  let findDebounce = null;
  findInput.addEventListener('input', () => { clearTimeout(findDebounce); findDebounce = setTimeout(() => runFind(findInput.value.trim()), 200); });
  findInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); gotoFindHit(findIndex + (e.shiftKey ? -1 : 1)); }
    else if (e.key === 'Escape') { e.preventDefault(); closeFind(); }
  });
  $('#find-next').addEventListener('click', () => gotoFindHit(findIndex + 1));
  $('#find-prev').addEventListener('click', () => gotoFindHit(findIndex - 1));
  $('#find-close').addEventListener('click', closeFind);

  // ---------- message context menu: Copy, Copy as Markdown, Copy link, Attach as context, Pin as chapter ----------
  const msgCtx = $('#msg-ctx-menu');
  // Assistant text can be several .prose blocks around tool groups; a user bubble is plain text,
  // never Markdown, so Copy and Copy as Markdown only differ for Claude's own messages.
  const msgPlainText = (m) => [...m.querySelectorAll('.prose, .msg-text')].map((n) => n.innerText).join('\n\n').trim();
  const msgMarkdownText = (m) => { const p = [...m.querySelectorAll('.prose')]; return p.length ? p.map((n) => n._raw ?? n.innerText).join('\n\n').trim() : msgPlainText(m); };
  async function copyText(text, label) { try { await navigator.clipboard.writeText(text); toast((label || 'Copied') + '.'); } catch { toast('Could not copy.'); } }
  function placeCtxMenu(x, y) {
    msgCtx.classList.remove('hidden');
    if (window.matchMedia('(max-width: 860px)').matches) { msgCtx.style.left = msgCtx.style.top = ''; return; } // a bottom sheet on the phone, like the session row's menu
    const r = msgCtx.getBoundingClientRect();
    msgCtx.style.left = Math.min(x, window.innerWidth - r.width - 8) + 'px';
    msgCtx.style.top = Math.min(y, window.innerHeight - r.height - 8) + 'px';
  }
  function showMsgCtxMenu(msgEl, x, y) {
    const uuid = msgEl.dataset.uuid || null;
    msgCtx.innerHTML = '';
    const add = (label, fn, disabled) => { const b = item(label, '', false, () => { msgCtx.classList.add('hidden'); fn(); }); b.disabled = !!disabled; msgCtx.appendChild(b); };
    add('Copy', () => copyText(msgPlainText(msgEl)));
    add('Copy as Markdown', () => copyText(msgMarkdownText(msgEl), 'Copied as Markdown'));
    add('Copy link', () => uuid && state.current && copyText(location.origin + '/#/s/' + state.current + '/m/' + uuid, 'Link copied'), !uuid);
    add('Attach as context', () => attachContext({ label: msgEl.classList.contains('user') ? 'You said' : 'Claude said', text: msgPlainText(msgEl) }));
    add('Pin as chapter', async () => { const t = prompt('Chapter title', msgPlainText(msgEl).slice(0, 60)); if (t && t.trim()) await registerChapter(uuid, t.trim()); }, !uuid);
    placeCtxMenu(x, y);
  }
  // A code block or an inline codespan gets its own short menu instead of the message's one -
  // what you right-clicked is what "Copy code" copies, not the whole bubble around it.
  function showCodeCtxMenu(codeEl, isBlock, x, y) {
    msgCtx.innerHTML = '';
    msgCtx.appendChild(item(isBlock ? 'Copy code' : 'Copy inline code', '', false, () => { msgCtx.classList.add('hidden'); copyText(codeEl.innerText, 'Code copied'); }));
    placeCtxMenu(x, y);
  }
  async function copyImage(src) {
    try { const blob = await (await fetch(src)).blob(); await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]); toast('Image copied.'); }
    catch { toast('Could not copy the image.'); }
  }
  function saveImage(src, name) {
    const a = el('a'); a.href = src; a.download = name || 'image'; document.body.appendChild(a); a.click(); a.remove();
  }
  function showImageCtxMenu(img, x, y) {
    msgCtx.innerHTML = '';
    msgCtx.appendChild(item('Copy image', '', false, () => { msgCtx.classList.add('hidden'); copyImage(img.src); }));
    msgCtx.appendChild(item('Save image', '', false, () => { msgCtx.classList.add('hidden'); saveImage(img.src, img.alt); }));
    placeCtxMenu(x, y);
  }
  document.addEventListener('click', (e) => { if (!msgCtx.contains(e.target)) msgCtx.classList.add('hidden'); });
  thread.addEventListener('contextmenu', (e) => {
    const codeBlock = e.target.closest('pre code');
    const inlineCode = !codeBlock && e.target.closest('code');
    const img = !codeBlock && !inlineCode && e.target.closest('img');
    if (codeBlock || inlineCode) { e.preventDefault(); showCodeCtxMenu(codeBlock || inlineCode, !!codeBlock, e.clientX, e.clientY); return; }
    if (img && img.src) { e.preventDefault(); showImageCtxMenu(img, e.clientX, e.clientY); return; }
    // A queued (dashed) message has a menu of its own - Edit, Send now, Remove - and two menus at once
    // put this one over it.
    const m = e.target.closest('.msg'); if (!m || m.classList.contains('queued')) return;
    e.preventDefault(); showMsgCtxMenu(m, e.clientX, e.clientY);
  });
  // A copy button on every fenced code block (marked's own `code` renderer builds it).
  thread.addEventListener('click', (e) => { const b = e.target.closest('.code-copy'); if (b) copyText(b.closest('.code-block')?.querySelector('pre code')?.innerText || '', 'Code copied'); });
  // Triple-click selects the whole block, not just the line under the cursor.
  thread.addEventListener('click', (e) => {
    if (e.detail !== 3) return;
    const pre = e.target.closest('pre'); if (!pre) return;
    const range = document.createRange(); range.selectNodeContents(pre);
    const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
  });
  let msgPressTimer = null, msgPressed = false;
  thread.addEventListener('touchstart', (e) => {
    const m = e.target.closest('.msg'); if (!m || m.classList.contains('queued')) return;
    msgPressed = false;
    const t = e.touches[0];
    msgPressTimer = setTimeout(() => { msgPressed = true; showMsgCtxMenu(m, t.clientX, t.clientY); if (navigator.vibrate) navigator.vibrate(10); }, 450);
  }, { passive: true });
  for (const evn of ['touchend', 'touchmove', 'touchcancel']) thread.addEventListener(evn, () => clearTimeout(msgPressTimer), { passive: true });
  // The tap that ends a long-press must not also open a file link or play a video under it.
  thread.addEventListener('click', (e) => { if (msgPressed) { e.preventDefault(); e.stopPropagation(); msgPressed = false; } }, true);

  // ---------- live status line (the Desktop "✱ Thinking… 12s · 1.2k tokens" row) ----------
  const VERBS = ['Thinking', 'Pondering', 'Considering', 'Working', 'Reasoning', 'Composing', 'Sketching', 'Puzzling', 'Brewing', 'Cooking', 'Musing', 'Mulling'];
  const status = { el: null, verb: VERBS[0], summary: '', summaryGroup: null, tool: null, toolSince: 0, startedAt: 0, tokens: 0, waiting: false, timer: null, verbTimer: null };
  function statusStart() {
    if (!status.el) {
      status.el = el('div', 'status-line');
      status.el.innerHTML = '<span class="status-dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="spark spin">✱</span><span class="shimmer"></span><span class="status-meta"></span><button class="status-tasks hidden" type="button"></button>';
      status.el.querySelector('.status-tasks').addEventListener('click', () => openTasks());
    }
    thread.appendChild(status.el);
    status.startedAt = status.startedAt || Date.now(); status.tokens = 0; status.tool = null; status.waiting = false; status.summary = ''; status.summaryGroup = null;
    status.verb = VERBS[Math.floor(Math.random() * VERBS.length)];
    clearInterval(status.timer); status.timer = setInterval(statusPaint, 1000);
    clearInterval(status.verbTimer); status.verbTimer = setInterval(() => { if (!status.tool && !status.waiting) { status.verb = VERBS[Math.floor(Math.random() * VERBS.length)]; statusPaint(); } }, 6000);
    statusPaint();
  }
  function statusPaint() {
    if (!status.el) return;
    const secs = Math.max(0, Math.round((Date.now() - status.startedAt) / 1000));
    let text = status.verb + '…';
    if (status.waiting) text = 'Waiting for your approval';
    // Desktop's live line: Claude Code's one-line label for the work in hand, while its group is still the open one.
    else if (status.summary && status.summaryGroup && status.summaryGroup === state.live?.group) text = status.summary;
    else if (status.tool) text = (status.tool === 'Bash' || status.tool === 'PowerShell' ? 'Running ' : status.tool === 'Read' || status.tool === 'Grep' || status.tool === 'Glob' ? 'Reading with ' : status.tool === 'Agent' ? 'Running agent ' : 'Using ') + status.tool + '…';
    status.el.querySelector('.shimmer').textContent = text;
    const tok = status.tokens >= 1000 ? (status.tokens / 1000).toFixed(1) + 'k' : String(status.tokens);
    // A page that comes back to a long turn counts from the turn's real start: "2h 14m", not 8040s.
    status.el.querySelector('.status-meta').textContent = fmtDur(secs * 1000) + (status.tokens ? ` · ↓ ${tok} tokens` : '') + (status.tool && status.toolSince ? ` · ${Math.round((Date.now() - status.toolSince) / 1000)}s in tool` : '');
    // The phone's "· 1 running task": the tasks the turn has going, a tap from their pane.
    const running = visibleTasks().filter((t) => t.status === 'running').length, st = status.el.querySelector('.status-tasks');
    st.classList.toggle('hidden', !running); st.textContent = running ? '· ' + plural(running, 'running task', 'running tasks') : '';
    if (!status.el.isConnected) thread.appendChild(status.el); else if (thread.lastElementChild !== status.el) thread.appendChild(status.el);
  }
  function statusStop() {
    clearInterval(status.timer); clearInterval(status.verbTimer); status.timer = status.verbTimer = null;
    status.el?.remove(); status.startedAt = 0; status.tool = null; status.waiting = false;
  }

  // Copy + time under a finished assistant turn (the Desktop action row).
  function addActions(msg, whenMs) {
    if (!msg?.root || msg.root.querySelector('.msg-actions')) return;
    const cards = fileCards(msg); if (cards) msg.body.appendChild(cards);
    const row = el('div', 'msg-actions');
    const copy = el('button'); copy.type = 'button'; copy.title = 'Copy';
    copy.innerHTML = '<svg viewBox="0 0 20 20" width="15" height="15"><rect x="7" y="7" width="9" height="9" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M13 7V5.5A1.5 1.5 0 0 0 11.5 4h-6A1.5 1.5 0 0 0 4 5.5v6A1.5 1.5 0 0 0 5.5 13H7" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>';
    copy.addEventListener('click', async () => { const t = [...msg.body.querySelectorAll('.prose')].map((n) => n.innerText).join('\n\n'); try { await navigator.clipboard.writeText(t); copy.title = 'Copied'; setTimeout(() => copy.title = 'Copy', 1500); } catch {} });
    row.appendChild(copy);
    // "Read aloud": the browser's own speechSynthesis, no dependency - a fenced code block read
    // out as punctuation and indentation is worse than silence, so it is cut before the rest of
    // the answer goes to the voice; toggling the same button again is Stop.
    if ('speechSynthesis' in window) {
      const speak = el('button'); speak.type = 'button'; speak.title = 'Read aloud';
      speak.innerHTML = '<svg class="ic-speaker" viewBox="0 0 20 20" width="15" height="15"><path d="M3 8v4h3l4 3V5L6 8z" fill="currentColor"/><path d="M13.5 7a4 4 0 0 1 0 6M15.7 5a7 7 0 0 1 0 10" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg><svg class="ic-play" viewBox="0 0 20 20" width="15" height="15"><path d="M6 4.2v11.6a.6.6 0 0 0 .9.5l9-5.8a.6.6 0 0 0 0-1L6.9 3.7a.6.6 0 0 0-.9.5z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>';
      speak.classList.add('speak');
      speak.addEventListener('click', () => {
        if (speak.classList.contains('speaking')) { speechSynthesis.cancel(); speak.classList.remove('speaking'); speak.title = 'Read aloud'; return; }
        for (const b of thread.querySelectorAll('.msg-actions .speaking')) b.classList.remove('speaking');
        speechSynthesis.cancel();
        const text = [...msg.body.querySelectorAll('.prose')].map((n) => { const c = n.cloneNode(true); c.querySelectorAll('pre').forEach((p) => p.remove()); return c.innerText; }).join('\n\n').trim();
        if (!text) return;
        const utter = new SpeechSynthesisUtterance(text);
        utter.onend = utter.onerror = () => { speak.classList.remove('speaking'); speak.title = 'Read aloud'; };
        speechSynthesis.speak(utter);
        speak.classList.add('speaking'); speak.title = 'Stop reading';
      });
      row.appendChild(speak);
    }
    if (whenMs) row.appendChild(el('span', 'time', relTime(whenMs) === 'now' ? 'just now' : relTime(whenMs) + (/\d[mhd]$/.test(relTime(whenMs)) ? ' ago' : '')));
    msg.body.appendChild(row);
  }

  // Narration: a thinking block the model meant to be read, which Desktop draws as part of the
  // answer while the rest of the thinking stays hidden. Its signature is a protobuf that says
  // "narration" at field 2 > 1 > 8. History pages arrive with this already done by the server
  // (lib/history.mjs); a turn watched live needs it here.
  function pbField(buf, want) {
    let i = 0, found;
    const varint = () => { let v = 0, m = 1; while (i < buf.length) { const b = buf[i++]; v += (b & 127) * m; if (!(b & 128)) return v; m *= 128; } return -1; };
    while (i < buf.length) {
      const key = varint(); if (key < 0) return undefined;
      const wire = key & 7, no = Math.floor(key / 8);
      if (wire === 0) { if (varint() < 0) return undefined; }
      else if (wire === 1) i += 8;
      else if (wire === 5) i += 4;
      else if (wire === 2) { const len = varint(); if (len < 0 || len > buf.length - i) return undefined; if (no === want) found = buf.subarray(i, i + len); i += len; }
      else return undefined;
    }
    return i === buf.length ? found : undefined;
  }
  function isNarration(b) {
    if (b?.type !== 'thinking' || typeof b.signature !== 'string' || !b.signature) return false;
    try {
      const raw = atob(b.signature), bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
      const f2 = pbField(bytes, 2), f1 = f2 && pbField(f2, 1), f8 = f1 && pbField(f1, 8);
      return !!f8 && new TextDecoder().decode(f8) === 'narration';
    } catch { return false; }
  }
  // Normal: only narration, turned into plain text, as Desktop shows it as part of the answer.
  // Thinking/Verbose: every thinking block, drawn as its own "Thought" row (asShown's one caller
  // for a live block_start already keeps the thoughts off the status line regardless of view).
  const asShown = (b) => {
    if (b?.type === 'thinking') return state.transcriptView === 'normal' ? (isNarration(b) && b.thinking ? { type: 'text', text: b.thinking } : null) : b;
    if (b?.type === 'redacted_thinking') return state.transcriptView === 'normal' ? null : b;
    return b;
  };

  // ---------- history: the transcript, drawn a page at a time ----------
  // One assistant row per turn, like Desktop. A page never holds a tool result without its call
  // (the server begins pages where that holds), so each page keeps its own map of calls.
  // Thinking is not drawn: Desktop shows the answer, the tool calls and the "Thinking…" line
  // while it happens, and a transcript full of "Thought" rows read differently from it.
  function historyRenderer(into) {
    const toolNodes = new Map();
    let row = null, lastAt = 0, compact = null;
    const openRow = () => (row = row || assistantMsg());
    const place = () => { if (!row.placed) { into.appendChild(row.root); row.placed = true; } };
    const closeRow = () => { if (row?.placed) addActions(row, lastAt); row = null; };
    return {
      add(m) {
        if (m.role !== 'compact_summary') compact = null;
        switch (m.role) {
          case 'user': {
            for (const r of m.content.filter((b) => b.type === 'tool_result')) attachResult(toolNodes.get(r.tool_use_id), r);
            const text = m.content.filter((b) => b.type === 'text').map((b) => stripHarness(b.text)).filter(Boolean).join('\n\n');
            const images = m.content.filter((b) => b.type === 'image');
            // A message typed mid-turn, or one from before a compaction, is not a point to rewind to.
            if (text || images.length) { closeRow(); into.appendChild(userMsg(text, { images, uuid: m.queued || m.old ? null : m.uuid })); }
            break;
          }
          case 'assistant': {
            const r = openRow(); let any = false;
            if (!r.root.dataset.uuid) r.root.dataset.uuid = m.uuid; // the row's anchor for a deep link, a chapter, a pin
            m.content.forEach((b, i) => {
              // Normal never asked the server for these blocks at all; Thinking/Verbose did, and
              // draws them (lib/history.mjs keeps them only when the page was fetched that way).
              if ((b.type === 'thinking' || b.type === 'redacted_thinking') && state.transcriptView === 'normal') return;
              const key = m.uuid + ':' + i;
              renderBlock(r, key, b); any = true;
              if (b.type === 'tool_use') toolNodes.set(b.id, r.blocks.get(key));
            });
            if (any) place();
            break;
          }
          case 'task': addTaskStep(openRow(), m, toolNodes.get(m.toolUseId)); place(); break;
          case 'notice': { const n = noticeRow(m); if (row) { row.body.appendChild(n); row.group = null; place(); } else into.appendChild(n); break; }
          case 'compact': closeRow(); compact = compactRow(m); into.appendChild(compact); break;
          case 'compact_summary': if (compact) setCompactSummary(compact, m.text); break;
        }
        if (m.timestamp) lastAt = Date.parse(m.timestamp) || lastAt;
      },
      // `finished`: false when the turn goes on in the page drawn after this one.
      end(finished = true) { if (row?.placed && finished) addActions(row, lastAt); },
    };
  }
  function renderHistory(messages) {
    thread.innerHTML = '';
    const r = historyRenderer(thread);
    for (const m of messages) r.add(m);
    r.end();
  }

  // The files a turn wrote, as cards under its answer - Desktop's "doc-masjed.md  +68 −0 ›" -
  // each opening its diff in Changes. A write that failed changed nothing and has no card.
  function fileCards(msg) {
    const files = new Map();
    for (const g of msg.body.querySelectorAll(':scope > details.tool-group')) {
      (g._names || []).forEach((n, i) => {
        if (!/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(n) || g._outcome?.[i]) return;
        const inp = g._inputs[i] || {}, p = inp.file_path || inp.notebook_path;
        if (!p) return;
        const d = groupDiff([n], [inp]), f = files.get(p) || { add: 0, del: 0 };
        f.add += d.add; f.del += d.del; files.set(p, f);
      });
    }
    if (!files.size) return null;
    const wrap = el('div', 'file-cards');
    for (const [p, f] of files) {
      const card = el('button', 'file-card'); card.type = 'button'; card.title = p;
      card.innerHTML = '<svg viewBox="0 0 20 20" width="15" height="15"><path d="M5.5 2.5h6l4 4v11h-10z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M11.5 2.5v4h4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>';
      card.appendChild(el('span', 'fc-name', baseName(p)));
      const st = el('span', 'fc-diff'); st.innerHTML = `<span class="add">+${f.add.toLocaleString()}</span> <span class="del">−${f.del.toLocaleString()}</span>`;
      card.appendChild(st); card.appendChild(el('span', 'fc-chev', '›'));
      card.addEventListener('click', () => openFileChange(p));
      wrap.appendChild(card);
    }
    return wrap;
  }
  // Inside the session's folder a changed file opens as its diff; anywhere else, as the file.
  function openFileChange(p) {
    const cwd = String(state.cwd || '').replace(/[\\/]+$/, ''), norm = (s) => s.replace(/\\/g, '/').toLowerCase();
    if (cwd && norm(p).startsWith(norm(cwd) + '/')) { openChanges(); loadDiff(p.slice(cwd.length + 1).replace(/\\/g, '/')); }
    else { openFiles(); openFileAt(p, baseName(p)); }
  }

  // A background task's notice goes where Desktop puts it: into the run of tool calls it came
  // in with ("Ran 3 commands, …, finished a background command"), or as a line of its own
  // between answers ("Background task stopped · …").
  function taskLine(m) {
    const st = m.status === 'completed' ? 'completed' : m.status === 'failed' ? 'failed' : m.status ? 'stopped' : 'finished';
    if (m.command) return 'Background command ' + st + ' · ' + m.command;
    const monitor = String(m.summary || '').match(/^Monitor event:\s*"?([\s\S]*?)"?$/);
    if (monitor) return 'Monitor event · ' + monitor[1];
    return 'Background task ' + st + (m.summary ? ' · ' + m.summary : '');
  }
  function addTaskStep(msg, m, started = null) {
    // A background command that failed later counts as failed where it was started - Desktop's
    // "Ran 12 commands (2 failed)" includes it - even when that group is long closed.
    const src = started || (m.toolUseId ? findTool(m.toolUseId) : null);
    const sg = src?.closest('details.tool-group');
    if (sg && src._groupIndex != null && (m.status === 'failed' || m.status === 'stopped') && !sg._outcome?.[src._groupIndex]) { (sg._outcome ||= {})[src._groupIndex] = m.status; paintGroupSummary(sg); }
    const g = toolGroupFor(msg);
    const line = taskLine(m);
    const n = el('div', 'step task-step' + (m.status === 'failed' ? ' error' : ''), line); n.dir = 'auto';
    g.querySelector('.group-body').appendChild(n);
    g._names.push(TASK_STEP); g._inputs.push({ line, status: m.status });
    paintGroupSummary(g);
  }
  const noticeRow = (m) => el('div', 'note' + (m.level === 'error' ? ' error' : ''), m.text);
  const fmtTokens = (n) => n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M' : n >= 1000 ? Math.round(n / 1000) + 'k' : String(n);
  // Where the context was compacted. Everything above it is still here - only Claude's working
  // memory was summarised - and the summary it kept opens under the marker.
  function compactRow(m) {
    const d = el('details', 'compact-mark');
    d.appendChild(el('summary', null, 'Compacted session' + (m.preTokens ? ' · from ' + fmtTokens(m.preTokens) + ' tokens' : '')));
    return d;
  }
  function setCompactSummary(d, text) {
    const t = String(text || '').replace(/^This session is being continued from a previous conversation[^\n]*\n+/, '').trim();
    if (!t || d.querySelector('.compact-summary')) return;
    const b = el('div', 'prose compact-summary'); b.dir = 'auto'; b.innerHTML = md(t); d.appendChild(b);
  }

  // An older page that ends partway through the turn the next page starts with: the halves
  // become one assistant row again, and a run of tool calls cut in two becomes one group.
  // The newer row is the one kept - a live turn may still be adding to it.
  function joinTurn(older, newer) {
    if (!older?.classList?.contains('assistant') || !newer?.classList?.contains('assistant')) return;
    const ob = older.querySelector('.msg-body'), nb = newer.querySelector('.msg-body');
    ob.querySelectorAll(':scope > .msg-actions, :scope > .file-cards').forEach((n) => n.remove());
    // The older half may end in files its group sent, which sit after the group without ending it.
    let og = ob.lastElementChild;
    if (og?.classList.contains('sent-card')) {
      let p = og;
      while (p?.classList.contains('sent-card')) p = p.previousElementSibling;
      if (p?.classList.contains('tool-group') && p._cards?.includes(og)) og = p;
    }
    const ng = nb.firstElementChild;
    if (og?.classList.contains('tool-group') && ng?.classList.contains('tool-group')) {
      const body = ng.querySelector('.group-body'), shift = og._names.length, out = { ...(og._outcome || {}) };
      for (const [k, v] of Object.entries(ng._outcome || {})) out[+k + shift] = v;
      body.prepend(...og.querySelector('.group-body').childNodes);
      ng._names = og._names.concat(ng._names); ng._inputs = og._inputs.concat(ng._inputs); ng._outcome = out;
      [...body.children].forEach((c, i) => { c._groupIndex = i; });
      // files the older half sent go under the joined group's line, before the newer half's
      let after = ng; for (const c of og._cards || []) { after.after(c); after = c; }
      ng._cards = (og._cards || []).concat(ng._cards || []);
      og.remove(); paintGroupSummary(ng);
    }
    nb.prepend(...ob.childNodes);
    older.remove();
  }

  // ---------- older pages, fetched as the reader nears the top (Desktop pages the same way) ----------
  const hist = { id: null, before: 0, more: false, midTurn: false, until: 0, loading: false, failed: false, el: null };
  let reanchor = () => {}; // the thread's own scroll anchor, below
  function paintHistoryTop() {
    if (!hist.more && !hist.failed) { hist.el?.remove(); hist.el = null; return; }
    if (!hist.el?.isConnected) { hist.el = el('div', 'history-top'); thread.prepend(hist.el); }
    const n = hist.el; n.innerHTML = '';
    if (hist.failed) {
      n.appendChild(el('span', null, 'Couldn’t load earlier messages.'));
      const b = el('button', 'link-btn inline', 'Try again'); b.type = 'button';
      b.addEventListener('click', () => { hist.failed = false; paintHistoryTop(); loadOlder(); });
      n.appendChild(b);
    } else n.appendChild(el('span', 'shimmer', 'Loading earlier messages…'));
  }
  async function loadOlder() {
    if (!hist.more || hist.loading || hist.failed || !hist.id || hist.id !== state.current) return;
    const id = hist.id, seq = openSeq;
    hist.loading = true;
    try {
      const p = await api(`/sessions/${id}/history?before=${hist.before}` + (hist.until ? '&until=' + hist.until : '') + (state.transcriptView !== 'normal' ? '&view=' + state.transcriptView : ''));
      if (seq !== openSeq) return;
      const frag = document.createDocumentFragment();
      const r = historyRenderer(frag);
      for (const m of p.messages) r.add(m);
      r.end(!hist.midTurn);
      // Keep what is on screen where it is: moved once, by exactly what went in above.
      const h0 = scroll.scrollHeight, t0 = scroll.scrollTop;
      const first = hist.el ? hist.el.nextSibling : thread.firstChild;
      thread.insertBefore(frag, first);
      if (hist.midTurn) joinTurn(first?.previousElementSibling, first);
      hist.before = p.before; hist.more = !!p.more; hist.midTurn = !!p.midTurn;
      paintHistoryTop();
      // A reader at the end stays at the end; anyone else keeps what they were looking at.
      scrollThreadTo(stickToBottom ? scroll.scrollHeight : t0 + (scroll.scrollHeight - h0));
      reanchor();
    } catch (e) {
      if (seq === openSeq) { hist.failed = true; paintHistoryTop(); }
    } finally { if (seq === openSeq) hist.loading = false; }
    if (seq === openSeq) fillTop();
  }
  // Near the top - a short first page, or a quick flick upwards - the next page is on its way.
  function fillTop() { if (hist.more && !hist.loading && !hist.failed && scroll.scrollTop < 900) loadOlder(); }
  scroll.addEventListener('scroll', fillTop, { passive: true });
  // What the reader is looking at stays where it is while the thread changes size above it: an
  // older page going in, and the pictures it brings, which settle a frame or two later. A
  // browser's own scroll anchoring is not everywhere (Safari), and where it is it has to be
  // paused while a page is placed - the pictures landed in that pause and moved the view 167 px
  // on an iPhone. So the thread keeps one anchor of its own, the element at the top of the
  // view, the same in every browser, and the browser's is off (#scroll, theme v50).
  if (typeof ResizeObserver === 'function') {
    let anchor = null, anchorTop = 0;
    // The first element that starts inside the view: the reader's first line. What only crosses
    // the top edge is mostly out of sight, and a picture that finishes loading in it should grow
    // it upwards, out of view, not push down everything the reader is looking at - so the anchor
    // is inside such an element (a message spanning the edge) or right after it.
    const after = (n) => { while (n && n !== thread && !n.nextElementSibling) n = n.parentElement; return n && n !== thread ? n.nextElementSibling : null; };
    // Inside a message some blocks are not drawn (an answer that was only harness notes) and
    // measure 0 at the top of the page, so they are passed over rather than searched.
    const drawn = (n) => { const r = n.getBoundingClientRect(); return r.width > 0 || r.height > 0; };
    const atTop = () => {
      const edge = scroll.getBoundingClientRect().top;
      // The thread's rows can run to thousands: a binary search for the first one reaching below the edge.
      const rows = thread.children;
      let lo = 0, hi = rows.length - 1, pick = null;
      while (lo <= hi) { const mid = (lo + hi) >> 1; if (rows[mid].getBoundingClientRect().bottom <= edge) lo = mid + 1; else { pick = rows[mid]; hi = mid - 1; } }
      for (let depth = 0; pick && depth < 5; depth++) {
        // The "Loading earlier messages" line stays on top while pages go in under it: never the anchor.
        if (pick.classList.contains('history-top')) { pick = pick.nextElementSibling; continue; }
        if (pick.getBoundingClientRect().top >= edge - 0.5) return pick;
        const inner = pick.classList.contains('msg') ? pick.querySelector('.msg-body') : pick.matches('details.tool-group[open]') ? pick.querySelector('.group-body') : null;
        const next = inner && [...inner.children].find((c) => drawn(c) && c.getBoundingClientRect().bottom > edge);
        if (!next) return after(pick) || pick;
        pick = next;
      }
      return pick;
    };
    const remember = () => { anchor = stickToBottom ? null : atTop(); if (anchor) anchorTop = anchor.getBoundingClientRect().top; };
    // Only the reader's own scrolling picks a new anchor. The page's own scroll (past an older
    // page, or a correction below) already measured from where it landed, and its event comes a
    // frame later - after a picture that settled in between has moved everything, so measuring
    // then took the moved view as the right one. CI's slow WebKit drifted 217 px exactly so.
    scroll.addEventListener('scroll', () => { if (!(Math.abs(scroll.scrollTop - ownTop) < 2)) remember(); }, { passive: true });
    reanchor = remember; // an older page, placed and scrolled for: measure from here, not from before it
    new ResizeObserver(() => {
      if (anchor?.isConnected && !stickToBottom && !holdScroll) { const d = anchor.getBoundingClientRect().top - anchorTop; if (Math.abs(d) >= 1) scrollThreadTo(scroll.scrollTop + d); }
      remember();
    }).observe(thread);
  }

  // ---------- tasks: what the turn is running (commands, subagents, workflows) ----------
  // A bar above the composer says how many are running; it opens a panel on the right
  // (a sheet on the phone) with each task, its elapsed time and output, and its own Stop.
  state.tasks = [];
  const hiddenTasks = new Set();
  const tasksPanel = $('#tasks-panel'), tpList = $('#tp-list');
  let tasksOpen = false, tasksTimer = null;
  const outputOpen = new Map(); // taskId -> { pre, timer }
  const toast = (m) => { const n = el('div', 'note error', m); thread.appendChild(n); autoscroll(); setTimeout(() => n.remove(), 5000); };
  const TASK_ICON = {
    local_bash: '<svg viewBox="0 0 20 20" width="15" height="15"><rect x="2.5" y="4" width="15" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M6 8l2.5 2L6 12M10 12.5h4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    local_agent: '<svg viewBox="0 0 20 20" width="15" height="15"><path d="M10 2.5l1.6 4.4 4.4 1.6-4.4 1.6L10 14.5 8.4 10.1 4 8.5l4.4-1.6z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M15.5 13.5l.6 1.6 1.6.6-1.6.6-.6 1.6-.6-1.6-1.6-.6 1.6-.6z" fill="currentColor"/></svg>',
    local_workflow: '<svg viewBox="0 0 20 20" width="15" height="15"><circle cx="5" cy="10" r="2" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="15" cy="5" r="2" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="15" cy="15" r="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M7 10h3l3-5M10 10l3 5" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>',
  };
  // Desktop's three badges - Agent, Bash, Server - cover every task type we know of; a
  // workflow or connector task runs server-side like a background command does, so it reads
  // as "Server" too rather than inventing a fourth badge nobody asked for.
  const taskKind = (t) => t.type === 'local_bash' ? 'Bash' : t.type === 'local_agent' ? 'Agent' + (t.subagentType ? ' · ' + t.subagentType : '') : t.type === 'local_workflow' ? 'Server · ' + (t.workflow || 'workflow') : t.type === 'mcp_task' ? 'Server · connector' : t.type === 'remote_agent' ? 'Agent · remote' : 'Server';
  const taskState = (t) => t.status === 'running' ? (t.backgrounded ? 'Running in background' : 'Running') : t.status === 'completed' ? 'Finished' : t.status === 'failed' ? 'Failed' : t.status === 'stopped' ? 'Stopped' : t.status;
  const fmtTok = (n) => n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n || 0);
  const fmtDur = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? s + 's' : s < 3600 ? Math.floor(s / 60) + 'm ' + (s % 60) + 's' : Math.floor(s / 3600) + 'h ' + Math.floor((s % 3600) / 60) + 'm'; };
  const visibleTasks = () => state.tasks.filter((t) => !hiddenTasks.has(t.id));
  function paintTasks() {
    const all = visibleTasks();
    const running = all.filter((t) => t.status === 'running');
    const bar = $('#tasks-bar');
    bar.classList.toggle('hidden', !all.length);
    bar.classList.toggle('idle', !running.length);
    if (all.length) {
      const cmds = running.filter((t) => t.type === 'local_bash').length, agents = running.filter((t) => t.type === 'local_agent').length, other = running.length - cmds - agents;
      $('#tb-text').textContent = running.length ? `${running.length} task${running.length === 1 ? '' : 's'} running` : `${all.length} task${all.length === 1 ? '' : 's'} finished`;
      const parts = []; if (cmds) parts.push(cmds + (cmds === 1 ? ' command' : ' commands')); if (agents) parts.push(agents + (agents === 1 ? ' agent' : ' agents')); if (other) parts.push(other + ' other');
      $('#tb-detail').textContent = parts.join(' · ');
      bar.querySelector('.tb-open').textContent = tasksOpen ? 'Hide' : 'Show';
    }
    if (!all.length && tasksOpen) closeTasks();
    if (tasksOpen) paintTaskList(all);
    clearInterval(tasksTimer); tasksTimer = null;
    if (running.length && tasksOpen) tasksTimer = setInterval(() => { for (const t of running) { const n = tpList.querySelector(`[data-task="${t.id}"] .tp-elapsed`); if (n) n.textContent = fmtDur(Date.now() - t.startedAt); } }, 1000);
  }
  function openTasks() { closeArtifacts(); if (changesOpen) closeChanges(); if (previewOpen) closePreview(); if (filesOpen) closeFiles(); if (terminalOpen) closeTerminal(); if (btwOpen) closeBtwPanel(); tasksOpen = true; tasksPanel.classList.remove('hidden'); app.classList.add('tasks-open'); paintTasks(); }
  function closeTasks() { tasksOpen = false; tasksPanel.classList.add('hidden'); app.classList.remove('tasks-open'); for (const [, o] of outputOpen) clearInterval(o.timer); outputOpen.clear(); paintTasks(); }
  $('#tasks-bar').addEventListener('click', () => tasksOpen ? closeTasks() : openTasks());
  $('#tp-close').addEventListener('click', closeTasks);
  $('#tp-clear').addEventListener('click', () => { for (const t of state.tasks) if (t.status !== 'running') hiddenTasks.add(t.id); paintTasks(); });
  function paintTaskList(all) {
    const running = all.filter((t) => t.status === 'running'), finished = all.filter((t) => t.status !== 'running');
    $('#tp-count').textContent = running.length ? running.length + ' running' : '';
    $('#tp-clear').classList.toggle('hidden', !finished.length);
    // keep open output views across repaints
    const keep = new Map(); for (const [id, o] of outputOpen) keep.set(id, o.pre.textContent);
    tpList.innerHTML = '';
    const section = (label, items) => {
      if (!items.length) return;
      tpList.appendChild(el('div', 'tp-section', label));
      for (const t of items) tpList.appendChild(taskRow(t, keep.get(t.id)));
    };
    section('Running', running); section('Completed', finished);
    if (!all.length) tpList.appendChild(el('div', 'muted small pad', 'Nothing is running.'));
  }
  function taskRow(t, keptOutput) {
    const row = el('div', 'tp-row' + (t.status === 'running' ? ' running' : ' ' + t.status)); row.dataset.task = t.id;
    const head = el('div', 'tp-row-head');
    const ic = el('span', 'tp-icon'); ic.innerHTML = TASK_ICON[t.type] || TASK_ICON.local_bash; head.appendChild(ic);
    const main = el('div', 'tp-main');
    main.appendChild(el('div', 'tp-desc', t.description || taskKind(t)));
    const meta = el('div', 'tp-meta');
    meta.appendChild(el('span', null, taskKind(t)));
    meta.appendChild(el('span', 'tp-state', taskState(t)));
    meta.appendChild(el('span', 'tp-elapsed', fmtDur((t.endedAt || Date.now()) - t.startedAt)));
    if (t.usage?.tool_uses) meta.appendChild(el('span', null, t.usage.tool_uses + (t.usage.tool_uses === 1 ? ' tool use' : ' tool uses')));
    if (t.usage?.total_tokens) meta.appendChild(el('span', null, fmtTok(t.usage.total_tokens) + ' tokens'));
    if (t.lastTool && t.status === 'running') meta.appendChild(el('span', null, 'now: ' + t.lastTool));
    main.appendChild(meta);
    if (t.summary && t.summary !== t.description) main.appendChild(el('div', 'tp-summary', t.summary));
    if (t.error) main.appendChild(el('div', 'tp-summary error', t.error));
    head.appendChild(main);
    const acts = el('div', 'tp-actions');
    if (t.status === 'running') {
      const stop = el('button', 'btn btn-ghost small', 'Stop'); stop.type = 'button';
      stop.addEventListener('click', async () => { stop.disabled = true; stop.textContent = 'Stopping…'; try { await api(`/sessions/${state.current}/tasks/${t.id}/stop`, { method: 'POST' }); } catch (e) { stop.disabled = false; stop.textContent = 'Stop'; toast(e.message); } });
      acts.appendChild(stop);
    }
    head.appendChild(acts);
    row.appendChild(head);
    const foot = el('div', 'tp-foot');
    const outBtn = el('button', 'tp-link', keptOutput != null ? 'Hide output' : 'Output'); outBtn.type = 'button';
    const pre = el('pre', 'tp-out' + (keptOutput != null ? '' : ' hidden')); if (keptOutput != null) pre.textContent = keptOutput;
    outBtn.addEventListener('click', () => toggleOutput(t, pre, outBtn));
    foot.appendChild(outBtn);
    if (t.status === 'running' && !t.backgrounded && t.toolUseId) {
      const bg = el('button', 'tp-link', 'Run in background'); bg.type = 'button'; bg.title = 'Let Claude go on while this keeps running (Ctrl+B in the terminal)';
      bg.addEventListener('click', async () => { bg.disabled = true; try { await api(`/sessions/${state.current}/tasks/${t.id}/background`, { method: 'POST' }); } catch (e) { bg.disabled = false; toast(e.message); } });
      foot.appendChild(bg);
    }
    let promptPre = null;
    if (t.prompt && t.type === 'local_agent') {
      const pb = el('button', 'tp-link', 'Prompt'); pb.type = 'button';
      promptPre = el('pre', 'tp-out hidden'); promptPre.textContent = t.prompt;
      pb.addEventListener('click', () => { promptPre.classList.toggle('hidden'); pb.textContent = promptPre.classList.contains('hidden') ? 'Prompt' : 'Hide prompt'; });
      foot.appendChild(pb);
    }
    row.appendChild(foot); if (promptPre) row.appendChild(promptPre); row.appendChild(pre);
    if (keptOutput != null) { const o = outputOpen.get(t.id); if (o) o.pre = pre; }
    return row;
  }
  async function toggleOutput(t, pre, btn) {
    const cur = outputOpen.get(t.id);
    if (cur) { clearInterval(cur.timer); outputOpen.delete(t.id); pre.classList.add('hidden'); btn.textContent = 'Output'; return; }
    pre.classList.remove('hidden'); btn.textContent = 'Hide output'; pre.textContent = 'Loading…';
    const o = { pre, timer: null }; outputOpen.set(t.id, o);
    const load = async () => {
      try {
        const r = await api(`/sessions/${state.current}/tasks/${t.id}/output`);
        const stick = o.pre.scrollTop + o.pre.clientHeight >= o.pre.scrollHeight - 8;
        o.pre.textContent = r.exists ? (r.truncated ? '…\n' : '') + (r.text || '(nothing yet)') : '(no output yet)';
        if (stick) o.pre.scrollTop = o.pre.scrollHeight;
      } catch (e) { o.pre.textContent = e.message; }
      const still = state.tasks.find((x) => x.id === t.id)?.status === 'running';
      if (!still && o.timer) { clearInterval(o.timer); o.timer = null; }
    };
    await load();
    if (state.tasks.find((x) => x.id === t.id)?.status === 'running') o.timer = setInterval(load, 2000);
  }
  // The activity indicator (the "Working" pill) is also a running-tasks button, same as
  // Desktop: a background command is still running work even once the turn's own answer is
  // done, so the pill outlives "Working" and stays a way into the pane.
  $('#live-pill')?.addEventListener('click', () => { if (visibleTasks().some((t) => t.status === 'running')) (tasksOpen ? closeTasks() : openTasks()); });

  // ---------- the window's own title bar (native app only) ----------
  // The Tauri window is frameless on Windows, like Claude Desktop's: the header row is
  // the drag handle and the three buttons at the top right belong to the page. macOS
  // and Linux keep their own title bar — a Mac without its traffic lights in the usual
  // place is a Mac nobody can close — so there the page hides its buttons and the
  // header goes back to full width.
  (function titleBar() {
    const T = window.__TAURI__;
    if (!T?.window?.getCurrentWindow) return;
    const win = T.window.getCurrentWindow();
    const root = document.documentElement;
    root.classList.add('in-app');
    if (/Windows|Win32|Win64/i.test(navigator.userAgent)) root.classList.add('framed-by-us');
    const paintMax = async () => { try { root.classList.toggle('maximized', await win.isMaximized()); } catch {} };
    paintMax();
    window.addEventListener('resize', paintMax);
    $('#win-min').addEventListener('click', () => win.minimize().catch(() => {}));
    $('#win-max').addEventListener('click', async () => { try { await win.toggleMaximize(); } catch {} paintMax(); });
    $('#win-close').addEventListener('click', () => win.close().catch(() => {}));
    // Dragging: anywhere in the header or the top of the sidebar that is not a control.
    const DRAG_ZONES = '.topbar, .sidebar-top, .tp-head';
    const NO_DRAG = 'button, a, input, textarea, select, .menu, .chip, [role="button"], .pill';
    document.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || !e.target.closest(DRAG_ZONES) || e.target.closest(NO_DRAG)) return;
      win.startDragging().catch(() => {});
    });
    document.addEventListener('dblclick', async (e) => {
      if (!e.target.closest(DRAG_ZONES) || e.target.closest(NO_DRAG)) return;
      try { await win.toggleMaximize(); } catch {} paintMax();
    });
  })();

  // ---------- images, full size ----------
  // One listener for the whole thread: markdown images, attachments and the
  // cards Claude sends all end up here, including the ones added later.
  const lb = $('#lightbox'), lbImg = $('#lb-img');
  // Fit to the window, and grow a small one to meet it - "bigger" is the point.
  // Not past 3x, though: a thumbnail blown up any further is just mush.
  function fitImage() {
    if (lb.classList.contains('zoom')) { lbImg.style.width = ''; return; }
    const nw = lbImg.naturalWidth, nh = lbImg.naturalHeight;
    if (!nw || !nh) return;
    const scale = Math.min((window.innerWidth * 0.92) / nw, (window.innerHeight - 90) / nh, 3);
    lbImg.style.width = Math.round(nw * scale) + 'px';
  }
  function openImage(src, name) {
    if (!src) return;
    stopPlayer();
    lbImg.style.width = '';
    lbImg.classList.remove('hidden');
    lbImg.src = src; $('#lb-name').textContent = name || '';
    $('#lb-open').href = src;
    lb.classList.remove('hidden', 'zoom');
    if (lbImg.complete) fitImage();
    $('#lb-close').focus();
  }
  // A clip the assistant pointed at plays over the page, the way a picture opens.
  function openPlayer(href, name) {
    const src = mediaSrc(href);
    stopPlayer();
    lbImg.removeAttribute('src'); lbImg.classList.add('hidden');
    const holder = $('#lb-play');
    const v = document.createElement(isAudio(href) ? 'audio' : 'video');
    v.src = src; v.controls = true; v.autoplay = true; v.playsInline = true; v.className = 'lb-media';
    holder.appendChild(v); holder.classList.remove('hidden');
    $('#lb-name').textContent = name || ''; $('#lb-open').href = src;
    lb.classList.remove('hidden', 'zoom');
    $('#lb-close').focus();
  }
  function stopPlayer() { const h = $('#lb-play'); h.classList.add('hidden'); h.innerHTML = ''; }
  function closeImage() { lb.classList.add('hidden'); stopPlayer(); lbImg.classList.remove('hidden'); lbImg.removeAttribute('src'); lbImg.style.width = ''; }
  // A file the assistant pointed at, by path: a picture or a clip opens over the page, a
  // web page or a PDF in the Browser, anything else in the Files panel, where it can be read.
  const isImage = (h) => /\.(png|jpe?g|gif|webp|avif|bmp|svg|ico)(\?|#|$)/i.test(h || '');
  const absPath = (p) => {
    const s = String(p || '').replace(/^file:\/\/\/?/i, '');
    if (/^([A-Za-z]:[\\/]|[\\/])/.test(s)) return s;
    if (!state.cwd) return s;
    const sep = state.cwd.includes('\\') ? '\\' : '/';
    return state.cwd.replace(/[\\/]+$/, '') + sep + s.replace(/[\\/]/g, sep);
  };
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a.file-link');
    if (!a) return;
    e.preventDefault();
    let p = a.dataset.path || '';
    // A `#L5-L20` (or `#L5`) suffix highlights those lines once the file opens in the Files
    // panel, the way Desktop points at a range without pasting the lines into the message.
    const lineM = p.match(/#L(\d+)(?:-L?(\d+))?$/i);
    const lines = lineM ? { startLine: Number(lineM[1]), endLine: Number(lineM[2] || lineM[1]) } : {};
    if (lineM) p = p.slice(0, lineM.index);
    const name = p.split(/[\\/]/).filter(Boolean).pop() || p;
    if (isImage(p)) return openImage(localFileUrl(p), name);
    if (isVideo(p) || isAudio(p)) return openPlayer(p, name);
    if (/\.(html?|pdf)(\?|#|$)/i.test(p)) return openFileInBrowser(absPath(p).replace(/[?#].*$/, ''));
    openFileAt(absPath(p), name, lines);
  });
  lbImg.addEventListener('load', fitImage);
  window.addEventListener('resize', () => { if (!lb.classList.contains('hidden')) fitImage(); });
  lb.addEventListener('click', (e) => { if (e.target === lb || e.target.closest('#lb-close')) closeImage(); });
  lbImg.addEventListener('click', (e) => { e.stopPropagation(); lb.classList.toggle('zoom'); fitImage(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !lb.classList.contains('hidden')) { e.stopPropagation(); closeImage(); } }, true);
  document.addEventListener('click', (e) => {
    const im = e.target.closest('#thread img.md-img, #thread .msg-images img, #thread .sent-img');
    if (!im || lb.contains(im)) return;
    e.preventDefault();
    openImage(im.currentSrc || im.src, im.alt || '');
  });

  // ---------- artifacts ----------
  // What Claude makes with create_artifact / update_artifact (lib/tools-artifacts.mjs): a card in the
  // chat, and a panel beside it. The page is drawn by the server (lib/artifacts.mjs) and put in an
  // iframe WITHOUT allow-same-origin - it is code Claude wrote, and this origin holds the token.
  var artOpen = false; // var: the other panes' open functions call closeArtifacts before this line has run
  const artPanel = $('#artifacts-panel'), artFrame = $('#art-frame'), artEmpty = $('#art-empty');
  const art = { sid: null, list: [], id: null, data: null, seq: 0 };
  const ART_TYPES = { html: 'HTML', react: 'React', svg: 'SVG', markdown: 'Markdown', mermaid: 'Diagram', code: 'Code' };
  const ART_EXT = { html: 'html', react: 'jsx', svg: 'svg', markdown: 'md', mermaid: 'mmd', code: 'txt' };
  const artPath = (id, rest = '') => `/sessions/${art.sid}/artifacts/${id}${rest}`;
  function closeArtifacts() { if (!artOpen) return; artOpen = false; artPanel.classList.add('hidden'); app.classList.remove('panel-open'); artFrame.removeAttribute('srcdoc'); $('#art-menu').classList.add('hidden'); $('#art-switch').classList.add('hidden'); }
  async function openArtifacts(id) {
    if (!state.current) { toast('Start a conversation first.'); return; }
    if (tasksOpen) closeTasks(); if (previewOpen) closePreview(); if (filesOpen) closeFiles(); if (changesOpen) closeChanges(); if (terminalOpen) closeTerminal(); if (btwOpen) closeBtwPanel();
    artOpen = true; artPanel.classList.remove('hidden'); app.classList.add('panel-open');
    if (art.sid !== state.current) Object.assign(art, { sid: state.current, list: [], id: null, data: null });
    await artRefresh(id);
  }
  // Reload the list and show `id` (or what was showing, or the newest). `ver` pins an older version.
  async function artRefresh(id, ver) {
    const sid = art.sid, n = ++art.seq;
    try {
      const r = await api(`/sessions/${sid}/artifacts`); if (n !== art.seq || sid !== art.sid) return;
      art.list = r.artifacts;
      art.id = id && art.list.some((a) => a.id === id) ? id : art.list.some((a) => a.id === art.id) ? art.id : art.list[0]?.id || null;
      if (!art.id) { art.data = null; artPaint(); return; }
      const [data, page] = await Promise.all([api(artPath(art.id, ver ? '?v=' + ver : '')), fetch('/api' + artPath(art.id, '/page' + (ver ? '?v=' + ver : '')), { headers: { Authorization: 'Bearer ' + state.token } }).then((x) => x.text())]);
      if (n !== art.seq || sid !== art.sid) return;
      art.data = data; artPaint(); artFrame.srcdoc = page;
    } catch (e) { toast(e.message); }
  }
  function artPaint() {
    const d = art.data;
    artEmpty.classList.toggle('hidden', !!d); artFrame.classList.toggle('hidden', !d);
    $('#art-title').textContent = d ? d.title : 'Artifacts';
    $('#art-bar').classList.toggle('hidden', !d);
    if (!d) return;
    $('#art-ver').textContent = `Version ${d.shown} of ${d.version}`;
    $('#art-prev').disabled = d.shown <= 1; $('#art-next').disabled = d.shown >= d.version;
    const note = d.versions[d.shown - 1];
    $('#art-updated').textContent = (d.shown === d.version ? 'Updated ' : 'Saved ') + ago(note.at);
    $('#art-updated').title = new Date(note.at).toLocaleString() + (note.note ? ' · ' + note.note : '');
    $('#art-share-badge').classList.toggle('hidden', !d.shared);
  }
  $('#pane-artifacts-btn').addEventListener('click', () => (artOpen ? closeArtifacts() : openArtifacts()));
  $('#art-close').addEventListener('click', closeArtifacts);
  $('#art-prev').addEventListener('click', () => artRefresh(art.id, art.data.shown - 1));
  $('#art-next').addEventListener('click', () => artRefresh(art.id, art.data.shown + 1 >= art.data.version ? 0 : art.data.shown + 1));
  // The title is the switcher: every artifact of this session, newest first.
  $('#art-title-btn').addEventListener('click', (e) => {
    e.stopPropagation(); const m = $('#art-switch'); const open = m.classList.contains('hidden');
    document.querySelectorAll('.menu').forEach((x) => x.classList.add('hidden'));
    if (!open) return;
    m.innerHTML = '';
    for (const a of art.list) m.appendChild(item(a.title, `${ART_TYPES[a.type] || a.type} · v${a.version}`, a.id === art.id, () => { m.classList.add('hidden'); artRefresh(a.id); }));
    if (!art.list.length) m.appendChild(el('div', 'menu-empty muted small', 'Nothing made in this session yet.'));
    m.classList.remove('hidden');
  });
  $('#art-copy').addEventListener('click', async () => { if (art.data) copyText(art.data.content, 'Copied the source'); });
  $('#art-dl').addEventListener('click', () => {
    const d = art.data; if (!d) return;
    const a = el('a'); a.href = URL.createObjectURL(new Blob([d.content], { type: 'text/plain' }));
    a.download = d.id + '.' + (ART_EXT[d.type] || 'txt'); document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
  $('#art-menu-btn').addEventListener('click', (e) => {
    e.stopPropagation(); const m = $('#art-menu'); const open = m.classList.contains('hidden');
    document.querySelectorAll('.menu').forEach((x) => x.classList.add('hidden'));
    if (!open || !art.data) return;
    const d = art.data; m.innerHTML = '';
    m.appendChild(item('Open in a new tab', 'Just the page, sandboxed', false, async () => {
      m.classList.add('hidden');
      try { const r = await api(artPath(d.id, '/ticket'), { method: 'POST', body: JSON.stringify({ v: d.shown }) }); openExternal(location.origin + r.path); } catch (x) { toast(x.message); }
    }));
    m.appendChild(item('Copy link', d.shared ? 'Anyone with the link can view it' : 'Makes a read-only link anyone can open', false, async () => {
      m.classList.add('hidden');
      try { const r = await api(artPath(d.id, '/share'), { method: 'POST' }); await copyText(location.origin + r.path, 'Link copied'); d.shared = true; artPaint(); } catch (x) { toast(x.message); }
    }));
    if (d.shared) m.appendChild(item('Stop sharing', 'The link stops working', false, async () => {
      m.classList.add('hidden');
      try { await api(artPath(d.id, '/share'), { method: 'DELETE' }); d.shared = false; artPaint(); toast('Sharing stopped.'); } catch (x) { toast(x.message); }
    }));
    m.appendChild(item('Delete', 'All versions', false, async () => {
      m.classList.add('hidden');
      if (!confirm(`Delete "${d.title}" and all ${d.version} version${d.version === 1 ? '' : 's'}?${d.shared ? ' Its share link stops working.' : ''}`)) return;
      try { await api(artPath(d.id), { method: 'DELETE' }); await artRefresh(); } catch (x) { toast(x.message); }
    }));
    m.classList.remove('hidden');
  });
  document.addEventListener('click', (e) => { for (const id of ['#art-menu', '#art-switch']) { const m = $(id); if (!m.contains(e.target)) m.classList.add('hidden'); } });
  // The server says an artifact was made or changed: a new one opens the panel, a change follows
  // along while the latest version is the one showing (an older one the person went back to stays put).
  function onArtifactEvent(ev) {
    if (ev.sessionId !== state.current) return;
    if (art.sid !== ev.sessionId) Object.assign(art, { sid: ev.sessionId, list: [], id: null, data: null });
    if (ev.kind === 'created' && !artOpen) return openArtifacts(ev.artifact.id);
    if (!artOpen) return;
    const following = art.id === ev.artifact.id && art.data && art.data.shown === art.data.version;
    artRefresh(ev.kind === 'created' || following ? ev.artifact.id : art.id, !following && art.id === ev.artifact.id ? art.data?.shown : 0);
  }
  // The chat card. A block carries the artifact's id (update) or its title/id (create), which is
  // enough to find it again after a reload without the tool's own result.
  function renderArtifactTool(msg, index, block) {
    const made = toolNamed(block.name, 'create_artifact'), changed = toolNamed(block.name, 'update_artifact');
    if (!made && !changed) return false;
    const inp = block.input && typeof block.input === 'object' ? block.input : {};
    const id = changed ? String(inp.id || '') : String(inp.id || inp.title || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);
    let node = msg.blocks.get(index);
    if (!node) { node = el('div', 'artifact-card'); node._toolId = block.id; msg.body.appendChild(node); msg.blocks.set(index, node); msg.group = null; }
    node.innerHTML = '';
    const known = art.list.find((a) => a.id === id);
    const ic = el('span', 'artifact-card-icon'); ic.innerHTML = '<svg viewBox="0 0 20 20" width="18" height="18"><path d="M10 2.8l6.2 3.5v7.4L10 17.2l-6.2-3.5V6.3z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M3.8 6.3L10 9.8l6.2-3.5M10 9.8v7.4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>';
    const txt = el('span', 'artifact-card-text');
    txt.appendChild(el('span', 'artifact-card-title', String(inp.title || known?.title || id || 'Artifact')));
    txt.appendChild(el('span', 'artifact-card-sub', (made ? 'Created' : 'Updated') + (made && ART_TYPES[inp.type] ? ' · ' + ART_TYPES[inp.type] : known ? ' · ' + (ART_TYPES[known.type] || known.type)  : '')));
    const open = el('button', 'btn btn-ghost artifact-card-open', 'Open'); open.type = 'button';
    open.addEventListener('click', () => openArtifacts(id));
    node.appendChild(ic); node.appendChild(txt); node.appendChild(open);
    return true;
  }

  // ---------- layout: session rail, panes, split view ----------
  // An iframe of the same page, embedded for a split session: no sidebar or outer chrome,
  // just the conversation - set before anything below paints, so there is no flash of it.
  const embedded = new URLSearchParams(location.search).get('embed') === '1';
  if (embedded) document.documentElement.classList.add('embed');

  // ---- the top-right pane buttons: rail, terminal, changes, browser, files; "more" is the
  // existing ⋮ session menu. Desktop widths only - a phone reaches these from that menu.
  const paneBtns = $('#pane-btns');
  function paintPaneBtns() { paneBtns.classList.toggle('hidden', !state.current); }
  $('#pane-terminal-btn').addEventListener('click', () => toggleTerminal());
  $('#pane-changes-btn').addEventListener('click', () => (changesOpen ? closeChanges() : openChanges()));
  $('#pane-browser-btn').addEventListener('click', () => (previewOpen ? closePreview() : openPreview()));
  $('#pane-files-btn').addEventListener('click', () => (filesOpen ? closeFiles() : openFiles()));

  // ---- minimize: Terminal and Browser shrink to a small live view instead of closing. It is
  // the real pane element, just moved and shrunk - not a second copy of its content - so the
  // terminal keeps running and the browser tab keeps loading while it is out of the way.
  const miniHost = $('#mini-host');
  let mini = null; // { panel, kind, wrap }
  function minIcon(d) { return `<svg viewBox="0 0 20 20" width="13" height="13"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`; }
  function minimizePane(panel, kind) {
    if (mini) restoreMini();
    const wrap = el('div', 'mini-shell');
    const bar = el('div', 'mini-bar');
    bar.appendChild(el('span', 'mini-title', kind === 'terminal' ? 'Terminal' : 'Browser'));
    bar.appendChild(el('span', 'sb-spacer'));
    const expand = el('button', 'icon-btn small', ''); expand.type = 'button'; expand.title = 'Expand'; expand.innerHTML = minIcon('M5 5h4M5 5v4M15 15h-4M15 15v-4');
    const close = el('button', 'icon-btn small', ''); close.type = 'button'; close.title = 'Close'; close.innerHTML = minIcon('M5 5l10 10M15 5L5 15');
    bar.appendChild(expand); bar.appendChild(close);
    wrap.appendChild(bar);
    panel.classList.add('mini');
    wrap.appendChild(panel); // reparents the live pane, nothing in it restarts
    const resize = el('div', 'mini-resize'); wrap.appendChild(resize);
    mini = { panel, kind, wrap };
    dockMini();
    expand.addEventListener('click', () => restoreMini());
    close.addEventListener('click', () => { const k = kind; restoreMini(); k === 'terminal' ? closeTerminal() : closePreview(); });
    // Drag the bar (floating only - docked in the rail it is a normal flex child); resize
    // from the corner either way, since the rail's slot still has a height to pick.
    let drag = null;
    bar.addEventListener('pointerdown', (e) => {
      if (railOpen || e.target.closest('button')) return;
      drag = { x: e.clientX, y: e.clientY, l: wrap.offsetLeft, t: wrap.offsetTop };
      bar.setPointerCapture(e.pointerId);
    });
    bar.addEventListener('pointermove', (e) => { if (!drag) return; wrap.style.left = Math.max(4, drag.l + e.clientX - drag.x) + 'px'; wrap.style.top = Math.max(4, drag.t + e.clientY - drag.y) + 'px'; wrap.style.right = 'auto'; wrap.style.bottom = 'auto'; });
    const endDrag = () => { if (drag) { drag = null; saveMiniRect(); } };
    bar.addEventListener('pointerup', endDrag); bar.addEventListener('pointercancel', endDrag);
    let rez = null;
    resize.addEventListener('pointerdown', (e) => { rez = { x: e.clientX, y: e.clientY, w: wrap.offsetWidth, h: wrap.offsetHeight }; resize.setPointerCapture(e.pointerId); e.stopPropagation(); });
    resize.addEventListener('pointermove', (e) => { if (!rez) return; wrap.style.width = Math.max(220, rez.w + e.clientX - rez.x) + 'px'; wrap.style.height = Math.max(140, rez.h + e.clientY - rez.y) + 'px'; });
    const endRez = () => { if (rez) { rez = null; saveMiniRect(); } };
    resize.addEventListener('pointerup', endRez); resize.addEventListener('pointercancel', endRez);
    restoreMiniRect();
  }
  // Where the mini shell lives: the rail's dock while it is open (a normal flex slot, no
  // drag), a floating box in the corner of the chat otherwise. Switching the rail moves it
  // live, which is the point of docking at all - it should not need a re-minimize.
  function dockMini() {
    if (!mini) return;
    const { wrap } = mini;
    wrap.classList.toggle('docked', railOpen);
    wrap.classList.toggle('floating', !railOpen);
    (railOpen ? railDock : miniHost).appendChild(wrap);
    railDock.classList.toggle('hidden', !railOpen || !mini);
    if (!railOpen) restoreMiniRect();
  }
  function relocateMini() { dockMini(); }
  function saveMiniRect() {
    if (!mini || railOpen) return;
    try { localStorage.setItem('cr.mini.rect', JSON.stringify({ left: mini.wrap.style.left, top: mini.wrap.style.top, width: mini.wrap.style.width, height: mini.wrap.style.height })); } catch {}
  }
  function restoreMiniRect() {
    if (!mini) return;
    let r; try { r = JSON.parse(localStorage.getItem('cr.mini.rect') || 'null'); } catch { r = null; }
    if (r) Object.assign(mini.wrap.style, r);
  }
  function restoreMini() {
    if (!mini) return;
    const { panel, kind, wrap } = mini;
    panel.classList.remove('mini');
    app.insertBefore(panel, $('#win-controls'));
    wrap.remove();
    railDock.classList.add('hidden'); railDock.innerHTML = '';
    mini = null;
    if (kind === 'terminal') doubleRaf(resizeActiveTerm);
  }

  // ---- the session rail ----
  const railEl = $('#rail'), railCards = $('#rail-cards'), railDock = $('#rail-dock');
  let railOpen = false, railTimer = null;
  const RAIL_CARDS = ['environment', 'context', 'connectors', 'outputs', 'changes', 'servers', 'tasks'];
  const RAIL_TITLES = { environment: 'Environment', context: 'Context', connectors: 'Connectors', outputs: 'Outputs', changes: 'Changes', servers: 'Servers', tasks: 'Background tasks' };
  function railHiddenSet() { try { return new Set(JSON.parse(localStorage.getItem('cr.rail.hidden') || '[]')); } catch { return new Set(); } }
  function paintRailBtn() {
    const b = $('#pane-rail-btn'); if (!b) return;
    b.classList.toggle('on', railOpen);
    const label = railOpen ? 'Hide session rail' : 'Show session rail';
    b.title = label; b.setAttribute('aria-label', label);
  }
  function openRail() {
    railOpen = true; try { localStorage.setItem('cr.rail', '1'); } catch {}
    railEl.classList.remove('hidden'); paintRailBtn(); dockMini();
    paintRail(); clearInterval(railTimer); railTimer = setInterval(paintRail, 4000);
  }
  function closeRail() {
    railOpen = false; try { localStorage.removeItem('cr.rail'); } catch {}
    railEl.classList.add('hidden'); paintRailBtn(); dockMini();
    clearInterval(railTimer); railTimer = null;
  }
  function toggleRail() { railOpen ? closeRail() : openRail(); }
  $('#rail-close').addEventListener('click', closeRail);
  $('#pane-rail-btn').addEventListener('click', toggleRail);

  function showRailCardMenu(x, y) {
    const m = $('#rail-card-menu'); m.innerHTML = '';
    const hidden = railHiddenSet();
    for (const id of RAIL_CARDS) {
      m.appendChild(item(RAIL_TITLES[id], '', !hidden.has(id), () => {
        const h = railHiddenSet();
        if (h.has(id)) h.delete(id); else h.add(id);
        try { localStorage.setItem('cr.rail.hidden', JSON.stringify([...h])); } catch {}
        m.classList.add('hidden'); paintRail();
      }));
    }
    m.classList.remove('hidden');
    if (!window.matchMedia('(max-width: 860px)').matches) {
      const r = m.getBoundingClientRect();
      m.style.left = Math.min(x, window.innerWidth - r.width - 8) + 'px'; m.style.top = Math.min(y, window.innerHeight - r.height - 8) + 'px';
    } else { m.style.left = m.style.top = ''; }
  }
  document.addEventListener('click', (e) => { if (!$('#rail-card-menu').contains(e.target)) $('#rail-card-menu').classList.add('hidden'); });

  // One card: a header (right-click or long-press to choose which cards show) and a body the
  // caller fills in. Returns null when the card is hidden, before doing any of its own work.
  async function railCard(id, fill) {
    if (railHiddenSet().has(id)) return null;
    const card = el('div', 'rail-card');
    const head = el('div', 'rail-card-head');
    head.appendChild(el('span', 'rail-card-title', RAIL_TITLES[id]));
    card.appendChild(head);
    head.addEventListener('contextmenu', (e) => { e.preventDefault(); showRailCardMenu(e.clientX, e.clientY); });
    let pressTimer = null;
    head.addEventListener('touchstart', (e) => { const t = e.touches[0]; pressTimer = setTimeout(() => { showRailCardMenu(t.clientX, t.clientY); if (navigator.vibrate) navigator.vibrate(10); }, 450); }, { passive: true });
    for (const evn of ['touchend', 'touchmove', 'touchcancel']) head.addEventListener(evn, () => clearTimeout(pressTimer), { passive: true });
    const body = el('div', 'rail-card-body');
    card.appendChild(body);
    // Desktop opens the details with Environment shown and the rest as closed rows ("Context ›"); a
    // click on the name opens one, and what was opened stays open across repaints and reloads.
    if (id !== 'environment') {
      const openSet = () => { try { return new Set(JSON.parse(localStorage.getItem('cr.rail.open') || '[]')); } catch { return new Set(); } };
      card.classList.add('rail-fold'); card.classList.toggle('open', openSet().has(id));
      const chev = el('span', 'rail-chev'); chev.innerHTML = '<svg viewBox="0 0 20 20" width="12" height="12"><path d="M8 5l5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      head.querySelector('.rail-card-title').after(chev);
      head.addEventListener('click', () => { const o = openSet(); card.classList.toggle('open'); if (card.classList.contains('open')) o.add(id); else o.delete(id); try { localStorage.setItem('cr.rail.open', JSON.stringify([...o])); } catch {} });
    }
    try { await fill(body, head); } catch (e) { body.appendChild(el('div', 'muted small', e.message || 'Could not load.')); }
    return card;
  }

  let railSeq = 0;
  async function paintRail() {
    if (!railOpen) return;
    const seq = ++railSeq;
    if (!state.current) { railCards.innerHTML = '<div class="muted small pad">Open a session to see its rail.</div>'; return; }
    const cards = [];
    cards.push(railCard('environment', async (c) => {
      const [me, git] = await Promise.all([api('/me').catch(() => null), api(`/sessions/${state.current}/git`).catch(() => null)]);
      if (seq !== railSeq) return;
      // Desktop's Environment is three rows with an icon each: the computer (and whether it can be
      // reached), the folder, the branch.
      const envRow = (svg, text, right, title) => { const r = el('div', 'rail-env-row'); const i = el('span', 'rail-env-ic'); i.innerHTML = svg; r.appendChild(i); const t = el('span', 'rail-env-t', text); if (title) t.title = title; r.appendChild(t); if (right) r.appendChild(el('span', 'rail-env-r', right)); c.appendChild(r); };
      envRow('<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2.5" y="3.5" width="15" height="10" rx="1.5"/><path d="M7 16.5h6M10 13.5v3"/></svg>', me?.host || 'This computer', me ? (me.listensEverywhere ? 'On your network' : 'This computer only') : '');
      envRow('<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M5 3.5h9.5v13H5a1.5 1.5 0 0 1-1.5-1.5V5A1.5 1.5 0 0 1 5 3.5z"/><path d="M3.5 13.5A1.5 1.5 0 0 1 5 12h9.5"/></svg>', state.cwd ? state.cwd.split(/[\\/]/).pop() : 'No folder', '', state.cwd || '');
      if (git?.git) envRow('<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="6" cy="5" r="1.8"/><circle cx="6" cy="15" r="1.8"/><circle cx="14" cy="6.5" r="1.8"/><path d="M6 6.8v6.4M14 8.3c0 3.2-8 1.6-8 4.9"/></svg>', git.branch, git.worktree ? 'Worktree' : '');
    }));
    cards.push(railCard('context', async (c, head) => {
      let data = null; try { data = await api(`/sessions/${state.current}/context`); } catch {}
      if (seq !== railSeq) return;
      const pct = data?.maxTokens ? Math.round((100 * data.totalTokens) / data.maxTokens) : null;
      head.appendChild(el('span', 'rail-card-extra muted', pct == null ? '' : pct + '%'));
      const bar = el('div', 'rail-bar'); const fill = el('i'); fill.style.width = (pct || 0) + '%'; bar.appendChild(fill); c.appendChild(bar);
      if (data?.categories?.length) {
        const dd = el('details', 'rail-detail'); dd.appendChild(el('summary', '', 'Breakdown'));
        for (const cat of data.categories) {
          const row = el('div', 'rail-row');
          row.appendChild(el('span', '', cat.name)); row.appendChild(el('span', 'muted', cat.tokens.toLocaleString()));
          dd.appendChild(row);
        }
        c.appendChild(dd);
      } else if (data?.summaryOnly) c.appendChild(el('div', 'muted small', 'The full breakdown needs a live session.'));
    }));
    cards.push(railCard('connectors', async (c, head) => {
      let r = null; try { r = await api(`/connectors?cwd=${encodeURIComponent(state.cwd || '')}&sessionId=${state.current}`); } catch {}
      if (seq !== railSeq) return;
      const list = r?.connectors || [];
      const connected = list.filter((x) => (x.status ? x.status === 'connected' : x.enabled)).length;
      head.appendChild(el('span', 'rail-card-extra muted', connected + ' connected'));
      const dd = el('details', 'rail-detail'); dd.appendChild(el('summary', '', list.length + ' connector' + (list.length === 1 ? '' : 's')));
      for (const x of list) {
        const row = el('div', 'rail-row');
        row.appendChild(el('span', '', x.name));
        row.appendChild(el('span', 'muted small', STATUS_WORD[x.status] || (x.enabled ? 'Connected' : 'Off')));
        if (x.status && x.status !== 'connected' && !x.builtin) {
          const rb = el('button', 'link-btn small', 'Reconnect'); rb.type = 'button';
          rb.addEventListener('click', async (e) => { e.stopPropagation(); rb.disabled = true; try { await api(`/sessions/${state.current}/mcp/${encodeURIComponent(x.name)}/reconnect`, { method: 'POST' }); } catch (err) { toast(err.message); } paintRail(); });
          row.appendChild(rb);
        } else if (!x.builtin) {
          row.appendChild(toggleEl(x.enabled, async (on) => { try { await api(`/connectors/${encodeURIComponent(x.name)}`, { method: 'POST', body: JSON.stringify({ enabled: on, sessionId: state.current }) }); } catch (err) { toast(err.message); } }));
        }
        dd.appendChild(row);
      }
      c.appendChild(dd);
    }));
    cards.push(railCard('outputs', async (c, head) => {
      let r = null; try { r = await api(`/sessions/${state.current}/outputs`); } catch {}
      if (seq !== railSeq) return;
      const list = r?.outputs || [];
      head.appendChild(el('span', 'rail-card-extra muted', String(list.length)));
      if (!list.length) { c.appendChild(el('div', 'muted small', 'Nothing yet.')); return; }
      for (const o of list.slice(0, 8)) {
        const row = el('button', 'rail-row rail-link'); row.type = 'button';
        row.appendChild(el('span', '', o.path.split(/[\\/]/).pop()));
        row.appendChild(el('span', 'muted small', o.via));
        row.addEventListener('click', () => openPreviewTab(o.path, o.path.split(/[\\/]/).pop()));
        c.appendChild(row);
      }
    }));
    cards.push(railCard('changes', async (c) => {
      const git = await api(`/sessions/${state.current}/git`).catch(() => null);
      if (seq !== railSeq) return;
      if (git?.git) {
        const add = git.sessionAdded ?? git.added, del = git.sessionRemoved ?? git.removed;
        const row = el('button', 'rail-row rail-link'); row.type = 'button';
        row.appendChild(el('span', 'add', '+' + Number(add || 0).toLocaleString())); row.appendChild(el('span', 'del', '−' + Number(del || 0).toLocaleString()));
        row.addEventListener('click', openChanges);
        c.appendChild(row);
      } else c.appendChild(el('div', 'muted small', 'No git folder.'));
      const chip = $('#sb-pr-state');
      if (chip && !chip.classList.contains('hidden')) {
        const b = el('button', chip.className.replace('hidden', '').trim() + ' rail-pr-btn'); b.type = 'button';
        b.innerHTML = chip.innerHTML; b.title = chip.title;
        b.addEventListener('click', (e) => { e.stopPropagation(); openRailPrMenu(b); });
        c.appendChild(b);
      }
    }));
    cards.push(railCard('servers', async (c) => {
      await loadPorts();
      if (seq !== railSeq) return;
      const shown = pvPorts.filter((p) => p.dev); // dev servers, as Desktop's card shows - not every web port on the machine
      if (!shown.length) { c.appendChild(el('div', 'muted small', 'Nothing running.')); return; }
      for (const p of shown) {
        const row = el('div', 'rail-row');
        row.appendChild(el('span', '', 'localhost:' + p.port));
        const open = el('button', 'link-btn small', 'Open'); open.type = 'button';
        open.addEventListener('click', async () => { await openPreview(); go(pv.active || addTab(), { kind: 'server', port: p.port, path: '/' }); });
        row.appendChild(open);
        const stopBtn = el('button', 'link-btn small danger rail-stop', 'Stop'); stopBtn.type = 'button'; stopBtn.title = 'Stop this server and what it started';
        stopBtn.addEventListener('click', () => stopServer(p, row));
        row.appendChild(stopBtn);
        c.appendChild(row);
      }
    }));
    cards.push(railCard('tasks', async (c, head) => {
      const running = state.tasks.filter((t) => t.status === 'running');
      head.appendChild(el('span', 'rail-card-extra muted', String(running.length)));
      const row = el('button', 'rail-row rail-link', running.length ? running.length + ' task' + (running.length === 1 ? '' : 's') + ' running' : 'None running');
      row.type = 'button';
      row.addEventListener('click', () => { if (window.openTasksPane) window.openTasksPane(); else $('#tasks-bar')?.click(); });
      c.appendChild(row);
    }));
    if (seq !== railSeq) return;
    // The first paint puts each section in as soon as it has loaded (Environment comes back at once,
    // the servers list can take seconds, and the rail stood empty until the slowest); a repaint swaps
    // them all at once so nothing jumps.
    if (!railCards.querySelector('.rail-card')) {
      railCards.innerHTML = '';
      const slots = cards.map(() => railCards.appendChild(el('div', 'rail-slot')));
      await Promise.all(cards.map((pr, i) => pr.then((card) => { if (seq === railSeq && card) slots[i].replaceWith(card); else slots[i].remove(); })));
      return;
    }
    const done = await Promise.all(cards); if (seq !== railSeq) return;
    railCards.innerHTML = ''; for (const card of done) if (card) railCards.appendChild(card);
  }
  // The rail's Changes card reuses the existing PR menu logic (renderPrMenu, below), just
  // drawn into a popover of its own so it is not fighting the session bar's for position.
  function openRailPrMenu(btn) {
    const m = $('#rail-pr-menu'); renderPrMenu(m);
    const r = btn.getBoundingClientRect();
    m.style.position = 'fixed'; m.style.bottom = 'auto'; m.style.insetInlineStart = 'auto';
    m.classList.remove('hidden');
    const mr = m.getBoundingClientRect();
    m.style.left = Math.min(r.left, window.innerWidth - mr.width - 8) + 'px';
    m.style.top = Math.min(r.bottom + 6, window.innerHeight - mr.height - 8) + 'px';
    const close = (e) => { if (!m.contains(e.target)) { m.classList.add('hidden'); document.removeEventListener('click', close); } };
    setTimeout(() => document.addEventListener('click', close));
  }

  // ---- split view: a second session beside the current one, as an embedded copy of the
  // page itself (same origin, same token in localStorage) rather than a second render path. ----
  const splitPane = $('#split-pane'), splitFrame = $('#split-frame');
  function splitKey() { return 'cr.split.' + (state.current || ''); }
  function openSplit(id) {
    if (embedded || !state.current || id === state.current) return;
    splitFrame.src = location.origin + '/?embed=1#/s/' + id;
    $('#split-title').textContent = state.sessions.find((x) => x.id === id)?.title || 'Session';
    splitPane.classList.remove('hidden'); app.classList.add('split-open'); focusSplit('right');
    try { localStorage.setItem(splitKey(), id); } catch {}
  }
  function closeSplit() {
    splitPane.classList.add('hidden'); app.classList.remove('split-open', 'split-focus-left');
    splitFrame.src = ''; try { localStorage.removeItem(splitKey()); } catch {}
  }
  function focusSplit(side) { app.classList.toggle('split-focus-left', side === 'left'); }
  $('#split-close').addEventListener('click', closeSplit);
  $('.main')?.addEventListener('click', () => { if (app.classList.contains('split-open')) focusSplit('right'); });
  splitPane.addEventListener('click', () => focusSplit('left'));
  // Restores the side open the last time this session was: Desktop remembers split view too.
  function restoreSplit() {
    if (embedded) return;
    let id = null; try { id = localStorage.getItem(splitKey()); } catch {}
    if (id && state.sessions.some((x) => x.id === id)) openSplit(id); else closeSplit();
  }

  // Desktop's Browser pane: a tab per page, each keeping its place while another is
  // looked at. A dev server is shown from a port of our own, at its root, so its router
  // sees the paths it was built for and its sign-in sticks; a page or a PDF Claude wrote
  // is shown with its CSS and pictures beside it. Where those ports cannot be reached -
  // the app behind https on one port - /preview/<port>/ and a sandboxed copy stand in.
  const pvPanel = $('#preview-panel'), pvNote = $('#pv-note'), pvAddr = $('#pv-addr'), pvTabsEl = $('#pv-tabs'), pvStage = $('#pv-stage');
  let previewOpen = false, pvPorts = [], pvAll = false, pvFrameSeq = 0;
  const pv = { key: '', files: 0, roots: null, tabs: [], active: null, seq: 0, cwd: null, old: false, grantError: '' };
  const originUrl = (port) => { const u = new URL(location.href); u.port = String(port); return u.origin; };
  const fileUrlPath = (p) => '/' + String(p).replace(/\\/g, '/').split('/').filter(Boolean).map(encodeURIComponent).join('/');
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  // An iPhone draws the first page of a PDF inside a page and nothing after it; its own viewer shows them all.
  const pdfOutside = (t) => isIOS && t.kind === 'file' && /\.pdf$/i.test(t.file || '');
  const tabAddr = (t) => t.kind === 'server' ? 'localhost:' + t.port + (t.path || '/') : t.kind === 'file' ? t.file : t.kind === 'web' ? t.url || '' : '';
  const tabTitle = (t) => t.title || (t.kind === 'server' ? 'localhost:' + t.port : t.kind === 'file' ? baseName(t.file) : t.kind === 'web' ? rvHost(t.url) : 'New tab');
  const specOf = (t) => ({ kind: t.kind, port: t.port, path: t.path, file: t.file, url: t.url });

  async function grant() {
    try {
      const r = await api('/preview/grant');
      pv.key = r.key || ''; pv.files = r.files || 0;
      // A server started before the Browser answers without a key and has no files to show:
      // the page is new (static files are read fresh) while the process still runs old code.
      pv.old = !r.key; pv.grantError = '';
    } catch (e) { pv.grantError = e.message; throw e; }
    if (pv.roots === null) pv.roots = await canReach(pv.files);
  }
  // Another port of this host answers only when nothing stands in front of the app (plain
  // http, no tunnel), and it only counts when the cookie arrived with the question.
  async function canReach(port) {
    if (!port || location.protocol !== 'http:') return false;
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 2500);
    try { const r = await fetch(originUrl(port) + '/__claude-anywhere/ping', { credentials: 'include', signal: ctl.signal }); return !!(await r.json()).key; }
    catch { return false; } finally { clearTimeout(timer); }
  }
  // Kept under the project the tabs belong to, not whichever is in front this moment: a
  // page still reporting in while another project comes forward must not land in its list.
  const pvProject = () => (pv.cwd ?? state.cwd) || 'any';
  const pvKey = () => 'cr.browser.' + pvProject();
  function pvSave() {
    const kept = pv.tabs.filter((t) => t.kind !== 'blank');
    try { localStorage.setItem(pvKey(), JSON.stringify({ active: kept.indexOf(pv.active), tabs: kept.map((t) => ({ ...specOf(t), title: t.title, target: t.rt?.id })) })); } catch {}
  }
  function pvRestore() {
    try {
      const s = JSON.parse(localStorage.getItem(pvKey()) || 'null');
      if (s?.tabs?.length) return s;
      // What the one-page preview remembered, before there were tabs.
      const old = JSON.parse(localStorage.getItem('cr.preview.' + pvProject()) || 'null');
      if (old?.port) return { active: 0, tabs: [{ kind: 'server', port: old.port, path: old.path || '/' }] };
    } catch {}
    return null;
  }
  let noteTimer = null;
  function note(text) { pvNote.textContent = text; pvNote.classList.remove('hidden'); clearTimeout(noteTimer); noteTimer = setTimeout(() => pvNote.classList.add('hidden'), 6000); }

  async function openPreview({ auto = true } = {}) { closeArtifacts();
    if (mini?.kind === 'preview') restoreMini();
    if (tasksOpen) closeTasks();
    if (changesOpen) closeChanges();
    if (filesOpen) closeFiles();
    if (btwOpen) closeBtwPanel();
    if (terminalOpen) closeTerminal();
    previewOpen = true; pvPanel.classList.remove('hidden', 'mini'); app.classList.add('panel-open');
    // The frames cannot send our token, so the server hands out a cookie of their own first.
    try { await grant(); } catch (e) { note(e.message); }
    await rvCheck();
    if (pv.cwd === (state.cwd || '') && pv.tabs.length) activate(pv.active || pv.tabs[0]); else await showProject(auto);
    if (pv.active?.kind === 'blank' && !isPhone() && document.activeElement !== pvAddr) pvAddr.focus();
  }
  // Each project keeps its own tabs, and the pane shows the project in front - following it
  // when another session's comes forward, since the pane can open before a session loading
  // in the background has said which project it is.
  async function showProject(auto = true) {
    for (const t of pv.tabs) t.frame?.remove();
    pv.tabs = []; pv.active = null; pv.cwd = state.cwd || '';
    paintTabs(); paintBar(); // the last project's tabs go now, not after the servers are counted
    const saved = pvRestore();
    if (saved) {
      for (const s of saved.tabs) { const t = addTab(); go(t, s, { show: false }); if (s.title) t.title = s.title; if (s.target && pv.real) { t.rt = { id: s.target }; t.rtWant = false; } }
      return activate(pv.tabs[Math.min(Math.max(saved.active, 0), pv.tabs.length - 1)]);
    }
    if (!auto) return;
    // Nothing open before: the likeliest dev server, never a guess - with none, a start page.
    // Chosen before the tab is shown, or the start page takes the focus and the bar stays empty.
    await loadPorts();
    if (pv.cwd !== (state.cwd || '') || pv.tabs.length) return; // the project moved on meanwhile
    const pick = (pvPorts.find((x) => x.dev) || pvPorts.find((x) => x.serves))?.port;
    const t = addTab();
    if (pick) go(t, { kind: 'server', port: pick, path: '/' }, { show: false });
    activate(t);
  }
  function pvFollow() { if (previewOpen && pv.cwd !== (state.cwd || '')) showProject(); }
  function closePreview() {
    if (mini?.kind === 'preview') restoreMini();
    previewOpen = false; pvPanel.classList.add('hidden'); app.classList.remove('panel-open', 'pv-expanded');
    // Closed, a page stops: no hot-reload socket or timers running behind the chat.
    for (const t of pv.tabs) { t.frame?.remove(); t.frame = null; }
  }
  $('#pv-close').addEventListener('click', closePreview);
  $('#pv-min').addEventListener('click', () => (mini?.kind === 'preview' ? restoreMini() : minimizePane(pvPanel, 'preview')));

  // A tab opens next to the one in front, like a browser's.
  function addTab() {
    const t = { id: ++pv.seq, kind: 'blank', title: '', frame: null, hist: [], at: -1, root: undefined, origin: 0, bridged: false };
    const i = pv.active ? pv.tabs.indexOf(pv.active) + 1 : pv.tabs.length;
    pv.tabs.splice(i, 0, t);
    return t;
  }
  function activate(t) {
    if (!t) return;
    pv.active = t;
    for (const x of pv.tabs) x.frame?.classList.toggle('hidden', x !== t);
    const start = pvStage.querySelector('.pv-start');
    if (t.kind === 'blank') showStart(); else { start?.classList.add('hidden'); if (!t.frame && !t.loading) t.loading = load(t).finally(() => { t.loading = null; }); }
    t.frame?._rv?.front();
    paintTabs(); paintBar(); pvSave();
  }
  function closeTab(t) {
    const i = pv.tabs.indexOf(t); if (i < 0) return;
    pv.tabs.splice(i, 1); t.frame?.remove(); t.frame = null; rvClose(t);
    if (pv.active === t) { pv.active = null; activate(pv.tabs[i] || pv.tabs[i - 1] || addTab()); }
    else paintTabs();
    pvSave();
  }
  // Somewhere new, from the bar, a menu or the chat. A fresh frame each time: pointing the
  // old one elsewhere would add a step to the window's own history, and the phone's back
  // gesture would walk through the page instead of leaving it.
  function go(t, spec, { push = true, show = true } = {}) {
    if (t.kind !== spec.kind || t.port !== spec.port) { t.root = undefined; t.origin = 0; }
    t.kind = spec.kind; t.port = spec.port; t.path = spec.kind === 'server' ? spec.path || '/' : undefined; t.file = spec.file; t.url = spec.kind === 'web' ? spec.url : undefined; t.title = ''; t.bridged = false;
    if (push) { t.hist = t.hist.slice(0, t.at + 1); t.hist.push({ addr: tabAddr(t), spec: specOf(t), frame: 0, seen: false }); t.at = t.hist.length - 1; }
    if (pv.real && t.frame?._rv) t.frame._rv.goto(); else { t.frame?.remove(); t.frame = null; if (pv.real) t.rtWant = true; }
    if (show && t === pv.active && previewOpen) activate(t);
    else if (show) paintTabs();
    pvSave();
  }
  function tabSrc(t) {
    if (t.kind === 'server') return t.root ? originUrl(t.origin) + (t.path || '/') : '/preview/' + t.port + (t.path || '/');
    const u = fileUrlPath(t.file);
    return pv.roots ? originUrl(pv.files) + u : '/files/' + pv.key + u;
  }
  async function load(t) {
    if (pv.real || t.kind === 'web') return rvLoad(t);
    // A loop, not an if: the bar can point the tab at another server while this asks.
    while (t.kind === 'server' && t.root === undefined) {
      t.root = false;
      if (pv.roots) { try { const port = t.port, r = await api('/preview/origin?port=' + port); if (t.port === port && t.root === false) { t.origin = r.port || 0; t.root = !!t.origin; } } catch {} }
    }
    if (!previewOpen || !pv.tabs.includes(t) || t.frame || t.kind === 'blank') return;
    let f;
    if (t.kind === 'file' && !pv.key) f = keylessCard(t);
    else if (pdfOutside(t)) {
      f = el('div', 'pv-card');
      f.appendChild(el('div', null, 'An iPhone shows only the first page of a PDF inside a page, so it opens in its own viewer.'));
      const b = el('button', 'btn btn-ghost', 'Open ' + baseName(t.file)); b.type = 'button';
      b.addEventListener('click', () => openExternal(outsideUrl(t))); f.appendChild(b);
    } else {
      f = el('iframe', 'pv-frame'); f.title = tabTitle(t);
      f.setAttribute('allow', 'clipboard-read; clipboard-write; fullscreen');
      f.src = tabSrc(t);
    }
    f._id = ++pvFrameSeq; t.frame = f;
    const cur = t.hist[t.at]; if (cur) { cur.frame = f._id; cur.seen = false; }
    f.classList.toggle('hidden', t !== pv.active);
    pvStage.appendChild(f);
  }
  const tell = (t, cmd) => { try { t.frame.contentWindow.postMessage({ caBrowser: 1, cmd }, '*'); } catch {} };

  // What the page says from inside: where it is now and what it is called. The frame is
  // another origin, so this is the only way to know - and the tab keeps its own list of
  // steps, so Back never walks out of the page and into the app's history.
  window.addEventListener('message', (e) => {
    const m = e.data;
    if (!m || m.caBrowser !== 1 || m.t !== 'nav') return;
    const t = pv.tabs.find((x) => x.frame && x.frame.contentWindow === e.source);
    if (!t) return;
    t.bridged = true;
    t.title = String(m.title || '').slice(0, 200);
    let u; try { u = new URL(m.href); } catch { return; }
    if (t.kind === 'server') { const p = /^\/preview\/\d+(\/.*)?$/.exec(u.pathname); t.path = (p ? p[1] || '/' : u.pathname) + u.search + u.hash; }
    else if (t.kind === 'file') {
      try { let p = decodeURIComponent(u.pathname.replace(/^\/files\/[^/]+/, '')); if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1).replace(/\//g, '\\'); t.file = p; } catch {}
    }
    const here = tabAddr(t), id = t.frame._id, cur = t.hist[t.at], prev = t.hist[t.at - 1], next = t.hist[t.at + 1];
    const how = m.how === 'title' && cur && cur.addr !== here ? 'pop' : m.how;
    if (how === 'title' || (cur && cur.addr === here)) { if (cur) { cur.seen = true; cur.frame = id; } }
    else if (cur && cur.frame === id && (!cur.seen || how === 'replace')) { cur.addr = here; cur.spec = specOf(t); cur.seen = true; }
    else if (prev && prev.frame === id && prev.addr === here) t.at--;
    else if (next && next.frame === id && next.addr === here) t.at++;
    else { t.hist = t.hist.slice(0, t.at + 1); t.hist.push({ addr: here, spec: specOf(t), frame: id, seen: true }); t.at = t.hist.length - 1; }
    if (t.frame.title !== undefined) t.frame.title = tabTitle(t);
    paintTabs(); if (t === pv.active) paintBar(); pvSave();
  });

  const PV_GLOBE = '<svg viewBox="0 0 20 20" width="16" height="16"><circle cx="10" cy="10" r="7" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M3 10h14M10 3a11 11 0 0 1 0 14M10 3a11 11 0 0 0 0 14" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>';
  function paintTabs() {
    pvTabsEl.innerHTML = '';
    for (const t of pv.tabs) {
      const b = el('div', 'pv-tab' + (t === pv.active ? ' on' : ''));
      b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(t === pv.active)); b.title = tabAddr(t) || tabTitle(t);
      const fav = el('span', 'pv-fav' + (t.pageLoading ? ' loading' : '')); fav.innerHTML = PV_GLOBE; b.appendChild(fav);
      const name = el('span', 'pv-tab-name', tabTitle(t)); name.dir = 'auto'; b.appendChild(name);
      const x = el('button', 'pv-tab-x'); x.type = 'button'; x.title = 'Close tab'; x.setAttribute('aria-label', 'Close tab');
      x.innerHTML = '<svg viewBox="0 0 20 20" width="11" height="11"><path d="M5 5l10 10M15 5L5 15" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
      x.addEventListener('click', (e) => { e.stopPropagation(); closeTab(t); });
      b.appendChild(x);
      b.addEventListener('click', () => { if (pv.active !== t) activate(t); });
      b.addEventListener('auxclick', (e) => { if (e.button === 1) { e.preventDefault(); closeTab(t); } });
      pvTabsEl.appendChild(b);
    }
    const on = pvTabsEl.querySelector('.pv-tab.on');
    if (on) {
      const l = on.offsetLeft, r = l + on.offsetWidth;
      if (l < pvTabsEl.scrollLeft) pvTabsEl.scrollLeft = l - 8;
      else if (r > pvTabsEl.scrollLeft + pvTabsEl.clientWidth) pvTabsEl.scrollLeft = r - pvTabsEl.clientWidth + 8;
    }
  }
  function paintBar() {
    const t = pv.active;
    if (document.activeElement !== pvAddr) {
      pvAddr.value = t ? tabAddr(t) : '';
      // A file's name is at the end of its path, which is the part worth seeing.
      pvAddr.scrollLeft = t?.kind === 'file' ? pvAddr.scrollWidth : 0;
    }
    $('#pv-back').disabled = !(t && t.at > 0);
    $('#pv-fwd').disabled = !(t && t.at < t.hist.length - 1);
    $('#pv-home').disabled = !(t && t.kind === 'server');
    $('#pv-reload').disabled = !(t && t.kind !== 'blank');
    $('#pv-open').disabled = !(t && t.kind !== 'blank' && outsideUrl(t));
    rvPaint(t); pvStage.dataset.vp = !pv.real && t?.vp ? t.vp : '';
  }
  // A new tab starts here: what this computer is serving, one click away.
  function showStart() {
    let s = pvStage.querySelector('.pv-start');
    if (!s) { s = el('div', 'pv-start'); pvStage.appendChild(s); }
    s.classList.remove('hidden'); s.innerHTML = '';
    const em = el('div', 'pv-empty'); const gl = el('div', 'pv-empty-globe'); gl.innerHTML = PV_GLOBE.replace(/16/g, '28'); em.appendChild(gl);
    em.appendChild(el('div', 'pv-empty-title', 'Browse the web')); em.appendChild(el('div', 'pv-empty-sub', 'Type a URL to open a site.')); s.appendChild(em);
    const list = el('div', 'pv-start-list'); s.appendChild(list);
    loadPorts().then(() => {
      if (pv.active?.kind !== 'blank') return;
      list.innerHTML = '';
      const shown = pvPorts.filter((p) => p.serves);
      for (const p of shown) {
        const b = el('button', 'pv-start-item'); b.type = 'button';
        b.appendChild(el('span', 'pv-start-port', 'localhost:' + p.port));
        b.appendChild(el('span', 'muted small', [p.title, p.label].filter(Boolean).join(' · ') || p.process || ''));
        b.addEventListener('click', () => go(pv.active, { kind: 'server', port: p.port, path: '/' }));
        list.appendChild(b);
      }
    });
  }

  async function loadPorts() {
    try { const r = await api('/preview/ports'); pvPorts = r.ports || []; }
    catch (e) { pvPorts = []; note(e.message); }
  }
  // What someone types in an address bar: a port, a localhost address, a path on the page in
  // front, a file of the project's, or a web address - which opens in the real browser, since
  // most sites refuse to be shown inside another page.
  function parseAddr(text) {
    let s = String(text || '').trim();
    if (!s) return null;
    const cur = pv.active;
    const port = (n) => (Number.isInteger(n) && n > 0 && n < 65536 ? n : 0);
    if (/^\d{1,5}$/.test(s)) return port(Number(s)) ? { kind: 'server', port: Number(s), path: '/' } : null;
    if (/^file:\/\//i.test(s)) { try { let p = decodeURIComponent(new URL(s).pathname); if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1).replace(/\//g, '\\'); return { kind: 'file', file: p }; } catch { return null; } }
    if (/^[A-Za-z]:[\\/]/.test(s)) return { kind: 'file', file: s.replace(/\//g, '\\') };
    if (s.startsWith('/')) return cur?.kind === 'server' ? { kind: 'server', port: cur.port, path: s } : { kind: 'file', file: s };
    if (/^[^\s\\/:]+\.(html?|pdf)$/i.test(s) || (/[\\/]/.test(s) && /\.(html?|pdf|svg)$/i.test(s) && !/^[\w-]+(\.[\w-]+)+\//.test(s) && !/:\/\//.test(s))) return state.cwd ? { kind: 'file', file: absPath(s) } : null;
    const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(s);
    if (scheme && !/^https?$/i.test(scheme[1])) return null;
    const bare = s.replace(/^https?:\/\//i, '');
    let m = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::(\d+))?(\/.*)?$/i.exec(bare);
    if (m) { const p = port(Number(m[1] || cur?.port || 80)); return p ? { kind: 'server', port: p, path: m[2] || '/' } : null; }
    m = /^(\d{1,5})(\/.*)$/.exec(bare); // "5173/settings"
    if (m) return port(Number(m[1])) ? { kind: 'server', port: Number(m[1]), path: m[2] } : null;
    if (/^[\w-]+(\.[\w-]+)+(:\d+)?([/?#]\S*)?$/.test(bare)) return { kind: 'web', url: scheme ? s : 'https://' + s };
    return null;
  }
  function submitAddr() {
    const a = parseAddr(pvAddr.value);
    if (!a) { note('Type a port like 5173, a localhost address, a file path, or a web address.'); return; }
    pvAddr.blur();
    if (a.kind === 'web' && !pv.real) { openExternal(a.url); note('Opened ' + a.url.replace(/^https?:\/\//, '') + ' in your browser.'); paintBar(); return; }
    let t = pv.active;
    if (!t) { t = addTab(); activate(t); }
    go(t, a);
  }
  pvAddr.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitAddr(); } if (e.key === 'Escape') { pvAddr.blur(); paintBar(); } });
  pvAddr.addEventListener('focus', () => pvAddr.select());
  pvAddr.addEventListener('blur', () => setTimeout(paintBar));

  // Back and forward inside the page are the page's own (its router keeps its state);
  // a step that belongs to an earlier frame is loaded again instead.
  function step(dir) {
    const t = pv.active; if (!t) return;
    if (pv.real && t.frame?._rv) return t.frame._rv.step(dir);
    const to = t.hist[t.at + dir]; if (!to) return;
    if (t.bridged && t.frame && to.frame === t.frame._id) return tell(t, dir < 0 ? 'back' : 'forward');
    t.at += dir; go(t, to.spec, { push: false });
  }
  $('#pv-back').addEventListener('click', () => step(-1));
  $('#pv-fwd').addEventListener('click', () => step(1));
  $('#pv-home').addEventListener('click', () => { const t = pv.active; if (t?.kind === 'server') go(t, { kind: 'server', port: t.port, path: '/' }); });
  $('#pv-reload').addEventListener('click', async () => {
    const t = pv.active; if (!t || t.kind === 'blank') return;
    if (pv.real && t.frame?._rv) return t.frame._rv.reload();
    loadPorts();
    // A restarted server has forgotten the key the frames ride on: ask for one first, or the
    // page reloads into "Open this from the app first".
    try { await grant(); } catch {}
    if (t.bridged) tell(t, 'reload'); else go(t, specOf(t), { push: false });
  });
  // Only a tab asked for empty takes the typing; a blank tab passed through on the way to a
  // page must not, or the bar keeps the focus and never shows where the page went.
  $('#pv-new').addEventListener('click', () => { activate(addTab()); if (!isPhone()) pvAddr.focus(); });
  // Outside the app: a browser that was never handed the cookie gets it on the way in.
  function outsideUrl(t) {
    if (t.kind === 'web') return t.url || '';
    const enter = (port, to) => originUrl(port) + '/__claude-anywhere/enter?key=' + encodeURIComponent(pv.key) + '&to=' + encodeURIComponent(to);
    if (t.kind === 'server') return t.root ? enter(t.origin, t.path || '/') : location.origin + '/preview/' + t.port + (t.path || '/');
    if (t.kind === 'file' && !pv.key) return ''; // no key, no file: see keylessCard
    if (t.kind === 'file') return pv.roots ? enter(pv.files, fileUrlPath(t.file)) : location.origin + '/files/' + pv.key + fileUrlPath(t.file);
    return '';
  }
  $('#pv-open').addEventListener('click', () => { const t = pv.active; const u = t && t.kind !== 'blank' ? outsideUrl(t) : ''; if (u) openExternal(u); });
  // A file tab without a key would load /files//… and the frame would say only "Cannot GET".
  // Either the server that sent this page is older than it - the update bar's "A new version
  // is ready" - or the key could not be fetched. The tab says which, with the way out.
  function keylessCard(t) {
    const f = el('div', 'pv-card');
    const note = el('div', 'muted small');
    if (pv.old) {
      const host = state.host && state.host !== 'this machine' ? '“' + state.host + '”' : 'this computer';
      f.appendChild(el('div', null, 'The server on ' + host + ' is older than this page, so it cannot open files in the Browser yet. Restart it, then open the file again.'));
      const b = el('button', 'btn btn-ghost', 'Restart server'); b.type = 'button';
      b.addEventListener('click', async () => {
        b.disabled = true;
        try {
          const r = await api('/restart', { method: 'POST', body: JSON.stringify({}) });
          note.textContent = r.queued ? 'Claude is working. The server restarts by itself the moment this turn ends, and the window reloads.' : 'Restarting…';
          await waitForServer(() => location.reload());
        } catch (e) { b.disabled = false; note.textContent = e.message; }
      });
      f.appendChild(b);
    } else {
      f.appendChild(el('div', null, 'This file could not be opened here' + (pv.grantError ? ': ' + pv.grantError : '.')));
      const b = el('button', 'btn btn-ghost', 'Try again'); b.type = 'button';
      b.addEventListener('click', async () => { try { await grant(); } catch {} go(t, specOf(t), { push: false }); });
      f.appendChild(b);
    }
    f.appendChild(note);
    return f;
  }
  menuFor('#pv-servers', '#pv-port-menu', (m) => {
    m.innerHTML = '';
    const shown = pvAll ? pvPorts : pvPorts.filter((p) => p.serves);
    if (!shown.length) { m.appendChild(el('div', 'muted small pad', pvAll ? 'Nothing is listening.' : 'Nothing is serving a page.')); }
    let group = '';
    const t = pv.active;
    for (const p of shown) {
      const kind = p.dev ? 'Servers for your projects' : p.serves ? 'Other pages on this computer' : 'Listening, but not a web server';
      if (kind !== group) { group = kind; m.appendChild(el('div', 'menu-title', kind)); }
      // The page's own title says far more than the name of the process behind the socket.
      const desc = [p.title, p.label].filter(Boolean).join(' · ') || p.process || '';
      m.appendChild(item('localhost:' + p.port, desc, t?.kind === 'server' && p.port === t.port, () => { m.classList.add('hidden'); go(pv.active || (activate(addTab()), pv.active), { kind: 'server', port: p.port, path: '/' }); }));
    }
    m.appendChild(el('div', 'menu-sep'));
    m.appendChild(item(pvAll ? 'Only what serves a page' : 'Show everything listening', '', false, () => { pvAll = !pvAll; $('#pv-servers').click(); $('#pv-servers').click(); }));
    // The app's own window onto localhost:<port>, for when that is what is wanted.
    if (t?.kind === 'server') m.appendChild(item('Open localhost:' + t.port + ' outside the app', 'The dev server itself, in your browser on this computer', false, () => { m.classList.add('hidden'); openExternal('http://localhost:' + t.port + (t.path || '/')); }));
  });
  // Loaded before the first click, so a list of servers is there when the menu opens.
  $('#pv-servers').addEventListener('pointerdown', () => { if (!pvPorts.length) loadPorts(); });

  // A page or a PDF from the chat or the Files panel opens in a tab of its own - or the tab
  // it already has, loaded again, since Claude has usually just rewritten it. An iPhone
  // shows a PDF in its own viewer instead.
  async function openFileInBrowser(file) {
    if (/^[A-Za-z]:/.test(file)) file = file.replace(/\//g, '\\'); // one spelling, so the same file finds its tab
    if (isIOS && /\.pdf$/i.test(file)) {
      const t = { kind: 'file', file };
      // Safari lets a page open a window only while the tap is still being handled.
      const w = window.__TAURI__?.opener?.openUrl ? null : window.open('about:blank', '_blank');
      try { await grant(); } catch {}
      if (w) w.location.href = outsideUrl(t); else openExternal(outsideUrl(t));
      return;
    }
    if (!previewOpen) await openPreview({ auto: false });
    const had = pv.tabs.find((t) => t.kind === 'file' && t.file.toLowerCase() === file.toLowerCase());
    if (had) { if (pv.active !== had) activate(had); go(had, specOf(had), { push: false }); return; }
    const t = pv.active?.kind === 'blank' ? pv.active : addTab();
    go(t, { kind: 'file', file }, { show: false });
    activate(t);
  }

  // ---------- browser: a real Chrome on the computer, streamed into the pane ----------
  // Where the computer that runs the server has Chrome or Edge, a tab of the pane is a tab of
  // that browser (lib/browser.mjs): its pictures come down a websocket and the pointer, wheel
  // and keys go back up, so any site opens here - from a phone too, where an iframe of
  // localhost would mean the phone's own localhost - and Claude's preview_* tools act on the
  // very tab the person is looking at. Without one, the pane stays the iframe above.
  pv.real = false;
  let rvChecked = null;
  const rvCoarse = window.matchMedia('(pointer: coarse)').matches;
  function rvCheck() {
    if (!rvChecked) rvChecked = api('/browser/status').then((r) => { pv.real = !!r.available; }).catch(() => { rvChecked = null; });
    return rvChecked.then(() => { pvPanel.classList.toggle('rv-on', pv.real); return pv.real; });
  }
  const rvHost = (u) => { try { return new URL(u).host; } catch { return u || ''; } };
  // What the browser says the tab is now, in the pane's own terms; a blank page says nothing.
  function rvApply(t, spec, title) {
    if (!spec || spec.kind === 'blank') return;
    if (t.kind !== spec.kind || t.port !== spec.port) { t.root = undefined; t.origin = 0; }
    t.kind = spec.kind; t.port = spec.port; t.path = spec.kind === 'server' ? spec.path || '/' : undefined; t.file = spec.file; t.url = spec.kind === 'web' ? spec.url : undefined;
    if (title !== undefined) t.title = /^(https?|about|data):/.test(title) ? '' : String(title || '').slice(0, 200);
  }
  function rvLoad(t) {
    if (!previewOpen || !pv.tabs.includes(t) || t.frame || t.kind === 'blank') return;
    let f;
    if (!pv.real) {
      // A web tab kept from when this computer had a browser to show it in.
      f = el('div', 'pv-card');
      f.appendChild(el('div', null, 'Web pages open in the Browser only when the computer running claude-anywhere has Chrome or Edge.'));
      const b = el('button', 'btn btn-ghost', 'Open in your browser'); b.type = 'button';
      b.addEventListener('click', () => openExternal(t.url)); f.appendChild(b);
    } else { f = el('div', 'pv-frame rv'); f._rv = rvView(t, f); }
    f._id = ++pvFrameSeq; t.frame = f;
    f.classList.toggle('hidden', t !== pv.active);
    pvStage.appendChild(f);
  }
  const BTN = ['left', 'middle', 'right', 'back', 'forward'];
  const rvMods = (e) => (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
  function rvView(t, f) {
    const img = el('img', 'rv-img'); img.alt = ''; img.draggable = false;
    const wait = el('div', 'rv-wait', 'Opening…');
    const kbd = el('textarea', 'rv-kbd');
    for (const [k, v] of [['autocapitalize', 'off'], ['autocomplete', 'off'], ['autocorrect', 'off'], ['spellcheck', 'false'], ['aria-label', 'Type into the page'], ['enterkeyhint', 'go']]) kbd.setAttribute(k, v);
    f.append(img, wait, kbd);
    let vp = { width: 0, height: 0 }, closed = false, shown = false, composing = false, url = '';
    const q = new URLSearchParams({ token: state.token || '', session: state.current || '', tab: t.rt?.id || '' });
    const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/browser/ws?' + q);
    ws.binaryType = 'blob';
    const send = (m) => { if (ws.readyState === 1) ws.send(JSON.stringify(m)); };
    const sendSize = () => {
      const w = f.clientWidth, h = f.clientHeight;
      if (!w || !h) { if (shown) { shown = false; send({ t: 'hide' }); } return; }
      shown = true;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      send({ t: 'size', w, h, dpr, mobile: rvCoarse, pw: Math.round(w * dpr), ph: Math.round(h * dpr) });
    };
    const ro = new ResizeObserver(() => sendSize()); ro.observe(f);
    ws.onmessage = (e) => {
      if (typeof e.data !== 'string') {
        // The previous picture's URL goes once the next one is on screen, not before: freed
        // early, the pane flashes empty between frames.
        const next = URL.createObjectURL(e.data), prev = img.src;
        img.onload = () => { if (prev.startsWith('blob:')) URL.revokeObjectURL(prev); };
        img.src = next; f.classList.add('live');
        return;
      }
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === 'tab') {
        t.rt = { id: m.id };
        if ((m.fresh || t.rtWant) && t.kind !== 'blank') send({ t: 'goto', spec: specOf(t) });
        t.rtWant = false;
        if (t === pv.active) send({ t: 'front' });
        sendSize(); pvSave();
      } else if (m.t === 'state') {
        url = m.url;
        rvApply(t, m.spec, m.title);
        const keep = (m.entries || []).map((x, i) => ({ ...x, i })).filter((x) => x.spec.kind !== 'blank');
        if (keep.length) {
          t.hist = keep.map((x) => ({ addr: x.spec.kind === 'web' ? x.url : x.spec.kind === 'server' ? 'localhost:' + x.spec.port + (x.spec.path || '/') : x.spec.file || '', spec: x.spec }));
          const at = keep.findIndex((x) => x.i === m.index); t.at = at < 0 ? keep.length - 1 : at;
        }
        t.pageLoading = !!m.loading;
        paintTabs(); if (t === pv.active) paintBar(); pvSave();
      } else if (m.t === 'viewport') {
        vp = m; f.classList.toggle('emu', !!m.emu); t.emu = m.emu; if (!m.emu) t.vpName = ''; if (t === pv.active) rvPaint(t);
      } else if (m.t === 'newtab') {
        // A page that opens a window (target=_blank, window.open) gets a tab of the pane.
        if (pv.tabs.some((x) => x.rt?.id === m.id)) return;
        const nt = addTab(); nt.rt = { id: m.id }; nt.rtWant = false; rvApply(nt, { kind: 'web', url: m.url || 'about:blank' }, '');
        activate(nt);
      } else if (m.t === 'gone') { closed = true; if (pv.tabs.includes(t)) { t.rt = null; closeTab(t); } }
      else if (m.t === 'closed') { t.rt = null; t.rtWant = true; }
      else if (m.t === 'note') note(m.text);
      else if (m.t === 'error') { wait.textContent = m.text; }
      else if (m.t === 'editable') { if (m.on && rvCoarse && document.activeElement !== kbd) kbd.focus({ preventScroll: true }); }
      else if (m.t === 'copied') { if (m.text) navigator.clipboard?.writeText(m.text).catch(() => {}); }
    };
    // The server restarted, or the browser closed under the tab: a new view of it, or of a
    // fresh tab at the same address when the old one is gone.
    ws.onclose = () => { if (closed) return; closed = true; ro.disconnect(); setTimeout(() => { if (t.frame !== f) return; f.remove(); if (t.frame === f) t.frame = null; if (t === pv.active && previewOpen) activate(t); }, 800); };

    // Where on the page a point of the pane is: the picture is the page's viewport scaled to
    // fit (letterboxed when Claude or the phone toggle sets a size of its own).
    const pt = (e) => {
      const r = f.getBoundingClientRect(), W = vp.width || r.width, H = vp.height || r.height;
      const s = Math.min(r.width / W, r.height / H) || 1;
      return { x: Math.round((e.clientX - r.left - (r.width - W * s) / 2) / s), y: Math.round((e.clientY - r.top - (r.height - H * s) / 2) / s), s };
    };
    let clicks = 0, lastDown = 0, moveRaf = 0, moveEv = null, touch = null, wheelAcc = null;
    f.addEventListener('pointerdown', (e) => {
      if (e.target === kbd) return;
      e.preventDefault();
      if (e.pointerType === 'touch') { touch = { x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, at: Date.now(), moved: false }; try { f.setPointerCapture(e.pointerId); } catch {} return; }
      kbd.focus({ preventScroll: true });
      try { f.setPointerCapture(e.pointerId); } catch {}
      clicks = Date.now() - lastDown < 450 ? Math.min(clicks + 1, 3) : 1; lastDown = Date.now();
      send({ t: 'mouse', type: 'mousePressed', ...pt(e), button: BTN[e.button] || 'left', buttons: e.buttons, clickCount: clicks, modifiers: rvMods(e) });
    });
    f.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') {
        if (!touch) return;
        if (!touch.moved && Math.hypot(e.clientX - touch.x0, e.clientY - touch.y0) > 8) touch.moved = true;
        if (!touch.moved) return;
        // A finger dragging the page is the page scrolling the other way.
        const p = pt(e);
        wheelAcc = { x: p.x, y: p.y, dx: (wheelAcc?.dx || 0) - (e.clientX - touch.x) / p.s, dy: (wheelAcc?.dy || 0) - (e.clientY - touch.y) / p.s };
        touch.x = e.clientX; touch.y = e.clientY;
        if (!moveRaf) moveRaf = requestAnimationFrame(() => { moveRaf = 0; if (wheelAcc) send({ t: 'wheel', ...wheelAcc }); wheelAcc = null; });
        return;
      }
      moveEv = e;
      if (!moveRaf) moveRaf = requestAnimationFrame(() => { moveRaf = 0; const x = moveEv; if (x) send({ t: 'mouse', type: 'mouseMoved', ...pt(x), button: 'none', buttons: x.buttons, modifiers: rvMods(x) }); });
    });
    const up = (e) => {
      if (e.pointerType === 'touch') {
        const tp = touch; touch = null;
        if (e.type === 'pointerup' && tp && !tp.moved && Date.now() - tp.at < 700) {
          const p = pt(e);
          send({ t: 'mouse', type: 'mouseMoved', ...p, button: 'none' });
          send({ t: 'mouse', type: 'mousePressed', ...p, button: 'left', buttons: 1, clickCount: 1 });
          send({ t: 'mouse', type: 'mouseReleased', ...p, button: 'left', buttons: 0, clickCount: 1 });
        }
        return;
      }
      send({ t: 'mouse', type: 'mouseReleased', ...pt(e), button: BTN[e.button] || 'left', buttons: e.buttons, clickCount: clicks, modifiers: rvMods(e) });
    };
    f.addEventListener('pointerup', up); f.addEventListener('pointercancel', up);
    f.addEventListener('contextmenu', (e) => e.preventDefault()); // the page's own right-click, not ours
    f.addEventListener('wheel', (e) => {
      e.preventDefault();
      const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? f.clientHeight : 1, p = pt(e);
      send({ t: 'wheel', x: p.x, y: p.y, dx: e.deltaX * k / p.s, dy: e.deltaY * k / p.s, modifiers: rvMods(e) });
    }, { passive: false });

    const key = (k, code, keyCode, text = '') => { send({ t: 'key', type: 'down', key: k, code, keyCode, text }); send({ t: 'key', type: 'up', key: k, code, keyCode }); };
    kbd.addEventListener('keydown', (e) => {
      // A soft keyboard or an input method says what it typed through beforeinput instead.
      if (e.isComposing || composing || e.key === 'Process' || e.key === 'Unidentified' || e.keyCode === 229) return;
      const cmd = e.ctrlKey || e.metaKey;
      if (cmd && e.shiftKey) return; // the app's own shortcuts (Ctrl+Shift+B closes the pane)
      e.stopPropagation();
      if (cmd && /^v$/i.test(e.key)) return; // the paste event brings the text
      if (cmd && /^[cx]$/i.test(e.key)) send({ t: 'copy' });
      if (cmd && /^c$/i.test(e.key)) { e.preventDefault(); return; }
      e.preventDefault();
      const text = e.key === 'Enter' ? '\r' : e.key.length === 1 && !cmd && !e.altKey ? e.key : '';
      send({ t: 'key', type: 'down', key: e.key, code: e.code, keyCode: e.keyCode, text, modifiers: rvMods(e), location: e.location, repeat: e.repeat });
    });
    kbd.addEventListener('keyup', (e) => {
      if (e.key === 'Process' || e.key === 'Unidentified' || e.keyCode === 229) return;
      e.preventDefault(); e.stopPropagation();
      send({ t: 'key', type: 'up', key: e.key, code: e.code, keyCode: e.keyCode, modifiers: rvMods(e), location: e.location });
    });
    kbd.addEventListener('beforeinput', (e) => {
      if (e.isComposing || e.inputType === 'insertCompositionText') return;
      if (e.inputType === 'insertText' || e.inputType === 'insertReplacementText') { e.preventDefault(); const s = e.data ?? e.dataTransfer?.getData('text/plain') ?? ''; if (s) send({ t: 'text', text: s }); }
      else if (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') { e.preventDefault(); key('Enter', 'Enter', 13, '\r'); }
      else if (e.inputType === 'deleteContentBackward') { e.preventDefault(); key('Backspace', 'Backspace', 8); }
      else if (e.inputType === 'deleteContentForward') { e.preventDefault(); key('Delete', 'Delete', 46); }
    });
    kbd.addEventListener('compositionstart', () => { composing = true; });
    kbd.addEventListener('compositionend', (e) => { composing = false; if (e.data) send({ t: 'text', text: e.data }); kbd.value = ''; });
    kbd.addEventListener('input', () => { if (!composing) kbd.value = ''; });
    kbd.addEventListener('paste', (e) => { e.preventDefault(); const s = e.clipboardData?.getData('text/plain'); if (s) send({ t: 'text', text: s }); });

    return {
      goto: () => { send({ t: 'goto', spec: specOf(t) }); },
      step: (dir) => send({ t: dir < 0 ? 'back' : 'forward' }),
      reload: () => send({ t: t.pageLoading ? 'stop' : 'reload' }),
      front: () => send({ t: 'front' }),
      emu: (preset) => send({ t: 'emu', preset }),
      keyboard: () => kbd.focus({ preventScroll: true }),
      get url() { return url; },
      close: () => { closed = true; ro.disconnect(); try { ws.close(); } catch {} },
    };
  }
  // A view goes with its frame: the pane removes frames freely (another project, closing),
  // and the tab itself lives on in the browser until the pane's tab is closed.
  new MutationObserver((list) => { for (const r of list) for (const n of r.removedNodes) if (n._rv && !n.isConnected) n._rv.close(); }).observe(pvStage, { childList: true });
  function rvClose(t) { const id = t.rt?.id; t.rt = null; if (id) api('/browser/tabs/' + encodeURIComponent(id), { method: 'DELETE' }).catch(() => {}); }
  const RELOAD_ICON = $('#pv-reload').innerHTML;
  function rvPaint(t) {
    const r = $('#pv-reload'), stop = !!(pv.real && t?.pageLoading);
    if (r.classList.contains('stop') !== stop) { r.classList.toggle('stop', stop); r.title = stop ? 'Stop' : 'Reload'; r.innerHTML = stop ? '<svg viewBox="0 0 20 20" width="15" height="15"><path d="M5 5l10 10M15 5L5 15" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>' : RELOAD_ICON; }
    const live = !!(pv.real && t && t.kind !== 'blank');
    $('#pv-device').disabled = !live; $('#pv-capture').disabled = !live; $('#pv-kbd').disabled = !live;
    $('#pv-device').classList.toggle('on', !!t?.emu);
    $('#pv-device').setAttribute('aria-pressed', String(!!t?.emu));
  }
  // Phone size: the tab laid out as a 390 x 844 phone, shown whole inside the pane.
  $('#pv-device').addEventListener('click', () => { const t = pv.active; if (t) t.vpName = t.emu ? '' : 'phone'; t?.frame?._rv?.emu(t.emu ? null : 'phone'); });
  $('#pv-kbd').addEventListener('click', () => pv.active?.frame?._rv?.keyboard());
  // Capture screenshot: the page as the browser drew it, into the message, ready to mark up.
  $('#pv-capture').addEventListener('click', async () => {
    const t = pv.active; if (!t?.rt?.id) return;
    try {
      const r = await api('/browser/tabs/' + encodeURIComponent(t.rt.id) + '/screenshot');
      pending.push({ kind: 'image', name: (tabTitle(t) || 'page').replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 60) + '.jpg', media_type: 'image/jpeg', data: r.dataUrl.split(',')[1], dataUrl: r.dataUrl });
      renderPending(); openAnnotate(pending.length - 1);
    } catch (e) { note(e.message); }
  });
  // Claude used a Browser tool: the pane comes forward on the tab it used.
  async function rvShow(info) {
    if (!info?.id || !(await rvCheck())) return;
    if (!previewOpen) await openPreview({ auto: false });
    let t = pv.tabs.find((x) => x.rt?.id === info.id);
    if (!t) {
      t = pv.active?.kind === 'blank' && !pv.active.rt ? pv.active : addTab();
      t.frame?.remove(); t.frame = null;
      t.rt = { id: info.id }; t.rtWant = false; rvApply(t, info.spec, info.title);
    }
    if (pv.active !== t || !t.frame) activate(t);
  }

  // ---------- p5-c: the Browser's expand toggle and ⋯ menu, and the session title's menu ----------
  // One row builder for both menus: a label, what is set now (muted) or a key hint at the right,
  // and a chevron when it opens a submenu. Rows are 32px; a disabled one stays in view, muted.
  const P5_CHEV = '<svg viewBox="0 0 20 20" width="12" height="12"><path d="M7 4l6 6-6 6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  function p5Row(label, { hint = '', right = '', danger = false, disabled = false, sel = false, key = '', onPick } = {}) {
    const b = el('button', 'menu-item p5-row' + (danger ? ' danger' : '') + (sel ? ' on' : '')); b.type = 'button'; b.disabled = disabled; b.setAttribute('role', 'menuitem');
    if (key) b.dataset.key = key;
    b.appendChild(el('span', 'p5-l', label));
    if (right) b.appendChild(el('span', 'p5-r', right));
    if (hint) b.appendChild(el('span', 'p5-h', hint));
    if (sel) { const c = el('span', 'p5-check'); c.innerHTML = '<svg viewBox="0 0 20 20" width="14" height="14"><path d="M4.5 10.5l3.5 3.5 7.5-8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>'; b.appendChild(c); }
    if (onPick) b.addEventListener('click', (e) => { e.stopPropagation(); onPick(e); });
    return b;
  }
  // A row with a submenu beside it: opens on hover with a mouse, on a tap or Enter otherwise.
  function p5Sub(label, right, build, { disabled = false } = {}) {
    const w = el('div', 'menu-subwrap');
    const b = p5Row(label, { right, disabled }); b.classList.add('has-sub'); b.setAttribute('aria-haspopup', 'menu');
    const c = el('span', 'p5-chev'); c.innerHTML = P5_CHEV; b.appendChild(c);
    const sub = el('div', 'menu-sub'); sub.setAttribute('role', 'menu'); build(sub);
    b.addEventListener('click', (e) => { e.stopPropagation(); if (!disabled) w.classList.toggle('open'); });
    w.append(b, sub); return w;
  }
  const p5Sep = () => el('div', 'menu-sep');

  // --- the Browser pane ---
  const pvExp = $('#pv-expand'), pvMoreBtn = $('#pv-more'), pvMoreMenu = $('#pv-more-menu');
  // Expanded, the pane takes the whole main area and the chat steps aside; Esc or the button gives it back.
  function setPvExpanded(on) {
    app.classList.toggle('pv-expanded', on); pvExp.setAttribute('aria-pressed', String(on)); pvExp.title = pvExp.ariaLabel = on ? 'Collapse' : 'Expand';
    pvExp.innerHTML = on
      ? '<svg viewBox="0 0 20 20" width="16" height="16"><path d="M16 8h-4V4M4 12h4v4M12 8l4.5-4.5M8 12l-4.5 4.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'
      : '<svg viewBox="0 0 20 20" width="16" height="16"><path d="M11.5 4.5h4v4M8.5 15.5h-4v-4M15.5 4.5l-4.5 4.5M4.5 15.5L9 11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  }
  pvExp.addEventListener('click', () => setPvExpanded(!app.classList.contains('pv-expanded')));
  $('#pv-min').addEventListener('click', () => setPvExpanded(false));
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !app.classList.contains('pv-expanded') || !previewOpen) return;
    if (document.activeElement === pvAddr || !pvMoreMenu.classList.contains('hidden')) return; // those take their own Escape first
    e.stopImmediatePropagation(); setPvExpanded(false); // an Escape that closes something is not half of the double Escape that rewinds
  }, true);
  const PV_VIEWPORTS = [['responsive', 'Responsive', null], ['desktop', 'Desktop', 1280], ['tablet', 'Tablet', 768], ['phone', 'Phone', 390]];
  const pvViewportOf = (t) => (pv.real ? (t?.emu ? t.vpName || 'custom' : 'responsive') : t?.vp || 'responsive');
  function setViewport(t, name) {
    if (!t) return;
    if (pv.real) { if (!t.frame?._rv) return; t.vpName = name === 'responsive' ? '' : name; t.frame._rv.emu(name === 'responsive' ? null : name); }
    else { t.vp = name === 'responsive' ? '' : name; pvStage.dataset.vp = t.vp; }
  }
  // The address a page could be opened at from outside this app, or ''.
  const pvLink = (t) => (!t || t.kind === 'blank' ? '' : t.kind === 'web' ? t.url || '' : t.kind === 'server' ? 'http://localhost:' + t.port + (t.path || '/') : outsideUrl(t) || t.file || '');
  async function pvSaveShot(t) {
    try {
      const r = await api('/browser/tabs/' + encodeURIComponent(t.rt.id) + '/screenshot?format=png');
      const a = el('a'); a.href = r.dataUrl; a.download = ((tabTitle(t) || 'page').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 60) || 'page') + '.png';
      document.body.appendChild(a); a.click(); a.remove(); toast('Screenshot saved.');
    } catch (e) { note(e.message); }
  }
  async function pvClearData() {
    if (!confirm('Clear browsing data? Cookies and site data in this Browser are removed, so you will be signed out of the sites you signed in to here.')) return;
    try { await api('/browser/clear', { method: 'POST', body: JSON.stringify({ session: state.current || '' }) }); toast('Browsing data cleared.'); $('#pv-reload').click(); }
    catch (e) { note(e.message); }
  }
  function renderPvMore(m) {
    m.innerHTML = '';
    const t = pv.active, live = !!(t && t.kind !== 'blank'), shut = () => m.classList.add('hidden');
    m.appendChild(p5Row('Open in browser', { disabled: !(live && pvLink(t)), onPick: () => { shut(); openExternal(t.kind === 'web' || t.kind === 'blank' ? t.url : outsideUrl(t)); } }));
    m.appendChild(p5Row('Copy link', { disabled: !(live && pvLink(t)), onPick: () => { shut(); copyText(pvLink(t), 'Link copied'); } }));
    m.appendChild(p5Row('Save screenshot', { disabled: !(pv.real && live && t.rt?.id), onPick: () => { shut(); pvSaveShot(t); } }));
    m.appendChild(p5Row('Add screenshot to message', { disabled: !(pv.real && live && t.rt?.id), onPick: () => { shut(); $('#pv-capture').click(); } }));
    m.appendChild(p5Row('Home page', { disabled: t?.kind !== 'server', onPick: () => { shut(); $('#pv-home').click(); } }));
    m.appendChild(p5Sep());
    const cur = pvViewportOf(t);
    m.appendChild(p5Sub('Viewport', (PV_VIEWPORTS.find((v) => v[0] === cur) || ['', 'Custom'])[1], (sub) => {
      for (const [id, name] of PV_VIEWPORTS) sub.appendChild(p5Row(name, { sel: id === cur, disabled: !live && id !== 'responsive', onPick: () => { shut(); setViewport(t, id); } }));
    }, { disabled: !live }));
    m.appendChild(p5Sep());
    m.appendChild(p5Row('Clear browsing data', { danger: true, disabled: !pv.real, onPick: () => { shut(); pvClearData(); } }));
  }
  menuFor('#pv-more', '#pv-more-menu', renderPvMore);

  // --- the session title's menu ---
  const ctBtn = $('#chat-title-btn'), ctMenu = $('#title-menu');
  function renderTitleMenu(m) {
    m.innerHTML = '';
    const s = state.sessions.find((x) => x.id === state.current) || {}, shut = () => m.classList.add('hidden');
    m.appendChild(p5Sub('Open in', '', (sub) => {
      sub.appendChild(p5Row('Editor', { disabled: !state.cwd, onPick: () => { shut(); openInEditor(state.cwd); } }));
      sub.appendChild(p5Row('Terminal', { disabled: !state.cwd, onPick: () => { shut(); openTerminalAt(state.cwd); } }));
      sub.appendChild(p5Row('Files', { onPick: () => { shut(); openFiles(); } }));
    }));
    m.appendChild(p5Sep());
    m.appendChild(p5Row('Rename', { hint: 'R', key: 'r', onPick: () => { shut(); sessionRename(s); } }));
    m.appendChild(p5Row('Fork', { hint: 'F', key: 'f', onPick: () => { shut(); sessionFork(); } }));
    m.appendChild(p5Row('Copy link', { hint: 'C', key: 'c', onPick: () => { shut(); copyText(location.origin + location.pathname + '#/s/' + state.current, 'Link copied'); } }));
    m.appendChild(p5Sep());
    m.appendChild(p5Sub('Transcript view', TRANSCRIPT_VIEWS.find((v) => v[0] === state.transcriptView)?.[1] || 'Normal', (sub) => {
      for (const [id, name] of TRANSCRIPT_VIEWS) sub.appendChild(p5Row(name, { sel: id === state.transcriptView, onPick: () => { shut(); if (id !== state.transcriptView) { explicitTranscriptView = id; openSession(state.current); } } }));
    }));
    m.appendChild(p5Sep());
    m.appendChild(p5Row(s.archived ? 'Unarchive' : 'Archive', { hint: 'A', key: 'a', onPick: () => { shut(); sessionArchive(s); } }));
    m.appendChild(p5Row('Delete', { hint: 'D', key: 'd', danger: true, onPick: () => { shut(); sessionDelete(); } }));
  }
  // Only a desktop-width window with a session open has a menu behind the title; elsewhere it is the plain title it was.
  ctBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (isPhone() || !state.current) return;
    const open = ctMenu.classList.contains('hidden');
    document.querySelectorAll('.menu').forEach((x) => x.classList.add('hidden'));
    if (open) { renderTitleMenu(ctMenu); ctMenu.classList.remove('hidden'); }
  });
  document.addEventListener('click', (e) => { if (!ctMenu.contains(e.target)) ctMenu.classList.add('hidden'); });
  // The letters on the right of the rows work while the menu is open.
  document.addEventListener('keydown', (e) => {
    if (ctMenu.classList.contains('hidden') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Escape') { e.stopImmediatePropagation(); ctMenu.classList.add('hidden'); return; }
    const row = ctMenu.querySelector('.p5-row[data-key="' + e.key.toLowerCase() + '"]');
    if (row && !row.disabled) { e.preventDefault(); row.click(); }
  }, true);

  // ---------- screen: this PC's remote desktop, the Android emulator and the iOS Simulator, in one pane ----------
  // lib/screen.mjs streams a display of the PC running the server, lib/android.mjs an emulator's
  // screen, lib/ios-sim.mjs a simulator's on a Mac: pictures down a websocket, pointer and keys back up, as the Browser pane does with its
  // Chrome. Nothing runs on the PC until the pane opens, and closing it stops the pictures. The
  // person asked for AnyDesk when they need it, not a desktop that is always being watched.
  var sdOpen = false; // var: the other panes close this one through the observer below
  const sd = { ws: null, src: 'pc:1', size: { w: 0, h: 0 }, status: null, droid: null, ios: null, displays: [], touch: rvCoarse, stopped: false, seq: 0 };
  const sdApple = /Mac|iPhone|iPad|iPod/.test(navigator.platform || '') || /iPhone|iPad/.test(navigator.userAgent);
  // A group of computer-use steps reads as Desktop's does: "Used your computer", "Used the device".
  for (const n of ['request_access', 'screenshot', 'zoom', 'left_click', 'right_click', 'middle_click', 'double_click', 'triple_click', 'mouse_move', 'left_click_drag', 'scroll', 'type', 'key', 'open_application', 'list_apps', 'switch_display', 'cursor_position', 'wait']) TOOL_KIND['mcp__claude-anywhere__' + n] = 'computer';
  TOOL_KIND['mcp__claude-anywhere__android_control'] = 'device';
  TOOL_KIND['mcp__claude-anywhere__ios_simulator'] = 'device';
  const SD_ICON = '<svg viewBox="0 0 20 20" width="17" height="17"><rect x="2.5" y="3.5" width="15" height="10" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M7 16.5h6M10 13.5v3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
  const sdPanel = el('aside', 'tasks-panel sd-panel hidden'); sdPanel.id = 'sd-panel'; sdPanel.setAttribute('aria-label', 'Remote desktop');
  sdPanel.innerHTML = `<div class="tp-head sd-head">
      <span class="tp-title" id="sd-title">Remote desktop</span>
      <select id="sd-source" class="sd-source" aria-label="What to show"></select>
      <span id="sd-live" class="sd-live hidden">Live</span>
      <span class="sb-spacer"></span>
      <button id="sd-touch" class="icon-btn small" type="button" title="Touch mode: tap to click, two fingers to scroll" aria-label="Touch mode" aria-pressed="false"><svg viewBox="0 0 20 20" width="15" height="15"><path d="M8 10V4.5a1.5 1.5 0 0 1 3 0V9l3.6.7a1.8 1.8 0 0 1 1.4 2l-.6 4a1.5 1.5 0 0 1-1.5 1.3H9.3a1.5 1.5 0 0 1-1.2-.6L5 12.3a1.3 1.3 0 0 1 1.9-1.7z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg></button>
      <button id="sd-kbd" class="icon-btn small" type="button" title="Keyboard" aria-label="Keyboard"><svg viewBox="0 0 20 20" width="15" height="15"><rect x="2.5" y="5" width="15" height="10" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5.5 8h1M8.5 8h1M11.5 8h1M14 8h.5M5.5 10.5h1M8.5 10.5h3M13.5 10.5h1M7 12.8h6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg></button>
      <button id="sd-keys" class="icon-btn small" type="button" title="Keys" aria-label="Keys"><svg viewBox="0 0 20 20" width="15" height="15"><circle cx="4" cy="10" r="1.4" fill="currentColor"/><circle cx="10" cy="10" r="1.4" fill="currentColor"/><circle cx="16" cy="10" r="1.4" fill="currentColor"/></svg></button>
      <div id="sd-keys-menu" class="menu menu-top menu-end hidden"></div>
      <button id="sd-close" class="icon-btn small" type="button" title="Close" aria-label="Close"><svg viewBox="0 0 20 20" width="15" height="15"><path d="M5 5l10 10M15 5L5 15" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button>
    </div>
    <div id="sd-note" class="pv-note muted small hidden"></div>
    <div id="sd-ios-note" class="pv-note muted small hidden"></div>
    <div id="sd-stage" class="sd-stage"><img class="sd-img" alt="" draggable="false"><textarea class="rv-kbd sd-input" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck="false" aria-label="Type on the remote screen"></textarea><div class="sd-card hidden"></div></div>`;
  $('#files-panel').after(sdPanel);
  const sdStage = $('#sd-stage'), sdImg = sdPanel.querySelector('.sd-img'), sdKbd = sdPanel.querySelector('.sd-input'), sdCard = sdPanel.querySelector('.sd-card'), sdNoteEl = $('#sd-note');
  let sdNoteTimer = null;
  const sdNote = (t) => { sdNoteEl.textContent = t; sdNoteEl.classList.remove('hidden'); clearTimeout(sdNoteTimer); sdNoteTimer = setTimeout(() => sdNoteEl.classList.add('hidden'), 6000); };
  const sdPaneBtn = el('button', 'icon-btn'); sdPaneBtn.id = 'pane-screen-btn'; sdPaneBtn.type = 'button'; sdPaneBtn.title = 'Remote desktop'; sdPaneBtn.setAttribute('aria-label', 'Remote desktop'); sdPaneBtn.innerHTML = SD_ICON;
  $('#pane-btns').appendChild(sdPaneBtn);
  // The session menu offers the iOS Simulator only when the server can run one, so that is asked
  // before the pane ever opens - quietly: api() signs the page out on a 401, and this may run before sign-in.
  var sdPeek = () => { if (sd.status || !state.token) return; fetch('/api/screen/status', { headers: { Authorization: 'Bearer ' + state.token } }).then((r) => (r.ok ? r.json() : null)).then((s) => { if (s && !sd.status) sd.status = s; }).catch(() => {}); };
  sdPeek();
  sdPaneBtn.addEventListener('click', () => (sdOpen ? closeScreen() : openScreen()));
  // Another pane opening takes the place this one had.
  new MutationObserver(() => { if (sdOpen && [...document.querySelectorAll('.tasks-panel')].some((p) => p !== sdPanel && !p.classList.contains('hidden') && !p.classList.contains('mini') && !p.classList.contains('rail-panel'))) closeScreen(); })
    .observe(app, { subtree: true, attributes: true, attributeFilter: ['class'] });

  async function openScreen(src) {
    closeArtifacts();
    if (tasksOpen) closeTasks(); if (previewOpen) closePreview(); if (filesOpen) closeFiles(); if (changesOpen) closeChanges(); if (terminalOpen) closeTerminal(); if (btwOpen) closeBtwPanel();
    sdOpen = true; sdPanel.classList.remove('hidden'); app.classList.add('panel-open'); sdPaneBtn.classList.add('on');
    if (src) sd.src = src;
    sd.stopped = false;
    await sdRefresh();
    sdConnect();
  }
  function closeScreen() {
    if (!sdOpen) return;
    sdOpen = false; sdPanel.classList.add('hidden'); sdPaneBtn.classList.remove('on');
    // Closed because another pane opened: that one is beside the chat now, and keeps its room.
    if (![...document.querySelectorAll('.tasks-panel')].some((p) => !p.classList.contains('hidden') && !p.classList.contains('rail-panel') && !p.classList.contains('mini'))) app.classList.remove('panel-open');
    sdDisconnect(); $('#sd-keys-menu').classList.add('hidden');
  }
  $('#sd-close').addEventListener('click', closeScreen);
  // Claude attached to an emulator: the pane comes forward on it, as the Browser does for its tab.
  function sdShow(ev) {
    if (ev.source !== 'android' && ev.source !== 'ios') return;
    const want = ev.source === 'ios' ? 'ios:' + ev.udid : 'android:' + ev.serial;
    if (sdOpen && sd.src === want) return;
    openScreen(want);
  }

  async function sdRefresh() {
    const [s, a, i] = await Promise.all([api('/screen/status').catch(() => null), api('/android/status').catch(() => null), api('/ios/status').catch(() => null)]);
    sd.status = s; sd.droid = a; sd.ios = i;
    sdSources();
  }
  function sdSources() {
    const sel = $('#sd-source'); sel.innerHTML = '';
    const add = (value, label) => { const o = el('option', null, label); o.value = value; sel.appendChild(o); };
    if (sd.displays.length) for (const d of sd.displays) add('pc:' + d.id, sd.displays.length > 1 ? 'This PC · ' + d.label : 'This PC');
    else add('pc:1', 'This PC');
    const devs = sd.droid?.devices?.filter((d) => d.state === 'device') || [];
    for (const d of devs) add('android:' + d.serial, 'Android · ' + (d.avd || d.serial));
    for (const avd of sd.droid?.avds || []) if (!devs.some((d) => d.avd === avd)) add('boot:' + avd, 'Android · start ' + avd);
    if (!devs.length) add('android:', 'Android emulator');
    // Booted simulators to watch, the rest to boot - "iPhone 16 Pro · iOS 18.2", as Xcode names them.
    const sims = sd.ios?.available ? sd.ios.devices || [] : [];
    for (const d of sims) add((d.booted ? 'ios:' : 'iosboot:') + d.udid, (d.booted ? '' : 'Start ') + d.label);
    if (sd.ios?.available && !sims.some((d) => d.booted)) add('ios:', 'iOS Simulator');
    if (![...sel.options].some((o) => o.value === sd.src)) {
      const firstSim = sims.find((d) => d.booted);
      sd.src = sd.src.startsWith('android') ? (devs[0] ? 'android:' + devs[0].serial : 'android:') : sd.src.startsWith('ios') && sd.ios?.available ? (firstSim ? 'ios:' + firstSim.udid : 'ios:') : 'pc:1';
    }
    sel.value = sd.src;
    $('#sd-title').textContent = sd.src.startsWith('pc') ? 'Remote desktop' : sd.src.startsWith('ios') ? 'iOS Simulator' : 'Android emulator';
    paintSdButtons();
  }
  $('#sd-source').addEventListener('change', async (e) => {
    const v = e.target.value;
    if (v.startsWith('boot:')) return sdBoot(v.slice(5));
    if (v.startsWith('iosboot:')) return sdBootIos(v.slice(8));
    const samePc = v.startsWith('pc:') && sd.src.startsWith('pc:') && sd.ws;
    sd.src = v; sdSources();
    if (samePc) { sd.ws.send(JSON.stringify({ t: 'display', id: Number(v.slice(3)) })); return; }
    sdConnect();
  });
  async function sdBoot(avd) {
    sdDisconnect(); sdCardShow('Starting ' + avd + '…', 'Android takes a minute or two to boot the first time. Its window opens on the PC too.');
    try { const r = await api('/android/boot', { method: 'POST', body: JSON.stringify({ avd }) }); sd.src = 'android:' + r.device.serial; } catch (x) { sdCardShow('Could not start ' + avd, x.message); return; }
    await sdRefresh(); sdConnect();
  }
  async function sdBootIos(udid) {
    const d = sd.ios?.devices?.find((x) => x.udid === udid);
    sdDisconnect(); sdCardShow('Starting ' + (d?.label || 'the simulator') + '…', 'iOS takes a little while to boot the first time. Simulator opens on the Mac too.');
    try { const r = await api('/ios/boot', { method: 'POST', body: JSON.stringify({ udid }) }); sd.src = 'ios:' + r.device.udid; } catch (x) { sdCardShow('Could not start ' + (d?.label || 'the simulator'), x.message); return; }
    await sdRefresh(); sdConnect();
  }
  function paintSdButtons() {
    const t = $('#sd-touch'); t.classList.toggle('on', sd.touch); t.setAttribute('aria-pressed', String(sd.touch));
  }
  $('#sd-touch').addEventListener('click', () => { sd.touch = !sd.touch; paintSdButtons(); });
  $('#sd-kbd').addEventListener('click', () => sdKbd.focus({ preventScroll: true }));

  // What stands in the stage when there is no picture: off, not here, how to get an SDK.
  function sdCardShow(title, body, actions) {
    sdCard.innerHTML = ''; sdCard.classList.remove('hidden'); sdStage.classList.remove('live'); $('#sd-live').classList.add('hidden');
    sdCard.appendChild(el('div', 'sd-card-title', title));
    if (body) sdCard.appendChild(el('p', 'sd-card-body', body));
    if (actions) sdCard.appendChild(actions);
  }
  function sdOffCard() {
    const box = el('div', 'sd-card-actions');
    let pw = null;
    if (sd.status?.needsPassword) { pw = el('input', 'sd-pw'); pw.type = 'password'; pw.placeholder = 'App password'; pw.autocomplete = 'current-password'; box.appendChild(pw); }
    const b = el('button', 'btn btn-primary', 'Allow remote desktop'); b.type = 'button';
    const err = el('p', 'login-error'); err.hidden = true;
    b.addEventListener('click', async () => {
      b.disabled = true; err.hidden = true;
      try { sd.status = await api('/screen/settings', { method: 'POST', body: JSON.stringify({ remoteDesktop: true, password: pw?.value || '' }) }); sdConnect(); }
      catch (x) { err.hidden = false; err.textContent = x.message; b.disabled = false; }
    });
    pw?.addEventListener('keydown', (e) => { if (e.key === 'Enter') b.click(); });
    box.appendChild(b); box.appendChild(err);
    sdCardShow('Remote desktop is off', `Turn it on to see ${state.host || 'this PC'}'s screen here and use its mouse and keyboard, from this window or your phone. It runs only while this pane is open, and while it does, a banner on the PC says so — its Stop ends it at once.` + (sd.status?.needsPassword ? ' From another device, this asks for the app password.' : ''), box);
  }

  function sdDisconnect() {
    const ws = sd.ws; sd.ws = null; sd.seq++;
    if (ws) { ws.onclose = null; try { ws.close(); } catch {} }
    sdStage.classList.remove('live'); $('#sd-live').classList.add('hidden'); $('#sd-ios-note').classList.add('hidden');
    const prev = sdImg.src; sdImg.removeAttribute('src'); if (prev.startsWith('blob:')) URL.revokeObjectURL(prev);
  }
  function sdConnect() {
    sdDisconnect();
    if (!sdOpen) return;
    const android = sd.src.startsWith('android');
    if (android && !sd.droid?.sdk) return sdCardShow('No Android SDK on this computer', sd.droid?.message || 'Install Android Studio and make a virtual device in its Device Manager, then open this again.');
    if (android && sd.src === 'android:') {
      const avds = sd.droid?.avds || [];
      if (!avds.length) return sdCardShow('No virtual device yet', 'Make one in Android Studio\'s Device Manager, then open this again.');
      const box = el('div', 'sd-card-actions');
      for (const avd of avds) { const b = el('button', 'btn btn-ghost', 'Start ' + avd); b.type = 'button'; b.addEventListener('click', () => sdBoot(avd)); box.appendChild(b); }
      return sdCardShow('No emulator is running', 'Start one of your virtual devices. Its window opens on the PC too.', box);
    }
    const ios = sd.src.startsWith('ios');
    if (ios && !sd.ios?.available) return sdCardShow('No iOS Simulator here', sd.ios?.message || 'The iOS Simulator runs on a Mac with Xcode.');
    if (ios && sd.src === 'ios:') {
      const sims = sd.ios.devices || [];
      if (!sims.length) return sdCardShow('No simulator yet', 'Add one in Xcode\'s Devices and Simulators window, then open this again.');
      const box = el('div', 'sd-card-actions');
      for (const d of sims.slice(0, 6)) { const b = el('button', 'btn btn-ghost', 'Start ' + d.label); b.type = 'button'; b.addEventListener('click', () => sdBootIos(d.udid)); box.appendChild(b); }
      return sdCardShow('No simulator is booted', 'Start one of your simulators. Simulator opens on the Mac too.', box);
    }
    if (ios) return sdStream('/api/ios/ws?', { udid: sd.src.slice(4) });
    if (!android && sd.status && !sd.status.supported) return sdCardShow('Windows only for now', 'Remote desktop works when claude-anywhere runs on a Windows PC.');
    if (!android && sd.status && !sd.status.remoteDesktop) return sdOffCard();
    sdStream(android ? '/api/android/ws?' : '/api/screen/ws?', android ? { serial: sd.src.slice(8) } : {});
  }
  function sdStream(url, params) {
    sdCardShow('Connecting…', '');
    const seq = sd.seq;
    const q = new URLSearchParams({ token: state.token || '', ...params });
    const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + url + q);
    ws.binaryType = 'blob';
    sd.ws = ws; sd.size = { w: 0, h: 0 };
    ws.onopen = () => sdSize();
    ws.onmessage = (e) => {
      if (seq !== sd.seq) return;
      if (typeof e.data !== 'string') {
        // The previous picture's URL goes once the next is on screen: freed early, the pane flashes empty.
        const next = URL.createObjectURL(e.data), prev = sdImg.src;
        sdImg.onload = () => { if (prev.startsWith('blob:')) URL.revokeObjectURL(prev); };
        sdImg.src = next;
        if (!sdStage.classList.contains('live')) { sdStage.classList.add('live'); sdCard.classList.add('hidden'); $('#sd-live').classList.remove('hidden'); }
        return;
      }
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === 'displays') {
        sd.displays = m.list || [];
        // A new connection starts on the main display; the one picked before is asked for again.
        const want = Number(sd.src.slice(3));
        if (want && want !== m.id && sd.displays.some((d) => d.id === want)) sdSend({ t: 'display', id: want });
        sdSources();
      }
      else if (m.t === 'size') { sd.size = { w: m.w, h: m.h }; sdStage.dataset.size = m.w + 'x' + m.h; }
      else if (m.t === 'off') { if (sd.status) sd.status.remoteDesktop = false; sdOffCard(); }
      else if (m.t === 'stopped') { sd.stopped = true; const b = el('button', 'btn btn-ghost', 'Connect again'); b.type = 'button'; b.addEventListener('click', sdConnect); const box = el('div', 'sd-card-actions'); box.appendChild(b); sdCardShow('Stopped on the PC', m.text || 'Someone at the PC pressed Stop on its banner.', box); }
      else if (m.t === 'nosdk') sdCardShow('No Android SDK on this computer', m.text);
      // Without idb the simulator can be watched but not touched: how to fix that stays above the picture.
      // The commands in it are `quoted`, to be copied: shown as code, not as backticks.
      else if (m.t === 'device' && m.input === false) { const n = $('#sd-ios-note'); n.textContent = ''; String(m.text || '').split('`').forEach((part, i) => n.append(i % 2 ? el('code', null, part) : part)); n.classList.remove('hidden'); }
      else if (m.t === 'error') sdCardShow('Could not connect', m.text);
      else if (m.t === 'note') sdNote(m.text);
    };
    ws.onclose = () => { if (seq !== sd.seq || !sdOpen) return; if (!sdCard.classList.contains('hidden') && !/Connecting/.test(sdCard.textContent)) return; const b = el('button', 'btn btn-ghost', 'Connect again'); b.type = 'button'; b.addEventListener('click', sdConnect); const box = el('div', 'sd-card-actions'); box.appendChild(b); sdCardShow('Disconnected', 'The connection to the PC closed.', box); };
  }
  const sdSend = (m) => { if (sd.ws?.readyState === 1) sd.ws.send(JSON.stringify(m)); };
  // The size the pane draws at, in device pixels: the PC sends nothing bigger.
  function sdSize() {
    const w = sdStage.clientWidth, h = sdStage.clientHeight;
    if (!w || !h || document.visibilityState === 'hidden') return sdSend({ t: 'pause' });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    sdSend({ t: 'size', w, h, pw: Math.round(w * dpr), ph: Math.round(h * dpr) });
  }
  new ResizeObserver(() => sdSize()).observe(sdStage);
  document.addEventListener('visibilitychange', () => { if (sdOpen) sdSize(); });

  // Where on the remote screen a point of the pane is: the picture is fitted, letterboxed.
  const sdPt = (e) => {
    const r = sdStage.getBoundingClientRect(), W = sd.size.w || r.width, H = sd.size.h || r.height;
    const s = Math.min(r.width / W, r.height / H) || 1;
    return { x: Math.round((e.clientX - r.left - (r.width - W * s) / 2) / s), y: Math.round((e.clientY - r.top - (r.height - H * s) / 2) / s), s };
  };
  const sdBtn = (b) => (b === 2 ? 'right' : b === 1 ? 'middle' : 'left');
  // Touch mode: a tap is a click, a held finger a right-click, a finger that moves drags, and two
  // fingers scroll. Off, a finger is the mouse itself.
  const fingers = new Map();
  let tg = null, moveRaf = 0, moveEv = null;
  sdStage.addEventListener('pointerdown', (e) => {
    if (e.target === sdKbd || !sdStage.classList.contains('live')) return;
    e.preventDefault();
    try { sdStage.setPointerCapture(e.pointerId); } catch {}
    const p = sdPt(e);
    if (e.pointerType === 'touch' && sd.touch && sd.src.startsWith('pc')) {
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (fingers.size === 2) { if (tg?.dragging) sdSend({ t: 'mouse', type: 'up', button: 'left', ...sdPt(e) }); clearTimeout(tg?.hold); tg = { scroll: true, y: avgY(), x: avgX() }; return; }
      if (fingers.size > 2) return;
      tg = { x0: e.clientX, y0: e.clientY, p, at: Date.now(), moved: false, dragging: false };
      tg.hold = setTimeout(() => { if (tg && !tg.moved && !tg.scroll) { tg.done = true; sdSend({ t: 'mouse', type: 'click', button: 'right', ...p }); if (navigator.vibrate) navigator.vibrate(10); } }, 600);
      return;
    }
    if (e.pointerType !== 'touch') sdKbd.focus({ preventScroll: true });
    sdSend({ t: 'mouse', type: 'down', button: sdBtn(e.button), ...p });
  });
  const avgY = () => [...fingers.values()].reduce((a, f) => a + f.y, 0) / fingers.size;
  const avgX = () => [...fingers.values()].reduce((a, f) => a + f.x, 0) / fingers.size;
  sdStage.addEventListener('pointermove', (e) => {
    if (!sdStage.classList.contains('live')) return;
    if (fingers.has(e.pointerId)) {
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (!tg) return;
      if (tg.scroll) {
        if (fingers.size < 2) return;
        const y = avgY(), x = avgX(), s = sdPt(e).s, p = sdPt({ clientX: x, clientY: y });
        // Fingers going up push the page up: the wheel turns down.
        const dy = (tg.y - y) / s, dx = (tg.x - x) / s;
        if (Math.abs(dy) + Math.abs(dx) > 30) { sdSend({ t: 'wheel', x: p.x, y: p.y, dx, dy }); tg.y = y; tg.x = x; }
        return;
      }
      if (!tg.moved && Math.hypot(e.clientX - tg.x0, e.clientY - tg.y0) > 10) { tg.moved = true; clearTimeout(tg.hold); tg.dragging = true; sdSend({ t: 'mouse', type: 'down', button: 'left', ...tg.p }); }
      if (tg.dragging) { moveEv = e; if (!moveRaf) moveRaf = requestAnimationFrame(() => { moveRaf = 0; if (moveEv) sdSend({ t: 'mouse', type: 'move', ...sdPt(moveEv) }); }); }
      return;
    }
    if (sd.src.startsWith('android') || sd.src.startsWith('ios')) return; // a phone screen has no pointer between touches
    moveEv = e;
    if (!moveRaf) moveRaf = requestAnimationFrame(() => { moveRaf = 0; if (moveEv) sdSend({ t: 'mouse', type: 'move', ...sdPt(moveEv) }); });
  });
  const sdUp = (e) => {
    if (fingers.has(e.pointerId)) {
      fingers.delete(e.pointerId);
      if (!tg) return;
      if (tg.scroll) { if (!fingers.size) tg = null; return; }
      clearTimeout(tg.hold);
      if (tg.dragging) sdSend({ t: 'mouse', type: 'up', button: 'left', ...sdPt(e) });
      else if (!tg.done && e.type === 'pointerup') sdSend({ t: 'mouse', type: 'click', button: 'left', ...tg.p });
      tg = null; return;
    }
    if (!sdStage.classList.contains('live')) return;
    sdSend({ t: 'mouse', type: 'up', button: sdBtn(e.button), ...sdPt(e) });
  };
  sdStage.addEventListener('pointerup', sdUp); sdStage.addEventListener('pointercancel', sdUp);
  sdStage.addEventListener('contextmenu', (e) => e.preventDefault()); // the PC's own right-click, not the page's
  sdStage.addEventListener('wheel', (e) => {
    if (!sdStage.classList.contains('live')) return;
    e.preventDefault();
    const k = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? sdStage.clientHeight : 1, p = sdPt(e);
    sdSend({ t: 'wheel', x: p.x, y: p.y, dx: e.deltaX * k, dy: e.deltaY * k });
  }, { passive: false });

  // Keys: where on the keyboard (code) for shortcuts, the characters themselves for typing. On a
  // Mac or an iPhone, Cmd is the PC's Ctrl - Cmd+C copies there because Ctrl+C does here.
  let sdComposing = false;
  const sdKey = (e, type) => {
    let code = e.code, ctrl = e.ctrlKey, meta = e.metaKey;
    if (sdApple && /^Meta/.test(code)) code = code.replace('Meta', 'Control');
    if (sdApple && meta) { ctrl = true; meta = false; }
    const text = type === 'down' && e.key.length === 1 && !ctrl && !e.altKey && !meta ? e.key : '';
    sdSend({ t: 'key', type, key: e.key, code, keyCode: e.keyCode, text, ctrl, alt: e.altKey, meta });
  };
  sdKbd.addEventListener('keydown', (e) => {
    if (e.isComposing || sdComposing || e.key === 'Process' || e.key === 'Unidentified' || e.keyCode === 229) return;
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && /^[bk]$/i.test(e.key)) return; // the app's own pane shortcuts
    if ((e.ctrlKey || e.metaKey) && /^v$/i.test(e.key)) return; // the paste event brings the text
    e.preventDefault(); e.stopPropagation();
    sdKey(e, 'down');
  });
  sdKbd.addEventListener('keyup', (e) => { if (e.key === 'Process' || e.key === 'Unidentified' || e.keyCode === 229) return; e.preventDefault(); e.stopPropagation(); sdKey(e, 'up'); });
  // A phone's keyboard says what it typed through beforeinput, not keydown.
  sdKbd.addEventListener('beforeinput', (e) => {
    if (e.isComposing || e.inputType === 'insertCompositionText') return;
    const press = (key, code, keyCode) => { sdSend({ t: 'key', type: 'down', key, code, keyCode }); sdSend({ t: 'key', type: 'up', key, code, keyCode }); };
    if (e.inputType === 'insertText' || e.inputType === 'insertReplacementText') { e.preventDefault(); const s = e.data ?? e.dataTransfer?.getData('text/plain') ?? ''; if (s) sdSend({ t: 'text', text: s }); }
    else if (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') { e.preventDefault(); press('Enter', 'Enter', 13); }
    else if (e.inputType === 'deleteContentBackward') { e.preventDefault(); press('Backspace', 'Backspace', 8); }
    else if (e.inputType === 'deleteContentForward') { e.preventDefault(); press('Delete', 'Delete', 46); }
  });
  sdKbd.addEventListener('compositionstart', () => { sdComposing = true; });
  sdKbd.addEventListener('compositionend', (e) => { sdComposing = false; if (e.data) sdSend({ t: 'text', text: e.data }); sdKbd.value = ''; });
  sdKbd.addEventListener('input', () => { if (!sdComposing) sdKbd.value = ''; });
  sdKbd.addEventListener('paste', (e) => { e.preventDefault(); const s = e.clipboardData?.getData('text/plain'); if (s) sdSend({ t: 'text', text: s }); });

  // The keys a browser keeps for itself, and the ones only a phone's buttons have.
  menuFor('#sd-keys', '#sd-keys-menu', (m) => {
    m.innerHTML = '';
    const sp = (label, name, desc) => m.appendChild(item(label, desc || '', false, () => { m.classList.add('hidden'); sdSend({ t: 'special', name }); }));
    if (sd.src.startsWith('ios')) { sp('Home', 'home'); sp('Lock', 'lock'); sp('Side button', 'side_button'); sp('Siri', 'siri'); return; }
    if (sd.src.startsWith('android')) { sp('Back', 'back'); sp('Home', 'home'); sp('Recent apps', 'recents'); sp('Power', 'power'); sp('Volume up', 'volume_up'); sp('Volume down', 'volume_down'); return; }
    sp('Windows key', 'win'); sp('Alt+Tab', 'alttab'); sp('Task Manager', 'taskmgr', 'Ctrl+Shift+Esc'); sp('Show desktop', 'showdesktop', 'Windows+D');
    const cad = item('Ctrl+Alt+Del', 'Not possible from here', false, () => { m.classList.add('hidden'); sdNote(sd.status?.cad || 'Ctrl+Alt+Del cannot be sent: Windows takes it only from a keyboard at the PC itself.'); });
    cad.classList.add('sd-cad'); m.appendChild(el('div', 'menu-sep')); m.appendChild(cad);
  });

  // ---- Settings › Remote access: the two switches, off until someone turns them on ----
  const sdSet = el('div', 'ra-section sd-settings');
  sdSet.innerHTML = `<div class="set-name">This PC's screen</div>
    <div class="set-row"><div class="set-info"><div class="set-name">Allow remote desktop</div><div class="set-desc">See this PC's screen and use its mouse and keyboard from the Remote desktop pane — on this computer or your phone. It runs only while the pane is open, and a banner on the PC with a Stop says so.</div></div><div id="sd-set-rd"></div></div>
    <div class="set-row"><div class="set-info"><div class="set-name">Let Claude use this PC</div><div class="set-desc">Computer use: Claude can take screenshots and use the mouse and keyboard. It asks before it touches each app — View only, Click only or Full control — and sees nothing of the apps you did not allow. Applies to sessions started after you turn it on.</div></div><div id="sd-set-cu"></div></div>
    <input id="sd-set-pw" class="hidden" type="password" placeholder="App password, to turn these on from this device" autocomplete="current-password" />
    <p id="sd-set-error" class="login-error" hidden></p>`;
  $('.set-pane[data-pane="remote"]').appendChild(sdSet);
  async function paintScreenSettings() {
    let s; try { s = await api('/screen/status'); } catch { return; }
    sd.status = s;
    $('#sd-set-pw').classList.toggle('hidden', !s.needsPassword);
    const err = $('#sd-set-error'); err.hidden = true;
    const put = (id, key) => {
      const box = $(id); box.innerHTML = '';
      if (!s.supported) { box.appendChild(el('span', 'muted small', 'Windows only for now')); return; }
      box.appendChild(toggleEl(s[key], async (on) => {
        err.hidden = true;
        try { sd.status = await api('/screen/settings', { method: 'POST', body: JSON.stringify({ [key]: on, password: $('#sd-set-pw').value }) }); }
        catch (x) { err.hidden = false; err.textContent = x.message; if (x.status === 403) $('#sd-set-pw').focus(); throw x; }
      }));
    };
    put('#sd-set-rd', 'remoteDesktop'); put('#sd-set-cu', 'computerUse');
  }

  // ---- the permission card, when Claude asks for an app: Desktop's computer-use prompt ----
  function dressComputerAccess(card, ev) {
    const a = ev.computerAccess, apps = a.apps || [];
    card.classList.add('computer-access');
    const head = card.querySelector('.permission-head span:last-child');
    head.textContent = '';
    head.append('Allow Claude to use ', el('b', 'perm-tool', apps.join(', ')), '?');
    const what = { read: 'View only: it shows in Claude\'s screenshots.', click: 'Click only: Claude can see it, click and scroll in it.', full: 'Full control: Claude can see it, click, and type into it.' }[a.tier] || a.label;
    card.querySelector('.perm-summary').textContent = what + (a.reason ? '\n' + a.reason : '') + '\nFor the rest of this session.';
    card.querySelector('.perm-details')?.remove();
    const allow = card.querySelector('[data-act="allow"]'); if (allow) allow.textContent = 'Allow for this session';
  }

  // The server only opens paths under a folder some session has worked in, so this cannot
  // wander off into the rest of the disk; it still shows anything Claude can see — dotfiles
  // included, which the old folder-at-a-time browser (and the "Open folder" picker, which
  // still hides them) did not.
  const fxPanel = $('#files-panel'), fxTree = $('#fx-tree'), fxResults = $('#fx-results'), fxTabsEl = $('#fx-tabs'), fxView = $('#fx-view'), fxEmpty = $('#fx-empty'), fxSearch = $('#fx-search');
  let filesOpen = false, fxRoot = '';
  const FX_FOLDER = '<svg viewBox="0 0 20 20" width="15" height="15"><path d="M3 5.5A1.5 1.5 0 0 1 4.5 4h3.2l1.6 1.8h6.2A1.5 1.5 0 0 1 17 7.3v7.2a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 14.5z" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>';
  const FX_FILE = '<svg viewBox="0 0 20 20" width="15" height="15"><path d="M5 3.5h6L15 7v9.5a.5.5 0 0 1-.5.5h-9a.5.5 0 0 1-.5-.5v-13z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M11 3.5V7h4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>';
  const fxSize = (n) => n < 1024 ? n + ' B' : n < 1024 * 1024 ? Math.round(n / 1024) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
  const RICH_KINDS = /\.(md|markdown|mdx|csv|tsv|json)$/i;
  // One level of a folder, cached: a tree expands lazily, the way Desktop's does, rather than
  // reading a whole repository (node_modules included) the moment a session opens.
  const fxChildren = new Map();   // dir path -> { dirs, files }
  const fxLoading = new Set();    // dir paths with a fetch in flight, so expanding twice fast does not double it
  const fxExpanded = new Set();   // dir paths currently open
  const fxSelected = new Set();   // paths selected in the tree (Ctrl/Cmd and Shift extend it)
  let fxLastClicked = null, fxFlatRows = [];
  let fxOpen = [];                // open tabs: { path, name, preview, mode, text, savedText, dirty, mtimeMs, size, commentedLines, ... }
  let fxActivePath = null;
  let fxPendingHighlight = null;  // { path, startLine, endLine } from a #L5-L20 link, consumed once that tab renders
  let fxAutoSave = true; try { fxAutoSave = localStorage.getItem('cr.fx.autosave') !== '0'; } catch {}
  let fxPoll = null;

  function relPath(p) {
    if (fxRoot && String(p).toLowerCase().startsWith(fxRoot.toLowerCase())) {
      const r = p.slice(fxRoot.length).replace(/^[\\/]+/, '').replace(/\\/g, '/');
      return r || baseName(p);
    }
    return p;
  }
  const activeTab = () => fxOpen.find((t) => t.path === fxActivePath);
  const defaultModeFor = (p) => RICH_KINDS.test(p) ? 'preview' : 'edit';

  function openFiles() { closeArtifacts();
    if (tasksOpen) closeTasks(); if (previewOpen) closePreview(); if (changesOpen) closeChanges(); if (terminalOpen) closeTerminal(); if (btwOpen) closeBtwPanel();
    filesOpen = true; fxPanel.classList.remove('hidden'); app.classList.add('panel-open');
    // A new session's folder starts the tree over; the same session keeps its open tabs,
    // so switching to the Browser and back does not lose where you were.
    if (fxRoot !== (state.cwd || '')) {
      fxRoot = state.cwd || ''; fxChildren.clear(); fxExpanded.clear(); fxSelected.clear();
      fxOpen = []; fxActivePath = null;
    }
    if (fxRoot) ensureChildren(fxRoot);
    paintTree(); renderTabs(); renderActiveTab();
    clearInterval(fxPoll); fxPoll = setInterval(pollActive, 1800);
  }
  function closeFiles() {
    filesOpen = false; fxPanel.classList.add('hidden'); app.classList.remove('panel-open');
    clearInterval(fxPoll); fxPoll = null; closeFxMenu(); closeFxPopover(); removeSelBtn();
  }
  $('#fx-close').addEventListener('click', closeFiles);
  $('#fx-back').addEventListener('click', () => fxPanel.classList.remove('fx-file-open'));

  // ---------- the tree: lazy, dotfiles and all ----------
  async function ensureChildren(dir) {
    if (fxChildren.has(dir) || fxLoading.has(dir)) return;
    fxLoading.add(dir);
    try { const d = await api('/browse?files=1&all=1&path=' + encodeURIComponent(dir)); fxChildren.set(dir, { dirs: d.dirs, files: d.files }); }
    catch { fxChildren.set(dir, { dirs: [], files: [] }); }
    fxLoading.delete(dir);
    if (filesOpen) paintTree();
  }
  function flattenChildren(dir, depth, out) {
    const kids = fxChildren.get(dir);
    if (!kids) { ensureChildren(dir); return; }
    for (const d of kids.dirs) { out.push({ path: d.path, isDir: true, depth, name: d.name }); if (fxExpanded.has(d.path)) flattenChildren(d.path, depth + 1, out); }
    for (const f of kids.files) out.push({ path: f.path, isDir: false, depth, name: f.name, size: f.size });
  }
  function paintTree() {
    fxTree.innerHTML = '';
    if (!fxRoot) { fxTree.appendChild(el('div', 'muted small pad', 'This session has no folder.')); return; }
    const out = []; flattenChildren(fxRoot, 0, out); fxFlatRows = out;
    if (!out.length && fxChildren.has(fxRoot)) { fxTree.appendChild(el('div', 'muted small pad', 'Nothing here.')); return; }
    for (const row of out) fxTree.appendChild(buildRow(row));
  }
  function buildRow(row) {
    const b = el('button', 'fx-row' + (fxSelected.has(row.path) ? ' sel' : '') + (row.path === fxActivePath ? ' active' : ''));
    b.type = 'button'; b.style.paddingInlineStart = (8 + row.depth * 16) + 'px'; b.title = row.path;
    const chev = el('span', 'fx-chev', row.isDir ? (fxExpanded.has(row.path) ? '▾' : '▸') : ''); b.appendChild(chev);
    const ic = el('span', 'ic'); ic.innerHTML = row.isDir ? FX_FOLDER : FX_FILE; b.appendChild(ic);
    b.appendChild(el('span', 'nm', row.name));
    if (!row.isDir && row.size != null) b.appendChild(el('span', 'sz', fxSize(row.size)));
    b.addEventListener('click', (e) => onRowClick(e, row));
    b.addEventListener('dblclick', () => { if (!row.isDir) pinTab(row.path, row.name); });
    b.addEventListener('contextmenu', (e) => { e.preventDefault(); onRowContext(e, row); });
    return b;
  }
  function onRowClick(e, row) {
    if (e.shiftKey && fxLastClicked) {
      const i1 = fxFlatRows.findIndex((r) => r.path === fxLastClicked), i2 = fxFlatRows.findIndex((r) => r.path === row.path);
      if (i1 >= 0 && i2 >= 0) { const [a, b] = i1 < i2 ? [i1, i2] : [i2, i1]; fxSelected.clear(); for (let i = a; i <= b; i++) fxSelected.add(fxFlatRows[i].path); paintTree(); return; }
    }
    if (e.ctrlKey || e.metaKey) { fxSelected.has(row.path) ? fxSelected.delete(row.path) : fxSelected.add(row.path); fxLastClicked = row.path; paintTree(); return; }
    fxSelected.clear(); fxSelected.add(row.path); fxLastClicked = row.path;
    if (row.isDir) { fxExpanded.has(row.path) ? fxExpanded.delete(row.path) : fxExpanded.add(row.path); ensureChildren(row.path); paintTree(); }
    // A page, a PDF or an SVG is more than its source: a click renders it in the Browser, as it did
    // before the pane had tabs. Its source is a double-click away, for editing.
    else if (/\.(html?|pdf|svg)$/i.test(row.path)) openFileInBrowser(row.path);
    else openPreviewTab(row.path, row.name);
  }
  // ---------- right-click: Open, Copy path, Attach as context, Open in terminal, Open in editor ----------
  let fxCtxMenu = null;
  function closeFxMenu() { fxCtxMenu?.remove(); fxCtxMenu = null; }
  function showFxMenu(x, y, items) {
    closeFxMenu();
    const m = el('div', 'menu'); m.style.position = 'fixed'; m.style.left = x + 'px'; m.style.top = y + 'px'; m.style.zIndex = '60';
    for (const it of items) m.appendChild(it);
    document.body.appendChild(m);
    const r = m.getBoundingClientRect();
    if (r.right > innerWidth) m.style.left = Math.max(4, innerWidth - r.width - 4) + 'px';
    if (r.bottom > innerHeight) m.style.top = Math.max(4, innerHeight - r.height - 4) + 'px';
    fxCtxMenu = m;
    setTimeout(() => document.addEventListener('mousedown', onFxMenuOutside, true), 0);
  }
  function onFxMenuOutside(e) { if (fxCtxMenu && !fxCtxMenu.contains(e.target)) { closeFxMenu(); document.removeEventListener('mousedown', onFxMenuOutside, true); } }
  function onRowContext(e, row) {
    if (!fxSelected.has(row.path)) { fxSelected.clear(); fxSelected.add(row.path); fxLastClicked = row.path; paintTree(); }
    const targets = [...fxSelected];
    const dir = row.isDir ? row.path : row.path.slice(0, Math.max(row.path.lastIndexOf('\\'), row.path.lastIndexOf('/')));
    const rows = [
      item('Open', '', false, () => { closeFxMenu(); for (const p of targets) { const r = fxFlatRows.find((x) => x.path === p); if (r && !r.isDir) openPreviewTab(p, r.name); } }),
      item('Copy path', '', false, () => { closeFxMenu(); try { navigator.clipboard.writeText(targets.join('\n')); } catch {} }),
      item('Attach as context', '', false, () => { closeFxMenu(); targets.forEach(attachFileAsContext); }),
    ];
    // Another package adds the terminal; without it there is nothing to call.
    if (typeof openTerminalAt === 'function') rows.push(item('Open in terminal', '', false, () => { closeFxMenu(); openTerminalAt(dir); }));
    if (!row.isDir) rows.push(item('Open in editor', '', false, () => { closeFxMenu(); openInEditor(row.path); }));
    showFxMenu(e.clientX, e.clientY, rows);
  }
  async function attachFileAsContext(p) {
    const rel = relPath(p);
    try {
      const r = await api('/fs/read?path=' + encodeURIComponent(p));
      if (r.binary || r.image) return attachContext({ label: rel, text: '(binary file, ' + fxSize(r.size) + ')' });
      attachContext({ label: rel, text: r.text.length > 8000 ? r.text.slice(0, 8000) + '\n… truncated' : r.text });
    } catch (e) { attachContext({ label: rel, text: '(could not be read: ' + e.message + ')' }); }
  }
  async function openInEditor(p, line) {
    try { const r = await api('/fs/open-editor', { method: 'POST', body: JSON.stringify({ path: p, line }) }); if (!r.opened && r.url) openExternal(r.url); }
    catch (e) { alert(e.message); }
  }

  // ---------- fuzzy find by name, or ? to search contents ----------
  let fxSearchTimer = null;
  fxSearch.addEventListener('input', () => { clearTimeout(fxSearchTimer); fxSearchTimer = setTimeout(runFxSearch, 180); });
  async function runFxSearch() {
    const q = fxSearch.value;
    if (!q.trim()) { fxResults.classList.add('hidden'); fxTree.classList.remove('hidden'); return; }
    fxTree.classList.add('hidden'); fxResults.classList.remove('hidden');
    fxResults.innerHTML = ''; fxResults.appendChild(el('div', 'muted small pad', 'Searching…'));
    try {
      if (q.startsWith('?')) {
        const needle = q.slice(1);
        if (!needle.trim()) { fxResults.innerHTML = ''; fxResults.appendChild(el('div', 'muted small pad', 'Type to search file contents.')); return; }
        const r = await api('/fs/search?root=' + encodeURIComponent(fxRoot) + '&q=' + encodeURIComponent(needle));
        paintSearchResults(r.hits.map((h) => ({ kind: 'content', ...h })), r.truncated);
      } else {
        const r = await api('/fs/find?root=' + encodeURIComponent(fxRoot) + '&q=' + encodeURIComponent(q));
        paintSearchResults(r.hits.map((h) => ({ kind: 'name', ...h })), r.truncated);
      }
    } catch (e) { fxResults.innerHTML = ''; fxResults.appendChild(el('div', 'note error', e.message)); }
  }
  function paintSearchResults(hits, truncated) {
    fxResults.innerHTML = '';
    if (!hits.length) { fxResults.appendChild(el('div', 'muted small pad', 'No matches.')); return; }
    for (const h of hits.slice(0, 200)) {
      const b = el('button', 'fx-row'); b.type = 'button'; b.title = h.path;
      const ic = el('span', 'ic'); ic.innerHTML = h.isDir ? FX_FOLDER : FX_FILE; b.appendChild(ic);
      b.appendChild(el('span', 'nm', h.kind === 'content' ? relPath(h.path) + ':' + h.line : (h.rel || relPath(h.path))));
      if (h.kind === 'content') b.appendChild(el('span', 'fx-snippet', h.text.trim()));
      b.addEventListener('click', () => {
        if (h.isDir) return;
        if (h.kind === 'content') fxPendingHighlight = { path: h.path, startLine: h.line, endLine: h.line };
        openFileAt(h.path, baseName(h.path));
      });
      fxResults.appendChild(b);
    }
    if (truncated) fxResults.appendChild(el('div', 'muted small pad', 'Showing the first matches.'));
  }

  // ---------- tabs: single-click preview (replaced by the next one), a pin keeps it ----------
  function renderTabs() {
    fxTabsEl.innerHTML = ''; fxTabsEl.classList.toggle('hidden', !fxOpen.length);
    for (const tab of fxOpen) {
      const b = el('button', 'fx-tab' + (tab.path === fxActivePath ? ' active' : '') + (tab.preview ? ' preview' : ''));
      b.type = 'button'; b.title = tab.path;
      b.appendChild(el('span', 'fx-tab-name', tab.name));
      if (tab.dirty) b.appendChild(el('span', 'fx-tab-dot', '●'));
      const x = el('button', 'fx-tab-x', '×'); x.type = 'button'; x.title = 'Close';
      x.addEventListener('click', (e) => { e.stopPropagation(); closeFxTab(tab.path); });
      b.appendChild(x);
      b.addEventListener('click', () => activateTab(tab.path));
      b.addEventListener('dblclick', () => { tab.preview = false; renderTabs(); });
      fxTabsEl.appendChild(b);
    }
  }
  function openPreviewTab(p, name) {
    if (!filesOpen) openFiles();
    if (fxOpen.find((t) => t.path === p)) return activateTab(p);
    const tab = { path: p, name, preview: true, mode: defaultModeFor(p), text: null, dirty: false, commentedLines: new Set() };
    const prev = fxOpen.find((t) => t.preview);
    if (prev) fxOpen[fxOpen.indexOf(prev)] = tab; else fxOpen.push(tab);
    activateTab(p);
  }
  function pinTab(p, name) {
    if (!filesOpen) openFiles();
    let tab = fxOpen.find((t) => t.path === p);
    if (tab) tab.preview = false;
    else { tab = { path: p, name, preview: false, mode: defaultModeFor(p), text: null, dirty: false, commentedLines: new Set() }; fxOpen.push(tab); }
    activateTab(p);
  }
  function activateTab(p) { fxActivePath = p; fxPanel.classList.toggle('fx-file-open', true); renderTabs(); loadTabContent(p); }
  function closeFxTab(p) {
    const tab = fxOpen.find((t) => t.path === p); if (!tab) return;
    if (tab.dirty && !tab.shellOnly) saveTab(tab, { explicit: true }).catch(() => {});
    fxOpen = fxOpen.filter((t) => t.path !== p);
    if (fxActivePath === p) { const next = fxOpen[fxOpen.length - 1]; fxActivePath = next ? next.path : null; if (next) loadTabContent(next.path); }
    renderTabs(); if (!fxOpen.length) { fxPanel.classList.remove('fx-file-open'); renderActiveTab(); }
  }
  async function openFileAt(p, name, opts = {}) {
    // A page, a PDF or an SVG is more than its source: each renders in the Browser rather
    // than being printed as text here. (Clicking one used to show its markup, which read as
    // the file failing to open.)
    if (/\.(html?|pdf|svg)$/i.test(p)) return openFileInBrowser(p);
    if (opts.startLine) fxPendingHighlight = { path: p, startLine: opts.startLine, endLine: opts.endLine || opts.startLine };
    pinTab(p, name);
  }

  // ---------- loading and rendering the active tab ----------
  async function loadTabContent(p) {
    const tab = fxOpen.find((t) => t.path === p); if (!tab) return;
    if (tab.text != null || tab.binary || tab.image || tab.officeData || tab.loading) { renderActiveTab(); return; }
    tab.loading = true; renderActiveTab();
    try {
      const r = await api('/fs/read?path=' + encodeURIComponent(p));
      tab.loading = false; tab.mtimeMs = r.mtimeMs; tab.size = r.size;
      if (r.image) tab.image = true;
      else if (r.binary) {
        if (/\.(docx|xlsx|pptx)$/i.test(p)) { try { tab.officeData = await api('/fs/office?path=' + encodeURIComponent(p)); } catch { tab.binary = true; } }
        else tab.binary = true;
      } else { tab.text = r.text; tab.savedText = r.text; tab.truncated = r.truncated; }
    } catch (e) {
      tab.loading = false;
      // The server's machine does not have this file. In the app it may sit on the machine
      // this window is on instead (a file you have locally while the session runs on another
      // computer); the shell can read that, the way a dropped file is read.
      if (!(/not on this pc|not found|no path/i.test(e.message || '') && await tryShellRead(tab))) tab.error = notThere(e.message);
    }
    if (fxActivePath === p) renderActiveTab();
  }
  async function tryShellRead(tab) {
    const invoke = bridge(); if (!invoke) return false;
    try {
      const bytes = new Uint8Array(await invoke('dropped_file', { path: tab.path }));
      if (/\.(png|jpe?g|gif|webp|avif|bmp|ico)$/i.test(tab.path)) { tab.shellImageUrl = URL.createObjectURL(new Blob([bytes])); tab.image = true; return true; }
      if (bytes.includes(0)) { tab.binary = true; tab.size = bytes.length; return true; }
      tab.text = new TextDecoder().decode(bytes); tab.savedText = tab.text; tab.shellOnly = true; // no mtimeMs from the shell: this tab never saves
      return true;
    } catch { return false; }
  }
  function renderActiveTab() {
    const tab = activeTab();
    $('#fx-findbar').classList.add('hidden');
    if (!tab) { fxView.classList.add('hidden'); fxEmpty.classList.remove('hidden'); return; }
    fxEmpty.classList.add('hidden'); fxView.classList.remove('hidden'); fxView.classList.add('fx-rich'); fxView.innerHTML = '';
    if (tab.loading) { fxView.appendChild(el('div', 'muted small pad', 'Opening…')); return; }
    if (tab.error) { fxView.appendChild(el('div', 'note error', tab.error)); return; }
    // A link that asked to highlight lines needs the raw text, not a rendered preview.
    if (fxPendingHighlight?.path === tab.path && !tab.binary && !tab.image && !tab.officeData) tab.mode = 'edit';
    const editable = !tab.binary && !tab.image && !tab.officeData && tab.text != null && !tab.truncated && !tab.shellOnly;
    fxView.appendChild(buildBar(tab, editable));
    const body = el('div', 'fx-body'); fxView.appendChild(body);
    if (tab.conflict) body.appendChild(buildConflictNote(tab));
    if (tab.officeData) body.appendChild(renderOffice(tab.officeData));
    else if (tab.image) {
      const src = tab.shellImageUrl || localFileUrl(tab.path);
      if (isVideo(tab.path)) body.appendChild(videoEl(src));
      else if (isAudio(tab.path)) { const a = el('audio', 'md-audio'); a.controls = true; a.src = src; body.appendChild(a); }
      else { const img = el('img'); img.src = src; img.alt = tab.name; img.addEventListener('click', () => openImage(src, tab.name)); body.appendChild(img); }
    } else if (tab.binary) {
      body.appendChild(el('div', 'fx-note', tab.name + ' can’t be shown here. Download it to open it with its own app.'));
    } else if (editable && tab.mode === 'edit') {
      body.appendChild(buildEditor(tab));
    } else {
      body.appendChild(renderPreviewBody(tab));
      if (tab.truncated) body.appendChild(el('div', 'fx-note', 'Showing the first 512 KB of ' + fxSize(tab.size) + '. Too large to edit here.'));
    }
  }
  function buildBar(tab, editable) {
    const bar = el('div', 'fx-bar');
    bar.appendChild(el('span', 'fx-kind', fileKind(tab.path) + (tab.size != null ? ' · ' + fxSize(tab.size) : '')));
    if (editable && RICH_KINDS.test(tab.path)) {
      const tog = el('button', 'link-btn small', tab.mode === 'preview' ? 'Edit' : 'Preview'); tog.type = 'button';
      tog.addEventListener('click', () => { tab.mode = tab.mode === 'preview' ? 'edit' : 'preview'; renderActiveTab(); });
      bar.appendChild(tog);
    }
    if (editable) {
      const findBtn = el('button', 'link-btn small', 'Find'); findBtn.type = 'button';
      findBtn.addEventListener('click', () => { if (tab.mode === 'preview') { tab.mode = 'edit'; renderActiveTab(); } openFindBar(); });
      bar.appendChild(findBtn);
    }
    bar.appendChild(el('span', 'fx-spacer'));
    if (editable) {
      tab._dirtyDot = el('span', 'fx-dirty' + (tab.dirty ? '' : ' hidden'), '●'); bar.appendChild(tab._dirtyDot);
      tab._saveBtn = el('button', 'link-btn small', 'Save'); tab._saveBtn.type = 'button'; tab._saveBtn.disabled = !tab.dirty;
      tab._saveBtn.addEventListener('click', () => saveTab(tab, { explicit: true }));
      bar.appendChild(tab._saveBtn);
    }
    if (!tab.shellOnly) { const dl = el('button', 'link-btn small', 'Download'); dl.type = 'button'; dl.addEventListener('click', () => downloadFile(tab.path)); bar.appendChild(dl); }
    return bar;
  }
  function buildConflictNote(tab) {
    const n = el('div', 'note error fx-conflict');
    n.textContent = 'Your changes to ' + tab.name + ' weren’t saved because the file changed on disk. Reopen the file to see the latest version.';
    n.appendChild(el('br'));
    const btn = el('button', 'link-btn small', 'Reopen'); btn.type = 'button';
    btn.addEventListener('click', async () => { tab.conflict = false; tab.text = null; tab.savedText = null; tab.dirty = false; await loadTabContent(tab.path); });
    n.appendChild(btn);
    return n;
  }
  // A file rendered the way Claude shows one: a document, a table, indented data, code. Edit
  // mode (the same text) is one click away unless the file is too big to edit safely.
  function renderPreviewBody(tab) {
    const p = tab.path, text = tab.text || '';
    if (/\.(md|markdown|mdx)$/i.test(p)) { const d = el('div', 'prose fx-md'); d.dir = 'auto'; d.innerHTML = md(text); return d; }
    if (/\.(csv|tsv)$/i.test(p)) return csvTable(text, /\.tsv$/i.test(p) ? '\t' : ',');
    const pre = el('pre', 'fx-code');
    if (/\.json$/i.test(p)) { try { pre.textContent = JSON.stringify(JSON.parse(text), null, 2); return pre; } catch {} }
    pre.textContent = text; return pre;
  }
  // CSV as a table: quoted fields, doubled quotes and line breaks inside quotes, as
  // spreadsheets write them. The first 500 rows; the rest is in Edit and Download.
  function csvTable(text, sep) {
    const rows = []; let row = [], f = '', q = false;
    for (let i = 0; i < text.length && rows.length < 501; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
      else if (c === '"') q = true;
      else if (c === sep) { row.push(f); f = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
      else f += c;
    }
    if (f || row.length) { row.push(f); rows.push(row); }
    const wrap = el('div', 'fx-table-wrap'), t = el('table', 'fx-table');
    rows.slice(0, 501).forEach((cells, i) => { const tr = el('tr'); for (const v of cells) tr.appendChild(el(i ? 'td' : 'th', null, v)); t.appendChild(tr); });
    wrap.appendChild(t);
    if (rows.length > 500) wrap.appendChild(el('div', 'fx-note', 'The first 500 rows.'));
    return wrap;
  }
  // Office documents: a zip of XML, read with zlib server-side (lib/files.mjs) — no viewer,
  // just the words: paragraphs and headings, a table as a table, sheet rows, slide text.
  function renderOffice(data) {
    const wrap = el('div', 'fx-office prose');
    if (data.kind === 'docx') {
      for (const b of data.blocks) {
        if (b.type === 'heading') wrap.appendChild(el('h' + Math.min(6, Math.max(1, b.level || 1)), null, b.text));
        else if (b.type === 'table') {
          const t = el('table', 'fx-table');
          for (const row of b.rows) { const tr = el('tr'); for (const c of row) tr.appendChild(el('td', null, c)); t.appendChild(tr); }
          const w = el('div', 'fx-table-wrap'); w.appendChild(t); wrap.appendChild(w);
        } else if (b.text) wrap.appendChild(el('p', null, b.text));
      }
      if (data.truncated) wrap.appendChild(el('div', 'fx-note', 'Showing the first part of the document.'));
    } else if (data.kind === 'xlsx') {
      for (const sheet of data.sheets) {
        wrap.appendChild(el('h3', null, sheet.name));
        const t = el('table', 'fx-table');
        for (const row of sheet.rows) { const tr = el('tr'); for (const c of row) tr.appendChild(el('td', null, c)); t.appendChild(tr); }
        const w = el('div', 'fx-table-wrap'); w.appendChild(t); wrap.appendChild(w);
      }
      if (!data.sheets.length) wrap.appendChild(el('div', 'fx-note', 'No sheets found.'));
    } else if (data.kind === 'pptx') {
      data.slides.forEach((s, i) => {
        const card = el('div', 'fx-slide');
        card.appendChild(el('div', 'fx-slide-n', 'Slide ' + (i + 1)));
        for (const t of s.texts) card.appendChild(el('div', 'fx-slide-text', t));
        wrap.appendChild(card);
      });
      if (!data.slides.length) wrap.appendChild(el('div', 'fx-note', 'No slides found.'));
    }
    return wrap;
  }

  // ---------- edit in place: line numbers, Tab, Ctrl/Cmd+S, a + per line for comments ----------
  const FX_LINE_H = 18;
  function buildEditor(tab) {
    const wrap = el('div', 'fx-editor');
    const gutterWrap = el('div', 'fx-editor-gutter'), gutterInner = el('div', 'fx-gutter-inner');
    gutterWrap.appendChild(gutterInner);
    const ta = el('textarea', 'fx-editor-ta'); ta.value = tab.text ?? ''; ta.spellcheck = false; ta.wrap = 'off';
    ta.setAttribute('autocapitalize', 'off'); ta.setAttribute('autocorrect', 'off');
    wrap.appendChild(gutterWrap); wrap.appendChild(ta);
    tab._ta = ta; tab._gutterInner = gutterInner;
    function paintGutter() {
      const n = Math.min((ta.value.match(/\n/g)?.length || 0) + 1, 20000);
      if (gutterInner.children.length !== n) {
        gutterInner.innerHTML = '';
        for (let i = 1; i <= n; i++) {
          const row = el('div', 'fx-gline'); row.style.height = FX_LINE_H + 'px'; row.dataset.n = i;
          row.appendChild(el('span', 'fx-gnum', String(i)));
          if (i <= 5000) {
            const add = el('button', 'fx-gadd', '+'); add.type = 'button'; add.title = 'Add comment';
            add.addEventListener('click', (e) => { e.stopPropagation(); openCommentPopover(tab, i, i, row); });
            row.appendChild(add);
          }
          gutterInner.appendChild(row);
        }
      }
      for (const row of gutterInner.children) row.classList.toggle('commented', tab.commentedLines?.has(Number(row.dataset.n)));
    }
    paintGutter();
    ta.addEventListener('scroll', () => { gutterInner.style.transform = 'translateY(-' + ta.scrollTop + 'px)'; removeSelBtn(); });
    ta.addEventListener('input', () => {
      tab.text = ta.value; tab.dirty = tab.text !== tab.savedText; tab.preview = false;
      paintGutter(); renderTabs();
      if (tab._dirtyDot) tab._dirtyDot.classList.toggle('hidden', !tab.dirty);
      if (tab._saveBtn) tab._saveBtn.disabled = !tab.dirty;
      clearTimeout(tab._saveTimer); if (fxAutoSave) tab._saveTimer = setTimeout(() => saveTab(tab, { explicit: false }), 900);
    });
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') { e.preventDefault(); const s = ta.selectionStart, en = ta.selectionEnd; ta.value = ta.value.slice(0, s) + '\t' + ta.value.slice(en); ta.selectionStart = ta.selectionEnd = s + 1; ta.dispatchEvent(new Event('input')); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveTab(tab, { explicit: true }); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); openFindBar(); }
    });
    ta.addEventListener('mouseup', () => showSelectionCommentButton(tab, ta));
    ta.addEventListener('keyup', (e) => { if (e.shiftKey) showSelectionCommentButton(tab, ta); });
    ta.addEventListener('blur', removeSelBtn);
    if (fxPendingHighlight?.path === tab.path) { applyHighlight(ta, fxPendingHighlight); fxPendingHighlight = null; }
    return wrap;
  }
  function applyHighlight(ta, { startLine, endLine }) {
    const lines = ta.value.split('\n');
    let start = 0; for (let i = 0; i < startLine - 1 && i < lines.length; i++) start += lines[i].length + 1;
    let end = start; for (let i = startLine - 1; i < (endLine || startLine) && i < lines.length; i++) end += lines[i].length + 1;
    end = Math.max(start, end - 1);
    ta.focus(); ta.setSelectionRange(start, end);
    ta.scrollTop = Math.max(0, (startLine - 1) * FX_LINE_H - ta.clientHeight / 2);
  }
  async function saveTab(tab, { explicit } = {}) {
    if (!tab.dirty && !explicit) return;
    if (tab._saving) return; tab._saving = true;
    try {
      const r = await api('/fs/write', { method: 'POST', body: JSON.stringify({ path: tab.path, text: tab.text, mtimeMs: tab.mtimeMs }) });
      tab.savedText = tab.text; tab.mtimeMs = r.mtimeMs; tab.size = r.size; tab.dirty = false; tab.conflict = false;
      if (tab._dirtyDot) tab._dirtyDot.classList.add('hidden'); if (tab._saveBtn) tab._saveBtn.disabled = true;
      renderTabs();
    } catch (e) {
      if (e.status === 409) { tab.conflict = true; if (fxActivePath === tab.path) renderActiveTab(); }
    } finally { tab._saving = false; }
  }
  // Find in the open file: Ctrl/Cmd+F inside the panel, scoped to whichever tab is open.
  let fxFindMatches = [], fxFindIndex = -1;
  function openFindBar() {
    const tab = activeTab(); if (!tab?._ta) return;
    $('#fx-findbar').classList.remove('hidden');
    const input = $('#fx-find-input'); input.value = ''; input.focus(); updateFindMatches();
  }
  function closeFindBar() { $('#fx-findbar').classList.add('hidden'); fxFindMatches = []; fxFindIndex = -1; }
  function updateFindMatches() {
    const ta = activeTab()?._ta; const q = $('#fx-find-input').value;
    fxFindMatches = [];
    if (ta && q) { const hay = ta.value.toLowerCase(), needle = q.toLowerCase(); let i = 0; while ((i = hay.indexOf(needle, i)) !== -1) { fxFindMatches.push(i); i += Math.max(1, needle.length); } }
    if (fxFindMatches.length) gotoMatch(0, q.length); else $('#fx-find-count').textContent = q ? '0/0' : '';
  }
  function gotoMatch(idx, len) {
    const ta = activeTab()?._ta; if (!ta || !fxFindMatches.length) return;
    fxFindIndex = (idx + fxFindMatches.length) % fxFindMatches.length;
    const start = fxFindMatches[fxFindIndex];
    ta.focus(); ta.setSelectionRange(start, start + len);
    ta.scrollTop = Math.max(0, (ta.value.slice(0, start).match(/\n/g)?.length || 0) * FX_LINE_H - ta.clientHeight / 2);
    $('#fx-find-count').textContent = (fxFindIndex + 1) + '/' + fxFindMatches.length;
  }
  $('#fx-find-input').addEventListener('input', updateFindMatches);
  $('#fx-find-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); gotoMatch(fxFindIndex + (e.shiftKey ? -1 : 1), $('#fx-find-input').value.length); }
    else if (e.key === 'Escape') { e.preventDefault(); closeFindBar(); activeTab()?._ta?.focus(); }
  });
  $('#fx-find-next').addEventListener('click', () => gotoMatch(fxFindIndex + 1, $('#fx-find-input').value.length));
  $('#fx-find-prev').addEventListener('click', () => gotoMatch(fxFindIndex - 1, $('#fx-find-input').value.length));
  $('#fx-find-close').addEventListener('click', closeFindBar);
  fxPanel.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && activeTab()?._ta) { e.preventDefault(); openFindBar(); } });

  // ---------- comments: the + beside a line, or a selection, attach a note to the next message ----------
  let fxSelBtn = null;
  function removeSelBtn() { fxSelBtn?.remove(); fxSelBtn = null; }
  function showSelectionCommentButton(tab, ta) {
    removeSelBtn();
    const s = ta.selectionStart, e2 = ta.selectionEnd; if (s === e2) return;
    const l1 = ta.value.slice(0, s).split('\n').length, l2 = ta.value.slice(0, e2).split('\n').length;
    const btn = el('button', 'fx-sel-comment', 'Add comment'); btn.type = 'button';
    const r = ta.getBoundingClientRect();
    const top = r.top + (Math.max(l1, l2) - 1) * FX_LINE_H - ta.scrollTop;
    btn.style.left = Math.max(r.left, r.right - 118) + 'px'; btn.style.top = Math.max(r.top, Math.min(top, r.bottom - 26)) + 'px';
    btn.addEventListener('click', () => { openCommentPopover(tab, Math.min(l1, l2), Math.max(l1, l2), btn); removeSelBtn(); });
    document.body.appendChild(btn); fxSelBtn = btn;
  }
  let fxPopover = null;
  function closeFxPopover() { fxPopover?.remove(); fxPopover = null; document.removeEventListener('mousedown', onFxPopoverOutside, true); }
  function onFxPopoverOutside(e) { if (fxPopover && !fxPopover.contains(e.target)) closeFxPopover(); }
  function openCommentPopover(tab, l1, l2, anchorEl) {
    closeFxPopover();
    const pop = el('div', 'fx-comment-pop');
    const ta2 = el('textarea', 'fx-comment-ta'); ta2.placeholder = 'Add a comment for Claude…'; ta2.rows = 3;
    pop.appendChild(ta2);
    const row = el('div', 'fx-comment-row');
    const cancel = el('button', 'link-btn small', 'Cancel'); cancel.type = 'button'; cancel.addEventListener('click', closeFxPopover);
    const add = el('button', 'btn btn-primary small', 'Add comment'); add.type = 'button';
    add.addEventListener('click', () => {
      const text = ta2.value.trim(); if (!text) return;
      const label = relPath(tab.path) + '#L' + l1 + (l2 > l1 ? '-L' + l2 : '');
      attachContext({ label, text });
      tab.commentedLines ||= new Set(); for (let i = l1; i <= l2; i++) tab.commentedLines.add(i);
      closeFxPopover(); if (fxActivePath === tab.path) renderActiveTab();
    });
    row.appendChild(cancel); row.appendChild(add); pop.appendChild(row);
    document.body.appendChild(pop);
    const r = (anchorEl || tab._ta).getBoundingClientRect();
    pop.style.left = Math.max(4, Math.min(r.left, innerWidth - 300)) + 'px'; pop.style.top = Math.max(4, Math.min(r.top, innerHeight - 160)) + 'px';
    ta2.focus(); fxPopover = pop;
    setTimeout(() => document.addEventListener('mousedown', onFxPopoverOutside, true), 0);
  }

  // ---------- live refresh: an open file (and its preview) catches up when it changes on disk ----------
  async function pollActive() {
    if (!filesOpen) return;
    const tab = activeTab(); if (!tab || tab.shellOnly || (tab.text == null && !tab.officeData && !tab.image)) return;
    try {
      const r = await api('/fs/stat?path=' + encodeURIComponent(tab.path));
      if (r.mtimeMs === tab.mtimeMs) return;
      if (tab.dirty) { return; } // left alone; the next save's own check is what catches this
      tab.text = null; tab.officeData = null; tab.binary = false; tab.image = false; tab.savedText = null;
      await loadTabContent(tab.path);
    } catch {}
  }

  // Download by the server's /api/file?download: in the app, the system browser saves it
  // (a webview does not always save a download); in a browser, an ordinary download.
  function downloadFile(p) {
    const url = localFileUrl(p) + '&download=1';
    if (window.__TAURI__?.opener?.openUrl) return openExternal(location.origin + url);
    const a = el('a'); a.href = url; a.download = baseName(p); document.body.appendChild(a); a.click(); a.remove();
  }
  // "Not on this PC" on its own reads as a bug. Say whose disk was looked at and why it can
  // differ from the window you are in.
  function notThere(msg) {
    if (!/not on this pc/i.test(msg || '')) return msg;
    const host = state.host && state.host !== 'this machine' ? '“' + state.host + '”' : 'the computer running this session';
    return 'This file is not on ' + host + ', which is where the session runs. If it is on another computer, open that one from the account menu.';
  }
  // ---------- the pane's own menu: Auto save, on by default ----------
  menuFor('#fx-menu-btn', '#fx-menu-pop', (m) => {
    m.innerHTML = '';
    const row = el('div', 'menu-item menu-switch');
    row.appendChild(el('span', 'menu-label', 'Auto save'));
    row.appendChild(el('span', 'desc', 'Saves a file a moment after you stop typing.'));
    const sw = toggleEl(fxAutoSave, (on) => { fxAutoSave = on; try { localStorage.setItem('cr.fx.autosave', on ? '1' : '0'); } catch {} });
    sw.setAttribute('aria-label', 'Toggle Auto save'); row.appendChild(sw);
    m.appendChild(row);
  });
  // ---------- the tree column drags wider or narrower, inside the panel itself ----------
  (function fxSideResize() {
    const h = $('#fx-side-resizer'); if (!h) return;
    let w = 0; try { w = Number(localStorage.getItem('cr.fx.sidew')) || 0; } catch {}
    const apply = (px) => fxPanel.style.setProperty('--fx-side-w', px + 'px');
    if (w) apply(w);
    h.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault(); h.setPointerCapture(e.pointerId);
      const x0 = e.clientX, w0 = $('#fx-side').getBoundingClientRect().width;
      const move = (ev) => { w = Math.round(Math.max(160, Math.min(fxPanel.getBoundingClientRect().width - 200, w0 + (ev.clientX - x0)))); apply(w); };
      const up = () => { h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); try { localStorage.setItem('cr.fx.sidew', String(w)); } catch {} };
      h.addEventListener('pointermove', move); h.addEventListener('pointerup', up);
    });
  })();

  // ---------- terminal: a shell pane like Desktop's, several tabs, Claude's own commands too ----------
  // xterm.js (~340 KB) is only fetched the first time a tab actually opens - dynamic import,
  // not a <script> in the page, so every other load is none the heavier for a pane most
  // visits never open. Served from node_modules by the server (vendor/xterm, vendor/xterm-fit);
  // no build step, no CDN.
  const termPanel = $('#terminal-panel'), termTabsEl = $('#term-tabs'), termStage = $('#term-stage');
  let terminalOpen = false;
  const term = { cwd: '', tabs: [], active: null }; // tabs: { id, title, alive, running, crashed, el, banner, xterm, fit, ws }
  const findTermTab = (id) => term.tabs.find((t) => t.id === id);
  let xtermMod = null;
  async function ensureXterm() {
    if (xtermMod) return xtermMod;
    if (!document.getElementById('xterm-css')) {
      const link = document.createElement('link'); link.id = 'xterm-css'; link.rel = 'stylesheet'; link.href = '/vendor/xterm/xterm.css';
      document.head.appendChild(link);
    }
    const [{ Terminal }, { FitAddon }] = await Promise.all([import('/vendor/xterm/xterm.mjs'), import('/vendor/xterm-fit/addon-fit.mjs')]);
    return (xtermMod = { Terminal, FitAddon });
  }
  // A theme close enough to the app's own that the pane does not read as a hole punched
  // through it - exact parity is not the point, xterm.js has its own idea of "dim" colours.
  function termTheme() {
    const cs = getComputedStyle(document.documentElement);
    const v = (name, fallback) => cs.getPropertyValue(name).trim() || fallback;
    return { background: v('--bg-000', '#1a1a1a'), foreground: v('--ink', '#eee'), cursor: v('--ink', '#eee'), selectionBackground: 'rgba(120,150,255,.35)' };
  }
  function termWsUrl(sessionId, tabId) {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${location.host}/api/terminal/ws?token=${encodeURIComponent(state.token)}&session=${encodeURIComponent(sessionId)}&tab=${encodeURIComponent(tabId)}`;
  }
  function writeTermInput(tab, text) { if (tab.ws && tab.ws.readyState === WebSocket.OPEN) tab.ws.send(JSON.stringify({ t: 'input', d: text })); }
  function connectTab(tab) {
    const ws = new WebSocket(termWsUrl(state.current, tab.id));
    tab.ws = ws;
    ws.addEventListener('message', (ev) => {
      let msg; try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.t === 'snapshot') { tab.xterm.reset(); if (msg.data) tab.xterm.write(msg.data); applyTabInfo(tab, msg.tab); }
      else if (msg.t === 'data') tab.xterm.write(msg.d);
      else if (msg.t === 'state') { tab.running = msg.running; tab.alive = msg.alive; paintTermTabs(); }
      else if (msg.t === 'exit') { tab.alive = false; tab.running = false; tab.crashed = !!msg.crashed; paintTermTabs(); paintTabBanner(tab); }
      else if (msg.t === 'restarted') { tab.alive = true; tab.running = false; tab.crashed = false; tab.xterm.reset(); paintTermTabs(); paintTabBanner(tab); }
      else if (msg.t === 'error') toast(msg.text);
    });
    ws.addEventListener('close', () => { if (tab.ws === ws) tab.ws = null; });
  }
  function applyTabInfo(tab, info) { Object.assign(tab, { title: info.title, cwd: info.cwd, alive: info.alive, running: info.running, crashed: info.crashed, exitCode: info.exitCode }); paintTermTabs(); paintTabBanner(tab); }
  function paintTabBanner(tab) { tab.banner.classList.toggle('hidden', tab.alive); }
  async function addTabView(info) {
    const { Terminal, FitAddon } = await ensureXterm();
    const tab = { ...info, el: null, banner: null, xterm: null, fit: null, ws: null };
    const container = el('div', 'term-view hidden');
    const banner = el('div', 'term-banner hidden');
    banner.appendChild(el('span', null, 'Shell exited.'));
    const restartBtn = el('button', 'btn btn-ghost small', 'Restart'); restartBtn.type = 'button';
    restartBtn.addEventListener('click', () => api(`/sessions/${state.current}/terminal/tabs/${tab.id}/restart`, { method: 'POST' }).catch((e) => toast(e.message)));
    banner.appendChild(restartBtn);
    container.appendChild(banner);
    const xtermHost = el('div', 'term-xterm');
    container.appendChild(xtermHost);
    termStage.appendChild(container);
    const xterm = new Terminal({ fontSize: 13, cursorBlink: true, convertEol: true, scrollback: 5000, theme: termTheme() });
    const fit = new FitAddon();
    xterm.loadAddon(fit);
    xterm.open(xtermHost);
    // Ctrl+` toggles the pane even while it holds the keyboard - returning false tells xterm
    // this one is not its to handle, the same way VS Code's own terminal leaves it alone.
    xterm.attachCustomKeyEventHandler((ev) => { if ((ev.ctrlKey || ev.metaKey) && ev.code === 'Backquote' && ev.type === 'keydown') { toggleTerminal(); return false; } return true; });
    Object.assign(tab, { el: container, banner });
    xterm.onData((d) => writeTermInput(tab, d));
    xterm.onResize(({ cols, rows }) => { if (tab.ws && tab.ws.readyState === WebSocket.OPEN) tab.ws.send(JSON.stringify({ t: 'resize', cols, rows })); });
    container.addEventListener('contextmenu', (e) => { e.preventDefault(); showTermCtxMenu(tab, e.clientX, e.clientY); });
    tab.xterm = xterm; tab.fit = fit;
    term.tabs.push(tab);
    connectTab(tab);
    paintTabBanner(tab);
    return tab;
  }
  function resizeActiveTerm() { const tab = findTermTab(term.active); if (!tab) return; try { tab.fit.fit(); } catch {} }
  // One rAF after becoming visible is sometimes still a frame before the phone's
  // position:fixed sheet (or the panel's own flex layout) has taken its final size - fit()
  // then measures too small, and the rest of the pane shows through as xterm's own viewport
  // background instead of the grid growing to fill it. A second rAF is one frame later, past it.
  const doubleRaf = (fn) => requestAnimationFrame(() => requestAnimationFrame(fn));
  // The panel's own drag-resize changes a CSS variable, not the viewport, so a window
  // 'resize' event never fires for it - a ResizeObserver on the stage catches both that
  // and an ordinary window resize in one place.
  const termResizeObserver = new ResizeObserver(() => { if (terminalOpen) resizeActiveTerm(); }); // fires for the mini box too, so the live view still fits it
  termResizeObserver.observe(termStage);
  // A [title](#terminal/<id>) link in a message (lib/app-prompt.mjs): open the pane at that tab.
  document.addEventListener('click', async (e) => {
    const a = e.target.closest?.('a.term-link'); if (!a) return;
    e.preventDefault();
    const id = a.dataset.tab;
    if (!terminalOpen || mini?.kind === 'terminal' || !findTermTab(id)) await openTerminal();
    if (findTermTab(id)) showTerminalTab(id); else toast('That terminal tab is closed.');
  });
  function showTerminalTab(id) {
    const tab = findTermTab(id);
    if (!tab) return;
    if (!terminalOpen) { openTerminal().then(() => showTerminalTab(id)); return; }
    for (const t of term.tabs) t.el.classList.toggle('hidden', t.id !== id);
    term.active = id;
    paintTermTabs();
    doubleRaf(() => { resizeActiveTerm(); tab.xterm.focus(); });
  }
  function paintTermTabs() {
    termTabsEl.innerHTML = '';
    for (const tab of term.tabs) {
      const b = el('div', 'pv-tab term-tab' + (tab.id === term.active ? ' on' : '') + (!tab.alive ? ' term-dead' : ''));
      b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(tab.id === term.active)); b.title = tab.title || 'Terminal';
      if (tab.running) b.appendChild(el('span', 'term-dot'));
      const name = el('span', 'pv-tab-name', tab.title || 'Terminal'); name.dir = 'auto'; b.appendChild(name);
      const x = el('button', 'pv-tab-x'); x.type = 'button'; x.title = 'Close terminal'; x.setAttribute('aria-label', 'Close terminal');
      x.innerHTML = '<svg viewBox="0 0 20 20" width="11" height="11"><path d="M5 5l10 10M15 5L5 15" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
      x.addEventListener('click', (e) => { e.stopPropagation(); closeTermTab(tab); });
      b.appendChild(x);
      b.addEventListener('click', () => showTerminalTab(tab.id));
      termTabsEl.appendChild(b);
    }
  }
  async function newTermTab(cwd) {
    let info;
    try { info = await api(`/sessions/${state.current}/terminal/tabs`, { method: 'POST', body: JSON.stringify({ cwd: cwd || state.cwd || '' }) }); }
    catch (e) { toast(e.message); return null; }
    const tab = await addTabView(info);
    paintTermTabs();
    showTerminalTab(tab.id);
    return tab;
  }
  // A command still running is the one thing closing a tab should not do by surprise -
  // Desktop's own words for asking first.
  function closeTermTab(tab) {
    if (tab.running && !confirm(`A command is still running in ${tab.title || 'this terminal'}. Closing the terminal stops it.`)) return;
    api(`/sessions/${state.current}/terminal/tabs/${tab.id}`, { method: 'DELETE' }).catch(() => {});
    try { tab.ws?.close(); } catch {}
    try { tab.xterm.dispose(); } catch {}
    tab.el.remove();
    term.tabs = term.tabs.filter((t) => t !== tab);
    if (term.active === tab.id) { term.active = null; if (term.tabs.length) showTerminalTab(term.tabs[term.tabs.length - 1].id); else closeTerminal(); }
    else paintTermTabs();
  }
  function disposeTermTabs() {
    for (const t of term.tabs) { try { t.ws?.close(); } catch {} try { t.xterm.dispose(); } catch {} t.el.remove(); }
    term.tabs = []; term.active = null;
  }
  async function loadTermTabs() {
    disposeTermTabs();
    term.cwd = state.cwd || '';
    let list = [];
    try { list = (await api(`/sessions/${state.current}/terminal/tabs`)).tabs; } catch (e) { toast(e.message); }
    if (!list.length) { await newTermTab(); return; }
    for (const info of list) await addTabView(info);
    paintTermTabs();
    showTerminalTab(term.tabs[0].id);
  }
  async function openTerminal() { closeArtifacts();
    if (!state.current) { toast('Start a conversation first.'); return; }
    if (mini?.kind === 'terminal') restoreMini();
    if (tasksOpen) closeTasks(); if (previewOpen) closePreview(); if (filesOpen) closeFiles(); if (changesOpen) closeChanges(); if (btwOpen) closeBtwPanel();
    terminalOpen = true;
    termPanel.classList.remove('hidden', 'mini');
    app.classList.add('panel-open');
    if (term.cwd !== (state.cwd || '') || !term.tabs.length) await loadTermTabs();
    else doubleRaf(resizeActiveTerm);
  }
  function closeTerminal() { if (mini?.kind === 'terminal') restoreMini(); terminalOpen = false; termPanel.classList.add('hidden'); app.classList.remove('panel-open'); }
  async function toggleTerminal() { terminalOpen && mini?.kind !== 'terminal' ? closeTerminal() : await openTerminal(); }
  $('#term-new').addEventListener('click', () => newTermTab());
  $('#term-close').addEventListener('click', closeTerminal);
  $('#term-min').addEventListener('click', () => (mini?.kind === 'terminal' ? restoreMini() : minimizePane(termPanel, 'terminal')));
  // Right-click on the pane itself: Copy, Paste, Attach selection as context - the same
  // menu element the sidebar and Worktrees use, built for this instead.
  function showTermCtxMenu(tab, x, y) {
    const sel = tab.xterm.getSelection();
    ctx.innerHTML = '';
    const add = (label, fn, disabled) => {
      const b = item(label, '', false, () => { ctx.classList.add('hidden'); fn(); });
      if (disabled) { b.disabled = true; b.classList.add('disabled'); }
      ctx.appendChild(b);
    };
    add('Copy', () => { if (sel) navigator.clipboard?.writeText(sel).catch(() => {}); }, !sel);
    add('Paste', async () => { try { const t = await navigator.clipboard.readText(); if (t) writeTermInput(tab, t); } catch {} });
    add('Attach selection as context', () => attachContext({ label: 'Terminal · ' + (tab.title || 'Terminal'), text: sel }), !sel);
    ctx.classList.remove('hidden');
    if (!isPhone()) { const r = ctx.getBoundingClientRect(); ctx.style.left = Math.min(x, window.innerWidth - r.width - 8) + 'px'; ctx.style.top = Math.min(y, window.innerHeight - r.height - 8) + 'px'; }
  }
  // Claude opened or used a tab: shown right away, the same pane the person would open.
  async function onTerminalTabEvent(info) {
    if (!terminalOpen) await openTerminal();
    if (!findTermTab(info.id)) { await addTabView(info); paintTermTabs(); }
    showTerminalTab(info.id);
  }
  // openTerminalAt(dir): what the Files package's "Open in terminal" calls. runInTerminal:
  // what the composer's "!" command and Claude's own run_in_terminal share - run a command
  // in a tab the person can see, and (unless told not to) hand its output to the next message.
  async function openTerminalAt(dir) {
    if (!state.current) { toast('Start a conversation first.'); return null; }
    await openTerminal();
    return newTermTab(dir);
  }
  async function runInTerminal(command, { send = true, cwd } = {}) {
    if (!state.current) { toast('Start a conversation first.'); return null; }
    await openTerminal();
    let tab = term.active ? findTermTab(term.active) : null;
    if (!tab || !tab.alive) tab = await newTermTab(cwd);
    if (!tab) return null;
    showTerminalTab(tab.id);
    let r;
    try { r = await api(`/sessions/${state.current}/terminal/tabs/${tab.id}/run`, { method: 'POST', body: JSON.stringify({ command }) }); }
    catch (e) { toast(e.message); return null; }
    if (r.error) { toast(r.error); return r; }
    if (send) attachContext({ label: 'Terminal · ' + command, text: (r.output || '(no output)') + (r.exitCode ? '\n(exit code ' + r.exitCode + ')' : '') });
    return r;
  }

  // ---------- worktrees: a second checkout of the same repository, on its own branch ----------
  async function makeWorktree(cwd) {
    const branch = prompt('New branch for this worktree', 'claude/' + new Date().toISOString().slice(5, 10).replace('-', ''));
    if (!branch || !branch.trim()) return null;
    toast('Making the worktree. A big repository takes a while…');
    try {
      const w = await api('/worktrees', { method: 'POST', body: JSON.stringify({ cwd, branch: branch.trim() }) });
      state.cwd = w.path; try { localStorage.setItem('cr.cwd', w.path); } catch {}
      renderProjectChip();
      location.hash = '#/';
      toast(`Worktree ready on ${w.branch}. The next session starts there.`);
      return w;
    } catch (e) { alert(e.message); return null; }
  }
  async function showWorktrees(cwd) {
    if (!cwd) return alert('This session has no folder.');
    ctx.innerHTML = '';
    ctx.appendChild(el('div', 'menu-title', 'Worktrees'));
    ctx.appendChild(el('div', 'muted small pad', 'Reading…'));
    ctx.classList.remove('hidden');
    let d;
    try { d = await api('/worktrees?cwd=' + encodeURIComponent(cwd)); } catch (e) { d = { git: false, error: e.message }; }
    ctx.innerHTML = '';
    ctx.classList.remove('hidden'); // ditto: opened from a menu item, whose click closes menus
    ctx.appendChild(el('div', 'menu-title', 'Worktrees'));
    if (!d.git) { ctx.appendChild(el('div', 'muted small pad', d.error || 'Not a git repository.')); return; }
    for (const w of d.worktrees) {
      const row = el('div', 'wt-row');
      row.appendChild(el('span', 'nm', w.branch || '(detached)'));
      if (w.main) row.appendChild(el('span', 'tag', 'main checkout'));
      if (w.gone) row.appendChild(el('span', 'tag', 'missing'));
      row.title = w.path;
      const use = el('button', 'link-btn small', 'New session'); use.type = 'button';
      use.addEventListener('click', () => { ctx.classList.add('hidden'); state.cwd = w.path; try { localStorage.setItem('cr.cwd', w.path); } catch {} renderProjectChip(); location.hash = '#/'; });
      row.appendChild(use);
      if (w.ours && !w.main) {
        const rm = el('button', 'link-btn small danger', 'Remove'); rm.type = 'button';
        rm.addEventListener('click', async () => {
          if (!confirm('Remove the worktree at ' + w.path + '? The branch itself stays.')) return;
          try { await api('/worktrees', { method: 'DELETE', body: JSON.stringify({ path: w.path }) }); ctx.classList.add('hidden'); toast('Worktree removed.'); }
          catch (e) { alert(e.message); }
        });
        row.appendChild(rm);
      }
      ctx.appendChild(row);
    }
    ctx.appendChild(el('div', 'menu-sep'));
    ctx.appendChild(item('New worktree…', 'A fresh branch, checked out beside the repository', false, () => { ctx.classList.add('hidden'); makeWorktree(cwd); }));
    if (!isPhone()) { const r = ctx.getBoundingClientRect(); ctx.style.left = Math.max(8, window.innerWidth - r.width - 24) + 'px'; ctx.style.top = '64px'; }
  }

  // ---------- the pull request for this branch: checks, reviews, auto-merge ----------
  let prData = null, prTimer = null;
  function stopPrWatch() { clearInterval(prTimer); prTimer = null; }
  function watchPr() { stopPrWatch(); refreshPr(); prTimer = setInterval(() => { if (!document.hidden && state.current) refreshPr(); }, 60000); }
  async function refreshPr(fresh) {
    const chip = $('#sb-pr-state');
    if (!state.current) { chip.classList.add('hidden'); return; }
    try { prData = await api(`/sessions/${state.current}/pr` + (fresh ? '?fresh=1' : '')); } catch { prData = null; }
    if (!prData?.has) { chip.classList.add('hidden'); return; }
    const c = prData.checks;
    // Red beats amber beats green: what needs a person comes first.
    const bad = c.failed > 0 || prData.review === 'CHANGES_REQUESTED';
    const run = !bad && c.pending > 0;
    chip.className = 'sb-pr-chip' + (bad ? ' bad' : run ? ' run' : c.total || prData.review === 'APPROVED' ? ' ok' : '');
    const bits = ['#' + prData.number];
    if (c.failed) bits.push(c.failed + ' failing');
    else if (c.pending) bits.push(c.pending + ' running');
    else if (c.total) bits.push('checks pass');
    if (prData.review === 'CHANGES_REQUESTED') bits.push('changes requested');
    else if (prData.review === 'APPROVED') bits.push('approved');
    if (prData.autoMerge) bits.push('auto-merge');
    $('#sb-pr-label').textContent = bits.join(' · ');
    chip.title = prData.title || '';
    chip.classList.remove('hidden');
    $('#sb-pr').classList.add('hidden'); // there is already one: no point offering to make another
  }
  // A PR row for the Related / Stacked lists below: "#123 title", a draft tag, opens on GitHub.
  const prRow = (p) => item('#' + p.number + ' ' + (p.title || ''), '', false, () => window.open(p.url, '_blank', 'noopener'), { tag: p.draft ? 'draft' : '' });
  function renderPrMenu(m) {
    m.innerHTML = '';
    if (!prData?.has) return;
    const row = (k, v) => { const r = el('div', 'row'); r.appendChild(el('span', 'k', k)); r.appendChild(el('span', 'v', v)); m.appendChild(r); };
    m.appendChild(el('div', 'menu-title', '#' + prData.number + ' · ' + (prData.draft ? 'draft' : String(prData.state || '').toLowerCase())));
    row('Title', prData.title || '');
    row('Branch', prData.branch || '');
    const c = prData.checks;
    row('Checks', c.total ? `${c.passed} passed, ${c.failed} failed, ${c.pending} running` : 'none');
    for (const f of c.failing) {
      const b = item('✕ ' + f.name, 'Open the failing run', false, () => { if (f.url) window.open(f.url, '_blank', 'noopener'); });
      b.classList.add('danger'); m.appendChild(b);
    }
    row('Review', prData.review ? prData.review.toLowerCase().replace('_', ' ') : 'none yet');
    row('Merge', prData.mergeState ? String(prData.mergeState).toLowerCase() : String(prData.mergeable || '').toLowerCase());
    for (const cm of prData.comments.slice(0, 3)) {
      const d = el('div', 'cmt');
      d.appendChild(el('b', null, (cm.author || 'someone') + (cm.state ? ' · ' + cm.state.toLowerCase().replace('_', ' ') : '') + ': '));
      d.appendChild(document.createTextNode(cm.body || ''));
      m.appendChild(d);
    }
    if (prData.commentCount > 3) m.appendChild(el('div', 'cmt muted', prData.commentCount - 3 + ' more on GitHub'));
    if (prData.related?.length || prData.stack?.length) {
      m.appendChild(el('div', 'menu-sep'));
      if (prData.stack?.length) { m.appendChild(el('div', 'menu-title', 'Stacked on')); for (const p of prData.stack) m.appendChild(prRow(p)); }
      if (prData.related?.length) { m.appendChild(el('div', 'menu-title', 'Related')); for (const p of prData.related) m.appendChild(prRow(p)); }
    }
    m.appendChild(el('div', 'menu-sep'));
    if (prData.state === 'OPEN' && prData.draft) {
      m.appendChild(item('Mark ready for review', '', false, async () => {
        try { await api(`/sessions/${state.current}/git/mark-ready`, { method: 'POST' }); toast('Marked ready for review.'); refreshPr(true); }
        catch (e) { alert(e.message); }
      }));
    } else if (prData.state === 'OPEN' && !prData.autoMerge) {
      m.appendChild(item('Confirm merge', '', false, async () => {
        if (!confirm(`Merge pull request #${prData.number}?`)) return;
        m.classList.add('hidden');
        try { await api(`/sessions/${state.current}/git/merge`, { method: 'POST' }); toast('Merged.'); refreshPr(true); }
        catch (e) { alert(e.message); }
      }));
    }
    // Merge when ready, Auto-fix and Auto-archive: checkmark toggles, same item left open so
    // more than one can be flipped without reopening the menu each time.
    m.appendChild(item('Merge when ready', '', !!prData.autoMerge, async () => {
      try { prData = await api(`/sessions/${state.current}/pr/auto-merge`, { method: 'POST', body: JSON.stringify({ on: !prData.autoMerge, method: 'squash' }) }); renderPrMenu(m); refreshPr(); }
      catch (e) { alert(e.message); }
    }));
    m.appendChild(item('Auto-fix', 'Wakes Claude in this session to fix failing checks, merge conflicts and review comments.', !!prData.autoFix, async () => {
      try { const r = await api(`/sessions/${state.current}/pr/auto-fix`, { method: 'POST', body: JSON.stringify({ on: !prData.autoFix }) }); prData.autoFix = r.on; renderPrMenu(m); }
      catch (e) { alert(e.message); }
    }));
    m.appendChild(item('Auto-archive after PR merge or close', '', !!prData.autoArchive, async () => {
      try { const r = await api(`/sessions/${state.current}/pr/auto-archive`, { method: 'POST', body: JSON.stringify({ on: !prData.autoArchive }) }); prData.autoArchive = r.on; renderPrMenu(m); }
      catch (e) { alert(e.message); }
    }));
    m.appendChild(el('div', 'menu-sep'));
    m.appendChild(item('Open on GitHub', '', false, () => { m.classList.add('hidden'); window.open(prData.url, '_blank', 'noopener'); }));
    m.appendChild(item('Refresh', '', false, () => { m.classList.add('hidden'); refreshPr(true); }));
  }
  menuFor('#sb-pr-state', '#pr-menu', renderPrMenu);

  // ---------- keep this computer awake ----------
  // It holds a system request while it is on, and lets go when it is off; nothing in
  // the machine's own power settings is touched.
  const AWAKE = [['off', 'Off'], ['working', 'While Claude is working'], ['always', 'Always']];
  let awakeMode = 'off';
  async function loadAwake() { try { awakeMode = (await api('/awake')).mode; } catch {} }
  async function setAwake(mode) { try { awakeMode = (await api('/awake', { method: 'POST', body: JSON.stringify({ mode }) })).mode; toast('Keep awake: ' + (AWAKE.find((a) => a[0] === awakeMode) || [])[1]); } catch (e) { alert(e.message); } }

  // ---------- git actions: commit, push, draft PR, ready for review, merge ----------
  // A short subject line from what changed, in this repo's own style (CONTRIBUTING.md: lower
  // case, no trailing period) - a starting point to edit, not a message anyone has to accept.
  function summarizeChangedFiles(files) {
    if (!files?.length) return '';
    if (files.length <= 3) return 'update ' + files.map((f) => f.path.split(/[\\/]/).pop()).join(', ').replace(/, ([^,]*)$/, ' and $1');
    const added = files.filter((f) => f.status === 'A' || f.status === '?').length;
    const removed = files.filter((f) => f.status === 'D').length;
    const changed = files.length - added - removed;
    const bits = [changed && changed + ' changed', added && added + ' added', removed && removed + ' removed'].filter(Boolean);
    return `update ${files.length} files (${bits.join(', ')})`;
  }
  // Dynamically built, like #rewind-modal below: one dialog, reused for every commit.
  const commitModal = (() => {
    const m = el('div', 'modal hidden'); m.id = 'commit-modal';
    const card = el('div', 'modal-card');
    const head = el('div', 'modal-head'); head.appendChild(el('span', null, 'Commit changes'));
    const close = el('button', 'icon-btn'); close.type = 'button'; close.setAttribute('aria-label', 'Close');
    close.innerHTML = '<svg viewBox="0 0 20 20" width="16" height="16"><path d="M5 5l10 10M15 5L5 15" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
    close.addEventListener('click', () => m.classList.add('hidden'));
    head.appendChild(close); card.appendChild(head);
    card.appendChild(el('p', 'modal-hint', 'Stages every change in this folder and pushes the branch (setting its upstream if it has none).'));
    const ta = el('textarea', 'commit-msg'); ta.rows = 3; card.appendChild(ta);
    const row = el('div', 'commit-row');
    const err = el('span', 'note error hidden'); row.appendChild(err);
    const go = el('button', 'btn btn-primary small', 'Commit and push'); go.type = 'button';
    go.addEventListener('click', async () => {
      const message = ta.value.trim(); if (!message) return;
      go.disabled = true; err.classList.add('hidden');
      try {
        await api(`/sessions/${state.current}/git/commit-push`, { method: 'POST', body: JSON.stringify({ message }) });
        m.classList.add('hidden'); toast('Committed and pushed.'); loadChanges(); refreshGit(); refreshPr(true);
      } catch (e) { err.textContent = e.message; err.classList.remove('hidden'); }
      go.disabled = false;
    });
    row.appendChild(go); card.appendChild(row);
    m.appendChild(card); document.body.appendChild(m);
    return m;
  })();
  function openCommitDialog() {
    commitModal.querySelector('.commit-msg').value = summarizeChangedFiles(changesData?.files || []);
    commitModal.querySelector('.note').classList.add('hidden');
    commitModal.classList.remove('hidden');
    commitModal.querySelector('.commit-msg').focus();
  }
  $('#ch-commit-push').addEventListener('click', openCommitDialog);
  $('#ch-commit-wip').addEventListener('click', async () => {
    try { await api(`/sessions/${state.current}/git/commit-wip`, { method: 'POST' }); toast('Committed as WIP.'); loadChanges(); refreshGit(); }
    catch (e) { alert(e.message); }
  });
  $('#ch-create-pr').addEventListener('click', async () => {
    try { const r = await api(`/sessions/${state.current}/git/create-draft-pr`, { method: 'POST' }); toast('Draft PR created.'); refreshPr(true); if (r.url) window.open(r.url, '_blank', 'noopener'); }
    catch (e) { alert(e.message); }
  });

  // A worktree for a brand-new session (chosen in the folder menu, below): "step-by-step
  // progress and a Stop button while a session's worktree is being set up" (Desktop). The job
  // itself runs server-side (lib/worktrees.mjs addForSession via /api/worktrees/begin) since a
  // big repository's `git worktree add` is minutes, not a request this page can just await.
  const WT_STEPS = [['branch', 'Naming a branch from your message'], ['worktree', 'Setting up the worktree']];
  const wtModal = (() => {
    const m = el('div', 'modal hidden'); m.id = 'wt-setup-modal';
    const card = el('div', 'modal-card');
    const head = el('div', 'modal-head'); head.appendChild(el('span', null, 'Setting up the worktree'));
    card.appendChild(head);
    const steps = el('ul', 'wt-steps');
    for (const [key, label] of WT_STEPS) { const li = el('li'); li.dataset.step = key; li.appendChild(el('span', 'dot')); li.appendChild(document.createTextNode(label)); steps.appendChild(li); }
    card.appendChild(steps);
    const err = el('p', 'modal-hint note error hidden'); card.appendChild(err);
    const row = el('div', 'wt-setup-row');
    const stop = el('button', 'btn small', 'Stop'); stop.type = 'button';
    row.appendChild(stop); card.appendChild(row);
    m.appendChild(card); document.body.appendChild(m);
    return { m, steps, err, stop };
  })();
  function paintWtSteps(step) {
    const order = WT_STEPS.map((s) => s[0]), at = order.indexOf(step);
    wtModal.steps.querySelectorAll('li').forEach((li) => {
      const i = order.indexOf(li.dataset.step);
      li.classList.toggle('done', step === 'done' || at > i);
      li.classList.toggle('active', step !== 'done' && i === at);
    });
  }
  // Resolves to { path, branch } once the worktree is ready, or null if it was stopped or
  // failed (either way the caller's own message is left untouched, to send or edit again).
  async function setUpSessionWorktree(cwd, message) {
    wtModal.err.classList.add('hidden'); paintWtSteps('branch'); wtModal.m.classList.remove('hidden');
    let jobId = null, stopped = false;
    wtModal.stop.disabled = false; wtModal.stop.textContent = 'Stop';
    wtModal.stop.onclick = async () => { stopped = true; wtModal.stop.disabled = true; if (jobId) try { await api('/worktrees/begin/' + jobId + '/cancel', { method: 'POST' }); } catch {} };
    const giveUp = async (msg) => {
      if (!stopped && msg) { wtModal.err.textContent = msg; wtModal.err.classList.remove('hidden'); await new Promise((r) => setTimeout(r, 1800)); }
      wtModal.m.classList.add('hidden');
      return null;
    };
    try {
      jobId = (await api('/worktrees/begin', { method: 'POST', body: JSON.stringify({ cwd, message }) })).jobId;
      paintWtSteps('worktree');
      let job;
      do { job = await api('/worktrees/begin/' + jobId); if (!job.done) await new Promise((r) => setTimeout(r, 400)); } while (!job.done);
      if (job.error) return giveUp(job.error);
      paintWtSteps('done'); await new Promise((r) => setTimeout(r, 250));
      wtModal.m.classList.add('hidden');
      return job.result;
    } catch (e) { return giveUp(e.message); }
  }

  // ---------- Changes: the files this folder has changed, and their diffs (Desktop's Changes pane) ----------
  const changesPanel = $('#changes-panel'), chList = $('#ch-list'), chDiff = $('#ch-diff');
  let changesOpen = false, changesData = null, changesFile = null;
  function openChanges() { closeArtifacts(); if (tasksOpen) closeTasks(); if (previewOpen) closePreview(); if (filesOpen) closeFiles(); if (terminalOpen) closeTerminal(); if (btwOpen) closeBtwPanel(); changesOpen = true; changesPanel.classList.remove('hidden'); app.classList.add('panel-open'); showChangesList(); loadChanges(); }
  function closeChanges() { changesOpen = false; changesFile = null; changesPanel.classList.add('hidden'); app.classList.remove('panel-open'); }
  $('#ch-close').addEventListener('click', closeChanges);
  $('#ch-refresh').addEventListener('click', () => loadChanges());
  $('#ch-back').addEventListener('click', () => showChangesList());
  $('#sb-diff').addEventListener('click', () => changesOpen ? closeChanges() : openChanges());
  function showChangesList() { changesFile = null; chDiff.classList.add('hidden'); chList.classList.remove('hidden'); $('#ch-back').classList.add('hidden'); $('#ch-file').classList.add('hidden'); $('#ch-file-name').textContent = ''; $('#ch-open-editor').classList.add('hidden'); }
  async function loadChanges() {
    if (!state.current) return;
    try {
      changesData = await api(`/sessions/${state.current}/changes`);
      paintChanges();
      if (changesFile) loadDiff(changesFile);
    } catch (e) { chList.innerHTML = ''; chList.appendChild(el('div', 'muted small pad', e.message)); }
  }
  const fmtN = (n) => Number(n || 0).toLocaleString();
  function paintChanges() {
    const d = changesData; chList.innerHTML = '';
    $('#ch-actions').classList.toggle('hidden', !d?.git);
    $('#ch-create-pr').classList.toggle('hidden', !!prData?.has);
    if (!d || !d.git) { $('#ch-meta').textContent = ''; chList.appendChild(el('div', 'muted small pad', 'This folder is not a git repository.')); return; }
    $('#ch-meta').textContent = d.branch + ' · ' + d.files.length + (d.files.length === 1 ? ' file' : ' files');
    $('#ch-stat').innerHTML = d.files.length ? `<span class="add">+${fmtN(d.added)}</span> <span class="del">−${fmtN(d.removed)}</span>` : '';
    if (!d.files.length) { chList.appendChild(el('div', 'muted small pad', 'No uncommitted changes.')); return; }
    for (const f of d.files) {
      const row = el('button', 'ch-row'); row.type = 'button'; row.title = f.path;
      const st = el('span', 'ch-st st-' + (f.status === '?' ? 'A' : f.status), f.status === '?' ? 'A' : f.status);
      const name = el('span', 'ch-name');
      const i = f.path.lastIndexOf('/');
      if (i >= 0) name.appendChild(el('span', 'ch-dir', f.path.slice(0, i + 1)));
      name.appendChild(el('span', 'ch-base', f.path.slice(i + 1)));
      const n = el('span', 'ch-n');
      n.innerHTML = f.binary ? '<span class="muted">binary</span>' : `<span class="add">+${fmtN(f.added)}</span> <span class="del">−${fmtN(f.removed)}</span>`;
      row.appendChild(st); row.appendChild(name); row.appendChild(n);
      row.addEventListener('click', () => loadDiff(f.path));
      chList.appendChild(row);
    }
  }
  async function loadDiff(rel) {
    changesFile = rel;
    chList.classList.add('hidden'); chDiff.classList.remove('hidden'); $('#ch-back').classList.remove('hidden'); $('#ch-file').classList.remove('hidden');
    $('#ch-file-name').textContent = rel; $('#ch-file-name').title = rel;
    const editorBtn = $('#ch-open-editor');
    editorBtn.classList.toggle('hidden', !changesData?.cwd);
    editorBtn.onclick = () => openInEditor(changesData.cwd.replace(/[\\/]+$/, '') + '/' + rel);
    chDiff.innerHTML = ''; chDiff.appendChild(el('div', 'muted small pad', 'Loading…'));
    try {
      const r = await api(`/sessions/${state.current}/changes/diff?path=${encodeURIComponent(rel)}`);
      chDiff.innerHTML = '';
      if (r.binary) { chDiff.appendChild(el('div', 'muted small pad', 'Binary file.')); return; }
      if (r.missing) { chDiff.appendChild(el('div', 'muted small pad', 'The file is gone.')); return; }
      if (!r.diff) { chDiff.appendChild(el('div', 'muted small pad', 'No differences.')); return; }
      chDiff.appendChild(renderDiff(r.diff, rel));
      if (r.truncated) chDiff.appendChild(el('div', 'muted small pad', 'Showing the first 4,000 lines.'));
    } catch (e) { chDiff.innerHTML = ''; chDiff.appendChild(el('div', 'muted small pad', e.message)); }
  }
  // A unified diff as rows: old/new line numbers, then the line. Hunk headers stay as dividers.
  // A "+" beside a line (shown on hover) adds a review comment, sent with the next message via
  // attachContext, same as a comment on a line of an open file; resolving one collapses it so
  // the diff reads as what is still open, not everything ever said about it.
  function renderDiff(text, rel) {
    const pre = el('div', 'diff');
    let o = 0, n = 0;
    for (const raw of text.split('\n')) {
      if (raw.startsWith('diff --git') || raw.startsWith('index ') || raw.startsWith('--- ') || raw.startsWith('+++ ') || raw.startsWith('new file') || raw.startsWith('deleted file') || raw.startsWith('similarity') || raw.startsWith('rename ') || raw.startsWith('old mode') || raw.startsWith('new mode')) continue;
      const line = el('div', 'dl');
      if (raw.startsWith('@@')) {
        const m = raw.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/); if (m) { o = Number(m[1]); n = Number(m[2]); }
        line.className = 'dl hunk'; line.appendChild(el('span', 'no', '')); line.appendChild(el('span', 'no', '')); line.appendChild(el('span', 'tx', m ? '@@ ' + (m[3] || '').trim() : raw));
        pre.appendChild(line); continue;
      }
      if (raw.startsWith('\\')) continue; // "No newline at end of file"
      const kind = raw[0] === '+' ? 'add' : raw[0] === '-' ? 'del' : 'ctx';
      line.classList.add(kind);
      const lineNo = kind === 'del' ? o : n;
      const add = el('button', 'dl-add', '+'); add.type = 'button'; add.title = 'Add review comment';
      add.addEventListener('click', (e) => { e.stopPropagation(); openDiffComment(rel, lineNo, line); });
      line.appendChild(add);
      line.appendChild(el('span', 'no', kind === 'add' ? '' : String(o)));
      line.appendChild(el('span', 'no', kind === 'del' ? '' : String(n)));
      line.appendChild(el('span', 'tx', raw.slice(1)));
      if (kind !== 'add') o++; if (kind !== 'del') n++;
      pre.appendChild(line);
    }
    return pre;
  }
  // A review comment on one diff line: the same popover the Files editor uses for a line
  // comment (fx-comment-pop), anchored under the row instead of beside a gutter number.
  function openDiffComment(rel, lineNo, anchorRow) {
    closeFxPopover();
    const pop = el('div', 'fx-comment-pop');
    const ta = el('textarea', 'fx-comment-ta'); ta.placeholder = 'Add a review comment for Claude…'; ta.rows = 3;
    pop.appendChild(ta);
    const row = el('div', 'fx-comment-row');
    const cancel = el('button', 'link-btn small', 'Cancel'); cancel.type = 'button'; cancel.addEventListener('click', closeFxPopover);
    const addBtn = el('button', 'btn btn-primary small', 'Add comment'); addBtn.type = 'button';
    addBtn.addEventListener('click', () => {
      const text = ta.value.trim(); if (!text) return;
      attachContext({ label: rel + '#L' + lineNo, text });
      addDiffCommentCard(lineNo, text, anchorRow);
      closeFxPopover();
    });
    row.appendChild(cancel); row.appendChild(addBtn); pop.appendChild(row);
    document.body.appendChild(pop);
    const r = anchorRow.getBoundingClientRect();
    pop.style.left = Math.max(4, Math.min(r.left + 40, innerWidth - 300)) + 'px'; pop.style.top = Math.max(4, Math.min(r.bottom, innerHeight - 160)) + 'px';
    ta.focus(); fxPopover = pop;
    setTimeout(() => document.addEventListener('mousedown', onFxPopoverOutside, true), 0);
  }
  function addDiffCommentCard(lineNo, text, anchorRow) {
    const card = el('div', 'dl-comment');
    card.appendChild(el('div', 'dl-comment-head', 'Comment on line ' + lineNo));
    card.appendChild(el('div', 'dl-comment-text', text));
    const resolveBtn = el('button', 'link-btn small', 'Resolve'); resolveBtn.type = 'button';
    resolveBtn.addEventListener('click', () => { const resolved = card.classList.toggle('resolved'); resolveBtn.textContent = resolved ? 'Reopen' : 'Resolve'; });
    card.appendChild(resolveBtn);
    anchorRow.after(card);
  }

  // ---------- live turn ----------
  // A turn is actively producing: the "Working" pill, the status line, the Stop button. A
  // backgrounded task that outlives the answer does not count - see setRunning.
  function setAnswering(on) {
    state.answering = on;
    $('#live-pill').classList.toggle('hidden', !on && !state.elsewhere);
    if (on) { $('#live-pill').classList.remove('elsewhere'); $('#live-text').textContent = 'Working'; statusStart(); } else statusStop();
    // Enter still sends into the running turn right now; Ctrl/⌘+Enter is the one that
    // waits - the placeholder says both, since neither is discoverable from the box alone.
    input.placeholder = on ? '↵ to send, ' + ctrlOrCmd() + '↵ to queue for later' : (state.current ? 'Type / for commands' : 'Describe a task or ask a question');
    paintSendButton();
  }
  // Our live run's stream is open, so a send is queued into it rather than starting a fresh
  // one. This stays true while a backgrounded command or agent keeps the process alive after
  // the answer; the composer still goes idle then (setAnswering(false) on `result`), so the
  // next message is not labelled as waiting behind work that is not the answer.
  function setRunning(on) {
    state.running = on;
    $('#input').disabled = false;
    setAnswering(on);
  }
  // Stop shows only while Claude is actually answering; once only a background task is left,
  // the button sends again (that task has its own Stop in the tasks panel).
  function paintSendButton() {
    const hasText = !!$('#input').value.trim() || pending.length > 0;
    $('#composer').classList.toggle('has-text', hasText); // Desktop's box shows the send arrow only when there is something to send
    $('#send').classList.toggle('running', state.answering && !hasText);
    $('#send').title = state.answering && !hasText ? 'Stop' : state.answering ? 'Send (queued until Claude finishes)' : 'Send';
  }
  // Another window (VS Code, terminal, Claude Desktop) is mid-turn on this session.
  function setElsewhere(on) {
    state.elsewhere = on;
    if (state.answering) return;
    $('#live-pill').classList.toggle('hidden', !on);
    $('#live-pill').classList.toggle('elsewhere', on);
    $('#live-text').textContent = on ? 'Working in another window' : 'Working';
    $('#composer').classList.toggle('locked', on);
    $('#send').disabled = on;
    input.placeholder = on ? 'Claude is working on this chat in another window…' : (state.current ? 'Type / for commands' : 'Describe a task or ask a question');
  }

  // The bubble a message already has on the page: by the id the page gave it when it was sent (the
  // server hands it back with every event about that message), by the transcript line it was
  // drawn from, or - with a server from before those ids - the page's own unconfirmed bubble with
  // the same words. A message used to appear twice: the "queued" event looked only for a dashed
  // bubble, and one sent while only a background task ran is not drawn dashed.
  function bubbleFor(ev) {
    if (ev.id) { const n = thread.querySelector(`.msg.user[data-prompt-id="${CSS.escape(ev.id)}"], .msg.user[data-uuid="${CSS.escape(ev.id)}"]`); if (n) return n; }
    const words = String(ev.text || '').trim();
    return [...thread.querySelectorAll('.msg.user[data-pending]')].find((n) => (n.querySelector('.msg-text')?.textContent || '').trim() === words) || null;
  }
  // An id the page gives a message before it is sent - a UUID, since the CLI keeps it as the
  // transcript line's. getRandomValues, not randomUUID: other devices reach the app over plain
  // http, and randomUUID exists only on secure pages.
  const newId = () => {
    const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  };

  function subscribe(sessionId, { since = -1, fromTurn = false } = {}) {
    if (state.current !== sessionId) return; // the chat moved on while this was being set up
    if (state.es) { state.es.close(); state.es = null; }
    const es = new EventSource(`/api/sessions/${sessionId}/events?token=${encodeURIComponent(state.token)}&since=${since}&batch=1${fromTurn ? '&from=turn' : ''}`);
    state.es = es;
    // partial blocks under construction, by index
    const partial = new Map();
    let msgNo = 0, mode = 'run', replaying = false;
    const key = (index) => msgNo + ':' + index;
    // A connection can die without a word - a phone's radio asleep, a change of network. The
    // server pings every 15 s; a page in front of the reader that has heard nothing for 40 s opens
    // the chat again. (Only once a ping has come: a server from before them is silent when idle.)
    const heard = { at: Date.now(), pings: false };
    const watch = setInterval(() => {
      if (state.es !== es) { clearInterval(watch); return; }
      if (!heard.pings || document.hidden || Date.now() - heard.at < 40000) return;
      clearInterval(watch); openSession(sessionId);
    }, 5000);
    es.onmessage = (e) => {
      heard.at = Date.now();
      // Whatever else happens, a stream never writes into another session's thread.
      if (state.current !== sessionId) { es.close(); if (state.es === es) state.es = null; return; }
      const ev = JSON.parse(e.data);
      if (ev.t !== 'batch') return handle(ev);
      // What was missed - the whole turn so far, when a session is opened while Claude works -
      // arrives in a few large messages, each drawn in one go, so the page shows where the turn
      // is instead of playing it back from the start.
      holdScroll = true; replaying = true;
      try { for (const x of ev.events) { if (state.current !== sessionId) break; try { handle(x); } catch (err) { console.error(err); } } }
      finally { holdScroll = false; replaying = false; }
      if (state.current === sessionId && stickToBottom) pinToBottom();
    };
    const handle = (ev) => {
      if (ev.i != null) state.lastEventId = ev.i;
      switch (ev.t) {
        case 'idle': setRunning(false); es.close(); break;
        case 'tail': mode = 'tail'; setRunning(false); setElsewhere(!!ev.working); break;
        case 'working': setElsewhere(!!ev.on); if (!ev.on) loadSessions().catch(() => {}); break;
        case 'user_text': {
          const text = stripHarness(ev.text); const images = ev.images || [];
          if (!text && !images.length) break;
          state.live = null;
          const mine = bubbleFor({ id: ev.uuid, text });
          if (mine) delete mine.dataset.pending; else thread.appendChild(userMsg(text, { images }));
          autoscroll(); break;
        }
        case 'ping': heard.pings = true; break;
        case 'mode': break;
        // A background task's notice, a message typed mid-turn, a compaction, a notice - drawn
        // as the history draws them, into the turn that is under way.
        case 'row': {
          const m = ev.m; if (!m) break;
          if (m.role === 'user') {
            const text = m.content.filter((b) => b.type === 'text').map((b) => stripHarness(b.text)).filter(Boolean).join('\n\n');
            const images = m.content.filter((b) => b.type === 'image');
            if (text || images.length) { state.live = null; thread.appendChild(userMsg(text, { images })); }
          } else if (m.role === 'task') {
            if (!state.live) { state.live = assistantMsg(); thread.appendChild(state.live.root); }
            addTaskStep(state.live, m);
          } else if (m.role === 'compact') { state.live = null; thread.appendChild(compactRow(m)); }
          else if (m.role === 'compact_summary') { const c = thread.lastElementChild; if (c?.classList.contains('compact-mark')) setCompactSummary(c, m.text); }
          else if (m.role === 'notice') { const n = noticeRow(m); if (state.live) { state.live.body.appendChild(n); state.live.group = null; } else thread.appendChild(n); }
          autoscroll(); break;
        }
        case 'queued': {
          const mine = bubbleFor(ev);
          if (mine) { mine.dataset.promptId = ev.id; delete mine.dataset.pending; restackQueue(); break; }
          thread.appendChild(userMsg(ev.text, { queued: true, deferred: !!ev.afterTurn, id: ev.id })); autoscroll(); restackQueue(); break;
        }
        case 'prompt': {
          state.live = null;
          const q = bubbleFor(ev);
          if (q) { q.classList.remove('queued'); q.querySelector('.queued-label')?.remove(); q.querySelector('.queue-row-actions')?.remove(); q.draggable = false; if (ev.id) { q.dataset.promptId = ev.id; rewindRow(q, ev.id, ev.text || ''); } delete q.dataset.pending; }
          else thread.appendChild(userMsg(ev.text, { id: ev.id, uuid: ev.id || null, images: ev.images || [] }));
          restackQueue();
          // A prompt being taken up is a turn starting - including a queued message that runs
          // after only a background task was left, when the composer had gone idle. Relight it.
          if (!replaying) { status.startedAt = ev.at || Date.now(); setAnswering(true); }
          else if (ev.at) { status.startedAt = ev.at; if (state.answering) statusStart(); }
          autoscroll(); break;
        }
        // Drag-to-reorder: the ids keep their bubbles, only the order changes.
        case 'reordered': reorderBubbles(ev.ids || []); break;
        case 'aside': showAside(ev); break;
        case 'init':
          mode = 'run'; setRunning(true);
          if (ev.controls) { if (ev.controls.permissionMode) state.mode = ev.controls.permissionMode; if (ev.controls.model) state.model = ev.controls.model; state.effort = ev.controls.effort || ''; if (ev.controls.ultracode !== undefined) state.ultracode = !!ev.controls.ultracode; if (ev.controls.fast !== undefined) state.fast = !!ev.controls.fast; renderModeChip(); renderModelChip(); renderEffortChip(); }
          fastNote(ev.fast);
          break;
        case 'controls':
          if (ev.permissionMode) state.mode = ev.permissionMode; if (ev.model) state.model = ev.model; if (ev.effort !== undefined) state.effort = ev.effort; if (ev.ultracode !== undefined) state.ultracode = !!ev.ultracode; if (ev.fast !== undefined) state.fast = !!ev.fast;
          renderModeChip(); renderModelChip(); break;
        case 'status': if (ev.permissionMode) { state.mode = ev.permissionMode; renderModeChip(); } break;
        case 'context': usage.context = ev; paintUsage(); break;
        case 'limits': usage.limits = ev; paintUsage(); break;
        case 'tool_progress': status.tool = ev.tool; if (!status.toolSince) status.toolSince = Date.now() - (ev.elapsed || 0) * 1000; statusPaint(); break;
        case 'usage': if (ev.outputTokens) { status.tokens = ev.outputTokens; statusPaint(); } break;
        case 'tool_summary': { // Claude Code's own label for a round of tool calls ("Read the budget file"): its group's title, and the live line
          // It comes a moment after its round, so it is matched to the round's own tools, not whichever group is open by then;
          // a group of several rounds reads as all of them, as Desktop's "Ran a command, created trip-plan.md".
          const node = (ev.toolUseIds || []).map((id) => state.live?.tools?.get(id)).find(Boolean);
          const g = node?.closest('details.tool-group') || state.live?.group;
          if (g && ev.summary) { status.summary = ev.summary; status.summaryGroup = g; statusPaint(); }
          if (g && ev.summary && !(g._summaries ||= []).includes(ev.summary)) { g._summaries.push(ev.summary); g._fromCli = true; setGroupSummary(g, g._summaries.map((x, i) => (i && !/^.[A-Z]/.test(x) ? x[0].toLowerCase() + x.slice(1) : x)).join(', ')); const d = groupDiff(g._names, g._inputs); if (d.add || d.del) { const st = el('span', 'group-diff'); st.innerHTML = `<span class="add">+${d.add.toLocaleString()}</span> <span class="del">−${d.del.toLocaleString()}</span>`; g.querySelector('summary').appendChild(st); } }
          break;
        }
        case 'tasks': state.tasks = ev.tasks || []; paintTasks(); break;
        // commands_changed: Claude Code's own slash-command list moved (a skill discovered mid-
        // session, say). Replace, as its own doc comment says to - never merged edge by edge.
        case 'commands': slashCommands = ev.commands || []; if (cpopMode === 'slash') openSlashMenu(cpopTrigger?.query || ''); break;

        // Claude opened or used a terminal tab: the person sees it, same as if they had.
        case 'terminal_tab': onTerminalTabEvent(ev.tab); break;
        // Claude's stop_terminal_tab (lib/tools-terminal.mjs): the tab is already gone server-side,
        // so this just tidies up the client's own view of it (same cleanup as the tab's own X).
        case 'terminal_tab_closed': { const tab = findTermTab(ev.tabId); if (tab) { try { tab.ws?.close(); } catch {} try { tab.xterm.dispose(); } catch {} tab.el.remove(); term.tabs = term.tabs.filter((t) => t !== tab); if (term.active === tab.id) { term.active = null; if (term.tabs.length) showTerminalTab(term.tabs[term.tabs.length - 1].id); else closeTerminal(); } else paintTermTabs(); } break; }
        // show_pane / close_pane (lib/tools-sessions.mjs): "browser" has no opener in this build
        // unless another package's work is merged in beside this one - typeof, not a direct call,
        // so a name nobody has defined yet is silently a no-op instead of a ReferenceError.
        case 'artifact': onArtifactEvent(ev); break;
        case 'show_pane': (({ terminal: () => openTerminal(), changes: () => openChanges(), files: () => openFiles(), tasks: () => openTasks(), browser: () => { if (typeof openBrowserPane === 'function') openBrowserPane(); } })[ev.pane] || (() => {}))(); break;
        case 'close_pane': (({ terminal: () => terminalOpen && closeTerminal(), changes: () => changesOpen && closeChanges(), files: () => filesOpen && closeFiles(), tasks: () => tasksOpen && closeTasks(), browser: () => { if (typeof closeBrowserPane === 'function') closeBrowserPane(); } })[ev.pane] || (() => {}))(); break;
        // open_in_editor's fallback when VS Code is not on the session's own computer's PATH.
        case 'open_external': openExternal(ev.url); break;
        case 'options_request': showOptionsCard(ev); break;
        case 'secret_request': showSecretCard(ev); break;
        case 'terminal_focus': showTerminalTab(ev.tabId); break;
        case 'browser_show': rvShow(ev.tab); break;
        case 'screen_show': sdShow(ev); break;
        case 'session_status': { const srow = state.sessions.find((x) => x.id === sessionId); if (srow) srow.status = { status: ev.status, note: ev.note }; renderSessions(); break; }
        // start_session's own card (renderSessionTool) is drawn from the transcript's tool_use
        // block already; this just refreshes the child id/status lookup once it exists.
        case 'session_started': loadSessions().catch(() => {}); if (state.current === sessionId) loadChildMeta(sessionId); break;
        case 'session_received': if (state.current === sessionId) paintReceivedFold(ev.count); break;
        case 'note': thread.appendChild(el('div', 'note' + (ev.level === 'warning' ? ' warning' : ''), ev.text)); statusPaint(); autoscroll(); break;
        // Stop took back messages typed mid-turn (or Remove took one out): its dashed bubble goes, on every device.
        case 'unqueued': for (const id of ev.ids || []) thread.querySelector('.msg.user.queued[data-prompt-id="' + CSS.escape(id) + '"]')?.remove(); restackQueue(); break;
        // A plan limit was just hit: the usage popover's own numbers are stale until the next
        // post-turn refresh, so ask for them now - this is also what flips the composer over to
        // holding messages above it instead of sending them straight through.
        case 'rate_limit': if (ev.status === 'rejected' && state.current) api(`/sessions/${state.current}/usage`).then((u) => { usage.context = u.context || usage.context; usage.limits = u.limits || usage.limits; paintUsage(); }).catch(() => {}); break;
        // /clear: Claude Code goes on in a new session, and the page goes with it. Only the page on
        // the old session moves: the new session's stream replays this same event while the /clear
        // turn is still under way, and acting on it there closed the stream it had just opened.
        case 'reset': if (state.current === sessionId && ev.from === sessionId && ev.sessionId && ev.sessionId !== sessionId) { es.close(); location.hash = '#/s/' + ev.sessionId; loadSessions().catch(() => {}); } break;
        // One assistant row for the whole turn; each API message gets its own key space.
        case 'msg_start':
          msgNo += 1; partial.clear();
          if (!state.live) { state.live = assistantMsg(); thread.appendChild(state.live.root); }
          break;
        case 'block_start':
          if (!state.live) { state.live = assistantMsg(); thread.appendChild(state.live.root); }
          partial.set(ev.index, { type: ev.block.type, name: ev.block.name, id: ev.block.id, text: '', thinking: '', json: '', since: ev.at || Date.now() });
          if (ev.block.type === 'tool_use') { renderBlock(state.live, key(ev.index), { type: 'tool_use', name: ev.block.name, id: ev.block.id, input: {} }); status.tool = ev.block.name; status.toolSince = 0; }
          if (ev.block.type === 'thinking') status.verb = 'Thinking'; // the status line says so; the thoughts are not drawn, as in Desktop
          if (ev.block.type === 'text') { status.tool = null; status.verb = 'Writing'; }
          statusPaint(); autoscroll();
          break;
        case 'delta': {
          const p = partial.get(ev.index); if (!p || !state.live) break;
          if (ev.kind === 'text_delta') { p.text += ev.text; renderBlock(state.live, key(ev.index), { type: 'text', text: p.text }); state.live.blocks.get(key(ev.index))?.classList.add('cursor'); }
          else if (ev.kind === 'input_json_delta') { p.json += ev.text; const n = state.live.blocks.get(key(ev.index)); const a = n?.querySelector('.arg'); if (a) a.textContent = p.json.slice(0, 200); }
          autoscroll(); break;
        }
        case 'block_stop': {
          state.live?.blocks.get(key(ev.index))?.classList.remove('cursor');
          break;
        }
        case 'assistant':
          // final blocks for the message being streamed: re-render with full data
          if (!state.live) { state.live = assistantMsg(); thread.appendChild(state.live.root); }
          if (!state.live.root.dataset.uuid) state.live.root.dataset.uuid = ev.uuid; // the row's anchor, as historyRenderer gives it
          if (ev.tail) {
            // From the transcript file: one finished block per line, keyed by its uuid.
            ev.content.forEach((b, i) => { const s = asShown(b); if (s) renderBlock(state.live, ev.uuid + ':' + i, s); });
            autoscroll(); break;
          }
          // The SDK emits one `assistant` message per finished block, so its content index is not
          // the stream index. Match tool blocks by id and text/thinking blocks by the latest
          // streamed block of that type.
          for (const raw of ev.content) {
            const b = asShown(raw); if (!b) continue;
            let k = null;
            if (b.type === 'tool_use') { for (const [kk, n] of state.live.blocks) if (n._toolId === b.id) k = kk; }
            else { for (const [idx, p] of partial) if (p.type === raw.type) k = key(idx); }
            renderBlock(state.live, k ?? key('final:' + raw.type + ':' + (b.id || msgNo)), b);
          }
          autoscroll(); break;
        case 'tool_results':
          for (const r of ev.content) attachResult(findTool(r.tool_use_id), r);
          status.tool = null; status.toolSince = 0; statusPaint();
          autoscroll(); break;
        case 'permission': showPermission(ev); status.waiting = true; statusPaint(); autoscroll(); break;
        case 'permission_resolved': resolvePermissionCard(ev.reqId, ev.behavior, ev.how); status.waiting = false; statusPaint(); break;
        case 'result':
          // A turn stopped from here is an error result too: the Stop was the point, not a failure.
          if (ev.isError && !ev.stopped) authNote(ev.text, ev.startupFailure);
          if (ev.stopped) planMarkStopped(); else $('#plan-step-chip')?.classList.add('hidden');
          fastNote(ev.fast);
          if (state.live) addActions(state.live, Date.now());
          state.live = null; refreshGit();
          // The answer is done. Unless another turn is already queued behind it, the composer
          // goes idle now - even if a backgrounded task keeps the run alive - so the next
          // message starts a turn instead of waiting behind work that is not the answer.
          if (!ev.more) setAnswering(false); else statusStop();
          if (document.visibilityState === 'visible') markRead(sessionId); // finished in front of you: no dot
          if (changesOpen) loadChanges();
          break;
        case 'error': authNote(ev.text); break;
        case 'stderr': console.warn('[claude]', ev.text); break;
        // Claude Code runs, resting between turns: ready for the next message, not answering one.
        case 'ready': setAnswering(false); break;
        case 'done':
          setRunning(false); state.live = null; es.close(); loadSessions(); state.tasks = []; paintTasks();
          // Another window went on with the session while Claude Code rested here: what it wrote
          // so far is read from the transcript, then the page follows the file.
          if (ev.why === 'elsewhere' && state.current === sessionId) { openSession(sessionId); break; }
          // keep watching the file in case another window continues this chat
          if (state.current === sessionId) setTimeout(() => { if (state.current === sessionId && !state.running) subscribe(sessionId); }, 500);
          break;
      }
    };
    es.onerror = () => { /* EventSource retries by itself with Last-Event-ID */ };
  }
  // An error that smells like a dead token gets a button straight to the account dialog.
  // A Claude Code too old for what the session needs gets the way to a newer one.
  function authNote(text, startupFailure) {
    const n = el('div', 'note error', text || 'Something went wrong.');
    if (startupFailure === 'cli_version_too_old') {
      n.appendChild(document.createTextNode(' '));
      const b = el('button', 'link-btn inline', 'Update Claude Code'); b.type = 'button';
      b.addEventListener('click', () => openSettings('general')); n.appendChild(b);
    }
    if (/401|invalid|expired|authenticat|not logged in|api key|oauth/i.test(text || '')) {
      n.appendChild(document.createTextNode(' '));
      const b = el('button', 'link-btn inline', 'Update token or switch account'); b.type = 'button';
      b.addEventListener('click', openAccounts); n.appendChild(b);
    }
    thread.appendChild(n); autoscroll();
  }
  // The live row's own map first: searching every tool in a long thread for each result made
  // catching up on a busy turn slower with every tool it had run.
  function findTool(id) {
    const live = state.live?.tools.get(id); if (live) return live;
    for (const d of thread.querySelectorAll('details.step.tool')) if (d._toolId === id) return d;
    return null;
  }
  // Fast mode was asked for and cannot serve: say why once, in Claude's words, rather than let
  // the chip claim a speed the turn did not get.
  const FAST_WHY = {
    extra_usage_disabled: 'Fast mode requires usage credits. Turn them on under Usage.',
    free: 'Fast mode requires usage credits. Turn them on under Usage.',
    not_first_party: 'Fast mode is only available when using the Anthropic API directly.',
    model_not_allowed: 'Fast mode isn’t available for your organization at this time.',
    preference: 'Fast mode isn’t available for your organization at this time.',
    disabled_by_env: 'Fast mode is not available.',
    network_error: 'Fast mode couldn’t be applied. You can try again.',
    unknown: 'Fast mode couldn’t be applied. You can try again.',
  };
  let fastSaid = '';
  function fastNote(f) {
    if (!f || !state.fast || f.state === 'on') { if (f?.state === 'on') fastSaid = ''; return; }
    const why = f.state === 'cooldown' ? 'Fast mode is paused after a rate limit and comes back on by itself.' : FAST_WHY[f.reason];
    if (!why || fastSaid === why) return;
    fastSaid = why; thread.appendChild(el('div', 'note warning', why)); autoscroll();
  }
  function prettyModel(m) {
    if (!m) return 'Claude';
    const map = { 'claude-fable-5-1': 'Claude Fable 5.1', 'claude-opus-5': 'Claude Opus 5', 'claude-sonnet-5': 'Claude Sonnet 5' };
    return map[m] || m.replace(/^claude-/, 'Claude ').replace(/-(\d)-(\d)/, ' $1.$2');
  }

  // AskUserQuestion is not a permission, it is a question. Allowing it without being
  // shown the options is answering something you never read, so it gets its own card:
  // the question, its options as buttons, and room to write something else. The choice
  // rides back on the tool's own `answers` field.
  const isAskTool = (n) => n === 'AskUserQuestion' || /(^|__)AskUserQuestion$/.test(n || '');
  function showQuestion(ev) {
    const qs = Array.isArray(ev.input?.questions) ? ev.input.questions : [];
    if (!qs.length) return false;
    const card = el('div', 'permission question-card');
    card.dataset.reqId = ev.reqId;
    const head = el('div', 'permission-head');
    head.appendChild(el('span', 'spark', '✱'));
    head.appendChild(el('span', null, qs.length === 1 ? 'Claude is asking' : 'Claude is asking ' + qs.length + ' things'));
    card.appendChild(head);

    const picked = new Map(); // question -> Set of labels
    const blocks = [];
    for (const q of qs) {
      const wrap = el('div', 'q-block');
      if (q.header) wrap.appendChild(el('div', 'q-header', q.header));
      const qt = el('div', 'q-text', q.question || ''); qt.dir = 'auto'; wrap.appendChild(qt);
      const opts = el('div', 'q-options');
      const set = new Set(); picked.set(q.question, set);
      const paint = () => { for (const b of opts.querySelectorAll('.q-opt')) b.classList.toggle('on', set.has(b.dataset.label)); other.classList.toggle('on', !!otherText.value.trim()); };
      for (const o of q.options || []) {
        const b = el('button', 'q-opt'); b.type = 'button'; b.dataset.label = o.label;
        b.appendChild(el('span', 'q-label', o.label));
        if (o.description) { const d = el('span', 'q-desc', o.description); d.dir = 'auto'; b.appendChild(d); }
        b.dir = 'auto';
        b.addEventListener('click', () => {
          if (q.multiSelect) { set.has(o.label) ? set.delete(o.label) : set.add(o.label); }
          else { set.clear(); set.add(o.label); otherText.value = ''; }
          paint();
        });
        opts.appendChild(b);
      }
      // Every question can be answered with something that is not on the list.
      const other = el('div', 'q-other');
      const otherText = el('input', 'q-other-input'); otherText.type = 'text'; otherText.placeholder = 'Something else…'; otherText.dir = 'auto';
      otherText.addEventListener('input', () => { if (otherText.value.trim() && !q.multiSelect) set.clear(); paint(); });
      other.appendChild(otherText);
      wrap.appendChild(opts); wrap.appendChild(other);
      card.appendChild(wrap);
      blocks.push({ q, set, otherText, wrap });
    }

    const actions = el('div', 'permission-actions');
    const sendBtn = el('button', 'btn btn-primary', 'Answer'); sendBtn.type = 'button';
    const skip = el('button', 'btn btn-ghost', 'Skip'); skip.type = 'button';
    const result = el('div', 'perm-result hidden');
    // Once it is answered it is not a form any more: the options go and what you chose
    // stays under its question, the way the answer reads back in Claude Code itself.
    // Leaving the buttons there invites a second answer that nothing is listening for.
    card.collapse = (answers, behavior, how) => {
      if (card.classList.contains('answered')) return;
      card.classList.add('answered');
      head.lastChild.textContent = behavior === 'deny' ? 'Claude asked' : qs.length === 1 ? 'You answered' : 'You answered ' + qs.length + ' things';
      for (const { q, wrap } of blocks) {
        wrap.querySelector('.q-options')?.remove();
        wrap.querySelector('.q-other')?.remove();
        const given = answers && answers[q.question];
        const line = el('div', 'q-answer' + (given ? '' : ' none'));
        line.dir = 'auto';
        line.textContent = given || (how === 'replied_in_chat' ? 'Answered in the chat' : behavior === 'deny' ? 'Skipped' : 'Answered');
        wrap.appendChild(line);
      }
      actions.remove();
      result.classList.add('hidden');
    };
    const answer = async (behavior) => {
      actions.querySelectorAll('button').forEach((x) => x.disabled = true);
      const answers = {};
      for (const { q, set, otherText } of blocks) {
        const extra = otherText.value.trim();
        const chosen = [...set, ...(extra ? [extra] : [])];
        if (chosen.length) answers[q.question] = chosen.join(', ');
      }
      try {
        await api('/permissions/' + ev.reqId, { method: 'POST', body: JSON.stringify({ behavior, always: false, ...(behavior === 'allow' ? { updatedInput: { answers } } : {}) }) });
        card.collapse(answers, behavior);
      } catch (e) { result.textContent = e.message; result.classList.remove('hidden'); actions.querySelectorAll('button').forEach((x) => x.disabled = false); }
    };
    sendBtn.addEventListener('click', () => {
      const missing = blocks.filter(({ set, otherText }) => !set.size && !otherText.value.trim());
      if (missing.length) { result.textContent = 'Pick an option, or write your own.'; result.classList.remove('hidden'); return; }
      answer('allow');
    });
    skip.addEventListener('click', () => answer('deny'));
    actions.appendChild(sendBtn); actions.appendChild(skip);
    card.appendChild(actions); card.appendChild(result);
    thread.appendChild(card);
    return true;
  }

  function showPermission(ev) {
    // A reconnect replays the turn from its start, so the same request can arrive twice.
    if (ev.reqId && thread.querySelector(`[data-req-id="${ev.reqId}"]`)) return;
    if (isAskTool(ev.tool) && showQuestion(ev)) return;
    if (ev.tool === 'ExitPlanMode' && showPlanApproval(ev)) return;
    const t = $('#tpl-permission').content.firstElementChild.cloneNode(true);
    t.dataset.reqId = ev.reqId;
    t.querySelector('.perm-tool').textContent = ev.tool;
    t.querySelector('.perm-summary').textContent = ev.summary || '(no summary)';
    t.querySelector('.perm-input').textContent = JSON.stringify(ev.input, null, 2);
    if (!ev.canAlways) t.querySelector('[data-act="always"]').remove();
    t.querySelectorAll('button[data-act]').forEach((b) => b.addEventListener('click', async () => {
      const act = b.dataset.act;
      t.querySelectorAll('button').forEach((x) => x.disabled = true);
      try { await api('/permissions/' + ev.reqId, { method: 'POST', body: JSON.stringify({ behavior: act === 'deny' ? 'deny' : 'allow', always: act === 'always' }) }); }
      catch (e) { t.querySelector('.perm-result').textContent = e.message; t.querySelector('.perm-result').classList.remove('hidden'); }
    }));
    if (ev.computerAccess) dressComputerAccess(t, ev);
    thread.appendChild(t);
  }
  function resolvePermissionCard(reqId, behavior, how) {
    const card = thread.querySelector(`.permission[data-req-id="${reqId}"]`); if (!card) return;
    // Answered here, or on another device: either way it stops being a form.
    if (card.collapse) return card.collapse(null, behavior, how);
    card.querySelector('.permission-actions').remove();
    const r = card.querySelector('.perm-result');
    const asked = card.classList.contains('question-card');
    r.textContent = behavior === 'allow' ? (asked ? 'Answered' : 'Allowed') : (asked ? 'Skipped' : 'Denied');
    r.classList.remove('hidden');
  }

  // ---------- composer ----------
  const input = $('#input'), send = $('#send');
  // Commands the app runs itself when typed as /name in the box (/rename, /usage, /btw…), as
  // Desktop does; any other /name goes to Claude Code. Features add theirs with registerCommand.
  const appCommands = new Map(); // name -> { description, argumentHint, run(args) }
  function registerCommand(name, spec) { appCommands.set(String(name).replace(/^\//, ''), spec); }
  // "Attach as context": a message, a selection, lines of a file, a terminal's output - quoted
  // before the next message. A removable chip above the box, not text stuffed into it, so what
  // you type next stays legible - the composer block below turns this into chips and quotes
  // them into the message when it is sent.
  function attachContext({ label, text }) {
    if (!text) return;
    contextChips.push({ id: newId(), label: label || '', text: String(text) });
    renderContextChips(); input.focus();
  }
  // Unsent text survives a refresh, per chat.
  const draftKey = (id) => 'cr.draft.' + (id || 'new');
  function applyPrefill() { if (!pendingPrefill) return false; input.value = pendingPrefill; pendingPrefill = ''; input.dispatchEvent(new Event('input')); input.focus(); return true; }
  function restoreDraft(id) {
    if (applyPrefill()) return;
    let v = ''; try { v = localStorage.getItem(draftKey(id)) || ''; } catch {}
    input.value = v; input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, window.innerHeight * 0.4) + 'px';
  }
  input.addEventListener('input', () => {
    input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, window.innerHeight * 0.4) + 'px';
    try { if (input.value) localStorage.setItem(draftKey(state.current), input.value); else localStorage.removeItem(draftKey(state.current)); } catch {}
    paintSendButton();
  });
  input.addEventListener('keydown', (e) => {
    // The "/" and "@" popover owns these keys while it is open; its own listener, registered
    // below, handles them instead - so Enter picks a row rather than sending the message.
    if (composerPopOpen() && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === 'Tab' || e.key === 'Escape')) return;
    // Ctrl/Cmd+Enter while Claude works: Desktop's "queue for later" (held until the turn
    // ends), distinct from plain Enter, which yields into the running turn right away.
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) { e.preventDefault(); submit({ defer: state.answering }); return; }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && window.matchMedia('(min-width: 861px)').matches) { e.preventDefault(); submit(); }
    if (e.key === 'Escape' && state.answering) { e.preventDefault(); stop(); }
  });
  send.addEventListener('click', () => { if (state.answering && !input.value.trim() && !pending.length && !contextChips.length) stop(); else submit(); });

  // ---------- composer: context chips, "/" commands, "@" files, "!" shell, dictation, number-key answers ----------
  // Everything Desktop's message box does beyond plain text and attachments. One intercept point
  // (runComposerIntercepts) sits ahead of submit() in the hook above; everything else is its own
  // corner of the box.

  // "Attach as context": a removable chip, quoted ahead of the next message when it is sent
  // (attachContext, above, only pushes into this array and repaints the strip).
  let contextChips = [];
  const quoteContext = (c) => (c.label ? c.label + ':\n' : '') + String(c.text).split('\n').map((l) => '> ' + l).join('\n');
  function renderContextChips() {
    const strip = $('#context-chips');
    strip.innerHTML = ''; strip.classList.toggle('hidden', !contextChips.length);
    contextChips.forEach((c, i) => {
      const chip = el('div', 'ctx-chip');
      chip.title = quoteContext(c).slice(0, 2000); // what will be sent, on hover: the label alone does not say
      chip.appendChild(el('span', 'ctx-chip-label', c.label || c.text.replace(/\s+/g, ' ').trim().slice(0, 60)));
      const x = el('button', 'ctx-chip-x'); x.type = 'button'; x.title = 'Remove'; x.textContent = '×';
      x.addEventListener('click', () => { contextChips.splice(i, 1); renderContextChips(); });
      chip.appendChild(x); strip.appendChild(chip);
    });
    paintSendButton();
  }

  // Selecting text in the thread offers the same "Attach as context" a right-click would
  // (the right-click menu is another package's). mousedown on the button is prevented so the
  // click never collapses the selection before the click handler reads it.
  const ctxFloatBtn = $('#ctx-float-btn');
  function hideCtxFloatBtn() { ctxFloatBtn.classList.add('hidden'); }
  document.addEventListener('selectionchange', () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.toString().trim() || !thread.contains(sel.anchorNode) || !thread.contains(sel.focusNode)) return hideCtxFloatBtn();
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    if (!rect.width && !rect.height) return hideCtxFloatBtn();
    ctxFloatBtn.style.left = Math.round(rect.left + rect.width / 2) + 'px';
    ctxFloatBtn.style.top = Math.round(Math.max(8, rect.top - 8)) + 'px';
    ctxFloatBtn.classList.remove('hidden');
  });
  scroll.addEventListener('scroll', hideCtxFloatBtn);
  ctxFloatBtn.addEventListener('mousedown', (e) => e.preventDefault());
  ctxFloatBtn.addEventListener('click', () => {
    const sel = window.getSelection(), text = sel ? sel.toString() : '';
    hideCtxFloatBtn(); sel?.removeAllRanges();
    if (text.trim()) attachContext({ text });
  });

  // ---------- "/" commands and "@" file mentions: one popover above the box, two sources ----------
  const cpop = $('#composer-pop');
  let cpopMode = '', cpopRows = [], cpopAt = 0, cpopTrigger = null; // cpopTrigger: { mode, query, start, end } - the span in input.value a pick replaces
  let slashCommands = []; // Claude Code's own, for the session's folder (or the one picked for a new chat)
  let slashAskedFor = null; // what loadSlashCommands last answered for, so reopening "/" does not re-ask every time
  let slashPromise = null, slashPromiseKey = null; // a call already in flight for this key, so a second "/" keystroke before it lands awaits the same answer rather than painting a stale one
  let mentionTimer = null, mentionSeq = 0;

  const composerPopOpen = () => !cpop.classList.contains('hidden');
  function closeComposerPop() { cpop.classList.add('hidden'); cpop.innerHTML = ''; cpopMode = ''; cpopRows = []; cpopTrigger = null; }
  function paintComposerPop() {
    cpop.innerHTML = '';
    cpopRows.forEach((r, i) => {
      const b = el('button', 'cpop-item' + (i === cpopAt ? ' on' : '')); b.type = 'button';
      b.appendChild(el('span', 'cpop-name', (cpopMode === 'mention' ? '@' : '/') + r.name));
      if (r.desc) b.appendChild(el('span', 'cpop-desc', r.desc));
      if (r.hint) b.appendChild(el('span', 'cpop-hint', r.hint));
      // mousedown, not click: a click first fires mousedown, which would otherwise move focus
      // and the caret out of the textarea before the row's own handler ever runs.
      b.addEventListener('mousedown', (e) => { e.preventDefault(); pickComposerPop(i); });
      cpop.appendChild(b);
    });
    if (!cpopRows.length) cpop.appendChild(el('div', 'cpop-empty', cpopMode === 'mention' ? 'No files match.' : 'No commands match.'));
    cpop.classList.remove('hidden');
  }

  // Claude Code's own list for this folder, asked for once per "/" opened (not per keystroke);
  // commands_changed (the live-turn switch, above) replaces it without a re-ask.
  async function loadSlashCommands() {
    const cwd = state.cwd || '', key = cwd + '|' + (state.current || '');
    if (slashAskedFor === key) return;
    if (slashPromiseKey === key) return slashPromise; // already asking - a second keystroke before it lands joins the same answer
    slashPromiseKey = key;
    slashPromise = (async () => {
      try { slashCommands = (await api('/commands?cwd=' + encodeURIComponent(cwd) + (state.current ? '&sessionId=' + encodeURIComponent(state.current) : ''))).commands || []; }
      catch { slashCommands = []; }
      slashAskedFor = key; slashPromiseKey = null;
    })();
    return slashPromise;
  }
  // A name this app already runs itself wins the row - Claude Code's own command of that name
  // is never reachable by typing it, so it is left out rather than shown and then ignored.
  function openSlashMenu(q) {
    const query = (q || '').toLowerCase();
    const appNames = new Set(appCommands.keys());
    const app = [...appCommands].map(([name, spec]) => ({ name, desc: spec.description || '', hint: spec.argumentHint || '' })).filter((r) => !query || r.name.toLowerCase().startsWith(query));
    const cc = slashCommands.filter((c) => !appNames.has(c.name) && (c.name.toLowerCase().startsWith(query) || (c.aliases || []).some((a) => a.toLowerCase().startsWith(query)))).map((c) => ({ name: c.name, desc: c.description || '', hint: c.argumentHint || '' }));
    cpopMode = 'slash'; cpopRows = [...app, ...cc]; cpopAt = 0; paintComposerPop();
  }
  // "@": the session's folder (or the one chosen for a new chat), fuzzy-ranked server side.
  // Debounced and sequenced, so a fast typist's last keystroke is the one that wins the paint.
  function openMentionMenu(q) {
    cpopMode = 'mention'; paintComposerPop(); // keep the last list on screen while the new one loads
    const seq = ++mentionSeq;
    clearTimeout(mentionTimer);
    mentionTimer = setTimeout(async () => {
      try {
        const r = await api('/files/search?cwd=' + encodeURIComponent(state.cwd || '') + '&q=' + encodeURIComponent(q));
        if (seq !== mentionSeq || cpopMode !== 'mention') return; // a newer keystroke, or the box moved on, already asked again
        cpopRows = (r.files || []).map((f) => ({ name: f })); cpopAt = 0; paintComposerPop();
      } catch { if (seq === mentionSeq) { cpopRows = []; paintComposerPop(); } }
    }, 120);
  }

  // Where the box is now: "/" only as the very first thing typed (Claude Code commands only
  // ever start a line); "@" anywhere, as long as it starts a run with no space in it and is
  // itself preceded by whitespace or the start of the box - "ask @backend about" is a mention,
  // "nice work @ 5pm" is not a file that does not exist.
  function composerTrigger() {
    if (input.selectionStart !== input.selectionEnd) return null;
    const pos = input.selectionStart, head = input.value.slice(0, pos);
    if (input.value[0] === '/') { const m = /^\/(\S*)$/.exec(head); if (m) return { mode: 'slash', query: m[1], start: 0, end: pos }; return null; }
    const m = /(?:^|[\s])@([^\s@]*)$/.exec(head);
    if (m) return { mode: 'mention', query: m[1], start: pos - m[1].length - 1, end: pos };
    return null;
  }
  async function updateComposerTrigger() {
    const trig = composerTrigger();
    if (!trig) { if (cpopMode) closeComposerPop(); return; }
    cpopTrigger = trig;
    if (trig.mode === 'slash') { await loadSlashCommands(); openSlashMenu(trig.query); }
    else openMentionMenu(trig.query);
  }
  input.addEventListener('input', updateComposerTrigger);
  document.addEventListener('selectionchange', () => { if (document.activeElement === input) updateComposerTrigger(); });

  // Picking a row: "@file" always inserts and waits (more text, or Enter to send it as a
  // mention); a command - app or Claude Code's - is inserted as "/name " the same way, so
  // arguments can follow. What then happens on Enter is runComposerIntercepts' job, below:
  // an app command runs instead of being sent; a Claude Code one goes to Claude as text,
  // exactly as it always has.
  function pickComposerPop(i) {
    const r = cpopRows[i], trig = cpopTrigger; if (!r || !trig) return;
    const insert = (cpopMode === 'mention' ? '@' : '/') + r.name + ' ';
    input.value = input.value.slice(0, trig.start) + insert + input.value.slice(trig.end);
    const caret = trig.start + insert.length;
    closeComposerPop();
    input.focus(); input.setSelectionRange(caret, caret);
    input.dispatchEvent(new Event('input'));
  }
  // The popover's own keys, while it is open (the guard in the box's keydown handler, above,
  // keeps the ordinary Enter-to-send from also firing on the same press).
  input.addEventListener('keydown', (e) => {
    if (!composerPopOpen()) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); cpopAt = Math.min(cpopAt + 1, cpopRows.length - 1); paintComposerPop(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); cpopAt = Math.max(cpopAt - 1, 0); paintComposerPop(); }
    else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      if (!cpopRows.length) return closeComposerPop();
      const row = cpopRows[cpopAt], slash = cpopMode === 'slash', typed = cpopTrigger?.query || '';
      pickComposerPop(cpopAt);
      // Typed out in full, a command that takes nothing more runs on Enter, as in Desktop and the
      // CLI: "/clear" and Enter clears. A half-typed one is completed first (Enter again runs it),
      // Tab only completes, and a command with an argument waits for it.
      if (e.key === 'Enter' && slash && typed.toLowerCase() === row.name.toLowerCase() && !(row.argumentHint || '').trim()) submit();
    }
    else if (e.key === 'Escape') { e.preventDefault(); closeComposerPop(); }
  });

  // app commands Desktop's own menu offers from the box: an existing API each, not a new one.
  registerCommand('rename', {
    description: 'Rename this chat', argumentHint: '<title>',
    async run(args) {
      const title = (args || '').trim() || prompt('Session name', (state.sessions.find((s) => s.id === state.current) || {}).title || '');
      if (!title || !title.trim() || !state.current) return;
      await api(`/sessions/${state.current}/rename`, { method: 'POST', body: JSON.stringify({ title: title.trim() }) });
      $('#chat-title').textContent = title.trim(); loadSessions();
    },
  });
  registerCommand('usage', { description: 'Show session cost, plan usage, and what’s contributing to your limits', argumentHint: '', run: () => $('#usage-btn').click() });
  // ---------- /context: the breakdown behind the usage ring's percentage ----------
  // getContextUsage's `categories` (lib/runs.mjs keeps it alongside the totals the ring already
  // used) is a per-row {name, tokens, color, kind} list - exactly the segments and the colour
  // for Desktop's bar, so the card below only has to lay them out, not classify anything itself.
  function renderContextCard(c) {
    const card = el('div', 'context-card');
    const pct = c ? Math.round(c.percentage) : 0;
    card.appendChild(el('div', 'context-card-title', 'Context window ' + (c ? `${fmtK(c.totalTokens)} / ${fmtK(c.maxTokens)} (${pct}%)` : 'Unknown until this session runs a turn')));
    const cats = (c?.categories || []).filter((r) => r.tokens > 0);
    const bar = el('div', 'context-seg-bar');
    for (const r of cats) {
      const seg = el('span', 'context-seg'); seg.style.width = Math.max(0.6, (r.tokens / (c.maxTokens || 1)) * 100) + '%';
      seg.style.background = r.color || 'var(--ink-3)'; seg.title = r.name + ' · ' + fmtK(r.tokens);
      bar.appendChild(seg);
    }
    card.appendChild(bar);
    if (cats.length) {
      const toggle = el('button', 'context-expand', '› Breakdown'); toggle.type = 'button';
      const detail = el('ul', 'context-breakdown hidden');
      for (const r of cats) {
        const li = el('li', 'context-row');
        li.appendChild(Object.assign(el('span', 'context-dot'), { style: 'background:' + (r.color || 'var(--ink-3)') }));
        li.appendChild(el('span', 'context-name', r.name));
        li.appendChild(el('span', 'muted', fmtK(r.tokens) + ' · ' + (c.maxTokens ? Math.round((r.tokens / c.maxTokens) * 100) : 0) + '%'));
        detail.appendChild(li);
      }
      toggle.addEventListener('click', () => { detail.classList.toggle('hidden'); toggle.classList.toggle('open'); });
      card.appendChild(toggle); card.appendChild(detail);
    }
    thread.appendChild(card); autoscroll();
  }
  registerCommand('context', {
    description: 'Show a breakdown of context window usage', argumentHint: '',
    async run() {
      if (!state.current) return toast('Open a session first.');
      try { const u = await api(`/sessions/${state.current}/usage`); usage.context = u.context || usage.context; paintUsage(); } catch {}
      renderContextCard(usage.context);
    },
  });
  registerCommand('model', {
    description: 'Set the AI model for Claude Code', argumentHint: '<model>',
    run(args) {
      const q = (args || '').trim().toLowerCase();
      if (!q) { $('#model-btn').click(); return; }
      const row = MODELS.find((m) => m.displayName.toLowerCase() === q) || MODELS.find((m) => m.displayName.toLowerCase().includes(q)) || MODELS.find((m) => m.value.toLowerCase().includes(q));
      if (!row) return toast('No model matches "' + args.trim() + '".');
      state.model = row.value; try { localStorage.setItem('cr.model', row.value); } catch {}
      renderModelChip(); renderEffortChip(); pushControls({ model: row.value });
    },
  });
  registerCommand('mcp', { description: 'Open Connectors in Settings', argumentHint: '', run: () => openConnectors() });
  // registerCommand itself needs appCommands (just above), so the output style command - whose
  // menu lives with the rest of the routines block, up near Settings - is registered from here
  // instead: calling it before appCommands exists would hit the const's own TDZ.
  registerCommand('output-style', {
    description: 'View or switch this session\'s output style', argumentHint: '[name]',
    async run(args) {
      await loadOutputStyles();
      const q = (args || '').trim().toLowerCase();
      if (!q) { toast('Output style: ' + styleLabel(schOutputStyleCurrent || schOutputStyleDefault) + '. Open it from the session menu to switch.'); return; }
      const row = schOutputStyles.find((s) => s.name.toLowerCase() === q) || schOutputStyles.find((s) => s.name.toLowerCase().includes(q));
      if (!row) return toast(`"${args.trim()}" isn't an available output style.`);
      await setOutputStyle(row.id);
    },
  });
  // A side chat answers with this session's context (a fork of it) without adding the question
  // or its answer to the main thread - for "by the way" tangents that do not belong in the record.
  registerCommand('btw', {
    description: 'Ask something off to the side, with this session\'s context, without adding it to the main thread', argumentHint: '<question>',
    async run(args) {
      const q = (args || '').trim();
      if (!state.current) return toast('Start a conversation first.');
      if (!q) return toast('Type a question after /btw.');
      await askBtw(state.current, q);
    },
  });
  registerCommand('resume', { description: 'Find and resume a session', argumentHint: '', run: () => { const sb = $('#sidebar'); if (!sb.classList.contains('searching')) $('#search-btn').click(); else $('#search-input').focus(); app.classList.add('sidebar-open'); } });

  // ---------- "!" shell command: runs on this computer, in the session's folder ----------
  // Desktop's own wording throughout: "Run a shell command in the terminal and send the output
  // to Claude", "You ran …", "A shell command is already running".
  let shellBusy = false;
  async function runShellCommand(command) {
    if (!command) return;
    if (!state.current) { thread.appendChild(el('div', 'note error', 'Shell commands are only available in local sessions.')); autoscroll(); return; }
    if (shellBusy) { thread.appendChild(el('div', 'note error', 'A shell command is already running')); autoscroll(); return; }
    const step = stepEl('shell', 'You ran', command);
    step.open = true;
    const out = el('pre', 'step-shell-out', '');
    step.querySelector('.step-body').appendChild(out);
    thread.appendChild(step); autoscroll();
    let runId = null;
    const killBtn = el('button', 'btn btn-ghost small step-shell-kill', 'Stop'); killBtn.type = 'button';
    killBtn.addEventListener('click', async () => { killBtn.disabled = true; if (runId) try { await api(`/sessions/${state.current}/shell/${runId}/kill`, { method: 'POST' }); } catch {} });
    step.querySelector('summary').appendChild(killBtn);
    shellBusy = true;
    try {
      const r = await api(`/sessions/${state.current}/shell`, { method: 'POST', body: JSON.stringify({ command }) });
      runId = r.id;
      const res = await fetch(`/api/sessions/${state.current}/shell/${runId}/stream`, { headers: { Authorization: 'Bearer ' + state.token } });
      const reader = res.body.getReader(); const decoder = new TextDecoder(); let buf = '', exitCode = null;
      for (;;) {
        const { value, done } = await reader.read(); if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
          if (!line) continue;
          const ev = JSON.parse(line);
          if (ev.t === 'start' && ev.buffered) out.textContent += ev.buffered;
          else if (ev.t === 'chunk') { out.textContent += ev.text; autoscroll(); }
          else if (ev.t === 'done') exitCode = ev.exitCode;
        }
      }
      killBtn.remove();
      step.querySelector('summary .arg').textContent = command + (exitCode ? ' (exit ' + exitCode + ')' : '');
      // "Terminal output attached to chat": the result becomes context for what you send next,
      // exactly like selecting text and choosing "Attach as context" - the same chip, the same quoting.
      attachContext({ label: 'You ran: ' + command, text: out.textContent || '(no output)' });
    } catch (e) {
      killBtn.remove();
      out.textContent += '\n' + (e.message || String(e));
    } finally { shellBusy = false; }
  }

  // Both app commands and "!" are caught here, ahead of the normal send - an app command never
  // reaches Claude Code, and a shell command never becomes a turn at all.
  function matchAppCommand(text) {
    const m = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text);
    const spec = m && appCommands.get(m[1]);
    return spec ? { args: (m[2] || '').trim(), spec } : null;
  }
  async function runComposerIntercepts(typed) {
    const cmd = matchAppCommand(typed);
    if (cmd) {
      input.value = ''; input.style.height = 'auto'; try { localStorage.removeItem(draftKey(state.current)); } catch {}
      closeComposerPop();
      try { await cmd.spec.run(cmd.args); } catch (e) { thread.appendChild(el('div', 'note error', e.message)); autoscroll(); }
      return true;
    }
    if (/^!/.test(typed) && !pending.length) {
      input.value = ''; input.style.height = 'auto'; try { localStorage.removeItem(draftKey(state.current)); } catch {}
      closeComposerPop();
      runShellCommand(typed.slice(1).trim());
      return true;
    }
    return false;
  }

  // ---------- dictation: a microphone button, Web Speech API ----------
  // Safari and Firefox have no SpeechRecognition at all; the button simply never appears there
  // rather than offering something that would fail the moment it is pressed.
  (function dictation() {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    const btn = $('#dictate-btn');
    if (!Recognition) return;
    btn.classList.remove('hidden');
    let rec = null, base = ''; // base: what was already in the box when dictation started, so a result replaces only what it added
    function stop() {
      // rec is cleared before stop() is called on it: onend fires (some engines do it inline,
      // not only after a tick) and its own "if (rec)" guard must already see it gone, or a
      // stop that triggers onend synchronously recurses into this function forever.
      const r = rec; rec = null; r?.stop();
      btn.classList.remove('recording'); btn.title = 'Dictation'; btn.setAttribute('aria-label', 'Dictation');
    }
    // Hold to talk, as the Claude app does it: pressing and holding records, letting go puts the
    // words in the box. A tap stays what it was - start, and tap again to stop. The click that
    // ends a hold is swallowed, or it would read as that second tap and cancel nothing.
    let holdTimer = null, held = false, swallow = false;
    btn.addEventListener('pointerdown', (e) => {
      if (rec || e.button) return;
      clearTimeout(holdTimer); held = false;
      holdTimer = setTimeout(() => { held = true; start(); btn.classList.add('holding'); }, 350);
    });
    const release = () => { clearTimeout(holdTimer); if (!held) return; held = false; swallow = true; btn.classList.remove('holding'); stop(); setTimeout(() => { swallow = false; }, 400); };
    btn.addEventListener('pointerup', release); btn.addEventListener('pointercancel', release); btn.addEventListener('pointerleave', release);
    btn.addEventListener('contextmenu', (e) => e.preventDefault()); // a long press is the hold, not the system's menu
    btn.addEventListener('click', () => {
      if (swallow) { swallow = false; return; }
      if (rec) return stop(); // "Cancel dictation": the same button starts and stops it
      start();
    });
    function start() {
      base = input.value; rec = new Recognition();
      rec.continuous = true; rec.interimResults = true; rec.lang = navigator.language || 'en-US';
      rec.onresult = (e) => {
        let final = '', interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) { const r = e.results[i]; if (r.isFinal) final += r[0].transcript; else interim += r[0].transcript; }
        if (final) base = (base ? base.replace(/\s+$/, '') + ' ' : '') + final.trim() + ' ';
        input.value = base + interim;
        input.dispatchEvent(new Event('input'));
      };
      rec.onerror = () => { thread.appendChild(el('div', 'note error', 'Couldn’t start dictation. You can try again.')); autoscroll(); stop(); };
      rec.onend = () => { if (rec) stop(); }; // silence, or the browser ending it on its own
      try { rec.start(); btn.classList.add('recording'); btn.title = 'Cancel dictation'; btn.setAttribute('aria-label', 'Cancel dictation'); }
      catch { stop(); }
    }
  })();

  // ---------- number keys 1-9 pick an option on an open question card ----------
  // Desktop's own wording for the hint: "Press a number key to pick an option when Claude asks
  // a question." Only when focus is not in a text field, so typing "I'll pick option 2" in the
  // box - or in the question's own "Something else" field - does not hijack the digit.
  const isTextField = (n) => n && (n.tagName === 'TEXTAREA' || (n.tagName === 'INPUT' && !['button', 'checkbox', 'radio', 'submit'].includes(n.type)) || n.isContentEditable);
  document.addEventListener('keydown', (e) => {
    if (isTextField(document.activeElement) || e.ctrlKey || e.metaKey || e.altKey) return;
    const n = Number(e.key); if (!(n >= 1 && n <= 9)) return;
    const card = thread.querySelector('.question-card:not(.answered)'); if (!card) return;
    const opts = card.querySelectorAll('.q-opt'); if (n > opts.length) return;
    e.preventDefault(); opts[n - 1].click();
  });

  // ---------- annotate: click a staged image to draw on it before sending ----------
  // Pointer Events, not mouse/touch separately, so a finger on a phone draws the same way a
  // mouse does; the canvas itself is touch-action:none (CSS) so a stroke never scrolls the page.
  const AN_COLORS = ['#ef4444', '#f59e0b', '#22c55e', '#3b82f6', '#000000', '#ffffff'];
  const anModal = $('#annotate-modal'), anCanvas = $('#an-canvas'), anCtx = anCanvas.getContext('2d'), anWrap = $('#an-canvas-wrap');
  let an = null; // { idx, tool, color, undo: ImageData[], drag: {x,y}|null }
  function anLineWidth() { return Math.max(3, Math.round(Math.min(anCanvas.width, anCanvas.height) / 180)); }
  function anPoint(e) {
    const r = anCanvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) * (anCanvas.width / r.width), y: (e.clientY - r.top) * (anCanvas.height / r.height) };
  }
  function anPushUndo() { an.undo.push(anCtx.getImageData(0, 0, anCanvas.width, anCanvas.height)); if (an.undo.length > 25) an.undo.shift(); }
  function anPaintTools() { document.querySelectorAll('.an-tool').forEach((b) => b.classList.toggle('on', b.dataset.tool === an.tool)); }
  function anPaintColors() {
    const box = $('#an-colors'); box.innerHTML = '';
    for (const c of AN_COLORS) {
      const b = el('button', 'an-color' + (c === an.color ? ' on' : '')); b.type = 'button'; b.style.background = c; b.title = c; b.setAttribute('aria-label', 'Colour ' + c);
      b.addEventListener('click', () => { an.color = c; anPaintColors(); });
      box.appendChild(b);
    }
  }
  function openAnnotate(idx) {
    const item = pending[idx]; if (!item || item.kind !== 'image') return;
    const img = new Image();
    img.onload = () => {
      anCanvas.width = img.naturalWidth; anCanvas.height = img.naturalHeight;
      anCtx.drawImage(img, 0, 0);
      an = { idx, tool: 'pen', color: AN_COLORS[0], undo: [] };
      anPaintTools(); anPaintColors();
      anModal.classList.remove('hidden');
    };
    img.src = item.dataUrl;
  }
  function closeAnnotate() { anModal.classList.add('hidden'); anWrap.querySelector('.an-text-input')?.remove(); an = null; }
  document.querySelectorAll('.an-tool').forEach((b) => b.addEventListener('click', () => { an.tool = b.dataset.tool; anPaintTools(); }));
  $('#an-undo').addEventListener('click', () => { if (an?.undo.length) anCtx.putImageData(an.undo.pop(), 0, 0); });
  $('#an-close').addEventListener('click', closeAnnotate);
  $('#an-cancel').addEventListener('click', closeAnnotate);
  $('#an-done').addEventListener('click', () => {
    const { idx } = an;
    const dataUrl = anCanvas.toDataURL('image/png');
    pending[idx] = { kind: 'image', name: pending[idx].name.replace(/\.\w+$/, '') + '.png', media_type: 'image/png', data: dataUrl.split(',')[1], dataUrl };
    renderPending(); closeAnnotate();
  });
  // A text box placed over the canvas at the click point - Enter or losing focus commits it
  // (empty: nothing is drawn, and nothing was pushed onto Undo for it either).
  function anPlaceText(canvasPt, displayPt) {
    const input = el('input', 'an-text-input'); input.type = 'text';
    input.style.left = displayPt.x + 'px'; input.style.top = (displayPt.y - 11) + 'px'; input.style.color = an.color;
    anWrap.appendChild(input); input.focus();
    const commit = () => {
      const text = input.value; input.remove();
      if (!text.trim()) return;
      anPushUndo();
      anCtx.fillStyle = an.color; anCtx.font = Math.round(anLineWidth() * 4.5) + 'px ' + getComputedStyle(document.body).fontFamily;
      anCtx.textBaseline = 'top'; anCtx.fillText(text, canvasPt.x, canvasPt.y);
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } else if (e.key === 'Escape') { input.value = ''; input.blur(); } });
    input.addEventListener('blur', commit, { once: true });
  }
  function anArrowHead(to, angle) {
    const len = anLineWidth() * 3.2;
    anCtx.beginPath(); anCtx.moveTo(to.x, to.y);
    anCtx.lineTo(to.x - len * Math.cos(angle - Math.PI / 7), to.y - len * Math.sin(angle - Math.PI / 7));
    anCtx.moveTo(to.x, to.y);
    anCtx.lineTo(to.x - len * Math.cos(angle + Math.PI / 7), to.y - len * Math.sin(angle + Math.PI / 7));
    anCtx.stroke();
  }
  anCtx.lineCap = 'round'; anCtx.lineJoin = 'round';
  anCanvas.addEventListener('pointerdown', (e) => {
    if (!an) return;
    // A fast stroke that leaves the canvas mid-drag keeps being heard with capture; without it,
    // pointermove just stops until the finger (or mouse) comes back. Not essential, so a pointer
    // id the engine does not recognise as active (WebKit throws on one it did not originate) is
    // not worth losing the stroke over.
    try { anCanvas.setPointerCapture(e.pointerId); } catch {}
    const p = anPoint(e);
    if (an.tool === 'text') return anPlaceText(p, { x: e.clientX - anCanvas.getBoundingClientRect().left, y: e.clientY - anCanvas.getBoundingClientRect().top });
    anPushUndo();
    an.drag = p;
    anCtx.strokeStyle = an.color; anCtx.lineWidth = anLineWidth();
    if (an.tool === 'pen') { anCtx.beginPath(); anCtx.moveTo(p.x, p.y); }
  });
  anCanvas.addEventListener('pointermove', (e) => {
    if (!an?.drag) return;
    const p = anPoint(e);
    if (an.tool === 'pen') { anCtx.lineTo(p.x, p.y); anCtx.stroke(); an.drag = p; return; }
    // Rectangle and arrow redraw live from the snapshot taken on pointerdown, the way a drag
    // preview has to - committing on every move would stack hundreds of overlapping shapes.
    anCtx.putImageData(an.undo[an.undo.length - 1], 0, 0);
    anCtx.strokeStyle = an.color; anCtx.lineWidth = anLineWidth();
    if (an.tool === 'rect') anCtx.strokeRect(Math.min(an.drag.x, p.x), Math.min(an.drag.y, p.y), Math.abs(p.x - an.drag.x), Math.abs(p.y - an.drag.y));
    else if (an.tool === 'arrow') { anCtx.beginPath(); anCtx.moveTo(an.drag.x, an.drag.y); anCtx.lineTo(p.x, p.y); anCtx.stroke(); anArrowHead(p, Math.atan2(p.y - an.drag.y, p.x - an.drag.x)); }
  });
  anCanvas.addEventListener('pointerup', () => { if (an) an.drag = null; });

  // ---------- attachments: images go to Claude as images; other files are saved on the PC and referenced ----------
  const pending = []; // { kind: 'image'|'file', name, media_type, data (base64), dataUrl }
  const strip = $('#attachments');
  function renderPending() {
    strip.innerHTML = ''; strip.classList.toggle('hidden', !pending.length);
    pending.forEach((a, i) => {
      const chip = el('div', 'att' + (a.kind === 'image' ? ' att-img' : ''));
      if (a.kind === 'image') { const im = el('img'); im.src = a.dataUrl; im.title = 'Click to annotate'; im.addEventListener('click', () => openAnnotate(i)); chip.appendChild(im); } else chip.appendChild(el('span', 'att-name', a.name));
      const x = el('button', 'att-x'); x.type = 'button'; x.title = 'Remove'; x.textContent = '×';
      x.addEventListener('click', () => { pending.splice(i, 1); renderPending(); paintSendButton(); });
      chip.appendChild(x); strip.appendChild(chip);
    });
    paintSendButton();
  }
  const readAsDataUrl = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });
  // Big photos are shrunk (longest side 1600px) so they upload fast and stay under the API's image limits.
  async function prepareImage(file) {
    const url = await readAsDataUrl(file);
    if (file.size < 1200 * 1024 && /^image\/(png|jpeg|webp|gif)$/.test(file.type)) return { kind: 'image', name: file.name, media_type: file.type, data: url.split(',')[1], dataUrl: url };
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
    const c = document.createElement('canvas'); c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const out = c.toDataURL('image/jpeg', 0.85);
    return { kind: 'image', name: file.name.replace(/\.\w+$/, '') + '.jpg', media_type: 'image/jpeg', data: out.split(',')[1], dataUrl: out };
  }
  async function addFiles(files) {
    // Desktop's own ceiling ("Attach up to 20 images in a single message for local sessions").
    for (const f of files) {
      if (pending.length >= 20) break;
      try {
        if (f.type.startsWith('image/')) pending.push(await prepareImage(f));
        else if (f.size <= 25 * 1024 * 1024) pending.push({ kind: 'file', name: f.name, media_type: f.type || 'application/octet-stream', data: (await readAsDataUrl(f)).split(',')[1] });
        else thread.appendChild(el('div', 'note error', f.name + ' is larger than 25 MB.'));
      } catch (e) { thread.appendChild(el('div', 'note error', 'Could not read ' + f.name)); }
    }
    renderPending();
  }
  $('#file-input').addEventListener('change', () => { addFiles([...$('#file-input').files]); $('#file-input').value = ''; });
  // Paste: a screenshot from the clipboard (Windows, Android, iOS) arrives as items, sometimes as files.
  function pastedFiles(e) {
    const out = [...(e.clipboardData?.files || [])];
    if (!out.length) for (const it of e.clipboardData?.items || []) { if (it.kind === 'file') { const f = it.getAsFile(); if (f) out.push(f); } }
    return out;
  }
  input.addEventListener('paste', (e) => { const files = pastedFiles(e); if (files.length) { e.preventDefault(); addFiles(files); } });
  document.addEventListener('paste', (e) => { if (e.target === input || $('#app').classList.contains('hidden')) return; const files = pastedFiles(e); if (files.length) { e.preventDefault(); addFiles(files); input.focus(); } });
  for (const evn of ['dragover', 'dragenter']) document.addEventListener(evn, (e) => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); $('#composer').classList.add('drop'); } });
  document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('#composer').classList.remove('drop'); });
  document.addEventListener('drop', (e) => { $('#composer').classList.remove('drop'); if (e.dataTransfer?.files?.length) { e.preventDefault(); addFiles([...e.dataTransfer.files]); } });

  // The native window never sees those events: Tauri takes the drop itself and emits
  // `tauri://drag-drop` with the paths instead. (Turning its handler off, which was the
  // first attempt, left macOS with no drop at all.) A path is no use to the server — the
  // file is on the computer that was dropped on, which is not the one running the session
  // when this window is showing another computer — so the shell reads it and the bytes
  // join the same queue as a file picked from the disk.
  const DROP_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', svg: 'image/svg+xml', pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', json: 'application/json', csv: 'text/csv' };
  async function addPaths(paths) {
    const invoke = bridge();
    if (!invoke || !paths?.length) return;
    const files = [];
    for (const p of paths.slice(0, 10)) {
      const name = String(p).split(/[\\/]/).pop();
      try {
        const bytes = await invoke('dropped_file', { path: p }); // an ArrayBuffer
        files.push(new File([bytes], name, { type: DROP_TYPES[name.split('.').pop().toLowerCase()] || 'application/octet-stream' }));
      } catch (e) { thread.appendChild(el('div', 'note error', name + ' ' + (e.message || e))); }
    }
    if (files.length) addFiles(files);
  }
  (function nativeDrops() {
    const ev = window.__TAURI__?.event;
    if (!ev?.listen) return; // a browser: the HTML5 handlers above are the whole story
    ev.listen('tauri://drag-enter', () => $('#composer').classList.add('drop')).catch(() => {});
    ev.listen('tauri://drag-leave', () => $('#composer').classList.remove('drop')).catch(() => {});
    ev.listen('tauri://drag-drop', (e) => { $('#composer').classList.remove('drop'); addPaths(e.payload?.paths || []); }).catch(() => {});
  })();

  async function submit({ defer = false } = {}) {
    const typed = input.value.trim(); if (!typed && !pending.length && !contextChips.length) return;
    if (await runComposerIntercepts(typed)) return;
    // Context chips are quoted ahead of what you typed, the same shape "Attach as context" used
    // to drop straight into the box - just kept out of it, as chips, while you are still typing.
    const text = contextChips.length ? contextChips.map((c) => quoteContext(c)).join('\n\n') + (typed ? '\n\n' + typed : '') : typed;
    // A Worktree was chosen for this new session: make it now, from this very message, before
    // anything else about the message is touched - a Stop here must leave the box exactly as
    // typed, same as never having sent it.
    if (!state.current && state.cwdWorktreePending) {
      const made = await setUpSessionWorktree(state.cwd, text);
      if (!made) return;
      state.cwd = made.path; state.cwdWorktreePending = false;
      try { localStorage.setItem('cr.cwd', made.path); } catch {}
      renderProjectChip();
    }
    const attachments = pending.filter((a) => a.kind === 'image').map((a) => ({ media_type: a.media_type, data: a.data }));
    const files = pending.filter((a) => a.kind === 'file').map((a) => ({ name: a.name, media_type: a.media_type, data: a.data }));
    const images = pending.filter((a) => a.kind === 'image').map((a) => a.dataUrl);
    const shown = text || (files.length ? files.map((f) => f.name).join(', ') : '');
    pending.length = 0; renderPending();
    contextChips.length = 0; renderContextChips();
    input.value = ''; input.style.height = 'auto'; try { localStorage.removeItem(draftKey(state.current)); } catch {}
    empty.classList.remove('show'); stickToBottom = true;
    // The message's own id, drawn on its bubble now and sent with it: every event about the
    // message carries it back, so this bubble is the one that turns solid - never a second one.
    const cid = newId();
    const body = { text, attachments, files, cid, defer };
    // Our run's stream is open (Claude is answering, or Claude Code is resting ready for the next
    // message), so the message goes into it, like Desktop. If Claude is still answering it waits
    // its turn and is labelled so; otherwise it runs at once and is shown as a plain message.
    if (state.running && state.current) {
      const ghost = userMsg(shown, { queued: state.answering, deferred: defer && state.answering, images, id: cid }); ghost.dataset.pending = '1';
      thread.appendChild(ghost); statusPaint(); autoscroll(); paintSendButton();
      try { const r = await api(`/sessions/${state.current}/send`, { method: 'POST', body: JSON.stringify(body) }); if (r.id) ghost.dataset.promptId = r.id; }
      catch (e) { ghost.remove(); thread.appendChild(el('div', 'note error', e.message)); }
      return;
    }
    const mine = userMsg(shown, { images, id: cid }); mine.dataset.pending = '1';
    thread.appendChild(mine); autoscroll();
    // Following the transcript stops before the run starts: it would bring this message back, and
    // the run's first lines, a block at a time.
    if (state.es) { state.es.close(); state.es = null; }
    setRunning(true);
    try {
      if (state.current) {
        const r = await api(`/sessions/${state.current}/send`, { method: 'POST', body: JSON.stringify({ ...body, ...turnOptions() }) });
        // A usage limit was already known to be hit: it waits above the composer instead - not a
        // message in the thread, since Claude has not seen it (onHeldSend, below).
        if (r.held) { mine.remove(); setRunning(false); onHeldSend(r); return; }
        if (r.id && r.id !== cid) mine.dataset.promptId = r.id;
        subscribe(state.current, { fromTurn: true }); // the turn from its prompt - this bubble, found by its id
      } else {
        const startedFolder = state.cwd, envId = state.envPending;
        const r = await api('/sessions', { method: 'POST', body: JSON.stringify({ ...body, cwd: state.place === 'chat' ? '~' : state.cwd || '~', environmentId: envId || undefined, ...turnOptions() }) });
        state.current = r.sessionId; state.envPending = null;
        history.replaceState(null, '', '#/s/' + r.sessionId);
        app.classList.remove('new');
        $('#chat-title').textContent = text.slice(0, 60);
        $('#chat-meta').textContent = state.cwd.split(/[\\/]/).pop();
        $('#project-btn').classList.add('locked');
        // "Started on this computer · <folder> · Save as environment" - Desktop's own wording for
        // a brand new session, shown once above the first message, not kept after a reload.
        if (startedFolder && !envId) {
          const banner = el('div', 'note info sch-start-banner');
          banner.appendChild(document.createTextNode('Started on this computer · ' + folderName(startedFolder) + ' · '));
          const save = el('button', 'link-btn small', 'Save as environment'); save.type = 'button';
          save.addEventListener('click', () => openSaveEnvironment());
          banner.appendChild(save);
          thread.insertBefore(banner, mine);
        }
        if (r.id && r.id !== cid) mine.dataset.promptId = r.id;
        subscribe(r.sessionId, { fromTurn: true });
      }
    } catch (e) {
      thread.appendChild(el('div', 'note error', e.message)); setRunning(false);
      if (state.current) subscribe(state.current); // back to following the session
    }
  }
  async function stop() {
    if (!state.current) return;
    const r = await api(`/sessions/${state.current}/stop`, { method: 'POST' });
    const back = (r?.unqueued || []).map((x) => x.text).filter(Boolean);
    if (back.length && !input.value.trim()) { input.value = back.join('\n\n'); input.dispatchEvent(new Event('input')); }
  }

  // ---------- queued message controls, the usage-limit queue, rewind that restores files, and automatic resume ----------
  // House rule (CLAUDE.md): a message typed mid-turn is still yielded into Claude Code the instant
  // it is typed - "steer" stays the default. Everything here only changes what can be done to a
  // message AFTER it is already there, waiting its turn, or to files after Claude has changed them.
  let lastEscAt = 0;
  const autoResumed = new Set(); // 'sessionId:at' already auto-resumed this page load - never twice for the same interruption
  const CONTINUE_TEXT = 'Continue where you left off. Check what was already done before redoing anything, then finish the task.';

  // ---- queued message controls: Edit in composer / Send now / Remove (row menu + right-click),
  // drag to reorder, and several collapse into a stack ----
  const queueCtxMenu = el('div', 'menu hidden'); queueCtxMenu.id = 'queue-ctx-menu'; document.body.appendChild(queueCtxMenu);
  document.addEventListener('click', (e) => { if (!queueCtxMenu.contains(e.target)) queueCtxMenu.classList.add('hidden'); });
  const queueMsgText = (bubble) => bubble.querySelector('.msg-text')?.textContent || '';
  async function removeQueuedMsg(bubble) {
    const id = bubble.dataset.promptId; if (!id || !state.current) return;
    if (!confirm('Discard queued message?\n\nCancelling a queued message no longer interrupts the turn in progress.')) return;
    try {
      const r = await api(`/sessions/${state.current}/queue/${id}/remove`, { method: 'POST' });
      if (!r.ok) return toast('That message already started.');
      bubble.remove(); restackQueue();
    } catch (e) { toast(e.message); }
  }
  async function sendQueuedNow(bubble) {
    const id = bubble.dataset.promptId; if (!id || !state.current) return;
    try { await api(`/sessions/${state.current}/queue/${id}/send-now`, { method: 'POST' }); } catch (e) { toast(e.message); }
  }
  async function editQueuedInComposer(bubble) {
    const id = bubble.dataset.promptId; if (!id || !state.current) return;
    const text = queueMsgText(bubble);
    try {
      const r = await api(`/sessions/${state.current}/queue/${id}/remove`, { method: 'POST' });
      if (!r.ok) return toast('That message already started.');
      bubble.remove(); restackQueue();
      input.value = text; input.dispatchEvent(new Event('input')); input.focus();
    } catch (e) { toast(e.message); }
  }
  function showQueueMenu(bubble, x, y) {
    queueCtxMenu.innerHTML = '';
    const add = (label, fn) => queueCtxMenu.appendChild(item(label, '', false, () => { queueCtxMenu.classList.add('hidden'); fn(); }));
    add('Edit in composer', () => editQueuedInComposer(bubble));
    add('Send now', () => sendQueuedNow(bubble));
    add('Remove', () => removeQueuedMsg(bubble));
    queueCtxMenu.classList.remove('hidden');
    if (window.matchMedia('(max-width: 860px)').matches) { queueCtxMenu.style.left = queueCtxMenu.style.top = ''; return; } // a bottom sheet there, like #ctx-menu
    const r = queueCtxMenu.getBoundingClientRect();
    queueCtxMenu.style.left = Math.min(x, window.innerWidth - r.width - 8) + 'px';
    queueCtxMenu.style.top = Math.min(y, window.innerHeight - r.height - 8) + 'px';
  }
  // Added to every queued bubble (userMsg, above): the row menu button, right-click, and a drag
  // handle - the last harmless with only one message in the stack.
  function queueRowActions(bubble) {
    const row = el('div', 'msg-actions user-actions queue-row-actions');
    const kebab = el('button', 'icon-btn small'); kebab.type = 'button'; kebab.title = 'Queued message actions'; kebab.innerHTML = KEBAB_SVG;
    kebab.addEventListener('click', (e) => { e.stopPropagation(); const r = kebab.getBoundingClientRect(); showQueueMenu(bubble, r.left, r.bottom + 4); });
    row.appendChild(kebab);
    bubble.appendChild(row);
    bubble.addEventListener('contextmenu', (e) => { e.preventDefault(); showQueueMenu(bubble, e.clientX, e.clientY); });
    // Drag-and-drop lives entirely client-side until the drop: only then is the new order sent
    // (lib/runs.mjs reorderQueued), so a drag that is abandoned mid-way never touches the CLI.
    bubble.draggable = true;
    bubble.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', bubble.dataset.promptId || ''); e.dataTransfer.effectAllowed = 'move'; bubble.classList.add('dragging'); });
    bubble.addEventListener('dragend', () => bubble.classList.remove('dragging'));
    bubble.addEventListener('dragover', (e) => {
      if (!bubble.classList.contains('queued')) return;
      e.preventDefault();
      const dragging = thread.querySelector('.msg.user.queued.dragging');
      if (!dragging || dragging === bubble) return;
      const r = bubble.getBoundingClientRect();
      e.clientY - r.top < r.height / 2 ? bubble.before(dragging) : bubble.after(dragging);
    });
    bubble.addEventListener('drop', async (e) => {
      e.preventDefault();
      const body = thread.querySelector('.queue-stack-body') || thread;
      const ids = [...body.querySelectorAll('.msg.user.queued')].map((n) => n.dataset.promptId).filter(Boolean);
      if (ids.length < 2 || !state.current) return;
      try { await api(`/sessions/${state.current}/queue/reorder`, { method: 'POST', body: JSON.stringify({ order: ids }) }); }
      catch (e2) { toast("Couldn't reorder the queued messages. Try again."); }
    });
  }
  function queueStackEl() {
    const found = thread.querySelector('.queue-stack'); if (found) return found;
    const s = el('div', 'queue-stack collapsed');
    const head = el('button', 'queue-stack-head'); head.type = 'button';
    head.addEventListener('click', () => { s.classList.toggle('collapsed'); paintQueueStackHead(s); });
    s.appendChild(head); s.appendChild(el('div', 'queue-stack-body'));
    return s;
  }
  function paintQueueStackHead(s) {
    s.querySelector('.queue-stack-head').textContent = s.classList.contains('collapsed') ? 'Queued messages collapse into a stack — click to expand' : 'Collapse queued messages';
  }
  // Several queued messages collapse into a stack (Desktop's own words for it); one alone is a
  // plain bubble, same as any other message in the thread.
  function restackQueue() {
    const bubbles = [...thread.querySelectorAll('.msg.user.queued')];
    const existing = thread.querySelector('.queue-stack');
    if (bubbles.length < 2) {
      if (existing) { for (const b of [...existing.querySelectorAll('.msg.user.queued')]) existing.before(b); existing.remove(); }
      return;
    }
    const s = queueStackEl();
    if (!s.isConnected) bubbles[0].before(s);
    const body = s.querySelector('.queue-stack-body');
    for (const b of bubbles) body.appendChild(b); // a DOM move, not a clone - listeners and dataset ride along
    paintQueueStackHead(s);
  }
  // A reorder lands as the new id order; the bubbles already exist (nothing here ever recreates
  // one), so this only has to place them.
  function reorderBubbles(ids) {
    const body = thread.querySelector('.queue-stack-body') || thread;
    for (const id of ids) { const n = body.querySelector('.msg.user.queued[data-prompt-id="' + CSS.escape(id) + '"]'); if (n) body.appendChild(n); }
  }

  // ---- the usage-limit queue: a message waits above the composer instead of failing, and goes
  // in by itself when the limit resets; each can be edited, cancelled, or sent early ----
  const heldQueue = $('#held-queue'), heldList = $('#held-list');
  function onHeldSend() { toast("You hit your usage limit. Held messages will send when it resets."); refreshHeldQueue(); }
  function heldRow(it) {
    const row = el('div', 'held-row');
    row.appendChild(el('div', 'held-text', it.text));
    const actions = el('div', 'held-actions');
    const editBtn = el('button', 'btn btn-ghost small', 'Edit'); editBtn.type = 'button';
    editBtn.addEventListener('click', async () => {
      try { await api(`/sessions/${state.current}/limit-queue/${it.id}/remove`, { method: 'POST' }); input.value = it.text; input.dispatchEvent(new Event('input')); input.focus(); refreshHeldQueue(); }
      catch (e) { toast(e.message); }
    });
    const sendBtn = el('button', 'btn btn-ghost small', 'Send now'); sendBtn.type = 'button';
    sendBtn.addEventListener('click', async () => {
      sendBtn.disabled = true;
      try { await api(`/sessions/${state.current}/limit-queue/${it.id}/send-now`, { method: 'POST' }); await refreshHeldQueue(); }
      catch (e) { sendBtn.disabled = false; toast(e.message); }
    });
    const cancelBtn = el('button', 'btn btn-ghost small', 'Cancel'); cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', async () => {
      try { await api(`/sessions/${state.current}/limit-queue/${it.id}/remove`, { method: 'POST' }); refreshHeldQueue(); } catch (e) { toast(e.message); }
    });
    actions.append(editBtn, sendBtn, cancelBtn);
    row.appendChild(actions);
    return row;
  }
  async function refreshHeldQueue() {
    if (!state.current) { heldQueue.classList.add('hidden'); return; }
    let r; try { r = await api(`/sessions/${state.current}/limit-queue`); } catch { return; }
    const items = r.items || [];
    if (!items.length) {
      const wasShown = !heldQueue.classList.contains('hidden');
      heldQueue.classList.add('hidden'); heldList.innerHTML = '';
      if (wasShown) openSession(state.current); // they were just sent off: pick up the turn they started
      return;
    }
    heldList.innerHTML = '';
    for (const it of items) heldList.appendChild(heldRow(it));
    $('#held-resets').textContent = r.resetsAt ? 'Resets ' + new Date(r.resetsAt).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
    heldQueue.classList.remove('hidden');
  }
  setInterval(() => { if (state.current) refreshHeldQueue(); }, 8000);

  // ---- rewind that restores files: a dry-run preview, the choice of scope, and Redo rewind ----
  const rewindModal = (() => {
    const m = el('div', 'modal hidden'); m.id = 'rewind-modal';
    const card = el('div', 'modal-card');
    const head = el('div', 'modal-head'); head.appendChild(el('span', null, 'Rewind to this message?'));
    const close = el('button', 'icon-btn'); close.type = 'button'; close.setAttribute('aria-label', 'Close');
    close.innerHTML = '<svg viewBox="0 0 20 20" width="16" height="16"><path d="M5 5l10 10M15 5L5 15" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
    close.addEventListener('click', closeRewindDialog);
    head.appendChild(close); card.appendChild(head);
    card.appendChild(el('p', 'modal-hint rewind-preview'));
    card.appendChild(el('div', 'rewind-choices'));
    m.appendChild(card);
    m.addEventListener('click', (e) => { if (e.target === m) closeRewindDialog(); });
    document.body.appendChild(m);
    return m;
  })();
  function closeRewindDialog() { rewindModal.classList.add('hidden'); }
  function lastRewindableUuid() {
    const nodes = [...thread.querySelectorAll('.msg.user[data-uuid]:not(.queued)')];
    const n = nodes[nodes.length - 1];
    return n ? { uuid: n.dataset.uuid, text: n.querySelector('.msg-text')?.textContent || '' } : null;
  }
  async function openRewindDialog(uuid, text) {
    if (!state.current) return;
    const hint = rewindModal.querySelector('.rewind-preview'), choices = rewindModal.querySelector('.rewind-choices');
    hint.textContent = 'Looking at what would change…'; choices.innerHTML = '';
    rewindModal.classList.remove('hidden');
    let preview; try { preview = await api(`/sessions/${state.current}/rewind/preview`, { method: 'POST', body: JSON.stringify({ uuid }) }); } catch (e) { preview = { canRewind: false, error: e.message }; }
    if (rewindModal.classList.contains('hidden')) return; // closed while the preview was in flight
    const n = (preview.filesChanged || []).length;
    hint.textContent = preview.canRewind
      ? (n ? `${n} file${n === 1 ? '' : 's'} would be restored (+${preview.insertions || 0} −${preview.deletions || 0}).` : 'No tracked files changed after this point.')
      : (preview.error || "This session doesn't support rewind.");
    const addChoice = (label, scope, primary) => {
      const b = el('button', 'btn ' + (primary ? 'btn-primary' : 'btn-ghost'), label); b.type = 'button';
      b.addEventListener('click', () => confirmRewind(uuid, text, scope));
      choices.appendChild(b);
    };
    addChoice('Conversation and code', 'both', true);
    addChoice('Conversation only', 'conversation');
    addChoice('Code only', 'code');
    const cancel = el('button', 'btn btn-ghost', 'Cancel'); cancel.type = 'button'; cancel.addEventListener('click', closeRewindDialog);
    choices.appendChild(cancel);
  }
  async function confirmRewind(uuid, text, scope) {
    closeRewindDialog();
    try {
      const r = await api(`/sessions/${state.current}/rewind`, { method: 'POST', body: JSON.stringify({ uuid, scope }) });
      if (r.filesOnly) { toast('Restored the code from this point.'); showRedoToast(); refreshGit(); if (changesOpen) loadChanges(); return; }
      if (scope !== 'conversation') showRedoToast(); // the code side moved too ('both'); offer to undo just that part
      pendingPrefill = text || '';
      await loadSessions();
      if (r.sessionId) location.hash = '#/s/' + r.sessionId;
      else { if (r.cwd) { state.cwd = r.cwd; localStorage.setItem('cr.cwd', r.cwd); } location.hash = '#/'; }
    } catch (e) { toast(e.message); }
  }
  function showRedoToast() {
    const n = el('div', 'note redo-toast'); n.appendChild(document.createTextNode('Files restored. '));
    const b = el('button', 'link-btn inline', 'Redo rewind'); b.type = 'button';
    b.addEventListener('click', async () => {
      try {
        const r = await api(`/sessions/${state.current}/rewind/redo`, { method: 'POST' });
        if (r.ok) { toast('Rewind undone.'); refreshGit(); if (changesOpen) loadChanges(); n.remove(); }
        else toast("Couldn't undo this rewind. Try again.");
      } catch (e) { toast(e.message); }
    });
    n.appendChild(b);
    thread.appendChild(n); autoscroll();
    setTimeout(() => n.remove(), 15 * 60 * 1000); // matches lib/rewind.mjs's own redo window
  }
  registerCommand('rewind', { description: 'Steps back to before your last message', run: () => { const l = lastRewindableUuid(); if (l) openRewindDialog(l.uuid, l.text); else toast('Nothing to rewind to yet'); } });
  // Esc Esc opens rewind for the last message - but a lone Escape already means something else in
  // most places (Stop, close a menu, clear a field), so this only arms once none of those apply.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!rewindModal.classList.contains('hidden')) { closeRewindDialog(); lastEscAt = 0; return; }
    if (state.answering || !state.current || (document.activeElement === input && input.value)) { lastEscAt = 0; return; }
    const now = Date.now();
    if (now - lastEscAt < 600) { lastEscAt = 0; const l = lastRewindableUuid(); if (l) openRewindDialog(l.uuid, l.text); }
    else lastEscAt = now;
  });

  // ---------- the sidebar and the right-hand panels drag wider or narrower ----------
  // The width goes into a CSS variable on <html>, so the stylesheet's phone rules keep
  // winning below 860 px; it is remembered per device. Double-click puts the default back.
  function resizable(node, key, { min, max, side }) {
    const h = el('div', 'resizer'); h.title = 'Drag to resize. Double-click to reset.'; node.appendChild(h);
    const store = 'cr.width.' + key.replace(/^--/, '').replace(/-w$/, '');
    const apply = (w) => { if (w) document.documentElement.style.setProperty(key, w + 'px'); else document.documentElement.style.removeProperty(key); };
    let saved = 0; try { saved = Number(localStorage.getItem(store)) || 0; } catch {}
    if (saved) apply(saved);
    h.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault(); h.setPointerCapture(e.pointerId); h.classList.add('active'); app.classList.add('resizing');
      const x0 = e.clientX, w0 = node.getBoundingClientRect().width;
      // the sidebar grows as its edge moves away from the window's start side, a panel as it moves towards it
      const dir = (getComputedStyle(node).direction === 'rtl' ? -1 : 1) * (side === 'start' ? 1 : -1);
      let w = w0;
      const move = (ev) => { w = Math.round(Math.max(min, Math.min(max(), w0 + (ev.clientX - x0) * dir))); apply(w); };
      const up = () => { h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); h.removeEventListener('pointercancel', up); h.classList.remove('active'); app.classList.remove('resizing'); try { localStorage.setItem(store, String(w)); } catch {} };
      h.addEventListener('pointermove', move); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up);
    });
    h.addEventListener('dblclick', () => { apply(0); try { localStorage.removeItem(store); } catch {} });
  }
  resizable($('#sidebar'), '--sidebar-w', { min: 220, max: () => Math.min(600, window.innerWidth / 2), side: 'start' });
  for (const [node, key] of [[tasksPanel, '--tasks-w'], [changesPanel, '--changes-w'], [pvPanel, '--preview-w'], [fxPanel, '--files-w'], [termPanel, '--terminal-w'], [sdPanel, '--screen-w']]) resizable(node, key, { min: 300, max: () => window.innerWidth - 560, side: 'end' });

  // ---------- everything this app can do, by name ----------
  // Ctrl/Cmd+K. Commands first, then the sessions themselves, so the same box both
  // runs a thing and goes to a chat. Nothing here is new behaviour: every entry calls
  // what the buttons call.
  const pal = $('#palette'), palInput = $('#palette-input'), palList = $('#palette-list');
  let palRows = [], palAt = 0;
  const hasSession = () => !!state.current;
  function commands() {
    const s = state.sessions.find((x) => x.id === state.current) || {};
    const out = [
      { name: 'New session', hint: 'Ctrl+N', run: () => { location.hash = '#/'; } },
      { name: 'Search sessions', hint: 'Ctrl+F', run: () => { const sb = $('#sidebar'); if (!sb.classList.contains('searching')) $('#search-btn').click(); else $('#search-input').focus(); app.classList.add('sidebar-open'); } },
      { name: 'Search inside transcripts', hint: '', run: () => { const sb = $('#sidebar'); if (!sb.classList.contains('searching')) $('#search-btn').click(); $('#search-inside').checked = true; $('#search-inside').dispatchEvent(new Event('change')); $('#search-input').focus(); app.classList.add('sidebar-open'); } },
      { name: 'Toggle sidebar', hint: 'Ctrl+B', run: () => app.classList.toggle('sidebar-open') },
      { name: 'Keyboard shortcuts', hint: 'Ctrl+/', run: () => openShortcuts() },
    ];
    for (const [id, name] of GROUPS.map((g) => [g[0], g[1]])) out.push({ name: 'Group sessions by ' + name.toLowerCase(), group: 'View', on: state.view.group === id, run: () => setView({ group: id }) });
    for (const [id, name] of SORTS.map((g) => [g[0], g[1]])) out.push({ name: 'Sort sessions by ' + name.toLowerCase(), group: 'View', on: state.view.sort === id, run: () => setView({ sort: id }) });
    out.push({ name: (state.view.archived ? 'Hide' : 'Show') + ' archived sessions', group: 'View', run: () => setView({ archived: !state.view.archived }) });
    out.push({ name: 'Deleted sessions', group: 'View', run: () => openTrash() });
    if (hasSession()) out.push(
      { name: 'Changes', group: 'Session', run: () => (changesOpen ? closeChanges() : openChanges()) },
      { name: 'Artifacts', group: 'Session', run: () => (artOpen ? closeArtifacts() : openArtifacts()) },
      { name: 'Files', group: 'Session', run: () => (filesOpen ? closeFiles() : openFiles()) },
      { name: 'Browser', group: 'Session', hint: 'Ctrl+Shift+B', run: () => (previewOpen ? closePreview() : openPreview()) },
      { name: 'Remote desktop', group: 'Session', run: () => (sdOpen ? closeScreen() : openScreen('pc:1')) },
      { name: 'Terminal', group: 'Session', hint: 'Ctrl+`', run: () => toggleTerminal() },
      { name: 'Tasks', group: 'Session', run: () => (tasksOpen ? closeTasks() : openTasks()) },
      { name: 'Worktrees', group: 'Session', run: () => showWorktrees(state.cwd) },
      { name: 'New worktree…', group: 'Session', run: () => makeWorktree(state.cwd) },
      { name: 'Rename session', hint: 'R', group: 'Session', run: async () => { const t = prompt('Session name', s.title || ''); if (t && t.trim()) { await api(`/sessions/${state.current}/rename`, { method: 'POST', body: JSON.stringify({ title: t.trim() }) }); $('#chat-title').textContent = t.trim(); loadSessions(); } } },
      { name: 'Fork session', hint: 'F', group: 'Session', run: async () => { const r = await api(`/sessions/${state.current}/fork`, { method: 'POST', body: JSON.stringify({}) }); await loadSessions(); location.hash = '#/s/' + r.sessionId; } },
      { name: s.pinned ? 'Unpin session' : 'Pin session', hint: 'P', group: 'Session', run: () => togglePin(state.current, !s.pinned) },
      { name: s.archived ? 'Unarchive session' : 'Archive session', hint: 'A', group: 'Session', run: async () => { await api(`/sessions/${state.current}/archive`, { method: 'POST', body: JSON.stringify({ archived: !s.archived }) }); await loadSessions(); if (!s.archived) location.hash = '#/'; } },
      { name: 'Delete session', group: 'Session', run: async () => { if (!confirm('Delete this session? It moves to the trash and can be put back from Deleted sessions.')) return; await api(`/sessions/${state.current}`, { method: 'DELETE' }); await loadSessions(); location.hash = '#/'; } },
    );
    if (prData?.has) out.push({ name: 'Open pull request #' + prData.number + ' on GitHub', group: 'Session', run: () => window.open(prData.url, '_blank', 'noopener') });
    for (const x of MODELS) out.push({ name: 'Model: ' + x.displayName, group: 'Turn', on: state.model === x.value, run: () => { state.model = x.value; localStorage.setItem('cr.model', x.value); const patch = { model: x.value }; if (state.effort && !effortsFor(x.value).includes(state.effort)) { state.effort = ''; localStorage.removeItem('cr.effort'); patch.effort = ''; } renderModelChip(); pushControls(patch); } });
    for (const id of effortsFor(state.model)) out.push({ name: 'Effort: ' + (EFFORT_NAMES[id] || id), group: 'Turn', on: (state.effort || DEFAULT_EFFORT) === id, run: () => { state.effort = id; localStorage.setItem('cr.effort', id); renderModelChip(); pushControls({ effort: id }); } });
    for (const x of MODES) out.push({ name: 'Mode: ' + x.name, group: 'Turn', on: state.mode === x.id, run: () => { state.mode = x.id; localStorage.setItem('cr.mode', x.id); renderModeChip(); pushControls({ permissionMode: x.id }); } });
    for (const [id, name] of AWAKE) out.push({ name: 'Keep computer awake: ' + name.toLowerCase(), group: 'This computer', on: awakeMode === id, run: () => setAwake(id) });
    out.push({ name: 'Connectors and plugins', group: 'This computer', run: () => openConnectors() });
    out.push({ name: 'Switch account', group: 'This computer', run: () => openAccounts() });
    out.push({ name: 'Switch computer', group: 'This computer', run: () => openComputers() });
    out.push({ name: 'Check for updates', group: 'This computer', run: async () => { openConnectors(); paintVersion(); await checkUpdateNow(); } });
    return out;
  }
  // Typing the actual word beats letters that merely appear in order, or searching for
  // "ping" would offer "keeP computer awake: whIle claude is workiNG" before the chat
  // called Ping. Only when nothing contains the word do scattered letters count, which
  // is what makes "gsd" find "Group sessions by date".
  function fuzzy(q, text) {
    if (!q) return 0;
    const t = text.toLowerCase();
    const at = t.indexOf(q);
    if (at >= 0) return 1000 - Math.min(at, 60) + (t.startsWith(q) ? 50 : 0);
    let last = -1, score = 0;
    for (const ch of q) { const i = t.indexOf(ch, last + 1); if (i < 0) return -1; score += i === last + 1 ? 2 : 1; last = i; }
    return score;
  }
  function paintPalette() {
    const q = palInput.value.trim().toLowerCase();
    const cmds = commands().map((c) => ({ ...c, kind: c.group || 'Do', score: q ? fuzzy(q, c.name) : 1 })).filter((c) => c.score >= 0);
    const sess = (q ? state.sessions.map((s) => ({ name: s.title, sub: s.project, kind: 'Go to', score: fuzzy(q, s.title + ' ' + s.project), run: () => { location.hash = '#/s/' + s.id; } })).filter((s) => s.score >= 0) : []);
    // Whichever group holds the best match is listed first, so its header is not repeated.
    const all = [...cmds, ...sess];
    const best = new Map();
    for (const r of all) best.set(r.kind, Math.max(best.get(r.kind) ?? -1, r.score));
    palRows = all.sort((a, b) => (best.get(b.kind) - best.get(a.kind)) || (b.score - a.score)).slice(0, 40);
    palAt = Math.min(palAt, Math.max(0, palRows.length - 1));
    palList.innerHTML = '';
    let group = '';
    palRows.forEach((r, i) => {
      if (r.kind !== group) { group = r.kind; palList.appendChild(el('div', 'palette-group', group)); }
      const b = el('button', 'palette-item' + (i === palAt ? ' on' : '')); b.type = 'button';
      b.appendChild(el('span', 'nm', (r.on ? '✓ ' : '') + r.name));
      if (r.hint || r.sub) b.appendChild(el('span', 'sub', r.hint || r.sub));
      b.addEventListener('click', () => runPalette(i));
      palList.appendChild(b);
    });
    if (!palRows.length) palList.appendChild(el('div', 'palette-empty', 'Nothing matches.'));
  }
  function openPalette() { pal.classList.remove('hidden'); palInput.value = ''; palAt = 0; paintPalette(); palInput.focus(); }
  function closePalette() { pal.classList.add('hidden'); }
  async function runPalette(i) {
    const r = palRows[i]; if (!r) return;
    closePalette();
    try { await r.run(); } catch (e) { toast(e.message); }
  }
  palInput.addEventListener('input', () => { palAt = 0; paintPalette(); });
  palInput.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); palAt = Math.min(palAt + 1, palRows.length - 1); paintPalette(); palList.children[0] && palList.querySelector('.palette-item.on')?.scrollIntoView({ block: 'nearest' }); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); palAt = Math.max(palAt - 1, 0); paintPalette(); palList.querySelector('.palette-item.on')?.scrollIntoView({ block: 'nearest' }); }
    else if (e.key === 'Enter') { e.preventDefault(); runPalette(palAt); }
    else if (e.key === 'Escape') { e.preventDefault(); closePalette(); }
  });
  pal.addEventListener('mousedown', (e) => { if (e.target === pal) closePalette(); });

  // The shortcuts that work anywhere. Ctrl on Windows and Linux, Cmd in a Mac browser,
  // which is where this app is most often a second window.
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || $('#app').classList.contains('hidden')) return;
    const k = e.key.toLowerCase();
    // Ctrl+K is the search window now, as in Desktop; the command palette moved to Ctrl+Shift+P (and stays Ctrl+K on a phone, which has no window).
    if (k === 'k' && !e.shiftKey && !isPhone()) { e.preventDefault(); srch.open ? swClose() : openSearchWin(); }
    else if (k === 'p' && e.shiftKey || (k === 'k' && isPhone())) { e.preventDefault(); pal.classList.contains('hidden') ? openPalette() : closePalette(); }
    // With a session open, Ctrl/Cmd+F finds in it instead; the sidebar's own search moves to
    // Shift+F there (still on its button too). With none open, F keeps finding a session.
    else if (k === 'f' && state.current && !e.shiftKey) { e.preventDefault(); openFind(); }
    else if (k === 'f') { e.preventDefault(); const sb = $('#sidebar'); if (!sb.classList.contains('searching')) $('#search-btn').click(); else $('#search-input').focus(); app.classList.add('sidebar-open'); }
    else if (k === 'b' && e.shiftKey) { e.preventDefault(); previewOpen ? closePreview() : openPreview(); } // Desktop's own shortcut for its Browser
    else if (k === 'b') { e.preventDefault(); app.classList.toggle('sidebar-open'); }
    else if (k === 'n') { e.preventDefault(); location.hash = '#/'; }
    else if (k === 'u') { e.preventDefault(); $('#file-input').click(); } // Desktop's shortcut for "Attach files"

    else if (e.code === 'Backquote') { e.preventDefault(); toggleTerminal(); } // Ctrl+` : VS Code's and Desktop's own terminal shortcut
  });

  // ---------- notify: notifications on any device, the aside, keyboard shortcuts, stopping a server ----------
  // The desktop shell notifies by itself (spawn_notifier in the Rust shell). Everywhere else a
  // device subscribes to Web Push from Settings > Notifications: the service worker (sw.js)
  // shows what the server sends, and a click opens that session. A tab that is open but hidden
  // on a device with no subscription is told through the in-page Notification API instead.
  const inShell = !!window.__TAURI__;
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
  const iosBrowser = /iPhone|iPad|iPod/.test(navigator.userAgent) && !standalone; // Safari only offers push to a web app on the Home Screen
  const pushReady = () => isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const b64uBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  let nfSub = null, nfPage = false, nfInfo = { devices: [], aside: true }, nfSource = null;
  const nfRegistration = () => navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready);
  async function nfRefresh() {
    try { nfInfo = { ...nfInfo, ...(await api('/push')) }; } catch {}
    nfSub = null;
    if (pushReady()) { try { nfSub = await (await nfRegistration()).pushManager.getSubscription(); } catch {} }
    // A subscription the server has forgotten (its data was cleared) is no subscription.
    if (nfSub && !nfInfo.devices.some((d) => d.endpoint === nfSub.endpoint)) { try { await api('/push/subscribe', { method: 'POST', body: JSON.stringify({ subscription: nfSub.toJSON() }) }); nfInfo = { ...nfInfo, ...(await api('/push')) }; } catch {} }
    nfPage = !nfSub && localStorage.getItem('cr.notifyPage') === '1' && 'Notification' in window && Notification.permission === 'granted';
    nfSourceSync();
  }
  // The device being looked at is not buzzed: the page says so every few seconds while it is in front.
  const nfLooking = () => document.visibilityState === 'visible' && document.hasFocus();
  let nfBeat = 0;
  function nfReport(force) {
    if (!nfSub || embedded) return;
    const on = nfLooking();
    if (!on && !nfBeat && !force) return;
    nfBeat = on ? Date.now() : 0;
    api('/push/focus', { method: 'POST', body: JSON.stringify({ endpoint: nfSub.endpoint, focused: on }) }).catch(() => {});
  }
  setInterval(() => nfReport(false), 5000);
  for (const ev of ['focus', 'blur', 'visibilitychange']) window.addEventListener(ev, () => nfReport(true));
  // Page-only mode: the shell's own event stream, shown as notifications while this tab is hidden.
  function nfSourceSync() {
    if (nfPage && !nfSource && !embedded) {
      nfSource = new EventSource('/api/notify?token=' + encodeURIComponent(state.token || ''));
      nfSource.onmessage = (m) => {
        if (nfLooking()) return;
        let ev; try { ev = JSON.parse(m.data); } catch { return; }
        const w = ev.t === 'permission' ? { title: /AskUserQuestion$/.test(ev.tool || '') ? 'Claude has a question' : 'Claude needs your approval', body: ev.summary || '' } : ev.t === 'turn_done' ? { title: ev.isError ? 'Claude hit an error' : 'Task complete', body: ev.text || '' } : ev.t === 'task_done' ? { title: 'Background task ' + (ev.status === 'completed' ? 'finished' : ev.status), body: ev.summary || '' } : null;
        if (!w) return;
        const n = new Notification(w.title, { body: w.body, tag: 'session-' + (ev.sessionId || ''), icon: '/icon-192.png' });
        n.onclick = () => { window.focus(); if (ev.sessionId) location.hash = '#/s/' + ev.sessionId; n.close(); };
      };
    } else if (!nfPage && nfSource) { nfSource.close(); nfSource = null; }
  }
  async function nfEnable() {
    if (!('Notification' in window)) throw new Error('This browser cannot show notifications.');
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') throw new Error('Notifications are blocked. Allow them in your browser or system settings, then try again.');
    if (pushReady() && nfInfo.key) {
      const reg = await nfRegistration();
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uBytes(nfInfo.key) });
      await api('/push/subscribe', { method: 'POST', body: JSON.stringify({ subscription: sub.toJSON() }) });
    } else localStorage.setItem('cr.notifyPage', '1');
    await nfRefresh();
    nfReport(true); // in front right now: the first push is not for this device
  }
  async function nfDisable() {
    if (nfSub) { const ep = nfSub.endpoint; await nfSub.unsubscribe().catch(() => {}); await api('/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint: ep }) }); }
    localStorage.removeItem('cr.notifyPage');
    await nfRefresh();
  }
  // A click on a notification, with the app already open, says which session to show.
  if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.t === 'open' && e.data.url) { const h = String(e.data.url).split('#')[1]; if (h) location.hash = '#' + h; } });

  async function paintNotifications() {
    await nfRefresh();
    const on = !!(nfSub || nfPage), blocked = 'Notification' in window && Notification.permission === 'denied';
    const name = $('#nf-name'), desc = $('#nf-desc'), wrap = $('#nf-toggle'), tests = $('#nf-test-row'), list = $('#nf-devices');
    wrap.innerHTML = ''; list.innerHTML = '';
    let why = '';
    if (inShell) why = 'This window already tells you through your system notifications. Open the app in a browser on another device to get them there.';
    else if (iosBrowser) why = 'On an iPhone or iPad, notifications work once the app is on your Home Screen: tap Share, then Add to Home Screen, and open it from there.';
    else if (!('Notification' in window)) why = 'This browser cannot show notifications.';
    else if (!isSecureContext) why = 'Notifications need a secure address: https, or localhost on this computer. Open the app through https (tailscale serve gives it one) to turn them on here.';
    name.textContent = blocked ? 'Notifications blocked' : on ? 'Notifications enabled' : 'Notifications';
    desc.textContent = why || (blocked ? 'Enable notifications in your browser settings to get updates when tasks complete.' : on ? 'You’ll receive notifications when your tasks need attention.' : 'Get notified when your tasks complete so you don’t have to keep checking back.');
    if (!why && !blocked) {
      wrap.appendChild(toggleEl(on, async (next) => { try { await (next ? nfEnable() : nfDisable()); } finally { paintNotifications(); } }));
    }
    $('#nf-error').hidden = true;
    tests.classList.toggle('hidden', !on);
    $('#nf-test-result').textContent = '';
    for (const d of nfInfo.devices) {
      const row = el('div', 'ct-row'), info = el('div', 'ct-info');
      info.appendChild(el('div', 'ct-name', d.name + (nfSub && nfSub.endpoint === d.endpoint ? ' · this device' : '')));
      info.appendChild(el('div', 'ct-desc', 'Subscribed ' + new Date(d.since).toLocaleDateString()));
      row.appendChild(info);
      if (!(nfSub && nfSub.endpoint === d.endpoint)) { const rm = el('button', 'btn btn-ghost small danger', 'Remove'); rm.type = 'button'; rm.addEventListener('click', async () => { await api('/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint: d.endpoint }) }); paintNotifications(); }); row.appendChild(rm); }
      list.appendChild(row);
    }
  }
  // The aside's own switch, in General: Claude's instant reply to a message sent mid-turn.
  async function paintAside() {
    try { nfInfo = { ...nfInfo, ...(await api('/push')) }; } catch {}
    const aw = $('#set-aside'); aw.innerHTML = '';
    aw.appendChild(toggleEl(nfInfo.aside, async (next) => { await api('/aside', { method: 'POST', body: JSON.stringify({ enabled: next }) }); nfInfo.aside = next; }));
  }
  $('#nf-test').addEventListener('click', async () => {
    const out = $('#nf-test-result'); out.textContent = 'Sending…';
    try {
      if (nfSub) { const r = await api('/push/test', { method: 'POST', body: JSON.stringify({ endpoint: nfSub.endpoint }) }); out.textContent = r.ok ? 'Sent. It should appear in a moment.' : 'The push service did not take it.'; }
      else { new Notification('Notifications are on', { body: 'This is what a finished task will look like.', icon: '/icon-192.png' }); out.textContent = 'Sent.'; }
    } catch (e) { out.textContent = e.message; }
  });
  async function notifyStart() {
    if (embedded || inShell) return;
    await nfRefresh();
    nfReport(true);
  }

  // The aside, drawn under the message it answers: a short reply from a small model, written
  // while the real work carries on. It lives inside the bubble, so a queued message that is moved
  // (the stack of dashed bubbles) takes its aside with it.
  function showAside(ev) {
    const b = bubbleFor({ id: ev.id }); if (!b || b.querySelector('.aside')) return;
    const a = el('div', 'aside'); a.title = 'A quick reply from Claude while it works. Claude reads your message itself at its next step.';
    a.appendChild(el('span', 'aside-label', 'Quick reply'));
    a.appendChild(el('span', 'aside-text', ev.text));
    (b.querySelector('.msg-body') || b).appendChild(a);
    autoscroll();
  }

  // Every shortcut the page has. Written from the keydown handlers above: a key that is not
  // handled somewhere in this file is not listed.
  const SHORTCUTS = [
    ['General', [
      ['Mod+K', 'Search'], ['Mod+Shift+P', 'Open the command palette'], ['Mod+/', 'Show keyboard shortcuts'], ['Mod+N', 'New session'], ['Mod+B', 'Show or hide the sidebar'],
      ['Mod+F', 'Find in this session (search sessions when none is open)'], ['Mod+Shift+F', 'Search sessions, while a session is open'],
      ['Mod+Shift+B', 'Open or close the Browser'], ['Mod+`', 'Open or close the terminal'], ['Mod+U', 'Attach files to the message'],
    ]],
    ['Message box', [
      ['Enter', 'Send the message (on a phone, a new line)'], ['Shift+Enter', 'New line'],
      ['Mod+Enter', 'While Claude works: queue the message for after the turn'], ['Esc', 'While Claude works: stop'], ['Esc Esc', 'Rewind to your last message (when Claude is idle)'],
      ['Shift+Tab', 'Switch between permission modes'], ['/', 'At the start: slash commands'], ['@', 'Mention a file'], ['!', 'At the start: run a shell command'],
      ['↑ ↓', 'Choose in the / and @ list'], ['Enter or Tab', 'Pick the highlighted command or file'],
    ]],
    ['Questions and menus', [
      ['1 to 9', 'Pick that option on a question from Claude'], ['1 to 5', 'Pick a permission mode, while its menu is open'], ['Esc', 'Close a menu or dialog'],
    ]],
    ['Sessions list', [
      ['Mod+Click', 'Add a session to the selection'], ['Shift+Click', 'Select a range of sessions'], ['Delete', 'Delete the selected sessions'], ['Esc', 'Clear the selection'],
    ]],
    ['Find and palette', [
      ['Enter', 'Next match'], ['Shift+Enter', 'Previous match'], ['↑ ↓', 'Move through the command palette'], ['Enter', 'Run the highlighted command'],
    ]],
    ['Files', [['Mod+S', 'Save the open file'], ['Mod+F', 'Find in the open file'], ['Tab', 'Insert a tab in the editor']]],
    ['Effort slider', [['← →', 'Lower or raise the effort (↑ ↓ too)'], ['Home End', 'Lowest or highest']]],
  ];
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  const keyWords = (s) => s.split(' ').map((part) => part.split('+').map((k) => (k === 'Mod' ? (isMac ? '⌘' : 'Ctrl') : k === 'Shift' && isMac ? '⇧' : k)));
  const scModal = el('div', 'modal hidden'); scModal.id = 'shortcuts-modal';
  scModal.innerHTML = '<div class="modal-card sc-card" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts"><div class="sc-head"><h3 class="set-title">Keyboard shortcuts</h3><button class="icon-btn sc-close" type="button" aria-label="Close"><svg viewBox="0 0 20 20" width="16" height="16"><path d="M5 5l10 10M15 5L5 15" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button></div><input id="sc-search" type="search" placeholder="Search shortcuts" aria-label="Search shortcuts" autocomplete="off" /><div id="sc-count" class="muted small" aria-live="polite"></div><div id="sc-list" class="sc-list"></div></div>';
  document.body.appendChild(scModal);
  const scList = scModal.querySelector('#sc-list'), scSearch = scModal.querySelector('#sc-search');
  function paintShortcuts() {
    const q = scSearch.value.trim().toLowerCase();
    scList.innerHTML = '';
    let n = 0;
    for (const [group, rows] of SHORTCUTS) {
      const hit = rows.filter(([keys, what]) => !q || (group + ' ' + what + ' ' + keyWords(keys).map((p) => p.join('+')).join(' ')).toLowerCase().includes(q));
      if (!hit.length) continue;
      const sec = el('section', 'sc-group'); sec.appendChild(el('h4', 'sc-group-name', group));
      for (const [keys, what] of hit) {
        const row = el('div', 'sc-row'); row.appendChild(el('span', 'sc-what', what));
        const k = el('span', 'sc-keys');
        keyWords(keys).forEach((combo, i) => {
          if (i) k.appendChild(document.createTextNode(' '));
          combo.forEach((one, j) => { if (/^(or|to)$/.test(one)) { k.appendChild(el('span', 'sc-or', one)); return; } if (j) k.appendChild(el('span', 'sc-plus', '+')); k.appendChild(el('kbd', '', one)); });
        });
        row.appendChild(k); sec.appendChild(row); n++;
      }
      scList.appendChild(sec);
    }
    if (!n) scList.appendChild(el('div', 'palette-empty', 'No matching shortcuts'));
    scModal.querySelector('#sc-count').textContent = q ? n + (n === 1 ? ' shortcut found' : ' shortcuts found') : '';
  }
  let scReturn = null;
  function openShortcuts() { scReturn = document.activeElement; scSearch.value = ''; paintShortcuts(); scModal.classList.remove('hidden'); scSearch.focus(); }
  function closeShortcuts() { scModal.classList.add('hidden'); try { scReturn?.focus?.(); } catch {} }
  scSearch.addEventListener('input', paintShortcuts);
  scModal.querySelector('.sc-close').addEventListener('click', closeShortcuts);
  scModal.addEventListener('mousedown', (e) => { if (e.target === scModal) closeShortcuts(); });
  // Capture phase: Esc here must close this panel and nothing underneath it (Esc also stops a turn).
  document.addEventListener('keydown', (e) => {
    if (!scModal.classList.contains('hidden') && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeShortcuts(); return; }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === '/' || e.code === 'Slash') && !$('#app').classList.contains('hidden')) { e.preventDefault(); e.stopPropagation(); scModal.classList.contains('hidden') ? openShortcuts() : closeShortcuts(); }
  }, true);

  // The Servers card's Stop. The server finds the listener by port and stops it with what it
  // started, and refuses a port this app uses itself.
  async function stopServer(p, row) {
    const what = (p.label || p.process || 'The process') + (p.pid ? ' (process ' + p.pid + ')' : '');
    if (!confirm('Stop the server on localhost:' + p.port + '?\n\n' + what + ' and anything it started will be closed. Anything using it will stop working.')) return;
    const btn = row.querySelector('.rail-stop'); if (btn) { btn.disabled = true; btn.textContent = 'Stopping…'; }
    try { await api('/preview/stop', { method: 'POST', body: JSON.stringify({ port: p.port, pid: p.pid }) }); }
    catch (e) { alert(e.message); }
    await loadPorts(); paintRail();
  }

  // ---------- phone chat: the session screen as the Claude iOS app draws one ----------
  // Below 860 px the chat is the iOS app's Claude Code view: a glass bar floating over the thread,
  // a step per line that opens a sheet, a pill composer with + and hold-to-talk, and the Usage and
  // Add context sheets. Everything that needs a bigger surface on the phone goes through one
  // bottom sheet, below. Desktop widths never reach any of this: the CSS hides it and every
  // handler checks the width first.
  const phoneW = () => window.matchMedia('(max-width: 860px)').matches;
  const PH_ICON = {
    command: '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M4.5 7l5 5-5 5M12 18h7.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    tool: '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M14.7 4.3a4.5 4.5 0 0 0-5.6 5.6l-5.3 5.3a2 2 0 0 0 2.9 2.9l5.3-5.3a4.5 4.5 0 0 0 5.6-5.6l-2.7 2.7-2.6-.5-.5-2.6z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>',
    read: '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M6.5 3.5h7l4.5 4.5v11a1.5 1.5 0 0 1-1.5 1.5h-10A1.5 1.5 0 0 1 5 19V5a1.5 1.5 0 0 1 1.5-1.5z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M13.5 3.5V8H18M8.5 12.5h7M8.5 16h5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    edit: '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M11 20.5H6.5A1.5 1.5 0 0 1 5 19V5a1.5 1.5 0 0 1 1.5-1.5h7L18 8v3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M13.5 3.5V8H18M18.6 13.4l2 2-5.6 5.6-2.7.7.7-2.7z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>',
    search: '<svg viewBox="0 0 24 24" width="22" height="22"><circle cx="10.5" cy="10.5" r="6" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M15 15l5 5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
    web: '<svg viewBox="0 0 24 24" width="22" height="22"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M3.5 12h17M12 3.5c2.4 2.4 3.5 5.2 3.5 8.5s-1.1 6.1-3.5 8.5c-2.4-2.4-3.5-5.2-3.5-8.5s1.1-6.1 3.5-8.5z" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
    agent: '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M12 3.5l1.9 5.3 5.3 1.9-5.3 1.9L12 17.9l-1.9-5.3-5.3-1.9 5.3-1.9z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>',
    chev: '<svg viewBox="0 0 20 20" width="16" height="16"><path d="M7.5 4.5L13 10l-5.5 5.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    back: '<svg viewBox="0 0 20 20" width="20" height="20"><path d="M12.5 4.5L7 10l5.5 5.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    close: '<svg viewBox="0 0 20 20" width="20" height="20"><path d="M5 5l10 10M15 5L5 15" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M19 12a7 7 0 1 1-2.1-5M19 4.5V8h-3.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    info: '<svg viewBox="0 0 24 24" width="22" height="22"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M12 11v5.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="12" cy="7.8" r="1.1" fill="currentColor"/></svg>',
    camera: '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M4 8.5A1.5 1.5 0 0 1 5.5 7h2.3l1.4-2h5.6l1.4 2h2.3A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><circle cx="12" cy="12.5" r="3.3" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
    file: '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M11 20.5H6.5A1.5 1.5 0 0 1 5 19V5a1.5 1.5 0 0 1 1.5-1.5h7L18 8v3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M13.5 3.5V8H18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><circle cx="17" cy="17.5" r="3.6" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M17 19.2v-3.4M15.5 17.2l1.5-1.5 1.5 1.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    bolt: '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M13 3L5.5 13.5H11L10 21l7.5-10.5H12z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>',
    model: '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M12 3.5v4M12 16.5v4M3.5 12h4M16.5 12h4M6 6l2.8 2.8M15.2 15.2L18 18M18 6l-2.8 2.8M8.8 15.2L6 18" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
    connectors: '<svg viewBox="0 0 24 24" width="22" height="22"><rect x="3.5" y="9.5" width="5.5" height="5.5" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="3.5" y="15" width="5.5" height="5.5" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="9" y="15" width="5.5" height="5.5" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="12.5" y="3.5" width="8" height="8" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
  };
  const phKind = (name) => { const k = TOOL_KIND[name] || (/^mcp__claude-in-chrome__/.test(name || '') ? 'fetch' : 'tool'); return k === 'command' || k === 'finished' ? 'command' : k === 'read' || k === 'sent' ? 'read' : k === 'edit' || k === 'create' ? 'edit' : k === 'search' ? 'search' : k === 'fetch' || k === 'browse' ? 'web' : k === 'agent' ? 'agent' : 'tool'; };

  // ---- the one bottom sheet: a handle, × (or ‹ inside a sheet's second view), a title, tools
  // on the right; swipe it down, tap outside it, or Escape to close.
  const sheetWrap = el('div', 'ph-sheet-wrap hidden');
  sheetWrap.innerHTML = '<div class="ph-sheet-backdrop"></div><div class="ph-sheet" role="dialog" aria-modal="true"><div class="ph-sheet-grab"><span></span></div><div class="ph-sheet-head"><button class="ph-sheet-x ph-glass-btn" type="button" aria-label="Close"></button><div class="ph-sheet-title"></div><div class="ph-sheet-tools"></div></div><div class="ph-sheet-body"></div></div>';
  document.body.appendChild(sheetWrap);
  const sheetEl = sheetWrap.querySelector('.ph-sheet'), sheetBody = sheetWrap.querySelector('.ph-sheet-body'), sheetX = sheetWrap.querySelector('.ph-sheet-x');
  let sheetView = null; // { id, title, tools, render, back }
  function showSheet(view) {
    sheetView = view;
    sheetWrap.querySelector('.ph-sheet-title').textContent = view.title || '';
    const tools = sheetWrap.querySelector('.ph-sheet-tools'); tools.innerHTML = '';
    for (const t of view.tools || []) tools.appendChild(t);
    tools.classList.toggle('pill', (view.tools || []).filter((t) => t.classList.contains('ph-sheet-icon')).length > 0);
    sheetX.innerHTML = view.back ? PH_ICON.back : PH_ICON.close; sheetX.setAttribute('aria-label', view.back ? 'Back' : 'Close');
    sheetWrap.dataset.view = view.id || '';
    sheetBody.innerHTML = ''; view.render(sheetBody); sheetBody.scrollTop = 0;
    if (sheetWrap.classList.contains('hidden')) {
      sheetWrap.classList.remove('hidden', 'closing'); sheetEl.style.transform = '';
      sheetWrap.classList.add('opening'); requestAnimationFrame(() => requestAnimationFrame(() => sheetWrap.classList.remove('opening')));
    }
  }
  function closeSheet() {
    if (sheetWrap.classList.contains('hidden')) return;
    sheetView = null; sheetWrap.classList.add('closing'); sheetEl.style.transform = '';
    setTimeout(() => { if (!sheetView) sheetWrap.classList.add('hidden'); sheetWrap.classList.remove('closing'); }, 220);
  }
  sheetX.addEventListener('click', () => sheetView?.back ? sheetView.back() : closeSheet());
  sheetWrap.querySelector('.ph-sheet-backdrop').addEventListener('click', closeSheet);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && sheetView) { e.stopPropagation(); closeSheet(); } }, true);
  // Swipe down from the handle or the head, or from the body once it is scrolled to its top.
  // Pointer events, so a finger, a mouse and a test's shDrag all do the same thing.
  let shDrag = null;
  sheetEl.addEventListener('pointerdown', (e) => {
    const onHead = e.target.closest('.ph-sheet-grab, .ph-sheet-head') && !e.target.closest('button');
    const inBody = e.target.closest('.ph-sheet-body') && sheetBody.scrollTop <= 0 && e.pointerType === 'touch';
    if (!onHead && !inBody) return;
    shDrag = { y: e.clientY, t: Date.now(), dy: 0, id: e.pointerId, live: !!onHead };
  });
  window.addEventListener('pointermove', (e) => {
    if (!shDrag || e.pointerId !== shDrag.id) return;
    shDrag.dy = Math.max(0, e.clientY - shDrag.y);
    if (!shDrag.live && shDrag.dy > 8) shDrag.live = true;
    if (shDrag.live) { sheetEl.style.transition = 'none'; sheetEl.style.transform = `translateY(${shDrag.dy}px)`; }
  });
  const endDrag = (e) => {
    if (!shDrag || e.pointerId !== shDrag.id) return;
    const d = shDrag; shDrag = null; sheetEl.style.transition = '';
    if (!d.live) return;
    const fast = d.dy / Math.max(1, Date.now() - d.t) > 0.6;
    if (d.dy > Math.min(140, sheetEl.offsetHeight * 0.3) || (fast && d.dy > 30)) closeSheet(); else sheetEl.style.transform = '';
  };
  window.addEventListener('pointerup', endDrag); window.addEventListener('pointercancel', endDrag);

  const phBtn = (cls, html, label, onClick) => { const b = el('button', cls); b.type = 'button'; b.innerHTML = html; if (label) { b.setAttribute('aria-label', label); b.title = label; } b.addEventListener('click', onClick); return b; };
  // A row of a card: icon, label, a value on the right, ›.
  function phRow({ icon = '', label, value = '', chev = false, onClick, cls = '' }) {
    const r = el('button', 'ph-row' + (cls ? ' ' + cls : '')); r.type = 'button';
    if (icon) { const i = el('span', 'ph-row-ic'); i.innerHTML = icon; r.appendChild(i); }
    r.appendChild(el('span', 'ph-row-label', label));
    if (value) r.appendChild(el('span', 'ph-row-value', value));
    if (chev) { const c = el('span', 'ph-row-chev'); c.innerHTML = PH_ICON.chev; r.appendChild(c); }
    if (onClick) r.addEventListener('click', onClick);
    return r;
  }
  const phCard = (...rows) => { const c = el('div', 'ph-card'); rows.filter(Boolean).forEach((r) => c.appendChild(r)); return c; };

  // ---- the steps of a group, on a timeline; a step opens its input and output in the same sheet
  function stepRows(g) { return [...g.querySelectorAll(':scope > .group-body > details.step')]; }
  const stepLabel = (s) => [s.querySelector('.name')?.textContent, s.querySelector('.arg')?.textContent].filter(Boolean).join(' ').trim() || s._toolName || 'Step';
  function stepDetail(s, back) {
    return {
      id: 'step', title: stepLabel(s), back,
      render: (b) => {
        const d = el('div', 'ph-step-detail');
        const body = s.querySelector('.step-body');
        if (body && body.childNodes.length) d.appendChild(body.cloneNode(true)); else d.appendChild(el('div', 'muted', 'Nothing to show yet.'));
        b.appendChild(d);
      },
    };
  }
  function openSteps(g) {
    const steps = stepRows(g); if (!steps.length) return;
    const title = g.querySelector(':scope > summary')?.textContent.trim() || 'Steps';
    const list = {
      id: 'steps', title,
      render: (b) => {
        const tl = el('div', 'ph-timeline');
        for (const s of steps) {
          const r = phRow({ icon: PH_ICON[phKind(s._toolName)], label: stepLabel(s), chev: true, cls: 'ph-step' + (s.classList.contains('error') ? ' error' : ''), onClick: () => showSheet(stepDetail(s, () => showSheet(list))) });
          tl.appendChild(r);
        }
        b.appendChild(tl);
      },
    };
    showSheet(steps.length === 1 ? stepDetail(steps[0], null) : list);
  }
  // A group's line on the phone is a button for its sheet rather than a fold that opens in place.
  thread.addEventListener('click', (e) => {
    if (!phoneW()) return;
    const s = e.target.closest('details.tool-group > summary'); if (!s) return;
    const g = s.parentElement; if (g.classList.contains('lone-task') || g._fromCli) return;
    e.preventDefault(); e.stopPropagation(); openSteps(g);
  }, true);

  // ---- usage: the plan's limits as Claude reports them, the ring's number, and the Usage sheet
  const pctOf = (lim) => lim && lim.utilization != null ? Math.round(lim.utilization * (lim.utilization <= 1 ? 100 : 1)) : null;
  const dayName = (iso) => new Date(iso).toLocaleDateString(undefined, { weekday: 'long' });
  const resetsAt = (iso) => iso ? 'Resets ' + new Date(iso).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : '';
  // The ring shows the limit nearest to running out, of the 5-hour and the weekly one; with no plan
  // limits known (an API key, or none read yet) it is the context window instead, and the sheet says which.
  function ringValue() {
    const L = usage.limits?.rate_limits;
    const five = pctOf(L?.five_hour), week = pctOf(L?.seven_day);
    if (five != null || week != null) return (week ?? -1) >= (five ?? -1) ? { pct: week, what: 'your weekly limit (all models)' } : { pct: five, what: 'your current 5-hour session limit' };
    if (usage.context) return { pct: Math.round(usage.context.percentage), what: 'how full this session’s context window is' };
    return null;
  }
  // "On track…" from the weekly window alone: how much is used against how much of the week has gone.
  function forecast() {
    const w = usage.limits?.rate_limits?.seven_day; const u = pctOf(w);
    if (u == null || !w.resets_at) return null;
    const left = Date.parse(w.resets_at) - Date.now(), WEEK = 7 * 86400000;
    if (!(left > 0)) return null;
    const day = dayName(w.resets_at);
    if (u >= 100) return { warn: true, text: `You’ve reached your weekly limit. It resets ${resetsAt(w.resets_at).replace(/^Resets /, '')}.` };
    const gone = Math.min(1, Math.max(0, 1 - left / WEEK));
    if (gone < 0.05) return { text: `A new week started. It resets ${day}.` };
    const atReset = u / gone;
    if (atReset <= 90) return { text: `On track. You should reach ${day}’s reset with room to spare.` };
    if (atReset <= 100) return { text: `On track, just. At this pace you’ll use about ${Math.round(atReset)}% by ${day}’s reset.` };
    const runsOut = Date.now() + (100 - u) / (u / (WEEK - left));
    return { warn: true, text: `At this pace you’ll reach your weekly limit ${new Date(runsOut).toLocaleString(undefined, { weekday: 'long', hour: 'numeric', minute: '2-digit' })}, before ${day}’s reset.` };
  }
  function paintPhoneUsage() {
    try {
      const btn = $('#ph-usage'); if (!btn) return;
      btn.classList.toggle('hidden', !state.current); $('#ph-panes')?.classList.toggle('hidden', !state.current);
      const v = ringValue();
      btn.querySelector('.ph-ring-n').textContent = v ? String(v.pct) : '';
      btn.querySelector('.ph-ring-fill').setAttribute('stroke-dasharray', `${v ? Math.max(0, Math.min(100, v.pct)) : 0} 100`);
      btn.classList.toggle('hot', !!v && v.pct >= 90);
      btn.title = v ? `${v.pct}% · ${v.what}` : 'Usage';
      if (sheetView?.id === 'usage') showSheet(usageView());
    } catch {}
  }
  let usageInfo = false;
  function limitRow(name, lim) {
    const u = pctOf(lim); if (u == null) return null;
    const r = el('div', 'ph-limit');
    const h = el('div', 'ph-limit-head'); h.appendChild(el('span', 'ph-limit-name', name)); h.appendChild(el('span', 'ph-limit-used', u + '% used')); r.appendChild(h);
    const bar = el('div', 'ph-limit-bar' + (u >= 90 ? ' hot' : '')); const i = el('i'); i.style.width = Math.min(100, u) + '%'; bar.appendChild(i); r.appendChild(bar);
    if (lim.resets_at) r.appendChild(el('div', 'ph-limit-reset', resetsAt(lim.resets_at)));
    return r;
  }
  function usageView() {
    const refresh = phBtn('ph-sheet-icon', PH_ICON.refresh, 'Refresh', async () => {
      refresh.classList.add('spin');
      try { const u = await api(`/sessions/${state.current}/usage`); usage.context = u.context || usage.context; usage.limits = u.limits || usage.limits; paintUsage(); } catch {}
      refresh.classList.remove('spin');
    });
    const info = phBtn('ph-sheet-icon', PH_ICON.info, 'About these numbers', () => { usageInfo = !usageInfo; showSheet(usageView()); });
    return {
      id: 'usage', title: 'Usage', tools: [refresh, info],
      render: (b) => {
        const L = usage.limits?.rate_limits, v = ringValue(), f = forecast(), c = usage.context;
        if (usageInfo) b.appendChild(el('div', 'ph-note muted', (v ? `The number on the ring is ${v.what}. ` : '') + 'Plan limits are your Claude account’s, as Claude reports them, and count what you use everywhere, not only here.'));
        if (f) b.appendChild(el('div', 'ph-forecast' + (f.warn ? ' warn' : ''), f.text));
        const weekly = [limitRow('All models', L?.seven_day), limitRow('Opus only', L?.seven_day_opus), limitRow('Sonnet only', L?.seven_day_sonnet), ...(L?.model_scoped || []).map((m) => limitRow(m.display_name + ' only', m))].filter(Boolean);
        if (weekly.length) { b.appendChild(el('div', 'ph-section', 'Weekly limits')); b.appendChild(phCard(...weekly)); }
        const five = limitRow('5-hour limit', L?.five_hour);
        if (five) { b.appendChild(el('div', 'ph-section', 'Current session')); b.appendChild(phCard(five)); }
        if (!five && !weekly.length) b.appendChild(el('div', 'ph-note muted', 'Plan limits show here once Claude reports them - after a turn from this app, for an account signed in with Claude (an API key has none).'));
        if (state.current) {
          b.appendChild(el('div', 'ph-section', 'Context window'));
          const r = el('div', 'ph-limit');
          const pct = c ? Math.round(c.percentage) : null;
          const h = el('div', 'ph-limit-head'); h.appendChild(el('span', 'ph-limit-name', c ? `${fmtK(c.totalTokens)} of ${fmtK(c.maxTokens)} tokens` : 'This session')); h.appendChild(el('span', 'ph-limit-used', pct != null ? pct + '% used' : 'Unknown until this session runs a turn')); r.appendChild(h);
          if (c) { const bar = el('div', 'ph-limit-bar'); const i = el('i'); i.style.width = Math.min(100, pct) + '%'; bar.appendChild(i); r.appendChild(bar); }
          const foot = el('div', 'ph-limit-reset', 'Compacts automatically at 97%');
          const comp = phBtn('link-btn ph-compact', 'Compact session', '', () => { closeSheet(); $('#usage-compact').click(); });
          const fr = el('div', 'ph-limit-foot'); fr.appendChild(foot); fr.appendChild(comp); r.appendChild(fr);
          b.appendChild(phCard(r));
        }
      },
    };
  }
  $('#ph-usage').addEventListener('click', () => {
    showSheet(usageView());
    if (state.current) api(`/sessions/${state.current}/usage`).then((u) => { usage.context = u.context || usage.context; usage.limits = u.limits || usage.limits; paintUsage(); }).catch(() => {});
  });

  // ---- the panes, which have no title-bar row on a phone
  $('#ph-panes').addEventListener('click', () => showSheet({
    id: 'panes', title: 'Panes',
    render: (b) => {
      const go = (fn) => () => { closeSheet(); fn(); };
      b.appendChild(phCard(
        phRow({ icon: PH_ICON.agent, label: 'Artifacts', chev: true, onClick: go(() => openArtifacts()) }),
        phRow({ icon: PH_ICON.read, label: 'Files', chev: true, onClick: go(() => openFiles()) }),
        phRow({ icon: PH_ICON.edit, label: 'Changes', chev: true, onClick: go(() => openChanges()) }),
        phRow({ icon: PH_ICON.command, label: 'Terminal', chev: true, onClick: go(() => toggleTerminal()) }),
        phRow({ icon: PH_ICON.web, label: 'Browser', chev: true, onClick: go(() => openPreview()) }),
        visibleTasks().length ? phRow({ icon: PH_ICON.tool, label: 'Tasks', value: String(visibleTasks().filter((t) => t.status === 'running').length || ''), chev: true, onClick: go(() => openTasks()) }) : null,
      ));
    },
  }));

  // ---- + : Add context. A web page cannot show the photo library inline the way the app does,
  // so Photos is the system picker, beside Camera and Add files; then the permission mode, the
  // model and the connectors that the row under the box holds on a wide window.
  const photoInput = el('input'); photoInput.type = 'file'; photoInput.accept = 'image/*'; photoInput.multiple = true; photoInput.hidden = true;
  const cameraInput = el('input'); cameraInput.type = 'file'; cameraInput.accept = 'image/*'; cameraInput.setAttribute('capture', 'environment'); cameraInput.hidden = true;
  for (const i of [photoInput, cameraInput]) { document.body.appendChild(i); i.addEventListener('change', () => { addFiles([...i.files]); i.value = ''; }); }
  function addContextView() {
    const photos = el('button', 'ph-sheet-text', 'Photos'); photos.type = 'button';
    photos.addEventListener('click', () => { closeSheet(); photoInput.click(); });
    return {
      id: 'add', title: 'Add context', tools: [photos],
      render: (b) => {
        const mode = (MODES.find((x) => x.id === state.mode) || MODES[0]).name;
        b.appendChild(phCard(
          phRow({ icon: PH_ICON.camera, label: 'Camera', onClick: () => { closeSheet(); cameraInput.click(); } }),
          phRow({ icon: PH_ICON.file, label: 'Add files', onClick: () => { closeSheet(); $('#file-input').click(); } }),
        ));
        b.appendChild(phCard(phRow({ icon: PH_ICON.bolt, label: 'Permission', value: mode, chev: true, cls: 'ph-perm', onClick: () => showSheet(modeView()) })));
        b.appendChild(phCard(phRow({ icon: PH_ICON.model, label: 'Model', value: $('#model-label').textContent, chev: true, cls: 'ph-model', onClick: () => { closeSheet(); setTimeout(() => $('#model-btn').click()); } })));
        b.appendChild(phCard(phRow({ icon: PH_ICON.connectors, label: 'Connectors', chev: true, cls: 'ph-connectors', onClick: () => { closeSheet(); openConnectors(); paintVersion(); } })));
      },
    };
  }
  function modeView() {
    return {
      id: 'mode', title: 'Permission', back: () => showSheet(addContextView()),
      render: (b) => {
        b.appendChild(phCard(...MODES.map((x) => {
          const r = phRow({ label: x.name, cls: 'ph-mode' + (x.id === state.mode ? ' sel' : ''), onClick: () => { state.mode = x.id; localStorage.setItem('cr.mode', x.id); renderModeChip(); pushControls({ permissionMode: x.id }); showSheet(addContextView()); } });
          r.querySelector('.ph-row-label').appendChild(el('span', 'ph-row-desc', x.desc));
          return r;
        })));
      },
    };
  }
  // Ahead of the + button's own menu: on a phone the tap is the sheet's.
  $('#composer').addEventListener('click', (e) => {
    if (!phoneW() || !e.target.closest('#attach-btn')) return;
    e.preventDefault(); e.stopPropagation(); document.querySelectorAll('.menu').forEach((x) => x.classList.add('hidden'));
    showSheet(addContextView());
  }, true);

  // ---- the box's words: the iOS app's while a session is open (the new-session prompt keeps its own)
  // While Claude works the wide box explains Enter and Ctrl+Enter, which a phone keyboard has neither of.
  const phReply = () => $('#dictate-btn').classList.contains('hidden') ? 'Reply to Claude' : 'Reply to Claude or hold to talk';
  const PH_PLACEHOLDER = (p) => p === 'Type / for commands' || /^\u21b5 to send/.test(p) ? phReply : null;
  let wideHolder = input.placeholder, phSetting = false;
  function phonePlaceholder() {
    const want = phoneW() && PH_PLACEHOLDER(wideHolder) ? PH_PLACEHOLDER(wideHolder)() : wideHolder;
    if (input.placeholder !== want) { phSetting = true; input.placeholder = want; phSetting = false; }
  }
  new MutationObserver(() => { if (phSetting) return; wideHolder = input.placeholder; phonePlaceholder(); }).observe(input, { attributes: true, attributeFilter: ['placeholder'] });
  window.matchMedia('(max-width: 860px)').addEventListener?.('change', () => { phonePlaceholder(); if (!phoneW()) closeSheet(); });
  phonePlaceholder();

  // ---------- p5-a: the sidebar's own list of places, and the search window ----------
  // Desktop's sidebar leads with New, Search, Artifacts, Plugins and More, then the sessions.
  // The phone keeps its drawer (#ph-nav); this list and the window are hidden there.
  const NAV_ICO = {
    new: '<path d="M10 4.5v11M4.5 10h11"/>',
    search: '<circle cx="9" cy="9" r="5.5"/><path d="M13.2 13.2L16.5 16.5"/>',
    artifacts: '<rect x="3" y="7" width="9" height="9" rx="2.2"/><path d="M8 7V5.2A2.2 2.2 0 0 1 10.2 3H14.8A2.2 2.2 0 0 1 17 5.2V9.8A2.2 2.2 0 0 1 14.8 12H12"/>',
    plugins: '<path d="M7.5 3v3.5M12.5 3v3.5"/><path d="M5 6.5h10V10a5 5 0 0 1-10 0V6.5z"/><path d="M10 15v2.5"/>',
    more: '<circle cx="4.5" cy="10" r="1.1"/><circle cx="10" cy="10" r="1.1"/><circle cx="15.5" cy="10" r="1.1"/>',
    clock: '<circle cx="10" cy="10.5" r="6.5"/><path d="M10 7.2v3.4l2.2 1.3" stroke-linecap="round"/>',
    code: '<path d="M6.5 6L2.5 10l4 4M13.5 6l4 4-4 4M11.3 3.5L8.7 16.5"/>',
    chat: '<path d="M4 4.5h12a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H9l-3.5 3v-3H4a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z"/>',
    doc: '<path d="M5.5 2.8h6l3.5 3.5v10.9H5.5z"/><path d="M11.5 2.8v3.5H15M7.8 10h4.4M7.8 13h4.4"/>',
    folder: '<path d="M2.8 5.5a1.2 1.2 0 0 1 1.2-1.2h3.6l1.6 1.8H16a1.2 1.2 0 0 1 1.2 1.2v7.4a1.2 1.2 0 0 1-1.2 1.2H4a1.2 1.2 0 0 1-1.2-1.2z"/>',
  };
  const navSvg = (k, px = 18) => `<svg viewBox="0 0 20 20" width="${px}" height="${px}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${NAV_ICO[k]}</svg>`;
  const searchKeyName = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘K' : 'Ctrl+K';
  const sideNav = el('nav', 'side-nav'); sideNav.id = 'side-nav'; sideNav.setAttribute('aria-label', 'Places');
  const sideRow = (key, label, run, tip) => {
    const b = el('button', 'side-row'); b.type = 'button'; b.dataset.row = key; b.innerHTML = navSvg(key) + '<span></span>'; b.lastChild.textContent = label;
    if (tip) b.title = tip; b.addEventListener('click', run); sideNav.appendChild(b); return b;
  };
  sideRow('new', 'New', () => { if (state.current || location.hash !== '#/') location.hash = '#/'; else openNew(); });
  sideRow('search', 'Search', () => openSearchWin(), 'Search (' + searchKeyName + ')');
  sideRow('artifacts', 'Artifacts', () => { location.hash = '#/artifacts'; });
  sideRow('plugins', 'Plugins', () => { location.hash = '#/plugins'; });
  const sideMore = sideRow('more', 'More', () => {});
  const moreMenu = el('div', 'menu hidden'); moreMenu.id = 'more-menu'; $('#filter-menu').after(moreMenu);
  $('.new-row').after(sideNav);
  menuFor('.side-row[data-row="more"]', '#more-menu', (m) => {
    const r = sideMore.getBoundingClientRect(), s = $('#sidebar').getBoundingClientRect();
    m.style.top = Math.round(r.bottom - s.top + 4) + 'px'; m.style.bottom = 'auto'; m.style.insetInlineStart = '6px'; m.style.insetInlineEnd = '6px'; m.style.minWidth = '0';
    m.innerHTML = '';
    m.appendChild(item('Scheduled', 'Tasks that run on their own', false, () => { m.classList.add('hidden'); openScheduled(); }, { icon: navSvg('clock', 16) }));
    m.appendChild(item('Group, sort and filter…', '', false, (e) => { e.stopPropagation(); m.classList.add('hidden'); filterAnchor = sideMore; $('#filter-btn').click(); }));
    m.appendChild(item('Deleted sessions…', 'Put one back', false, (e) => { e.stopPropagation(); m.classList.add('hidden'); openTrash(); }));
  });
  // Which row is lit follows the page: the new-session page is the app's own "new" state, the
  // others follow the hash (their pages are built apart from this list).
  function paintSideNav() {
    const h = location.hash;
    const on = h.startsWith('#/artifacts') ? 'artifacts' : h.startsWith('#/plugins') ? 'plugins' : (app.classList.contains('new') && !state.current ? 'new' : '');
    for (const b of sideNav.children) b.classList.toggle('on', b.dataset.row === on);
  }
  window.addEventListener('hashchange', () => setTimeout(paintSideNav, 0));
  new MutationObserver(paintSideNav).observe(app, { attributes: true, attributeFilter: ['class'] });
  paintSideNav();

  // The search window: sessions of both places, artifacts, projects and scheduled tasks in one
  // list; the transcripts are read after a pause, like the sidebar's "Search inside".
  const SW_TABS = [['all', 'All'], ['artifacts', 'Artifacts'], ['sessions', 'Sessions'], ['code', 'Code'], ['projects', 'Projects'], ['scheduled', 'Scheduled']];
  const srch = { open: false, q: '', tab: 'all', at: 0, rows: [], hits: [], reading: false, arts: [], routines: [], seq: 0, timer: null };
  const swEl = el('div', 'sw hidden'); swEl.id = 'search-win';
  swEl.innerHTML = '<div class="sw-card" role="dialog" aria-label="Search"><div class="sw-head"><input id="sw-input" type="text" placeholder="Search" autocomplete="off" spellcheck="false" /><button type="button" class="icon-btn sw-x" aria-label="Close" title="Close"><svg viewBox="0 0 20 20" width="16" height="16"><path d="M5 5l10 10M15 5L5 15" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button></div><div class="sw-tabs" role="tablist"></div><div class="sw-list"></div><div class="sw-foot"></div></div>';
  document.body.appendChild(swEl);
  const swInput = $('#sw-input'), swList = $('.sw-list', swEl), swTabs = $('.sw-tabs', swEl);
  for (const [id, name] of SW_TABS) { const b = el('button', 'sw-tab', name); b.type = 'button'; b.dataset.tab = id; b.setAttribute('role', 'tab'); b.addEventListener('click', () => { swSetTab(id); swInput.focus(); }); swTabs.appendChild(b); }
  {
    const f = $('.sw-foot', swEl), chip = (label, keys) => { const s = el('span', 'sw-hint'); s.appendChild(document.createTextNode(label + ' ')); for (const k of keys) s.appendChild(el('kbd', null, k)); return s; };
    const r = chip('Compose', ['Tab']); r.classList.add('sw-right');
    f.append(chip('Close', ['Esc']), chip('Change type', ['←', '→']), chip('Actions', ['⌥↵']), r);
  }
  const swHas = (text, q) => (text || '').toLowerCase().includes(q);
  const swSessionRow = (s, sub) => ({ kind: 'session', s, icon: s.chat ? 'chat' : 'code', title: s.title || 'Untitled', project: s.chat ? '' : (s.project || ''), sub, run: () => { location.hash = '#/s/' + s.id; } });
  function swBuild() {
    const q = srch.q.trim().toLowerCase(), all = srch.tab === 'all', cap = all ? 6 : 50;
    const sections = [];
    const sessions = state.sessions.filter((s) => !s.archived || state.view.archived);
    if (all || srch.tab === 'sessions' || srch.tab === 'code') {
      const pool = (srch.tab === 'code' ? sessions.filter((s) => !s.chat) : sessions).slice().sort((a, b) => b.lastModified - a.lastModified);
      const titled = q ? pool.filter((s) => swHas(s.title, q) || (!s.chat && swHas(s.project, q))) : pool;
      sections.push([q ? (srch.tab === 'code' ? 'Code' : 'Sessions') : 'Recents', titled.slice(0, all && !q ? 8 : cap).map((s) => swSessionRow(s))]);
      if (q) {
        const seen = new Set(titled.map((s) => s.id));
        const inTr = srch.hits.map((h) => ({ h, s: pool.find((s) => s.id === h.id) })).filter((x) => x.s && !seen.has(x.s.id)).slice(0, cap).map(({ h, s }) => swSessionRow(s, ((h.snippets || [])[0] && (h.snippets[0].text || h.snippets[0])) || ''));
        if (inTr.length) sections.push(['In transcripts', inTr]);
      }
    }
    if ((all && q) || srch.tab === 'artifacts') {
      const rows = srch.arts.filter((a) => !q || swHas(a.title, q)).slice(0, cap).map((a) => ({ kind: 'artifact', icon: 'doc', title: a.title, project: ART_TYPES[a.type] || a.type, run: () => phOpenArtifact(a) }));
      if (rows.length) sections.push(['Artifacts', rows]);
    }
    if ((all && q) || srch.tab === 'projects') {
      const rows = (state.projects || []).filter((p) => !q || swHas(p.name, q) || swHas(p.cwd, q)).slice(0, cap).map((p) => ({ kind: 'project', icon: 'folder', title: p.name || folderName(p.cwd), project: '', run: () => swPickProject(p.cwd) }));
      if (rows.length) sections.push(['Projects', rows]);
    }
    if ((all && q) || srch.tab === 'scheduled') {
      const rows = srch.routines.filter((r) => !q || swHas(r.name, q)).slice(0, cap).map((r) => ({ kind: 'routine', icon: 'clock', title: r.name, project: '', run: () => openScheduled() }));
      if (rows.length) sections.push(['Scheduled', rows]);
    }
    if (all && (!q || swHas(state.place === 'chat' ? 'new chat' : 'new session', q))) sections.push(['Actions', [{ kind: 'action', icon: 'new', title: state.place === 'chat' ? 'New chat' : 'New session', project: '', run: () => { if (state.current || location.hash !== '#/') location.hash = '#/'; else openNew(); } }]]);
    return sections.filter(([, r]) => r.length);
  }
  async function swToNew() {
    if (state.current || location.hash !== '#/') { location.hash = '#/'; for (let i = 0; i < 40 && (state.current || !app.classList.contains('new')); i++) await new Promise((r) => setTimeout(r, 50)); }
  }
  async function swPickProject(cwd) { setPlace('code'); await swToNew(); pickFolder(cwd); }
  function swPaint() {
    for (const b of swTabs.children) { const on = b.dataset.tab === srch.tab; b.classList.toggle('on', on); b.setAttribute('aria-selected', on ? 'true' : 'false'); }
    const sections = swBuild(); srch.rows = sections.flatMap(([, r]) => r);
    srch.at = Math.max(0, Math.min(srch.at, srch.rows.length - 1));
    swList.innerHTML = ''; let i = 0;
    for (const [name, rows] of sections) {
      swList.appendChild(el('div', 'sw-label', name));
      for (const r of rows) {
        const idx = i++, row = el('div', 'sw-row' + (idx === srch.at ? ' on' : '')); row.dataset.idx = idx;
        const ic = el('span', 'sw-ic'); ic.innerHTML = navSvg(r.icon, 16); row.appendChild(ic);
        const t = el('span', 'sw-t'); t.appendChild(el('span', 'sw-title', r.title)); if (r.project) t.appendChild(el('span', 'sw-sub', ' · ' + r.project)); if (r.sub) t.appendChild(el('span', 'sw-snip', ' ' + r.sub)); row.appendChild(t);
        if (idx === srch.at) {
          if (r.kind === 'session') { const m = el('button', 'sw-more', '⋯'); m.type = 'button'; m.title = 'Actions (Alt+Enter)'; m.addEventListener('click', (e) => { e.stopPropagation(); swActions(r, m); }); row.appendChild(m); }
          row.appendChild(el('span', 'sw-enter', '↵'));
        }
        row.addEventListener('mousemove', () => { if (srch.at !== idx) { srch.at = idx; swPaint(); } });
        row.addEventListener('click', () => swRun(idx));
        swList.appendChild(row);
      }
    }
    if (srch.reading && srch.q.trim().length >= 2) swList.appendChild(el('div', 'sw-note', 'Reading transcripts…'));
    if (!sections.length && !srch.reading) swList.appendChild(el('div', 'sw-note', 'Nothing matches.'));
    swList.querySelector('.sw-row.on')?.scrollIntoView({ block: 'nearest' });
  }
  function swActions(r, anchor) {
    swEl.querySelector('.sw-menu')?.remove(); if (!r || r.kind !== 'session') return;
    const s = r.s, m = el('div', 'menu sw-menu');
    const done = (fn) => async () => { m.remove(); try { await fn(); await loadSessions(); } catch (e) { toast(e.message); } swPaint(); swInput.focus(); };
    m.appendChild(item('Rename', '', false, done(async () => { const t = prompt('Session name', s.title || ''); if (t && t.trim()) { await api(`/sessions/${s.id}/rename`, { method: 'POST', body: JSON.stringify({ title: t.trim() }) }); if (state.current === s.id) $('#chat-title').textContent = t.trim(); } })));
    m.appendChild(item(s.pinned ? 'Unpin' : 'Pin', '', false, done(() => api(`/sessions/${s.id}/pin`, { method: 'POST', body: JSON.stringify({ pinned: !s.pinned }) }))));
    m.appendChild(item(s.archived ? 'Unarchive' : 'Archive', '', false, done(async () => { await api(`/sessions/${s.id}/archive`, { method: 'POST', body: JSON.stringify({ archived: !s.archived }) }); if (state.current === s.id && !s.archived) location.hash = '#/'; })));
    const card = $('.sw-card', swEl), ar = (anchor || swList.querySelector('.sw-row.on')).getBoundingClientRect(), cr = card.getBoundingClientRect();
    m.style.top = Math.round(ar.bottom - cr.top + 4) + 'px'; m.style.bottom = 'auto'; m.style.insetInlineStart = 'auto'; m.style.insetInlineEnd = '14px'; m.style.minWidth = '190px';
    card.appendChild(m);
  }
  function swRun(i) { const r = srch.rows[i]; if (!r) return; swClose(); Promise.resolve().then(() => r.run()).catch((e) => toast(e.message)); }
  function swSetTab(id) { srch.tab = id; srch.at = 0; swEl.querySelector('.sw-menu')?.remove(); swPaint(); swSchedule(); }
  function swSchedule() {
    clearTimeout(srch.timer); const q = srch.q.trim(), seq = ++srch.seq;
    if (q.length < 2 || !['all', 'sessions', 'code'].includes(srch.tab)) { srch.hits = []; srch.reading = false; swPaint(); return; }
    srch.reading = true;
    srch.timer = setTimeout(async () => {
      try { const r = await api('/search?q=' + encodeURIComponent(q)); if (seq !== srch.seq) return; srch.hits = r.hits || []; }
      catch { if (seq !== srch.seq) return; srch.hits = []; }
      srch.reading = false; swPaint();
    }, 450);
  }
  function openSearchWin(tab) {
    if (isPhone()) return;
    ctx.classList.add('hidden'); // a context menu left open would sit above the dimmed backdrop
    srch.open = true; srch.q = ''; srch.tab = tab || 'all'; srch.at = 0; srch.hits = []; srch.reading = false; srch.seq++;
    swInput.value = ''; swEl.classList.remove('hidden'); swPaint(); swInput.focus();
    api('/artifacts').then((r) => { srch.arts = r.artifacts || []; if (srch.open) swPaint(); }).catch(() => {});
    api('/routines').then((r) => { srch.routines = r.routines || []; if (srch.open) swPaint(); }).catch(() => {});
  }
  function swClose() { srch.open = false; srch.seq++; clearTimeout(srch.timer); swEl.classList.add('hidden'); swEl.querySelector('.sw-menu')?.remove(); }
  async function swCompose() {
    const q = swInput.value; swClose(); await swToNew();
    input.value = q; input.dispatchEvent(new Event('input', { bubbles: true })); input.focus();
  }
  swInput.addEventListener('input', () => { srch.q = swInput.value; srch.at = 0; swEl.querySelector('.sw-menu')?.remove(); swPaint(); swSchedule(); });
  swInput.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    const k = e.key, n = SW_TABS.findIndex(([id]) => id === srch.tab);
    if (k === 'ArrowDown' || k === 'ArrowUp') { e.preventDefault(); srch.at = Math.max(0, Math.min(srch.rows.length - 1, srch.at + (k === 'ArrowDown' ? 1 : -1))); swEl.querySelector('.sw-menu')?.remove(); swPaint(); }
    else if ((k === 'ArrowLeft' || k === 'ArrowRight') && !e.shiftKey && (!swInput.value || (k === 'ArrowLeft' ? swInput.selectionStart === 0 && swInput.selectionEnd === 0 : swInput.selectionStart === swInput.value.length))) { e.preventDefault(); swSetTab(SW_TABS[(n + (k === 'ArrowRight' ? 1 : SW_TABS.length - 1)) % SW_TABS.length][0]); }
    else if (k === 'Enter' && e.altKey) { e.preventDefault(); swActions(srch.rows[srch.at]); swEl.querySelector('.sw-menu .menu-item')?.focus(); }
    else if (k === 'Enter') { e.preventDefault(); swRun(srch.at); }
    else if (k === 'Escape') { e.preventDefault(); e.stopPropagation(); swClose(); }
    else if (k === 'Tab' && !e.shiftKey) { e.preventDefault(); swCompose(); }
  });
  swEl.addEventListener('mousedown', (e) => { if (e.target === swEl) swClose(); });
  $('.sw-x', swEl).addEventListener('click', swClose);
  swEl.addEventListener('click', (e) => { if (!e.target.closest('.sw-menu, .sw-more')) swEl.querySelector('.sw-menu')?.remove(); });
  // Esc closes the window wherever the focus is (a row action leaves it on the page), before anything under it hears it.
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && srch.open) { e.stopPropagation(); swClose(); } }, true);

  // ---------- p5-b: Artifacts and Plugins, two pages in the main area ----------
  // Desktop draws both as full pages where the thread is (#/artifacts, #/plugins). The thread, the
  // composer and the panes stay in the DOM and are only hidden (`.page-open`), so leaving by any other
  // hash is the ordinary route() again. A phone has the drawer's own Artifacts page and Settings sheet:
  // there the two hashes send you to those instead.
  const pgView = el('div', 'page-view hidden'); pgView.id = 'page-view'; $('#scroll').after(pgView);
  let pgName = null, pgSeq = 0;
  const PG_TITLES = { artifacts: 'Artifacts', plugins: 'Plugins' };
  const pgIcon = (d, s = 20) => `<svg class="ic" viewBox="0 0 24 24" width="${s}" height="${s}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const PG_ICO = {
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>', sort: '<path d="M7 5v14M7 19l-3-3M7 19l3-3M17 19V5M17 5l-3 3M17 5l3 3"/>',
    grid: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/>',
    list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>', plus: '<path d="M12 5v14M5 12h14"/>', globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.4 3.6 5.2 3.6 8.5s-1.1 6.1-3.6 8.5c-2.5-2.4-3.6-5.2-3.6-8.5S9.5 5.9 12 3.5z"/>',
    more: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3"/>', filter: '<path d="M4 6h16M7 12h10M10 18h4"/>', chev: '<path d="M6 9l6 6 6-6"/>', check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    plug: '<path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4"/>', skill: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9zM18.5 16l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/>',
    docs: '<path d="M7 3.5h7l4 4V20a.5.5 0 0 1-.5.5h-10.5a.5.5 0 0 1-.5-.5V4a.5.5 0 0 1 .5-.5zM14 3.5V8h4M9.5 12h5M9.5 15.5h5"/>', slides: '<rect x="3.5" y="5" width="17" height="11.5" rx="1.8"/><path d="M12 16.5V20M8 20h8"/>',
    sheets: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 10h16M4 15h16M10 4v16"/>', design: '<path d="M4 20l1-4L16.5 4.5a2 2 0 0 1 3 3L8 19z"/><path d="M14 7l3 3"/>',
    data: '<path d="M4 20V10M10 20V4M16 20v-8M21 20H3"/>', whiteboard: '<rect x="3.5" y="4" width="17" height="12" rx="1.8"/><path d="M7 12l3-3 2.5 2.5L17 7M9 20l3-4 3 4"/>',
  };
  const pgOff = () => { for (const p of pgView.querySelectorAll('.pg-pop')) p.remove(); };
  document.addEventListener('click', (e) => { if (!e.target.closest?.('.pg-pop, .pg-anchor')) pgOff(); });
  // A dropdown under its button: the same .menu and item() the rest of the app uses, opened downward.
  function pgPop(anchor, build) {
    const had = anchor.parentElement.querySelector(':scope > .pg-pop'); pgOff(); if (had) return;
    const m = el('div', 'menu pg-pop'); build(m, () => pgOff()); anchor.parentElement.appendChild(m);
  }
  function pgBtn(icon, label, cls = '') { const b = el('button', 'pg-icon-btn ' + cls); b.type = 'button'; b.setAttribute('aria-label', label); b.title = label; b.innerHTML = pgIcon(icon, 18); return b; }
  const pgAnchor = (...kids) => { const a = el('span', 'pg-anchor'); a.append(...kids); return a; };
  // A tile or a menu row that wants Claude to do something starts a NEW chat with the words in the box,
  // unsent and the caret after them. route() runs first (it was registered first), so the draft it
  // restores cannot land on top of this.
  function pgNewChat(prompt) {
    setPlace('chat');
    window.addEventListener('hashchange', () => { input.value = prompt; input.dispatchEvent(new Event('input')); input.focus(); input.setSelectionRange(prompt.length, prompt.length); }, { once: true });
    location.hash = '#/';
  }
  function showPage(name) {
    openNew(); // clears the open session and closes what hung off it
    if (artOpen) closeArtifacts(); if (previewOpen) closePreview(); if (tasksOpen) closeTasks();
    pgName = name; pgSeq++;
    app.classList.add('page-open'); pgView.classList.remove('hidden'); pgView.innerHTML = ''; pgView.scrollTop = 0;
    $('#chat-title').textContent = PG_TITLES[name]; $('#chat-meta').textContent = '';
    (name === 'artifacts' ? pgArtifacts : pgPlugins)(pgView, pgSeq).catch((e) => { pgView.appendChild(el('div', 'pg-empty', e.message)); });
  }
  function hidePage() { if (!pgName) return; pgName = null; pgSeq++; app.classList.remove('page-open'); pgView.classList.add('hidden'); pgView.innerHTML = ''; }

  // ----- Artifacts
  const PG_TILES = [
    ['Docs', 'docs', '#21418f', 'Make a document about '], ['Slides', 'slides', '#7c3214', 'Make a slide deck about '], ['Sheets', 'sheets', '#265322', 'Make a spreadsheet of '],
    ['Design', 'design', '#4a30a3', 'Design a web page for '], ['Data', 'data', '#8c2326', 'Make a chart of '], ['Whiteboard', 'whiteboard', '#6e1f4e', 'Draw a diagram of '],
  ];
  const PG_LIVE = new Set(['html', 'svg']); // pages that draw without running anything (a markdown page is drawn by its own script, so it stays a drawing)
  const pgDate = (ms) => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  // What a card shows while there is no page to draw (or before it has loaded): the shape of the kind.
  function pgSkeleton(type) {
    const s = el('div', 'pg-skel pg-skel-' + (type === 'markdown' ? 'docs' : type === 'react' ? 'slides' : type));
    const parts = type === 'react' ? 3 : type === 'mermaid' ? 4 : type === 'code' ? 7 : 6;
    for (let i = 0; i < parts; i++) s.appendChild(el('i'));
    return s;
  }
  function pgPreview(a) {
    const box = el('div', 'pg-prev'); box.appendChild(pgSkeleton(a.type));
    if (!PG_LIVE.has(a.type)) return box;
    const load = async () => {
      let page; try { page = await (await fetch(`/api/sessions/${a.sid}/artifacts/${a.id}/page`, { headers: { Authorization: 'Bearer ' + state.token } })).text(); } catch { return; }
      if (!box.isConnected) return;
      // No allow-same-origin and no allow-scripts: a picture of the page, not the page.
      const f = el('iframe', 'pg-frame'); f.setAttribute('sandbox', ''); f.setAttribute('tabindex', '-1'); f.setAttribute('aria-hidden', 'true'); f.loading = 'lazy'; f.srcdoc = page;
      const fit = () => { const w = box.clientWidth; if (w) f.style.transform = `scale(${(w - 20) / 1100})`; };
      f.addEventListener('load', () => { box.classList.add('live'); }); box.appendChild(f); fit(); new ResizeObserver(fit).observe(box);
    };
    if ('IntersectionObserver' in window) { const io = new IntersectionObserver((es) => { if (es.some((x) => x.isIntersecting)) { io.disconnect(); load(); } }, { rootMargin: '200px' }); io.observe(box); } else load();
    return box;
  }
  async function pgArtifacts(root, seq) {
    const st = { type: 'all', q: '', sort: 'updated', view: localStorage.getItem('cr.artifactsView') === 'list' ? 'list' : 'grid', find: false };
    const wrap = el('div', 'pg-col'); root.appendChild(wrap);
    wrap.appendChild(el('h1', 'pg-h', 'Artifacts'));
    const bar = el('div', 'pg-bar'); wrap.appendChild(bar);
    const pills = el('div', 'pg-pills'), tools = el('div', 'pg-tools'); bar.append(pills, tools);
    const make = el('div', 'pg-make'); make.appendChild(el('div', 'pg-sub', 'Make something new'));
    const tiles = el('div', 'pg-tiles'); make.appendChild(tiles);
    for (const [label, icon, color, prompt] of PG_TILES) {
      const t = el('button', 'pg-tile'); t.type = 'button'; t.dataset.kind = label.toLowerCase(); t.style.setProperty('--tile', color); t.innerHTML = pgIcon(PG_ICO[icon], 44) + '<span>' + label + '</span>';
      t.addEventListener('click', () => pgNewChat(prompt)); tiles.appendChild(t);
    }
    wrap.appendChild(make);
    const grid = el('div', 'pg-grid'); wrap.appendChild(grid);
    let list = [];
    grid.appendChild(el('div', 'pg-empty', 'Loading…'));
    try { list = (await api('/artifacts')).artifacts; } catch (e) { grid.innerHTML = ''; grid.appendChild(el('div', 'pg-empty', e.message)); return; }
    if (seq !== pgSeq) return;
    const kinds = Object.keys(ART_TYPES), types = [...new Set(list.map((a) => a.type))].sort((x, y) => kinds.indexOf(x) - kinds.indexOf(y));
    const search = el('input', 'pg-search'); search.type = 'search'; search.placeholder = 'Search artifacts'; search.setAttribute('aria-label', 'Search artifacts');
    const bSearch = pgBtn(PG_ICO.search, 'Search'), bSort = pgBtn(PG_ICO.sort, 'Sort'), bView = pgBtn(PG_ICO.grid, 'Grid or list'), bAdd = pgBtn(PG_ICO.plus, 'New document');
    bSearch.id = 'pg-art-search'; bSort.id = 'pg-art-sort'; bView.id = 'pg-art-view'; bAdd.id = 'pg-art-add';
    tools.append(search, bSearch, pgAnchor(bSort), bView, bAdd);
    const paintBar = () => {
      pills.innerHTML = '';
      for (const [id, label] of [['all', 'All'], ...types.map((t) => [t, ART_TYPES[t] || t])]) {
        const p = el('button', 'pg-pill' + (st.type === id ? ' on' : ''), label); p.type = 'button'; p.dataset.type = id; p.addEventListener('click', () => { st.type = id; paintBar(); paintGrid(); }); pills.appendChild(p);
      }
      search.classList.toggle('open', st.find); bSearch.classList.toggle('on', st.find);
      bView.innerHTML = pgIcon(st.view === 'grid' ? PG_ICO.list : PG_ICO.grid, 18); bView.title = st.view === 'grid' ? 'Show as a list' : 'Show as a grid';
    };
    const paintGrid = () => {
      grid.innerHTML = ''; grid.classList.toggle('pg-list', st.view === 'list');
      const q = st.q.trim().toLowerCase();
      const rows = list.filter((a) => (st.type === 'all' || a.type === st.type) && (!q || a.title.toLowerCase().includes(q)));
      if (st.sort === 'name') rows.sort((x, y) => x.title.localeCompare(y.title, undefined, { sensitivity: 'base' }));
      if (!list.length) { grid.appendChild(el('div', 'pg-empty', 'Nothing made yet. Ask Claude for a page, a diagram or a document and it lands here.')); return; }
      if (!rows.length) { grid.appendChild(el('div', 'pg-empty', 'No artifact matches.')); return; }
      for (const a of rows) {
        const c = el('button', 'pg-card'); c.type = 'button'; c.dataset.id = a.id; c.dataset.type = a.type;
        c.appendChild(pgPreview(a));
        const foot = el('div', 'pg-card-foot'), txt = el('div', 'pg-card-txt');
        const title = el('div', 'pg-card-title', a.title); title.dir = 'auto'; txt.appendChild(title);
        txt.appendChild(el('div', 'pg-card-sub', (ART_TYPES[a.type] || a.type) + ' · ' + pgDate(a.updated)));
        foot.appendChild(txt);
        if (a.shared) { const g = el('span', 'pg-card-globe'); g.title = 'Has a public link'; g.innerHTML = pgIcon(PG_ICO.globe, 16); foot.appendChild(g); }
        c.appendChild(foot);
        c.addEventListener('click', () => phOpenArtifact(a)); // the session's own panel, the way the phone's list opens one
        grid.appendChild(c);
      }
    };
    bSearch.addEventListener('click', () => { st.find = !st.find; if (!st.find) { st.q = ''; search.value = ''; paintGrid(); } paintBar(); if (st.find) search.focus(); });
    search.addEventListener('input', () => { st.q = search.value; paintGrid(); });
    bSort.addEventListener('click', () => pgPop(bSort, (m, close) => { for (const [id, label] of [['updated', 'Recently updated'], ['name', 'Name']]) m.appendChild(item(label, '', st.sort === id, () => { st.sort = id; close(); paintGrid(); })); }));
    bView.addEventListener('click', () => { st.view = st.view === 'grid' ? 'list' : 'grid'; try { localStorage.setItem('cr.artifactsView', st.view); } catch {} paintBar(); paintGrid(); });
    bAdd.addEventListener('click', () => pgNewChat(PG_TILES[0][3]));
    paintBar(); paintGrid();
  }

  // ----- Plugins
  const PG_PER = 6;
  async function pgPlugins(root, seq) {
    const st = { seg: 'all', q: '', enabledOnly: false, all: false, found: false };
    const wrap = el('div', 'pg-col'); root.appendChild(wrap);
    const head = el('div', 'pg-headrow'); head.appendChild(el('h1', 'pg-h', 'Plugins'));
    const bMore = pgBtn(PG_ICO.more, 'More'); bMore.id = 'pg-plug-more'; head.appendChild(pgAnchor(bMore)); wrap.appendChild(head);
    const bar = el('div', 'pg-bar pg-bar-plug'); wrap.appendChild(bar);
    const sw = el('label', 'pg-searchbox'); sw.innerHTML = pgIcon(PG_ICO.search, 16);
    const q = el('input'); q.type = 'search'; q.placeholder = 'Search'; q.id = 'pg-plug-q'; q.setAttribute('aria-label', 'Search plugins'); sw.appendChild(q);
    const segs = el('div', 'pg-seg'); segs.setAttribute('role', 'tablist');
    const bFilter = pgBtn(PG_ICO.filter, 'Filter'); bFilter.id = 'pg-plug-filter';
    const bAdd = el('button', 'pg-add'); bAdd.type = 'button'; bAdd.id = 'pg-plug-add'; bAdd.innerHTML = 'Add ' + pgIcon(PG_ICO.chev, 14);
    bar.append(sw, segs, pgAnchor(bFilter), pgAnchor(bAdd));
    const body = el('div', 'pg-body'); wrap.appendChild(body);
    body.appendChild(el('div', 'pg-empty', 'Loading…'));
    let data;
    try { data = await api('/connectors?cwd=' + encodeURIComponent(state.cwd || '') + '&sessionId=' + encodeURIComponent(state.current || '')); }
    catch (e) { body.innerHTML = ''; body.appendChild(el('div', 'pg-empty', e.message)); return; }
    if (seq !== pgSeq) return;
    // One list out of three kinds of thing: what is switched on or sits on disk for this computer.
    const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
    const items = [];
    for (const c of data.connectors || []) {
      const web = c.type === 'http' || c.type === 'sse';
      items.push({ kind: 'connector', name: c.name, key: 'c:' + c.name, enabled: c.builtin ? true : c.enabled, builtin: !!c.builtin, status: c.status, c,
        badges: c.builtin ? ['Included'] : [], sub: c.builtin ? 'Connector · By Claude Anywhere' : web ? 'Connector' + (host(c.target) ? ' · ' + host(c.target) : '') : 'Local MCP server' });
    }
    for (const p of data.plugins || []) items.push({ kind: 'plugin', name: p.name, key: 'p:' + p.id, enabled: p.enabled, p, badges: [], sub: 'Plugin · By ' + p.marketplace, desc: p.description });
    for (const s of data.skills || []) items.push({ kind: 'skill', name: s.name, key: 's:' + s.name + s.source, enabled: true, badges: ['Installed locally'], sub: 'Skill' + (s.source ? ' · ' + s.source : ''), desc: s.description });
    const inSeg = (i) => st.seg === 'all' || (st.seg === 'skills' ? i.kind === 'skill' : i.kind !== 'skill');
    const hit = (i) => { const t = st.q.trim().toLowerCase(); return !t || (i.name + ' ' + i.sub + ' ' + (i.desc || '')).toLowerCase().includes(t); };
    const toggle = async (i, on) => {
      try { await api(i.kind === 'plugin' ? '/plugins/' + encodeURIComponent(i.p.id) : '/connectors/' + encodeURIComponent(i.name), { method: 'POST', body: JSON.stringify({ enabled: on, sessionId: state.current }) }); i.enabled = on; if (i.kind === 'connector') i.c.enabled = on; if (i.kind === 'plugin') i.p.enabled = on; }
      catch (e) { toast(e.message); }
      paintBody();
    };
    const glyph = (i) => { const g = el('span', 'pg-glyph ' + i.kind); g.innerHTML = pgIcon(i.kind === 'skill' ? PG_ICO.skill : PG_ICO.plug, 20); return g; };
    const row = (i) => {
      const r = el('div', 'pg-row' + (i.enabled ? '' : ' off')); r.dataset.key = i.key; r.dataset.kind = i.kind;
      r.appendChild(glyph(i));
      const info = el('div', 'pg-info'), nm = el('div', 'pg-name'); const n = el('span', 'pg-name-t', i.name); n.dir = 'auto'; nm.appendChild(n);
      for (const b of i.badges) nm.appendChild(el('span', 'pg-badge', b));
      if (i.status) nm.appendChild(el('span', 'pg-badge ' + i.status, STATUS_WORD[i.status] || i.status));
      if (!i.enabled && i.kind !== 'plugin') nm.appendChild(el('span', 'pg-badge', 'Off'));
      info.appendChild(nm); info.appendChild(el('div', 'pg-line', i.sub)); r.appendChild(info);
      if (i.kind === 'plugin' && !i.enabled) { const on = el('button', 'pg-turn-on', 'Turn on'); on.type = 'button'; on.addEventListener('click', () => toggle(i, true)); r.appendChild(on); }
      const more = pgBtn(PG_ICO.more, 'Actions for ' + i.name, 'pg-row-more');
      more.addEventListener('click', () => pgPop(more, (m, close) => {
        if (!i.builtin && i.kind !== 'skill') m.appendChild(item(i.enabled ? 'Turn off' : 'Turn on', 'Applies to the next turn', false, () => { close(); toggle(i, !i.enabled); }));
        m.appendChild(item('Open Settings', '', false, () => { close(); openSettings('connectors'); }));
        if (!i.builtin) m.appendChild(item('Ask Claude to remove it', '', false, () => { close(); pgNewChat(`Remove the ${i.kind === 'plugin' ? 'plugin' : i.kind === 'skill' ? 'skill' : 'MCP server'} "${i.name}" from my Claude Code setup.`); }));
      }));
      r.appendChild(pgAnchor(more)); r.lastChild.classList.add('pg-row-anchor');
      return r;
    };
    // A section of rows: the first PG_PER, then "Google Sheets, Figma and 9 more" which opens the rest.
    const section = (title, rows, key, hint) => {
      if (!rows.length) return;
      const s = el('section', 'pg-sec'); s.dataset.sec = key;
      const h = el('div', 'pg-sec-head'); h.appendChild(el('h2', 'pg-sec-t', title));
      const searching = !!st.q.trim(), open = st.all || searching || (key === 'avail' && st.found);
      const shown = open ? rows : rows.slice(0, PG_PER);
      if (rows.length > PG_PER && !searching) { const all = el('button', 'pg-link', open ? 'Show less' : 'Show all →'); all.type = 'button'; all.id = 'pg-' + key + '-all'; all.addEventListener('click', () => { if (key === 'avail') st.found = !open; else st.all = !open; paintBody(); }); h.appendChild(all); }
      s.appendChild(h);
      if (hint) s.appendChild(el('div', 'pg-hint', hint));
      const box = el('div', 'pg-rows'); for (const i of shown) box.appendChild(row(i)); s.appendChild(box);
      const rest = rows.length - shown.length;
      if (rest > 0) {
        const names = rows.slice(PG_PER, PG_PER + 2).map((x) => x.name);
        const more = el('button', 'pg-rest', names.join(', ') + (rest > 2 ? ` and ${rest - 2} more` : '')); more.type = 'button';
        more.addEventListener('click', () => { if (key === 'avail') st.found = true; else st.all = true; paintBody(); }); s.appendChild(more);
      }
      body.appendChild(s);
    };
    const paintSegs = () => {
      segs.innerHTML = '';
      for (const [id, label] of [['all', 'All'], ['connectors', 'Connectors'], ['skills', 'Skills']]) { const b = el('button', st.seg === id ? 'on' : '', label); b.type = 'button'; b.dataset.seg = id; b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(st.seg === id)); b.addEventListener('click', () => { st.seg = id; paintSegs(); paintBody(); }); segs.appendChild(b); }
      bFilter.classList.toggle('on', st.enabledOnly);
    };
    function paintBody() {
      body.innerHTML = '';
      const mine = items.filter((i) => i.kind !== 'plugin' || i.enabled), avail = items.filter((i) => i.kind === 'plugin' && !i.enabled); // read again each time: Turn on moves a row
      const mineRows = mine.filter((i) => inSeg(i) && hit(i) && (!st.enabledOnly || i.enabled));
      const availRows = st.enabledOnly || st.seg === 'skills' ? [] : avail.filter((i) => hit(i));
      section('Your plugins', mineRows, 'mine');
      section('Available in your marketplaces', availRows, 'avail');
      if (!mineRows.length && !availRows.length) body.appendChild(el('div', 'pg-empty', st.q.trim() ? 'Nothing matches.' : 'No connectors, plugins or skills found on this computer.'));
    }
    q.addEventListener('input', () => { st.q = q.value; paintBody(); });
    bFilter.addEventListener('click', () => pgPop(bFilter, (m, close) => { for (const [on, label] of [[true, 'Enabled only'], [false, 'All']]) m.appendChild(item(label, '', st.enabledOnly === on, () => { st.enabledOnly = on; close(); paintSegs(); paintBody(); })); }));
    bMore.addEventListener('click', () => pgPop(bMore, (m, close) => {
      const tab = document.querySelector('.set-tab[data-pane="connectors"]')?.textContent.trim() || 'Connectors';
      m.appendChild(item('Open Settings › ' + tab, '', false, () => { close(); openSettings('connectors'); }));
    }));
    // The app has no form for adding a connector, a skill or a marketplace (Settings only switches what exists),
    // so those start a chat with the request half written: Claude Code does it with its own tools.
    bAdd.addEventListener('click', () => pgPop(bAdd, (m, close) => {
      m.appendChild(item('Plugin from a marketplace', items.some((i) => i.kind === 'plugin' && !i.enabled) ? '' : 'None to add', false, () => { close(); st.found = true; st.seg = 'all'; st.enabledOnly = false; paintSegs(); paintBody(); body.querySelector('[data-sec="avail"]')?.scrollIntoView({ block: 'start' }); }));
      m.appendChild(item('Marketplace', '', false, () => { close(); pgNewChat('Add the plugin marketplace '); }));
      m.appendChild(item('Connector', '', false, () => { close(); pgNewChat('Add an MCP server connector for '); }));
      m.appendChild(item('Skill', '', false, () => { close(); pgNewChat('Create a skill that '); }));
    }));
    paintSegs(); paintBody();
  }

  // ---------- look: the desktop window as Claude Desktop draws it ----------
  // Measured against Desktop's own screens (Nov 2026): the folder and computer go under the box on
  // the left and the model, mode and context ring on the right; one panel button lists the panes;
  // a new Code session shows a card for where it will run instead of the greeting.
  const wideUI = () => !phoneUI();
  const footRow = $('#composer-footrow'), newBar = $('#new-bar'), newBarHome = newBar.nextElementSibling;
  function placeNewBar() { if (wideUI()) { if (newBar.parentElement !== footRow) footRow.prepend(newBar); } else if (newBar.parentElement === footRow) newBarHome.before(newBar); }
  placeNewBar(); window.matchMedia('(max-width: 860px)').addEventListener?.('change', placeNewBar);
  // One button for the panes, like Desktop's: its menu lists them with their shortcuts.
  const panelBtn = el('button', 'icon-btn look-panel-btn'); panelBtn.id = 'look-panel-btn'; panelBtn.type = 'button'; panelBtn.title = 'Panels'; panelBtn.setAttribute('aria-label', 'Panels');
  panelBtn.innerHTML = '<svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2.5" y="3.5" width="15" height="13" rx="2.5"/><path d="M12.5 3.5v13"/></svg>';
  const panelMenu = el('div', 'menu menu-end hidden'); panelMenu.id = 'look-panel-menu';
  $('#pane-btns').after(panelBtn); panelBtn.after(panelMenu);
  // Every pane button there is (the remote-desktop one is added later by its own block), read when
  // the menu opens, so a pane added elsewhere shows up here without being listed twice.
  // Desktop's panel button opens a pane on the right that lists the panes with their keys (Changes,
  // Browser, Terminal, Side chat); picking one fills the pane, and the button closes whatever is open.
  const PANEL_SVG = '<svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2.5" y="3.5" width="15" height="13" rx="2.5"/><path d="M12.5 3.5v13"/></svg>';
  const launcher = el('aside', 'tasks-panel rail-panel look-launcher hidden'); launcher.id = 'look-launcher'; launcher.setAttribute('aria-label', 'Panels');
  launcher.innerHTML = '<div class="ll-head"><button type="button" class="icon-btn ll-plus" title="Open a panel" aria-label="Open a panel"><svg viewBox="0 0 20 20" width="17" height="17"><path d="M10 4v12M4 10h12" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button><span class="sb-spacer"></span><button type="button" class="icon-btn ll-close on" title="Hide panel" aria-label="Hide panel">' + PANEL_SVG + '</button></div><div class="ll-list" role="menu"></div>';
  $('#rail').after(launcher);
  const paneButtons = () => [...document.querySelectorAll('#pane-btns > button')].filter((b) => b.id !== 'pane-rail-btn' && !b.classList.contains('hidden'));
  function paintLauncher() {
    const list = launcher.querySelector('.ll-list'); list.innerHTML = '';
    const row = (icon, label, hint, run, key) => {
      const r = el('button', 'll-row'); r.type = 'button'; r.setAttribute('role', 'menuitem'); if (key) r.dataset.pane = key;
      const i = el('span', 'll-ic'); i.innerHTML = icon; r.appendChild(i); r.appendChild(el('span', 'll-label', label)); r.appendChild(el('span', 'll-hint', hint));
      r.addEventListener('click', run); list.appendChild(r);
    };
    for (const b of paneButtons()) {
      const label = (b.getAttribute('aria-label') || b.title || '').replace(/^(Show|Open) /, '').replace(/\s*\([^)]*\)\s*$/, '');
      const hint = (b.title.match(/\(([^)]+)\)\s*$/) || [])[1] || '';
      row(b.querySelector('svg')?.outerHTML || '', label, hint, () => { closeLauncher(); b.click(); }, b.id.replace(/^pane-|-btn$/g, ''));
    }
    // A side chat starts from a question, so its row puts /btw in the box, ready for one.
    row('<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M4 4.5h12a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H9l-3.5 3v-3H4a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z"/></svg>', 'Side chat', '', () => { closeLauncher(); input.value = '/btw '; input.dispatchEvent(new Event('input')); input.focus(); }, 'side-chat');
  }
  function openLauncher() { paintLauncher(); launcher.classList.remove('hidden'); panelBtn.classList.add('on'); }
  function closeLauncher() { launcher.classList.add('hidden'); panelBtn.classList.remove('on'); }
  launcher.querySelector('.ll-close').addEventListener('click', closeLauncher);
  launcher.querySelector('.ll-plus').addEventListener('click', () => launcher.querySelector('.ll-row')?.focus());
  panelBtn.addEventListener('click', (e) => {
    e.stopPropagation(); panelMenu.classList.add('hidden');
    if (!launcher.classList.contains('hidden')) return closeLauncher();
    // The pane buttons keep no "on" state of their own, so what is open is read off the panes.
    const open = openPane();
    if (open) open.querySelector('.look-hide-pane, [id$="-close"]')?.click(); else openLauncher();
  });
  function openPane() { return document.querySelector(PANES_SEL.split(',').map((x) => x.trim() + ':not(.hidden)').join(',')); }
  function paintPaneOpen() { const on = !!openPane(); app.classList.toggle('look-pane-open', on); if (on) closeLauncher(); }
  // Another way into a pane (a shortcut, a link in the chat) leaves no launcher behind it.
  const PANES_SEL = '#preview-panel, #terminal-panel, #changes-panel, #files-panel, #artifacts-panel, #btw-panel, #sd-panel';
  for (const sel of PANES_SEL.split(',')) { const n = $(sel.trim()); if (n) new MutationObserver(paintPaneOpen).observe(n, { attributes: true, attributeFilter: ['class'] }); }
  window.addEventListener('hashchange', closeLauncher);
  // Desktop's panes end their top row with the same panel button (it closes them) and a picture-in-
  // picture one where ours had "minimize": the icons follow it, the buttons do what they did.
  for (const id of ['pv-close', 'term-close', 'ch-close', 'fx-close', 'art-close', 'btw-close']) { const b = $('#' + id); if (b) { b.innerHTML = PANEL_SVG; b.title = 'Hide panel'; b.setAttribute('aria-label', 'Hide panel'); b.classList.add('look-hide-pane'); } }
  for (const id of ['pv-min', 'term-min']) { const b = $('#' + id); if (b) { b.innerHTML = '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2.5" y="4" width="15" height="12" rx="2"/><rect x="10" y="10" width="5.5" height="4" rx="1" fill="currentColor" stroke="none"/></svg>'; b.title = 'Picture in picture'; b.setAttribute('aria-label', 'Picture in picture'); } }
  // "What's new" on the new-session page: the release notes of the version running here.
  const whatsNew = el('button', 'look-whatsnew', "What’s new"); whatsNew.type = 'button'; whatsNew.id = 'look-whatsnew';
  whatsNew.addEventListener('click', () => openExternal('https://github.com/aryasadeghy/claude-anywhere/releases'));
  $('.topbar-right').prepend(whatsNew);
  // Where a new Code session runs, as a card in the middle of the page (Desktop's empty state).
  const startCard = el('div', 'look-start'); startCard.id = 'look-start';
  startCard.innerHTML = '<div class="ls-card"><button type="button" class="ls-row" data-act="folder"><svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M3 5.5A1.5 1.5 0 0 1 4.5 4h3.2l1.6 1.8h6.2A1.5 1.5 0 0 1 17 7.3v7.2a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 14.5z"/></svg><span class="ls-name"></span></button>'
    + '<button type="button" class="ls-row ls-sub" data-act="computer"><span>Choose environment</span><svg class="chev" viewBox="0 0 20 20" width="12" height="12"><path d="M5 8l5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button></div>'
    + '<div class="ls-card"><button type="button" class="ls-row" data-act="open"><svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M3 5.5A1.5 1.5 0 0 1 4.5 4h3.2l1.6 1.8h6.2A1.5 1.5 0 0 1 17 7.3v7.2a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 14.5z"/></svg><span>Choose a folder to work in</span></button></div>';
  $('#empty').appendChild(startCard);
  startCard.addEventListener('click', (e) => {
    const r = e.target.closest('.ls-row'); if (!r) return; e.stopPropagation();
    if (r.dataset.act === 'open') openFolderBrowser(state.cwd); else $('#nb-folder').click();
  });
  function paintStart() {
    const code = state.place !== 'chat';
    app.classList.toggle('look-code-new', code);
    const name = state.cwd ? folderName(state.cwd) : 'No folder';
    startCard.querySelector('.ls-name').textContent = name;
    startCard.querySelector('.ls-card').classList.toggle('hidden', !state.cwd);
  }
  new MutationObserver(paintStart).observe($('#nb-folder-name'), { childList: true, characterData: true, subtree: true });
  paintStart();

  // ---------- look: the Settings window as Desktop draws it ----------
  // Desktop's list on the left has a search box and an icon on every row; typing keeps the rows whose
  // pane mentions the words.
  {
    const nav = $('#settings-modal .set-nav');
    const ICONS = {
      general: '<circle cx="10" cy="10" r="2.6"/><path d="M10 2.5l1.2 2.1a5.8 5.8 0 0 1 1.7.7l2.3-.5 1.5 2.5-1.6 1.8a6 6 0 0 1 0 1.8l1.6 1.8-1.5 2.5-2.3-.5a5.8 5.8 0 0 1-1.7.7L10 17.5l-1.2-2.1a5.8 5.8 0 0 1-1.7-.7l-2.3.5-1.5-2.5 1.6-1.8a6 6 0 0 1 0-1.8L3.3 7.3l1.5-2.5 2.3.5a5.8 5.8 0 0 1 1.7-.7z"/>',
      account: '<circle cx="10" cy="6.8" r="3"/><path d="M4 16.5c.6-3 3-4.6 6-4.6s5.4 1.6 6 4.6"/>',
      notifications: '<path d="M5 13.5V9a5 5 0 0 1 10 0v4.5l1.3 1.3H3.7z"/><path d="M8.3 16.8a1.8 1.8 0 0 0 3.4 0"/>',
      remote: '<rect x="2.5" y="3.5" width="15" height="10" rx="1.5"/><path d="M7 16.5h6M10 13.5v3"/>',
      computers: '<rect x="3" y="4" width="10" height="7" rx="1.2"/><path d="M5.5 14h5"/><rect x="14" y="7" width="3.5" height="8" rx="1"/>',
      connectors: '<path d="M7.5 3v3.5M12.5 3v3.5"/><path d="M5 6.5h10V10a5 5 0 0 1-10 0V6.5z"/><path d="M10 15v2.5"/>',
      about: '<circle cx="10" cy="10" r="7"/><path d="M10 9v4.5"/><circle cx="10" cy="6.6" r=".7" fill="currentColor" stroke="none"/>',
    };
    for (const b of nav.querySelectorAll('.set-tab')) {
      const d = ICONS[b.dataset.pane]; if (!d || b.querySelector('.set-tab-ic')) continue;
      const i = el('span', 'set-tab-ic'); i.innerHTML = '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">' + d + '</svg>';
      b.prepend(i);
    }
    const find = el('input', 'set-find'); find.type = 'search'; find.placeholder = 'Search'; find.setAttribute('aria-label', 'Search settings');
    nav.querySelector('.set-nav-title').after(find);
    find.addEventListener('input', () => {
      const q = find.value.trim().toLowerCase();
      for (const b of nav.querySelectorAll('.set-tab')) {
        const pane = document.querySelector('.set-pane[data-pane="' + b.dataset.pane + '"]');
        const text = (b.textContent + ' ' + (pane ? pane.textContent : '')).toLowerCase();
        b.classList.toggle('hidden', !!q && !text.includes(q));
      }
    });
  }

  // ---------- look: the phone as the Claude iOS app ----------
  // The iOS app keeps a message's own buttons (Rewind to here) out of the way until the message is
  // tapped; a phone has no hover to bring them up, so a tap on your message shows them, another hides them.
  thread.addEventListener('click', (e) => {
    if (!phoneUI() || e.target.closest('button, a, .msg-actions')) return;
    const m = e.target.closest('.msg.user'); if (!m) return;
    const was = m.classList.contains('tapped');
    thread.querySelectorAll('.msg.user.tapped').forEach((x) => x.classList.remove('tapped'));
    if (!was) m.classList.add('tapped');
  });
  // The iOS app's menu button is two lines, the lower one shorter.
  { const b = $('#sidebar-open'); if (b) b.innerHTML = '<svg viewBox="0 0 20 20" width="18" height="18"><path d="M3.5 7h13M3.5 13h8" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" fill="none"/></svg>'; }

  // ---------- routing ----------
  // Opening a session fetches and renders its whole transcript, seconds for a big one.
  // Opening another one meanwhile must win: each open takes a number and gives up after
  // every await once a newer open (or the new-chat screen) has started. Without this the
  // slow one finished last and painted its messages under the other session's name.
  let openSeq = 0;
  async function openSession(id, { jumpTo } = {}) {
    const seq = ++openSeq; hidePage();
    state.current = id; state.live = null; state.tasks = []; hiddenTasks.clear(); paintTasks(); closeArtifacts(); if (changesOpen) closeChanges(); if (previewOpen) closePreview(); if (filesOpen) closeFiles(); if (terminalOpen) closeTerminal();
    paintPaneBtns(); paintRail(); restoreSplit();
    planTodos = null; planTasks.clear(); planFoldOpen = false; planStopped = false; planBoxEl?.remove(); planBoxEl = null; $('#plan-step-chip')?.classList.add('hidden'); paintPlanBox();
    if (state.btw.forSession !== id) resetBtwForSession(id); // side chats are per-session, not carried to the next one opened
    findQuery = ''; findHits = []; findIndex = -1; findSeq++; findBar.classList.add('hidden');
    if (state.es) { state.es.close(); state.es = null; }
    app.classList.remove('sidebar-open'); app.classList.remove('new');
    empty.classList.remove('show'); thread.innerHTML = '<div class="muted small pad">Loading…</div>';
    renderSessions();
    try {
      const info = await api('/sessions/' + id);
      if (seq !== openSeq) return;
      const chaptersReady = loadChapters(id); // raced with the history fetch below, awaited before it draws
      // A turn started here and still running is replayed by the live stream from
      // its prompt onwards, so the history stops just before it.
      // From a server that tells turns apart (`busy` comes with it), the run gives the turn under way and
      // the transcript everything before it; from an older one, the run gives all it has served.
      const byTurn = info.busy !== undefined;
      const until = !info.live ? 0 : byTurn ? info.turnStartedAt || 0 : info.runStartedAt || 0;
      // The newest page only; older ones come as the reader scrolls up. A server from before
      // paging has no /history and answers with the whole list.
      // Picking a view from the session menu overrides the default for this one reopen only.
      state.transcriptView = explicitTranscriptView || convSettings.transcriptView || 'normal'; explicitTranscriptView = null;
      let page;
      try { page = await api(`/sessions/${id}/history` + (until ? '?until=' + until : '') + (state.transcriptView !== 'normal' ? (until ? '&' : '?') + 'view=' + state.transcriptView : '')); }
      catch (e) { if (e.status !== 404) throw e; page = { messages: await api(`/sessions/${id}/messages` + (until ? '?before=' + until : '')), more: false }; }
      if (seq !== openSeq) return;
      const messages = page.messages;
      Object.assign(hist, { id, before: page.before, more: !!page.more, midTurn: !!page.midTurn, until, loading: false, failed: false, el: null });
      $('#chat-title').textContent = info.title;
      applySessionSettings(info.settings);
      $('#chat-meta').textContent = info.project || '';
      $('#chat-meta').title = [info.cwd, info.branch && 'Branch: ' + info.branch].filter(Boolean).join('\n');
      // A chat's own folder is where it works (the Files panel, the Browser, relative paths), but
      // it is not a folder to start the next session in: New goes back to what was picked.
      state.cwd = info.cwd || state.cwd; state.cwdIsChat = !!info.chat; setPlace(info.chat ? 'chat' : 'code', { fromSession: true }); renderProjectChip(); pvFollow(); $('#project-btn').classList.add('locked');
      await chaptersReady; if (seq !== openSeq) return;
      renderHistory(messages);
      paintHistoryTop();
      loadChildMeta(id).then(() => paintParentHeader(childMeta));
      api(`/sessions/${id}/received`).then((r) => paintReceivedFold(r.count)).catch(() => {});
      // The last turn never finished (the app or the PC restarted mid-work). Desktop resumes by
      // itself when that is safe and shows the manual banner only when it is not
      // (info.interrupted.safe, computed server-side - server.mjs's safeToAutoResume).
      if (info.interrupted) {
        const key = id + ':' + info.interrupted.at;
        if (info.interrupted.safe && !autoResumed.has(key)) {
          autoResumed.add(key);
          const n = el('div', 'note', 'Your computer went to sleep and paused this session. Resuming…');
          thread.appendChild(n); setTimeout(() => n.remove(), 6000);
          input.value = CONTINUE_TEXT; input.dispatchEvent(new Event('input')); submit();
        } else {
          const n = el('div', 'interrupted');
          n.appendChild(el('span', null, info.interrupted.kind === 'tool_call' ? 'This turn stopped in the middle of a tool call' + (info.interrupted.at ? ' (' + relTime(Date.parse(info.interrupted.at)) + ' ago)' : '') + '. The app or the computer was restarted before Claude finished.' : 'This turn stopped before Claude answered' + (info.interrupted.at ? ' (' + relTime(Date.parse(info.interrupted.at)) + ' ago)' : '') + '.'));
          const b = el('button', 'btn btn-ghost', 'Continue where it left off'); b.type = 'button';
          b.addEventListener('click', () => { n.remove(); input.value = CONTINUE_TEXT; input.dispatchEvent(new Event('input')); submit(); });
          n.appendChild(b); thread.appendChild(n);
        }
      }
      // A deep link to one message is not asking to land at the end - don't pin there first.
      if (jumpTo) jumpToMessage(jumpTo); else { stickToBottom = true; pinToBottom(); }
      requestAnimationFrame(fillTop); // a first page shorter than the window brings the next one
      setRunning(false); setElsewhere(false);
      markRead(id);
      subscribe(id, { fromTurn: byTurn }); // streams our own turn, or follows the file if another window is working
      restoreDraft(id);
      refreshHeldQueue(); // messages still waiting above the composer for a usage limit to reset
      usage.context = info.context || null; paintUsage(); refreshGit(); watchPr(); $('#session-menu-btn').classList.remove('hidden'); $('#new-bar').classList.add('hidden');
      input.placeholder = 'Type / for commands';
      api(`/sessions/${id}/usage`).then((u) => { usage.context = u.context || usage.context; usage.limits = u.limits || usage.limits; paintUsage(); }).catch(() => {});
    } catch (e) { if (seq !== openSeq) return; thread.innerHTML = ''; thread.appendChild(el('div', 'note error', e.message)); }
    input.focus();
  }
  function openNew() {
    hidePage(); // New from the sidebar is a hash that may not change
    openSeq++; // a session still loading must not paint over the new-chat screen
    if (state.cwdIsChat || state.place === 'chat') { state.cwdIsChat = false; state.cwd = state.place === 'chat' ? '' : localStorage.getItem('cr.cwd') || ''; renderProjectChip(); }
    hist.id = null; hist.more = false;
    chapters = []; registeredChapters.clear();
    planTodos = null; planTasks.clear(); planFoldOpen = false; planStopped = false; planBoxEl?.remove(); planBoxEl = null; $('#plan-step-chip')?.classList.add('hidden'); paintPlanBox();
    findQuery = ''; findHits = []; findIndex = -1; findSeq++; findBar.classList.add('hidden');
    state.current = null; state.live = null; state.tasks = []; hiddenTasks.clear(); paintTasks(); if (changesOpen) closeChanges(); if (filesOpen) closeFiles(); if (terminalOpen) closeTerminal(); stopPrWatch(); $("#sb-pr-state").classList.add("hidden");
    paintPaneBtns(); paintRail(); closeSplit();
    resetBtwForSession(null);
    if (state.es) { state.es.close(); state.es = null; }
    app.classList.remove('sidebar-open');
    thread.innerHTML = ''; empty.classList.add('show'); app.classList.add('new');
    $('#chat-title').textContent = state.place === 'chat' ? 'New chat' : 'New session'; $('#chat-meta').textContent = '';
    restoreDeviceDefaults();
    $('#project-btn').classList.remove('locked'); renderProjectChip();
    setRunning(false); setElsewhere(false); renderSessions(); updatePinButton(); restoreDraft(null);
    $('#session-bar').classList.add('hidden'); $('#new-bar').classList.remove('hidden'); $('#session-menu-btn').classList.add('hidden'); usage.context = null; paintUsage();
    heldQueue.classList.add('hidden'); heldList.innerHTML = '';
    input.placeholder = state.place === 'chat' ? 'How can I help you today?' : 'Describe a task or ask a question';
    const h = new Date().getHours();
    $('#greeting-text').textContent = (h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening') + (state.userName ? ', ' + state.userName : '');
    input.focus();
  }
  // ---------- phone-nav: the drawer and Settings the way the Claude iOS app draws them ----------
  // Below 860 px the sidebar is a drawer with a nav list (Projects, Code, Artifacts, Scheduled)
  // over one flat Recents, and Settings is a full-height sheet whose panes are pushed one at a
  // time. All of it is built here and hidden above that width, so the desktop layout is untouched.
  function phoneUI() { return window.matchMedia('(max-width: 860px)').matches; } // a declaration: renderSessions asks before this block has run
  const phIcon = (d) => '<svg class="ic" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">' + d + '</svg>';
  const PH_ICO = {
    projects: phIcon('<path d="M5 9h14v10.2a1.3 1.3 0 0 1-1.3 1.3H6.3A1.3 1.3 0 0 1 5 19.2z"/><path d="M6.5 6h11M8.5 3.2h7"/><path d="M9.5 13h5" />'),
    code: phIcon('<path d="M8 7l-5 5 5 5M16 7l5 5-5 5M13.6 4.5L10.4 19.5"/>'),
    artifacts: phIcon('<rect x="3.5" y="7" width="12" height="13.5" rx="2.2"/><path d="M8.5 7V5.2a2 2 0 0 1 2-2H18a2.5 2.5 0 0 1 2.5 2.5V14a2 2 0 0 1-2 2h-2"/>'),
    scheduled: phIcon('<circle cx="12" cy="12" r="9"/><path d="M12 6.8V12l3.2 2"/>'),
    chat: phIcon('<path d="M4.5 12a7.5 7.5 0 1 1 3.1 6.1L3.5 19.5l1.2-3.9A7.4 7.4 0 0 1 4.5 12z"/>'),
    back: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 5l-7 7 7 7"/></svg>',
    close: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    info: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5.2"/><circle cx="12" cy="7.8" r=".6" fill="currentColor"/></svg>',
    plus: '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    chev: '<svg class="go" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 5.5l6.5 6.5-6.5 6.5"/></svg>',
    person: phIcon('<circle cx="12" cy="8" r="3.6"/><path d="M5 20c.6-3.6 3.4-5.6 7-5.6s6.4 2 7 5.6z"/>'),
    bell: phIcon('<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15z"/><path d="M10 20.5a2.2 2.2 0 0 0 4 0"/>'),
    shield: phIcon('<path d="M12 3l7.5 2.8v5.6c0 4.3-3 7.6-7.5 9.6-4.5-2-7.5-5.3-7.5-9.6V5.8z"/><rect x="9.2" y="10.8" width="5.6" height="4.4" rx="1"/>'),
    sliders: phIcon('<path d="M4 8h9M17 8h3M4 16h3M11 16h9"/><circle cx="15" cy="8" r="2"/><circle cx="9" cy="16" r="2"/>'),
    download: phIcon('<path d="M12 4v11M7.5 10.8l4.5 4.4 4.5-4.4M5 19.5h14"/>'),
    monitor: phIcon('<rect x="3.5" y="4.5" width="17" height="11.5" rx="2"/><path d="M8 20h8M12 16v4"/>'),
    gear: phIcon('<circle cx="12" cy="12" r="3"/><path d="M12 2.8l1.4 2.5a7.3 7.3 0 0 1 2 .8l2.8-.6 1.8 3-1.9 2.1a7.5 7.5 0 0 1 0 2l1.9 2.1-1.8 3-2.8-.6a7.3 7.3 0 0 1-2 .8L12 21.2l-1.4-2.5a7.3 7.3 0 0 1-2-.8l-2.8.6-1.8-3 1.9-2.1a7.5 7.5 0 0 1 0-2L4 8.2l1.8-3 2.8.6a7.3 7.3 0 0 1 2-.8z"/>'),
    plug: phIcon('<path d="M9 3.5v5M15 3.5v5M6 8.5h12v2.5a6 6 0 0 1-12 0z"/><path d="M12 17v3.5"/>'),
    info2: phIcon('<circle cx="12" cy="12" r="9"/><path d="M12 11v5.2"/><circle cx="12" cy="7.8" r=".6" fill="currentColor"/>'),
  };

  // --- the drawer ---
  const phSidebar = $('#sidebar');
  const phNav = el('nav', 'ph-nav'); phNav.id = 'ph-nav';
  const phPage = el('div', 'ph-page'); phPage.id = 'ph-page';
  let phStack = []; // the pages pushed on the drawer: [{ title, paint }]
  function phClosePages() { phStack = []; phSidebar.classList.remove('ph-paged'); phPage.innerHTML = ''; }
  function phShow() {
    const top = phStack[phStack.length - 1];
    if (!top) return phClosePages();
    phSidebar.classList.add('ph-paged'); phPage.innerHTML = '';
    const head = el('div', 'ph-page-head');
    const back = el('button', 'ph-round'); back.type = 'button'; back.setAttribute('aria-label', 'Back'); back.innerHTML = PH_ICO.back;
    back.addEventListener('click', () => { phStack.pop(); phShow(); });
    head.appendChild(back); head.appendChild(el('span', 'ph-title', top.title)); phPage.appendChild(head);
    const body = el('div', 'ph-page-body'); phPage.appendChild(body);
    top.paint(body);
  }
  function phPush(title, paint) { phStack.push({ title, paint }); phShow(); }
  const navRow = (icon, title, sub, onClick) => {
    const b = el('button', 'ph-row'); b.type = 'button'; b.innerHTML = icon;
    const t = el('span', 'ph-row-t'); const n = el('span', 'ph-row-n', title); n.dir = 'auto'; t.appendChild(n); if (sub) t.appendChild(el('span', 'ph-row-s', sub.split(' · ').map((x) => '\u2068' + x + '\u2069').join(' · ')));
    b.appendChild(t); b.addEventListener('click', onClick); return b;
  };
  const phLive = () => state.sessions.filter((s) => !s.archived);
  function phSessionsPage(body, list, empty) {
    if (!list.length) { body.appendChild(el('div', 'ph-empty', empty)); return; }
    for (const s of list.slice().sort((a, b) => b.lastModified - a.lastModified)) body.appendChild(sessionRow(s));
  }
  function phProjectsPage(body) {
    const groups = new Map();
    for (const s of phLive()) { if (s.chat) continue; const k = groupKey(s); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(s); }
    for (const sec of state.sections) {
      const rows = sec.sessionIds.map((id) => state.sessions.find((s) => s.id === id)).filter(Boolean);
      body.appendChild(navRow(PH_ICO.projects, sec.name, rows.length + (rows.length === 1 ? ' session' : ' sessions'), () => phPush(sec.name, (b) => phSessionsPage(b, rows, 'Nothing in this section yet.'))));
    }
    const sorted = [...groups.values()].sort((a, b) => Math.max(...b.map((s) => s.lastModified)) - Math.max(...a.map((s) => s.lastModified)));
    for (const items of sorted) {
      const name = items[0].project || 'Other';
      body.appendChild(navRow(PH_ICO.projects, name, items.length + (items.length === 1 ? ' session' : ' sessions'), () => phPush(name, (b) => phSessionsPage(b, items, 'Nothing here yet.'))));
    }
    if (!body.children.length) body.appendChild(el('div', 'ph-empty', 'No projects yet. A session in a folder shows up here.'));
  }
  async function phArtifactsPage(body) {
    body.appendChild(el('div', 'ph-empty', 'Loading…'));
    let list = [];
    try { list = (await api('/artifacts')).artifacts; } catch (e) { body.innerHTML = ''; body.appendChild(el('div', 'ph-empty', e.message)); return; }
    body.innerHTML = '';
    if (!list.length) { body.appendChild(el('div', 'ph-empty', 'Nothing made yet. Ask Claude for a page, a diagram or a document and it lands here.')); return; }
    for (const a of list) {
      const from = state.sessions.find((s) => s.id === a.sid);
      body.appendChild(navRow(PH_ICO.artifacts, a.title, [ART_TYPES[a.type] || a.type, from ? from.title : 'a session that is gone', ago(a.updated)].join(' · '), () => phOpenArtifact(a)));
    }
  }
  async function phOpenArtifact(a) {
    app.classList.remove('sidebar-open'); phClosePages();
    if (state.current !== a.sid) { location.hash = '#/s/' + a.sid; for (let i = 0; i < 60 && state.current !== a.sid; i++) await new Promise((r) => setTimeout(r, 100)); await new Promise((r) => setTimeout(r, 400)); }
    openArtifacts(a.id);
  }
  // Chats and Code are not pages: they pick the place, and the Recents under them follow it.
  const phPlace = (m) => () => { setPlace(m); phSidebar.querySelector('.sidebar-section')?.scrollIntoView({ block: 'nearest' }); };
  for (const [key, label, run] of [
    ['chat', 'Chats', phPlace('chat')],
    ['projects', 'Projects', () => phPush('Projects', phProjectsPage)],
    ['artifacts', 'Artifacts', () => phPush('Artifacts', phArtifactsPage)],
    ['code', 'Code', phPlace('code')],
    ['scheduled', 'Scheduled', () => openScheduled()],
  ]) {
    const b = el('button', 'ph-nav-item'); b.type = 'button'; b.dataset.nav = key; if (key === 'chat' || key === 'code') b.dataset.place = key; b.innerHTML = PH_ICO[key] + '<span>' + label + '</span>';
    b.addEventListener('click', run); phNav.appendChild(b);
  }
  $('#filter-menu').after(phNav);
  phSidebar.insertBefore(phPage, phSidebar.querySelector('.sidebar-bottom'));
  // The page is a snapshot of the list; a new session or another route starts from the drawer's top again.
  window.addEventListener('hashchange', phClosePages);
  const phNew = el('button', 'ph-new'); phNew.type = 'button'; phNew.id = 'ph-new'; phNew.innerHTML = PH_ICO.plus + '<span>New session</span>';
  phNew.addEventListener('click', () => { phClosePages(); if (location.hash === '#/' || location.hash === '') { app.classList.remove('sidebar-open'); openNew(); } else { location.hash = '#/'; window.addEventListener('hashchange', () => setTimeout(() => app.classList.remove('sidebar-open'), 0), { once: true }); } }); // route() reopens the drawer after a Back; this is not one
  phSidebar.querySelector('.sidebar-bottom').appendChild(phNew);
  paintPlace();
  // The avatar is the way into Settings here; the menu it opens on a desktop has no room on a phone.
  $('#account-btn').addEventListener('click', (e) => { if (!phoneUI()) return; e.stopImmediatePropagation(); app.classList.remove('sidebar-open'); openSettings('home'); }, true);
  window.matchMedia('(max-width: 860px)').addEventListener?.('change', () => { phClosePages(); renderSessions(); });

  // --- Settings as a sheet ---
  const navCard = settingsModal.querySelector('.set-card');
  const PANE_TITLES = { general: 'General', account: 'Account', notifications: 'Notifications', remote: 'Remote access', computers: 'Computers', connectors: 'Capabilities', about: 'About' };
  let phSetTitle = '';
  const phHead = el('div', 'set-phone-head');
  const phBtnL = el('button', 'ph-round'); phBtnL.type = 'button'; phBtnL.id = 'set-ph-left';
  const phBtnR = el('button', 'ph-round'); phBtnR.type = 'button'; phBtnR.id = 'set-ph-info'; phBtnR.setAttribute('aria-label', 'About'); phBtnR.innerHTML = PH_ICO.info;
  const phHeadTitle = el('span', 'set-ph-title', 'Settings');
  phHead.append(phBtnL, phHeadTitle, phBtnR);
  const phHome = el('div', 'set-home'); phHome.id = 'set-home';
  navCard.prepend(phHome); navCard.prepend(phHead);
  function phSettingsShow(pane) {
    const home = pane === 'home';
    navCard.classList.toggle('pushed', !home);
    phHeadTitle.textContent = home ? 'Settings' : (phSetTitle || PANE_TITLES[pane] || 'Settings'); phSetTitle = '';
    phBtnL.innerHTML = home ? PH_ICO.close : PH_ICO.back; phBtnL.setAttribute('aria-label', home ? 'Close' : 'Back');
    phBtnR.classList.toggle('invisible', !home);
    if (home) { phPaintAccount(); phHome.scrollTop = 0; }
  }
  phBtnL.addEventListener('click', () => { if (navCard.classList.contains('pushed')) openSettings('home'); else $('#settings-close').click(); });
  phBtnR.addEventListener('click', () => openSettings('about'));
  function phPaintAccount() {
    const name = $('#sidebar-name').textContent, sub = $('#sidebar-account').textContent;
    const a = $('#set-ph-acct'); if (!a) return;
    a.querySelector('.avatar').textContent = (name || 'U')[0].toUpperCase();
    a.querySelector('.nm').textContent = name; a.querySelector('.sub').textContent = sub;
    const ver = $('#sidebar-host').textContent.split(' · ').pop();
    const aboutVal = phHome.querySelector('[data-pane="about"] .val'); if (aboutVal) aboutVal.textContent = /^\d/.test(ver) ? ver : '';
  }
  const phGoto = (pane, label, after) => () => { phSetTitle = label; openSettings(pane); if (after) setTimeout(after, 120); };
  const scrollToRow = (sel) => () => { const r = $(sel)?.closest('.set-row'); if (r) r.scrollIntoView({ block: 'start' }); };
  {
    const card = el('div', 'set-grp set-ph-acct'); card.id = 'set-ph-acct';
    const who = el('div', 'set-acct-row'); who.innerHTML = '<span class="avatar">U</span><span class="who"><span class="nm"></span><span class="sub"></span></span>'; card.appendChild(who);
    const add = el('button', 'set-li set-add'); add.type = 'button'; add.id = 'set-ph-add'; add.innerHTML = PH_ICO.plus + '<span>Add account</span>';
    add.addEventListener('click', () => { phSetTitle = 'Account'; openSettings('account'); addStep('choose'); });
    card.appendChild(add); phHome.appendChild(card);
    for (const [label, rows] of [
      ['Account', [['Profile', 'person', 'account'], ['Notifications', 'bell', 'notifications'], ['Privacy and remote access', 'shield', 'remote']]],
      ['App', [['General', 'gear', 'general'], ['Capabilities', 'sliders', 'connectors'], ['Claude Code', 'code', 'general', '#set-cc-desc'], ['Updates', 'download', 'general', '#set-update-desc'], ['Computers', 'monitor', 'computers'], ['About', 'info2', 'about']]],
    ]) {
      phHome.appendChild(el('div', 'set-grp-label', label));
      const g = el('div', 'set-grp');
      for (const [name, icon, pane, anchor] of rows) {
        const b = el('button', 'set-li'); b.type = 'button'; b.dataset.pane = pane; b.dataset.row = name;
        b.innerHTML = PH_ICO[icon] + '<span class="nm">' + name + '</span><span class="val"></span>' + PH_ICO.chev;
        b.addEventListener('click', phGoto(pane, name, anchor && scrollToRow(anchor))); g.appendChild(b);
      }
      phHome.appendChild(g);
    }
  }

  const isPhone = () => window.matchMedia('(max-width: 860px)').matches;
  let cameBack = false, hadSession = false;
  window.addEventListener('popstate', () => { cameBack = true; });
  function route() {
    // p5-b: #/artifacts and #/plugins are pages of the main area; a phone has the drawer's page and the Settings sheet for them.
    const pm = location.hash.match(/^#\/(artifacts|plugins)$/);
    if (pm && !phoneUI()) { cameBack = false; showPage(pm[1]); return; }
    hidePage();
    if (pm) { history.replaceState(null, '', '#/'); openNew(); if (pm[1] === 'artifacts') { app.classList.add('sidebar-open'); phPush('Artifacts', phArtifactsPage); } else openSettings('connectors'); cameBack = false; return; }
    // #/s/<id>/m/<uuid>: a deep link (Copy link, a chapter jump elsewhere, a pin) to one message.
    const m = location.hash.match(/^#\/s\/([0-9a-f-]{36})(?:\/m\/([0-9a-f-]{36}))?$/i);
    if (m) { openSession(m[1], { jumpTo: m[2] || null }); hadSession = true; }
    else {
      openNew();
      // Back from a session on the phone lands on the session list, like the mobile app.
      if (isPhone() && cameBack && hadSession) app.classList.add('sidebar-open');
      hadSession = false;
    }
    cameBack = false;
  }
  window.addEventListener('hashchange', route);
  // Swipe from the left edge opens the list; swipe the list to the left closes it.
  let sw = null;
  document.addEventListener('touchstart', (e) => { if (!isPhone()) return; const t = e.touches[0]; sw = { x: t.clientX, y: t.clientY, edge: t.clientX < 28, inSidebar: !!e.target.closest('#sidebar') }; }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (!sw) return; const t = e.touches[0]; const dx = t.clientX - sw.x, dy = t.clientY - sw.y;
    if (Math.abs(dy) > 50) { sw = null; return; }
    if (sw.edge && dx > 60 && !app.classList.contains('sidebar-open')) { app.classList.add('sidebar-open'); sw = null; }
    else if (sw.inSidebar && dx < -60 && app.classList.contains('sidebar-open')) { app.classList.remove('sidebar-open'); sw = null; }
  }, { passive: true });
  document.addEventListener('touchend', () => { sw = null; }, { passive: true });

  // ---------- boot ----------
  // The window reloads as soon as the server says it is restarting, so the first
  // fetches often land while it is still coming up. Retry, with a note, instead
  // of leaving a dead page that only a full restart of the app clears.
  function bootNote(text) {
    let n = $('#boot-note');
    if (!text) { n?.remove(); return; }
    if (!n) { n = el('div', 'boot-note'); n.id = 'boot-note'; document.body.appendChild(n); }
    n.textContent = text;
  }
  async function untilServer(fn, seconds = 45) {
    let last;
    for (let i = 0; i <= seconds; i++) {
      try { const v = await fn(); bootNote(''); return v; } catch (e) { last = e; }
      bootNote(i < 2 ? 'Connecting…' : 'Waiting for the server to come back… ' + i + 's');
      await new Promise((r) => setTimeout(r, 1000));
    }
    bootNote('');
    throw last;
  }
  async function boot() {
    // No app password configured? Then no login screen: just fetch the session token.
    if (!state.token) {
      let cfg = {};
      try { cfg = await untilServer(async () => (await fetch('/api/config')).json()); } catch { return showLogin(); }
      if (cfg.passwordRequired) return showLogin();
      try { await untilServer(() => login('')); } catch { return showLogin(); }
    }
    let me;
    try { me = await untilServer(() => refreshMe()); } catch { return showLogin(); }
    $('#login').classList.add('hidden'); $('#app').classList.remove('hidden');
    try { const o = await api('/order'); state.order = { projects: o.projects || [], sessions: o.sessions || {}, pinned: o.pinned || [] }; } catch {}
    deviceApp = await whatAmI();
    // Opening the app is exactly when "is there a new one?" should be answered afresh:
    // a merge publishes in about eight minutes, and a stale answer reads as "nothing new".
    api('/version').then((v) => { if (!v.update?.checkedAt || Date.now() - v.update.checkedAt > 120000) return api('/update/check', { method: 'POST', body: JSON.stringify({}) }); }).then(() => checkForUpdate()).catch(() => {});
    await loadSidebarPrefsFromServer();
    await Promise.all([loadSessions(), loadProjects(), loadAwake(), loadModels(), loadConvSettings(), loadEnvironments(), loadSections()]);
    if (!embedded && localStorage.getItem('cr.rail') === '1') openRail(); // remembered across restarts, like every other pane
    route();
    notifyStart();
    // First time on this device: ask which account to use (local or token).
    let chosen = false; try { chosen = !!localStorage.getItem('cr.accountChosen'); } catch {}
    if (!chosen && !me.hasToken) openAccounts();
    setInterval(() => { if (!document.hidden) loadSessions().catch(() => {}); }, 10000);
    // Coming back after the screen was off: rebuild the open chat from disk and reattach.
    let hiddenAt = 0;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { hiddenAt = Date.now(); return; }
      // Mid-turn too: a phone that slept may hold a connection that died without a word, and the
      // run it was watching may have ended and another begun. Opening again costs one page.
      if (state.current && (Date.now() - hiddenAt > 15000 || state.es?.readyState === 2)) openSession(state.current);
      else loadSessions().catch(() => {});
    });
  }
  boot();
})();
