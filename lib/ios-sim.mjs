// The iOS Simulator, for Claude and for the person, the way lib/android.mjs has the Android
// emulator: Apple's own `xcrun simctl` to list, boot, install, launch and take pictures, and
// Facebook's idb for the fingers, because simctl has no tap. Only on a Mac - Xcode is the only
// place a simulator runs - and anywhere else this is simply not there: nothing spawns.
//
// Pictures are simctl's PNG at the device's full size (1206×2622 on an iPhone 16 Pro), decoded
// here and scaled down with Android's box filter and PNG writer: more than Claude reads or a pane
// draws, and decoding a PNG is forty lines with node's own zlib where an image library is a
// dependency. Input goes to idb in points, the unit iOS lays out in; the pane and Claude speak in
// the picture's pixels, and toPoints() is the one place that converts.
import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { serveSocket } from './screen.mjs';
import { scaleRGBA, encodePNG } from './android.mjs';

// ---------- finding Xcode and idb ----------
// CLAUDE_ANYWHERE_FAKE_DARWIN and the two binary overrides let the tests run all of this on a
// Windows machine against small Node scripts that answer as simctl and idb do.
export const isMac = (env = process.env, platform = process.platform) => platform === 'darwin' || env.CLAUDE_ANYWHERE_FAKE_DARWIN === '1';
// A script path is run by this node: a .cmd wrapper would need a shell, and a shell re-reads arguments.
const command = (file, args) => (/\.(mjs|cjs|js)$/i.test(file) ? [process.execPath, [file, ...args]] : [file, args]);
// The app is often started from a dock or a login item, whose PATH has none of Homebrew's or
// pip's folders: look where `brew install` and `pip3 install --user` put idb, too.
function onPath(name, env = process.env) {
  const dirs = String(env.PATH || '').split(path.delimiter).filter(Boolean);
  dirs.push('/opt/homebrew/bin', '/usr/local/bin');
  const py = path.join(os.homedir(), 'Library', 'Python');
  try { for (const v of fs.readdirSync(py)) dirs.push(path.join(py, v, 'bin')); } catch {}
  for (const d of dirs) { const f = path.join(d, name); try { if (fs.statSync(f).isFile()) return f; } catch {} }
  return null;
}
let cache = { key: '', at: 0, xcrun: null, idb: null };
function tools() {
  const env = process.env, key = [process.platform, env.CLAUDE_ANYWHERE_FAKE_DARWIN, env.CLAUDE_ANYWHERE_XCRUN, env.CLAUDE_ANYWHERE_IDB, env.PATH].join('|');
  if (cache.key === key && Date.now() - cache.at < 30000) return cache;
  let xcrun = null, idb = null;
  if (isMac(env)) {
    if (env.CLAUDE_ANYWHERE_XCRUN) xcrun = fs.existsSync(env.CLAUDE_ANYWHERE_XCRUN) ? env.CLAUDE_ANYWHERE_XCRUN : null;
    // /usr/bin/xcrun is there with only the Command Line Tools too, which have no simctl.
    else try { execFileSync('xcrun', ['--find', 'simctl'], { timeout: 5000, stdio: 'ignore' }); xcrun = 'xcrun'; } catch {}
    if (env.CLAUDE_ANYWHERE_IDB) idb = fs.existsSync(env.CLAUDE_ANYWHERE_IDB) ? env.CLAUDE_ANYWHERE_IDB : null;
    else idb = onPath('idb', env);
  }
  cache = { key, at: Date.now(), xcrun, idb };
  return cache;
}
export const available = () => !!tools().xcrun;
export const hasInput = () => !!tools().idb;
export const NO_XCODE = 'The iOS Simulator comes with Xcode. Install it from the App Store, open it once to finish, then open this again.';
export const NO_IDB = 'To tap and type in the simulator from here, install idb: `brew install facebook/fb/idb-companion` and `pip3 install fb-idb`.';

const run = (file, args, { timeout = 30000, buffer = false } = {}) => new Promise((resolve, reject) => {
  const [f, a] = command(file, args);
  // idb starts idb_companion by name, from the PATH it is given: started from the Dock the app's PATH
  // has no Homebrew folder, so idb was found (onPath) and then could not find its companion.
  const env = { ...process.env, PATH: [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean).join(path.delimiter) };
  execFile(f, a, { timeout, env, windowsHide: true, maxBuffer: 128 * 1024 * 1024, encoding: buffer ? 'buffer' : 'utf8' }, (err, out, errOut) => {
    if (err) return reject(new Error(String(errOut || err.message).trim().split('\n').slice(-2).join(' ') || err.message));
    resolve(out);
  });
});
export const simctl = (args, opts) => { const t = tools(); if (!t.xcrun) throw new Error(isMac() ? NO_XCODE : 'The iOS Simulator runs only on a Mac.'); return run(t.xcrun, ['simctl', ...args], opts); };
export const idb = (args, opts) => { const t = tools(); if (!t.idb) return Promise.reject(new Error(NO_IDB)); return run(t.idb, args, opts); };

