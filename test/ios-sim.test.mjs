// The iOS Simulator, without a Mac: lib/ios-sim.mjs against test/fixtures/fake-xcrun.mjs and
// fake-idb.mjs, which answer as `xcrun simctl` and idb do and write down what they were asked.
// What only a real Mac can show - that simctl and idb really take these arguments - is left to one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import * as sim from '../lib/ios-sim.mjs';
import { encodePNG } from '../lib/android.mjs';
import { appPrompt } from '../lib/app-prompt.mjs';

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-ios-sim-'));
const ENV = ['CLAUDE_ANYWHERE_FAKE_DARWIN', 'CLAUDE_ANYWHERE_XCRUN', 'CLAUDE_ANYWHERE_IDB', 'FAKE_SIM_DIR', 'FAKE_SIM_NO_STDOUT'];
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const fakes = (extra = {}) => { for (const k of ENV) delete process.env[k]; Object.assign(process.env, { CLAUDE_ANYWHERE_FAKE_DARWIN: '1', CLAUDE_ANYWHERE_XCRUN: path.join(FIX, 'fake-xcrun.mjs'), CLAUDE_ANYWHERE_IDB: path.join(FIX, 'fake-idb.mjs'), FAKE_SIM_DIR: dir }, extra); };
const log = (name) => { try { return fs.readFileSync(path.join(dir, name + '.log'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const clear = (name) => fs.rmSync(path.join(dir, name + '.log'), { force: true });
const U = '11111111-AAAA-4000-8000-000000000001';
test.after(() => { for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } fs.rmSync(dir, { recursive: true, force: true }); });

test('off a Mac it is simply not there, and runs nothing', async () => {
  assert.equal(sim.isMac({}, 'linux'), false);
  assert.equal(sim.isMac({}, 'win32'), false);
  assert.equal(sim.isMac({}, 'darwin'), true);
  assert.equal(sim.isMac({ CLAUDE_ANYWHERE_FAKE_DARWIN: '1' }, 'win32'), true);
  if (process.platform === 'darwin') return;
  for (const k of ENV) delete process.env[k];
  // Even with the binaries pointed somewhere: without a Mac (or the override) nothing is looked at.
  process.env.CLAUDE_ANYWHERE_XCRUN = path.join(FIX, 'fake-xcrun.mjs');
  assert.equal(sim.available(), false);
  assert.deepEqual(await sim.status(), { available: false });
  assert.throws(() => sim.simctl(['list']), /only on a Mac/);
});

test('lists iPhones and iPads by name and iOS version, newest and booted first', async () => {
  fakes();
  assert.equal(sim.available(), true);
  const s = await sim.status();
  assert.equal(s.available, true);
  assert.equal(s.input, true);
  assert.deepEqual(s.devices.map((d) => d.label), ['iPad Air 11-inch (M2) · iOS 18.2', 'iPhone 16 Pro · iOS 18.2', 'iPhone 16 Pro · iOS 17.5']);
  assert.ok(!s.devices.some((d) => /Watch|Old/.test(d.name)), 'no watch, nothing unavailable');
  assert.equal(sim.runtimeName('com.apple.CoreSimulator.SimRuntime.iOS-18-2'), 'iOS 18.2');
  await assert.rejects(sim.pick(), /No simulator is booted/);
});

test('boots by name (the newest iOS) or udid, and waits for it', async () => {
  fakes(); clear('xcrun');
  const d = await sim.boot({ name: 'iPhone 16 Pro' });
  assert.equal(d.udid, U);
  assert.equal(d.booted, true);
  const calls = log('xcrun').map((a) => a.slice(1, 3).join(' '));
  assert.ok(calls.includes('boot ' + U) && calls.includes('bootstatus ' + U), calls.join(' | '));
  assert.deepEqual(log('xcrun').find((a) => a[1] === 'bootstatus'), ['simctl', 'bootstatus', U, '-b']);
  // Booted already: nothing is booted twice.
  clear('xcrun');
  assert.equal((await sim.boot({ udid: U })).udid, U);
  assert.ok(!log('xcrun').some((a) => a[1] === 'boot'));
  await assert.rejects(sim.boot({ name: 'iPhone 99' }), /No simulator called "iPhone 99"\. There are: /);
  assert.equal((await sim.pick()).udid, U);
  assert.equal((await sim.pick('iPhone 16 Pro')).udid, U);
});

test('a screenshot is simctl\'s PNG from stdout, decoded and scaled down', async () => {
  fakes(); clear('xcrun');
  const png = await sim.capturePNG(U);
  assert.deepEqual(sim.pngSize(png), { w: 1206, h: 2622 });
  assert.deepEqual(log('xcrun')[0], ['simctl', 'io', U, 'screenshot', '--type=png', '-']);
  const r = await sim.screenshot(U, { maxW: 540, maxH: 1200 });
  assert.equal(r.sw, 1206); assert.equal(r.sh, 2622);
  assert.ok(r.w <= 540 && r.h <= 1200, r.w + 'x' + r.h);
  assert.deepEqual(sim.pngSize(r.png), { w: r.w, h: r.h });
  // The orange button at points (200, 440) is orange in the small picture too.
  const img = sim.decodePNG(r.png), x = Math.round(600 * r.scale), y = Math.round(1320 * r.scale), o = (y * img.w + x) * 4;
  assert.deepEqual([...img.data.subarray(o, o + 3)], [217, 119, 87]);
});

test('the PNG decoder undoes all five row filters, RGB and RGBA', () => {
  const w = 7, h = 5;
  for (const ch of [3, 4]) {
    const px = Buffer.from(Array.from({ length: w * h * ch }, (_, i) => (i * 37 + (i >> 3) * 11) & 0xff));
    const rows = [];
    for (let y = 0; y < h; y++) {
      const f = y % 5, row = px.subarray(y * w * ch, (y + 1) * w * ch), up = y ? px.subarray((y - 1) * w * ch, y * w * ch) : Buffer.alloc(w * ch), out = Buffer.alloc(w * ch);
      for (let i = 0; i < w * ch; i++) {
        const a = i >= ch ? row[i - ch] : 0, b = up[i], c = i >= ch ? up[i - ch] : 0;
        const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c);
        const p = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f];
        out[i] = (row[i] - p) & 0xff;
      }
      rows.push(Buffer.from([f]), out);
    }
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = ch === 4 ? 6 : 2;
    // A real PNG's chunk layout, CRCs left zero: the decoder does not check them.
    const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); return Buffer.concat([l, Buffer.from(t), d, Buffer.alloc(4)]); };
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
    const img = sim.decodePNG(png);
    for (let i = 0; i < w * h; i++) assert.deepEqual([...img.data.subarray(i * 4, i * 4 + 3)], [...px.subarray(i * ch, i * ch + 3)], `pixel ${i}, ${ch} channels`);
  }
  // And Android's encoder, which the stream uses, round-trips.
  const rgb = Buffer.from(Array.from({ length: 4 * 3 * 3 }, (_, i) => i * 7));
  const back = sim.decodePNG(encodePNG({ w: 4, h: 3, rgb }));
  assert.deepEqual([...back.data.subarray(4, 7)], [...rgb.subarray(3, 6)]);
});

