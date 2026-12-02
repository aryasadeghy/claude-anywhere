// Facebook's idb, as far as lib/ios-sim.mjs uses it: every call is appended to FAKE_SIM_DIR/idb.log
// for the test to read, and `describe` says an iPhone 16 Pro's screen.
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
fs.appendFileSync(path.join(process.env.FAKE_SIM_DIR, 'idb.log'), JSON.stringify(args) + '\n');
if (args[0] === 'describe') process.stdout.write(JSON.stringify({ udid: args[args.indexOf('--udid') + 1], name: 'iPhone 16 Pro', screen_dimensions: { width: 1206, height: 2622, density: 3.0, width_points: 402, height_points: 874 } }) + '\n');
