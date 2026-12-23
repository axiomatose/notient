/**
 * Component: the Android build (Exact 3)
 * Documentation: documentation/frontend/exact3-data.md
 *
 * usage: node scripts/build-android.mjs <out.apk> [--id <application id>] [--name <name>] [--server <address>] [--quick] [--check]
 *        needs EXACT_ROOT, ANDROID_HOME, JDK 17, Android Studio's Kotlin, Exact's TypeScript tools and `exact` on the PATH
 *
 * Builds from a copy of the app (android-source.mjs makes it one that Android takes), signed with this computer's test key.
 * `--id` and `--name` make a test app that sits beside the real one. A `--server` that is plain http, for a test server on
 * this computer (`adb reverse`), is allowed in that build only. `--quick` leaves out the optimising. The builder's own default
 * (`--profile web`) makes an app whose JavaScript engine crashes at launch.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flags = ['--id', '--name', '--server'];
const value = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : '');
const [id, name, server] = flags.map(value);
const out = resolve(args.find((a, i) => !a.startsWith('--') && !flags.includes(args[i - 1])) ?? join(app, 'dist-android/notient.apk'));

// The folder's name becomes part of the build's own names, so it stays the same from one build to the next.
const work = join(mkdtempSync(join(tmpdir(), 'notient-android-')), 'notient');
mkdirSync(work);
const parts = ['app.contract', 'app.forma', 'app.json', 'app.ts', '.env', 'data', 'modules/notient', 'assets', 'package.json', 'tsconfig.json'];
try {
  for (const p of parts) if (existsSync(join(app, p))) cpSync(join(app, p), join(work, p), { recursive: true });
  execFileSync(process.execPath, [join(app, 'scripts/android-source.mjs'), work], { stdio: 'inherit' });
  if (server) writeFileSync(join(work, '.env'), `API_BASE_URL=${server}\n`); // a test build never meets the real one
  const file = join(work, 'app.json');
  const manifest = JSON.parse(readFileSync(file, 'utf8'));
  if (id) {
    manifest.id = manifest.app.id = id;
    manifest.host.android.applicationId = id;
  }
  if (name) manifest.name = manifest.short_name = manifest.app.name = name;
  manifest.orientation = 'any'; // a tablet on its side gets the desktop's layout
  writeFileSync(file, JSON.stringify(manifest, null, 2));
  if (args.includes('--check')) execFileSync('exact', ['check', 'android', 'app.contract'], { cwd: work, stdio: 'inherit' });
  else {
    mkdirSync(dirname(out), { recursive: true });
    const root = process.env.EXACT_ROOT;
    // From Exact's folder, so rustup takes the Rust version Exact pins.
    execFileSync('sh', [join(root, 'android/hybrid/build.sh'), work, '--out', out, '--core', '--profile', args.includes('--quick') ? 'host-dev' : 'release', ...(server.startsWith('http://') ? ['--allow-cleartext'] : [])], { cwd: root, stdio: 'inherit' });
    console.log(out);
  }
} finally {
  rmSync(dirname(work), { recursive: true, force: true });
}