// ---------- devices ----------
// "com.apple.CoreSimulator.SimRuntime.iOS-18-2" is what simctl keys devices by; people say "iOS 18.2".
export const runtimeName = (id) => { const m = /SimRuntime\.([A-Za-z]+)-([\d-]+)$/.exec(String(id)); return m ? `${m[1]} ${m[2].replace(/-/g, '.')}` : String(id); };
const runtimeVersion = (name) => (String(name).match(/[\d.]+$/)?.[0] || '0').split('.').map(Number).reduce((a, n, i) => a + n / 100 ** i, 0);
// Only iPhones and iPads: a watch or a TV is not what anyone builds here, and idb drives neither well.
export function parseDevices(json) {
  const all = typeof json === 'string' ? JSON.parse(json) : json;
  const out = [];
  for (const [rt, list] of Object.entries(all?.devices || {})) {
    const runtime = runtimeName(rt);
    if (!/^iOS\b/.test(runtime)) continue;
    for (const d of list || []) {
      if (d.isAvailable === false) continue;
      out.push({ udid: d.udid, name: d.name, state: d.state, booted: d.state === 'Booted', runtime, label: `${d.name} · ${runtime}` });
    }
  }
  // Booted first, then the newest iOS: an "iPhone 16 Pro" on 18.2 and on 17.5 both exist, and the newer is meant.
  return out.sort((a, b) => (b.booted - a.booted) || (runtimeVersion(b.runtime) - runtimeVersion(a.runtime)) || a.name.localeCompare(b.name));
}
export async function devices() { return parseDevices(await simctl(['list', 'devices', '--json'], { timeout: 20000 })); }
export async function status() {
  if (!isMac()) return { available: false };
  if (!available()) return { available: false, mac: true, message: NO_XCODE };
  return { available: true, devices: await devices(), input: hasInput(), ...(hasInput() ? {} : { message: NO_IDB }) };
}
const find = (list, want) => list.find((d) => d.udid === want) || list.find((d) => d.name === want) || list.find((d) => d.name.toLowerCase() === String(want).toLowerCase());
// Boots a simulator and waits for iOS to be up; Simulator.app opens so it has a window on the Mac too.
export async function boot({ udid, name } = {}, { timeoutMs = 240000 } = {}) {
  const list = await devices();
  const d = find(list, udid || name);
  if (!d) throw new Error(`No simulator called "${udid || name}". There are: ${[...new Set(list.map((x) => x.name))].join(', ') || 'none - add one in Xcode\'s Devices and Simulators window'}.`);
  if (d.booted) return d;
  // "Unable to boot device in current state: Booted" is a race with someone else's boot, not a failure.
  await simctl(['boot', d.udid], { timeout: 120000 }).catch((e) => { if (!/current state: Booted/i.test(e.message)) throw e; });
  if (process.platform === 'darwin') { const c = spawn('open', ['-a', 'Simulator', '--args', '-CurrentDeviceUDID', d.udid], { detached: true, stdio: 'ignore' }); c.on('error', () => {}); c.unref(); }
  await simctl(['bootstatus', d.udid, '-b'], { timeout: timeoutMs }).catch((e) => { throw new Error(`"${d.name}" did not finish starting: ${e.message}`); });
  return find(await devices(), d.udid) || { ...d, booted: true, state: 'Booted' };
}
export const shutdown = (udid) => simctl(['shutdown', udid]);
export async function pick(want) {
  const list = (await devices()).filter((d) => d.booted);
  if (want) { const d = find(list, want); if (!d) throw new Error(`No booted simulator "${want}". Booted: ${list.map((x) => x.label).join(', ') || 'none'}.`); return d; }
  if (!list.length) throw new Error('No simulator is booted. Boot one first (action "attach" with a name; "list" shows them).');
  return list[0];
}

