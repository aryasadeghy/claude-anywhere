// `xcrun simctl`, as far as lib/ios-sim.mjs uses it, for machines without a Mac: the simulators
// live in FAKE_SIM_DIR/state.json, every call is appended to FAKE_SIM_DIR/xcrun.log, and the screen
// is an iPhone 16 Pro's 1206×2622 with an orange button at points (100, 400)-(300, 480).
// FAKE_SIM_NO_STDOUT=1 answers as an Xcode whose screenshot cannot write to stdout.
import fs from 'node:fs';
import path from 'node:path';
import { encodePNG } from '../../lib/android.mjs';

const dir = process.env.FAKE_SIM_DIR;
const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'xcrun.log'), JSON.stringify(args) + '\n');
const stateFile = path.join(dir, 'state.json');
const RT = 'com.apple.CoreSimulator.SimRuntime.';
const initial = {
  [RT + 'iOS-18-2']: [
    { udid: '11111111-AAAA-4000-8000-000000000001', name: 'iPhone 16 Pro', state: 'Shutdown', isAvailable: true, deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-16-Pro' },
    { udid: '11111111-AAAA-4000-8000-000000000002', name: 'iPad Air 11-inch (M2)', state: 'Shutdown', isAvailable: true },
    { udid: '11111111-AAAA-4000-8000-000000000003', name: 'iPhone Old', state: 'Shutdown', isAvailable: false },
  ],
  [RT + 'iOS-17-5']: [{ udid: '11111111-AAAA-4000-8000-000000000004', name: 'iPhone 16 Pro', state: 'Shutdown', isAvailable: true }],
  [RT + 'watchOS-11-2']: [{ udid: '11111111-AAAA-4000-8000-000000000005', name: 'Apple Watch Series 10 (46mm)', state: 'Booted', isAvailable: true }],
};
const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : initial;
const save = () => fs.writeFileSync(stateFile, JSON.stringify(state));
const all = () => Object.values(state).flat();
const dev = (u) => all().find((d) => d.udid === u);
const fail = (msg, code = 1) => { process.stderr.write(msg + '\n'); process.exit(code); };

function screenPng() {
  const file = path.join(dir, 'screen.png');
  if (fs.existsSync(file)) return fs.readFileSync(file);
  const w = 1206, h = 2622, rgb = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 3;
    let c = [24, 28 + Math.round(40 * y / h), 60 + Math.round(80 * y / h)];
    if (y < 150) c = [245, 245, 247];
    if (x >= 300 && x < 900 && y >= 1200 && y < 1440) c = [217, 119, 87];
    rgb[o] = c[0]; rgb[o + 1] = c[1]; rgb[o + 2] = c[2];
  }
  const png = encodePNG({ w, h, rgb });
  fs.writeFileSync(file, png);
  return png;
}

if (args[0] !== 'simctl') fail('xcrun: only simctl here');
const [cmd, ...rest] = args.slice(1);
switch (cmd) {
  case 'list': process.stdout.write(JSON.stringify({ devices: state }, null, 2)); break;
  case 'boot': { const d = dev(rest[0]); if (!d) fail('Invalid device: ' + rest[0]); if (d.state === 'Booted') fail('Unable to boot device in current state: Booted', 149); d.state = 'Booted'; save(); break; }
  case 'bootstatus': if (!dev(rest[0])) fail('Invalid device'); break;
  case 'shutdown': { const d = dev(rest[0]); if (d) { d.state = 'Shutdown'; save(); } break; }
  case 'io': {
    const d = dev(rest[0]); if (!d || d.state !== 'Booted') fail('Unable to take screenshot: device is not booted');
    const out = rest[rest.length - 1];
    if (out === '-') { if (process.env.FAKE_SIM_NO_STDOUT === '1') fail('Error: file path "-" is not supported'); process.stdout.write(screenPng()); }
    else fs.writeFileSync(out, screenPng());
    break;
  }
  case 'install': case 'launch': case 'openurl': if (!dev(rest[0]) || dev(rest[0]).state !== 'Booted') fail('device is not booted'); if (cmd === 'launch') process.stdout.write(rest[1] + ': 4242\n'); break;
  default: fail('simctl: unknown subcommand ' + cmd);
}