test('pixels to points: the picture\'s shrink, then the screen\'s scale', async () => {
  assert.deepEqual(sim.toPoints(603, 1311, { screen: 3 }), [201, 437]);
  // A 540-wide picture of a 1206-wide screen at 3x: its middle is the screen's middle, 201 points.
  assert.deepEqual(sim.toPoints(270, 587, { picture: 540 / 1206, screen: 3 }), [201, 437]);
  assert.deepEqual(sim.toPoints(100, 100, { screen: 2 }), [50, 50]);
  assert.equal(sim.scaleForWidth(1206), 3); // iPhone 16 Pro, 402 pt
  assert.equal(sim.scaleForWidth(1179), 3); // iPhone 15, 393 pt
  assert.equal(sim.scaleForWidth(750), 2); // iPhone SE, 375 pt
  assert.equal(sim.scaleForWidth(1640), 2); // iPad Air, 820 pt
  assert.equal(sim.scaleForWidth(2064), 2); // iPad Pro 13", 1032 pt
  assert.equal(sim.scaleFromDescribe('{"screen_dimensions":{"width":1206,"height":2622,"density":3.0,"width_points":402,"height_points":874}}'), 3);
  assert.equal(sim.scaleFromDescribe({ screen_dimensions: { density: 2 } }), 2);
  assert.equal(sim.scaleFromDescribe('not json'), null);
  fakes(); clear('idb');
  assert.equal(await sim.screenScale(U, 1206), 3);
  assert.deepEqual(log('idb')[0], ['describe', '--udid', U, '--json']);
});