// ---------- pictures ----------
// simctl writes the PNG to stdout when the file is "-"; an Xcode that does not is answered with a
// temporary file instead, and remembered.
let stdoutOk = true;
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export async function capturePNG(udid) {
  if (stdoutOk) {
    const out = await simctl(['io', udid, 'screenshot', '--type=png', '-'], { buffer: true, timeout: 15000 }).catch(() => null);
    if (out && out.subarray(0, 8).equals(PNG_SIG)) return out;
    stdoutOk = false;
  }
  const file = path.join(os.tmpdir(), `ca-sim-${process.pid}-${Date.now()}.png`);
  try { await simctl(['io', udid, 'screenshot', '--type=png', file], { timeout: 15000 }); return fs.readFileSync(file); }
  finally { fs.rm(file, { force: true }, () => {}); }
}
export function pngSize(buf) {
  if (!buf || buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIG)) throw new Error('The simulator sent a picture this cannot read.');
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}
// To RGBA, which Android's scaler takes. 8 or 16 bits, grey, RGB or RGBA, not interlaced: what
// simctl writes. Rows are filtered one of five ways; undoing that is the whole decoder.
export function decodePNG(buf) {
  const { w, h } = pngSize(buf);
  let off = 8, depth = 8, ctype = 6, interlace = 0; const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off), type = buf.toString('latin1', off + 4, off + 8), data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') { depth = data[8]; ctype = data[9]; interlace = data[12]; }
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  const ch = { 0: 1, 2: 3, 4: 2, 6: 4 }[ctype];
  if (!ch || (depth !== 8 && depth !== 16) || interlace) throw new Error('The simulator sent a picture this cannot read.');
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bpp = ch * depth / 8, stride = w * bpp, cur = Buffer.alloc(stride), prev = Buffer.alloc(stride), out = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      let p = 0;
      if (f === 1) p = a; else if (f === 2) p = b; else if (f === 3) p = (a + b) >> 1;
      else if (f === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      cur[i] = (row[i] + p) & 0xff;
    }
    const step = depth / 8;
    for (let x = 0; x < w; x++) {
      const s = x * bpp, o = (y * w + x) * 4;
      if (ch >= 3) { out[o] = cur[s]; out[o + 1] = cur[s + step]; out[o + 2] = cur[s + 2 * step]; }
      else out[o] = out[o + 1] = out[o + 2] = cur[s];
      out[o + 3] = 255;
    }
    cur.copy(prev);
  }
  return { w, h, data: out };
}
export async function screenshot(udid, { maxW = 540, maxH = 1200 } = {}) {
  const img = decodePNG(await capturePNG(udid));
  const small = scaleRGBA(img, maxW, maxH);
  return { png: encodePNG(small), w: small.w, h: small.h, sw: img.w, sh: img.h, scale: small.scale };
}

// ---------- pixels and points ----------
// Screen widths in points of the iPhones and iPads simctl ships. A device's pixel width divided by
// its scale is one of these; when idb cannot say the scale, the one that lands on a known width wins.
const POINT_WIDTHS = [320, 375, 390, 393, 402, 414, 428, 430, 440, 744, 768, 810, 820, 834, 1024, 1032];
export function scaleForWidth(px) {
  for (const s of [3, 2, 1]) if (POINT_WIDTHS.some((p) => Math.abs(px / s - p) < 1)) return s;
  return px >= 1000 ? 3 : 2;
}
// idb's describe says the screen in pixels and in points, or as a density.
export function scaleFromDescribe(json) {
  try {
    const d = (typeof json === 'string' ? JSON.parse(json.trim().split('\n').pop()) : json)?.screen_dimensions;
    if (d?.width && d?.width_points) return d.width / d.width_points;
    if (d?.density) return Number(d.density);
  } catch {}
  return null;
}
// A point of a picture to the point iOS means: the picture is the screen shrunk by `picture`
// (1 for a full-size frame), and the screen is `screen` pixels to the point (3 on most iPhones).
export function toPoints(x, y, { picture = 1, screen = 3 } = {}) {
  return [Math.round(x / (picture || 1) / (screen || 1)), Math.round(y / (picture || 1) / (screen || 1))];
}
const scales = new Map(); // udid -> pixels per point
export async function screenScale(udid, pixelWidth) {
  if (scales.has(udid)) return scales.get(udid);
  let s = null;
  if (hasInput()) s = scaleFromDescribe(await idb(['describe', '--udid', udid, '--json'], { timeout: 15000 }).catch(() => ''));
  if (!s || !isFinite(s)) s = scaleForWidth(pixelWidth || (await screenshotSize(udid)));
  scales.set(udid, s);
  return s;
}
const screenshotSize = async (udid) => pngSize(await capturePNG(udid)).w;

// ---------- input: idb, in points ----------
// Keyboard HID usages (USB HID page 7), which is what `idb ui key` takes.
const HID = { enter: 40, return: 40, escape: 41, esc: 41, backspace: 42, del: 42, tab: 43, space: 44, forward_del: 76, delete: 76, home_key: 74, move_home: 74, page_up: 75, move_end: 77, end: 77, page_down: 78, right: 79, left: 80, down: 81, up: 82 };
export function hidOf(name) {
  const n = String(name).trim().toLowerCase().replace(/[\s-]/g, '_');
  if (/^\d{2,}$/.test(n)) return Number(n);
  if (HID[n] !== undefined) return HID[n];
  if (/^[a-z]$/.test(n)) return 4 + n.charCodeAt(0) - 97;
  if (/^[1-9]$/.test(n)) return 29 + Number(n);
  if (n === '0') return 39;
  throw new Error(`Unknown key "${name}". Use enter, backspace, tab, escape, space, up, down, left, right, or a HID usage number; home, lock and siri are buttons.`);
}
// The hardware buttons idb presses. "power" is what Android calls the one on the side.
const BUTTONS = { home: 'HOME', lock: 'LOCK', power: 'LOCK', side: 'SIDE_BUTTON', side_button: 'SIDE_BUTTON', siri: 'SIRI', apple_pay: 'APPLE_PAY' };
export function buttonOf(name) {
  const b = BUTTONS[String(name).trim().toLowerCase().replace(/[\s-]/g, '_')];
  if (!b) throw new Error(`Unknown button "${name}". Use home, lock, side_button, siri or apple_pay.`);
  return b;
}
export const tapArgs = (udid, x, y, holdS) => ['ui', 'tap', String(Math.round(x)), String(Math.round(y)), ...(holdS ? ['--duration', String(holdS)] : []), '--udid', udid];
export const swipeArgs = (udid, x1, y1, x2, y2, s = 0.3) => ['ui', 'swipe', ...[x1, y1, x2, y2].map((n) => String(Math.round(n))), '--duration', String(Math.max(0.05, Math.round(s * 100) / 100)), '--udid', udid];
export const textArgs = (udid, t) => ['ui', 'text', String(t), '--udid', udid];
export const buttonArgs = (udid, name) => ['ui', 'button', buttonOf(name), '--udid', udid];
export const keyArgs = (udid, name) => ['ui', 'key', String(hidOf(name)), '--udid', udid];
export const tap = (udid, x, y, holdS) => idb(tapArgs(udid, x, y, holdS));
export const swipe = (udid, x1, y1, x2, y2, s) => idb(swipeArgs(udid, x1, y1, x2, y2, s));
export const typeText = (udid, t) => idb(textArgs(udid, t));
export const button = (udid, name) => idb(buttonArgs(udid, name));
export const key = (udid, name) => idb(keyArgs(udid, name));

// ---------- apps ----------
// What `xcodebuild` leaves is a folder of build products; the .app is somewhere under it.
export function findApp(p) {
  const abs = path.resolve(String(p || ''));
  if (!fs.existsSync(abs)) throw new Error(`Nothing at ${abs}.`);
  if (/\.app\/?$/i.test(abs) || !fs.statSync(abs).isDirectory()) return abs;
  const hits = [];
  const walk = (dir, depth) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { if (!e.isDirectory()) continue; const f = path.join(dir, e.name); if (/\.app$/i.test(e.name)) hits.push(f); else if (depth < 4) walk(f, depth + 1); } };
  walk(abs, 0);
  const sim = hits.filter((h) => /iphonesimulator/i.test(h));
  const pickFrom = sim.length ? sim : hits;
  if (!pickFrom.length) throw new Error(`No .app under ${abs}. Build for a simulator first (xcodebuild -sdk iphonesimulator).`);
  if (pickFrom.length > 1) throw new Error(`More than one .app under ${abs}: ${pickFrom.map((h) => path.relative(abs, h)).join(', ')}. Name one.`);
  return pickFrom[0];
}
// The bundle id, to say how to launch what was installed. Info.plist is binary in a built app; plutil reads both.
async function bundleId(app) {
  if (process.platform !== 'darwin') return '';
  return new Promise((r) => execFile('plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', path.join(app, 'Info.plist')], { timeout: 5000 }, (e, out) => r(e ? '' : String(out).trim())));
}
export async function install(udid, p) { const app = findApp(p); await simctl(['install', udid, app], { timeout: 300000 }); return { app, bundleId: await bundleId(app) }; }
export const launch = (udid, id) => simctl(['launch', udid, id], { timeout: 60000 });
export const openUrl = (udid, url) => simctl(['openurl', udid, url], { timeout: 30000 });