test('taps, swipes, text, keys and buttons are idb command lines, in points', async () => {
  fakes(); clear('idb');
  await sim.tap(U, 201, 437);
  await sim.tap(U, 10, 20, 1.2);
  await sim.swipe(U, 200, 700, 200, 200, 0.3);
  await sim.typeText(U, 'hello world');
  await sim.button(U, 'home');
  await sim.button(U, 'power');
  await sim.key(U, 'enter');
  assert.deepEqual(log('idb'), [
    ['ui', 'tap', '201', '437', '--udid', U],
    ['ui', 'tap', '10', '20', '--duration', '1.2', '--udid', U],
    ['ui', 'swipe', '200', '700', '200', '200', '--duration', '0.3', '--udid', U],
    ['ui', 'text', 'hello world', '--udid', U],
    ['ui', 'button', 'HOME', '--udid', U],
    ['ui', 'button', 'LOCK', '--udid', U],
    ['ui', 'key', '40', '--udid', U],
  ]);
  assert.equal(sim.hidOf('backspace'), 42);
  assert.equal(sim.hidOf('a'), 4);
  assert.equal(sim.hidOf('1'), 30);
  assert.equal(sim.hidOf('0'), 39);
  assert.equal(sim.hidOf('up'), 82);
  assert.throws(() => sim.hidOf('hyper'), /Unknown key/);
  assert.equal(sim.buttonOf('side button'), 'SIDE_BUTTON');
  assert.throws(() => sim.buttonOf('volume'), /Unknown button/);
});

test('without idb it says how to get it, and only input stops working', async () => {
  fakes({ CLAUDE_ANYWHERE_IDB: path.join(dir, 'no-such-idb') });
  const s = await sim.status();
  assert.equal(s.available, true);
  assert.equal(s.input, false);
  assert.equal(s.message, 'To tap and type in the simulator from here, install idb: `brew install facebook/fb/idb-companion` and `pip3 install fb-idb`.');
  await assert.rejects(sim.tap(U, 1, 1), /brew install facebook\/fb\/idb-companion/);
  assert.ok((await sim.screenshot(U)).png.length > 100, 'pictures still come');
});

test('install takes a .app or the build folder around it; launch and open_url go to simctl', async () => {
  fakes(); clear('xcrun');
  const build = path.join(dir, 'build');
  const app = path.join(build, 'Build', 'Products', 'Debug-iphonesimulator', 'Hello.app');
  fs.mkdirSync(app, { recursive: true });
  fs.mkdirSync(path.join(build, 'Build', 'Products', 'Debug-iphoneos', 'Hello.app'), { recursive: true });
  assert.equal(sim.findApp(build), app, 'the simulator build, not the device one');
  assert.equal(sim.findApp(app), app);
  assert.throws(() => sim.findApp(path.join(dir, 'nope')), /Nothing at/);
  assert.equal((await sim.install(U, build)).app, app);
  await sim.launch(U, 'com.example.Hello');
  await sim.openUrl(U, 'myapp://hello');
  assert.deepEqual(log('xcrun').map((a) => a.slice(1)), [['install', U, app], ['launch', U, 'com.example.Hello'], ['openurl', U, 'myapp://hello']]);
});

test('an Xcode whose screenshot cannot write to stdout gets a temporary file, removed after', async () => {
  fakes({ FAKE_SIM_NO_STDOUT: '1' }); clear('xcrun');
  const png = await sim.capturePNG(U);
  assert.deepEqual(sim.pngSize(png), { w: 1206, h: 2622 });
  const file = log('xcrun').map((a) => a[a.length - 1]).find((f) => f !== '-');
  assert.ok(file && file.endsWith('.png'), JSON.stringify(log('xcrun')));
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(!fs.existsSync(file), 'the temporary file is gone');
});

test('Claude is told about ios_simulator only when it has it', () => {
  assert.ok(!/ios_simulator/.test(appPrompt({ tools: ['android_control'] })));
  assert.match(appPrompt({ tools: ['ios_simulator'] }), /mcp__claude-anywhere__ios_simulator`? drives an iOS Simulator on this Mac/);
});