// ---------- the pane ----------
// Frames as fast as simctl takes them, at most five a second: each is a process and a full-size
// PNG, and a simulator that sits still is not re-sent.
export function handleUpgrade(req, socket, head, { udid }) {
  const v = { size: null, dev: null, paused: false, down: null, w: 0, h: 0, scale: 3, input: hasInput() };
  const ws = serveSocket(req, socket, head, { onMessage: (m) => onInput(v, ws, m), onClose: () => {} });
  if (!available()) return ws.end({ t: 'error', text: isMac() ? NO_XCODE : 'The iOS Simulator runs only on a Mac.' });
  (async () => {
    try { v.dev = await pick(udid); } catch (e) { return ws.end({ t: 'error', text: e.message }); }
    ws.send({ t: 'device', udid: v.dev.udid, name: v.dev.name, label: v.dev.label, input: v.input, ...(v.input ? {} : { text: NO_IDB }) });
    let last = '';
    while (ws.open) {
      if (!v.size || v.paused) { await new Promise((r) => setTimeout(r, 200)); continue; }
      const t0 = Date.now();
      try {
        const png = await capturePNG(v.dev.udid);
        const { w, h } = pngSize(png);
        if (w !== v.w || h !== v.h) { v.w = w; v.h = h; v.scale = await screenScale(v.dev.udid, w); ws.send({ t: 'size', w, h }); last = ''; }
        let fp = png.length; for (let i = 0; i < png.length; i += 997) fp = (fp * 31 + png[i]) | 0;
        const k = fp + ':' + v.size.pw + 'x' + v.size.ph;
        if (k !== last && ws.backlog < 512 * 1024) { last = k; ws.frame(encodePNG(scaleRGBA(decodePNG(png), Math.max(160, v.size.pw || 540), Math.max(240, v.size.ph || 1200)))); }
      } catch (e) { ws.send({ t: 'note', text: e.message }); await new Promise((r) => setTimeout(r, 1500)); }
      await new Promise((r) => setTimeout(r, Math.max(50, 200 - (Date.now() - t0))));
    }
  })();
}
// The same messages the Android pane sends, in the screen's pixels; idb is given points.
async function onInput(v, ws, m) {
  if (m.t === 'size') { v.size = { pw: +m.pw || 0, ph: +m.ph || 0 }; v.paused = false; return; }
  if (m.t === 'pause') { v.paused = true; return; }
  if (!v.dev) return;
  // Without idb the pane already says how to get it, above the picture; a note per click would say it again.
  if (!v.input) return;
  const u = v.dev.udid, note = (e) => ws.send({ t: 'note', text: e.message });
  const clamp = (x, max) => Math.max(0, Math.min(max - 1, Math.round(+x || 0)));
  const pt = (x, y) => toPoints(x, y, { screen: v.scale });
  switch (m.t) {
    // A press and a lift: close together and quick is a tap, held still a long press, anything else a swipe.
    case 'mouse':
      if (m.type === 'down') v.down = { x: clamp(m.x, v.w), y: clamp(m.y, v.h), at: Date.now() };
      else if (m.type === 'up' && v.down) {
        const d = v.down; v.down = null;
        const x = clamp(m.x, v.w), y = clamp(m.y, v.h), ms = Date.now() - d.at;
        const [px, py] = pt(d.x, d.y);
        if (Math.hypot(x - d.x, y - d.y) < 6 * v.scale) await tap(u, px, py, ms > 500 ? Math.min(5, ms / 1000) : 0).catch(note);
        else await swipe(u, px, py, ...pt(x, y), Math.max(0.08, Math.min(2, ms / 1000))).catch(note);
      }
      break;
    case 'wheel': {
      const x = clamp(m.x, v.w), y = clamp(m.y, v.h), dy = Math.max(-v.h / 2, Math.min(v.h / 2, -(+m.dy || 0) * 3));
      if (Math.abs(dy) > 4) await swipe(u, ...pt(x, y), ...pt(x, clamp(y + dy, v.h)), 0.15).catch(note);
      break;
    }
    case 'text': if (m.text) await typeText(u, m.text).catch(note); break;
    case 'key': {
      if (m.type !== 'down') break;
      if (m.text && !m.ctrl && !m.alt && !m.meta) { await typeText(u, m.text).catch(note); break; }
      const name = { Enter: 'enter', Backspace: 'backspace', Delete: 'forward_del', Tab: 'tab', Escape: 'escape', ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', PageUp: 'page_up', PageDown: 'page_down' }[m.key];
      if (name) await key(u, name).catch(note);
      break;
    }
    case 'special': if (BUTTONS[m.name]) await button(u, m.name).catch(note); break;
  }
}
