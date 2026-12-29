/**
 * Component: the Android build (Exact 3)
 * Documentation: documentation/frontend/exact3-data.md
 *
 * usage: node scripts/build-android.mjs <out.apk> [--id <application id>] [--name <name>] [--build <number>] [--server <address>] [--quick] [--check]
 *        needs EXACT_ROOT, ANDROID_HOME, JDK 17, Android Studio's Kotlin, Exact's TypeScript tools and `exact` on the PATH
 *
 * Builds from a copy of the app (android-source.mjs makes it one that Android takes), signed with this computer's test key.
 * Exact makes an icon of one flat picture; ours has layers and takes the phone's theme colours, so it goes in once Exact has
 * checked its own build (`dress`), and so do the page other apps share to and the widget (android-widget). An update needs the same or a higher `--build` than the app it replaces.
 * `--id` and `--name` make a test app that sits beside the real one. A `--server` that is plain http, for a test server on
 * this computer (`adb reverse`), is allowed in that build only. `--quick` leaves out the optimising. The builder's own default
 * (`--profile web`) makes an app whose JavaScript engine crashes at launch.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flags = ['--id', '--name', '--server', '--build'];
const value = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : '');
const [id, name, server, build] = flags.map(value);
const number = Number(build) || 1;
const out = resolve(args.find((a, i) => !a.startsWith('--') && !flags.includes(args[i - 1])) ?? join(app, 'dist-android/notient.apk'));

// The folder's name becomes part of the build's own names, so it stays the same from one build to the next.
const work = join(mkdtempSync(join(tmpdir(), 'notient-android-')), 'notient');
mkdirSync(work);
const parts = ['app.contract', 'app.forma', 'app.json', 'app.ts', '.env', 'data', 'modules/notient', 'assets', 'package.json', 'tsconfig.json'];

/**
 * The Android SDK as it is, but with an `aapt2` that, when it links the app, links it once more beside that with the icon.
 * Exact's own check refuses resources it does not know, so its build stays as it is until it has passed.
 */
function sdkThatKeeps(kept) {
  const sdk = process.env.ANDROID_HOME;
  const ours = join(dirname(work), 'sdk');
  const newest = readdirSync(join(sdk, 'build-tools')).filter((v) => !v.startsWith('.')).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
  const tools = join(sdk, 'build-tools', newest);
  const added = ['android-icon', 'android-widget'].map((name) => {
    const zip = join(dirname(work), `${name}.zip`);
    execFileSync(join(tools, 'aapt2'), ['compile', '--dir', join(app, 'scripts', name), '-o', zip]);
    return zip;
  });
  const mine = join(ours, 'build-tools', newest);
  mkdirSync(mine, { recursive: true });
  for (const f of readdirSync(sdk)) if (f !== 'build-tools') symlinkSync(join(sdk, f), join(ours, f));
  for (const f of readdirSync(tools)) if (f !== 'aapt2') symlinkSync(join(tools, f), join(mine, f));
  // Where other apps share to Notient (ShareActivity.kt): Exact lets a module bring no activity.
  const kinds = ['SEND', 'SEND_MULTIPLE'].map((action) => `<intent-filter><action android:name="android.intent.action.${action}"/><category android:name="android.intent.category.DEFAULT"/><data android:mimeType="*/*"/></intent-filter>`).join('');
  const sheet = `<activity android:name="exact.local.notient.ShareActivity" android:exported="true" android:excludeFromRecents="true" android:taskAffinity="" android:theme="@android:style/Theme.DeviceDefault.DayNight" android:windowSoftInputMode="stateHidden|adjustResize" android:configChanges="orientation|screenSize|screenLayout|smallestScreenSize|keyboardHidden|uiMode|fontScale|locale">${kinds}</activity>`;
  const widget = '<receiver android:name="exact.local.notient.TodayWidget" android:exported="false" android:label="Tasks"><intent-filter><action android:name="android.appwidget.action.APPWIDGET_UPDATE"/></intent-filter><meta-data android:name="android.appwidget.provider" android:resource="@xml/today_widget"/></receiver>';
  // Where a person chooses what the widget shows; the launcher opens it.
  const choice = '<activity android:name="exact.local.notient.TodayChoice" android:exported="true" android:label="Tasks" android:excludeFromRecents="true" android:taskAffinity="" android:theme="@android:style/Theme.Translucent.NoTitleBar"><intent-filter><action android:name="android.appwidget.action.APPWIDGET_CONFIGURE"/></intent-filter></activity>';
  const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`;
  writeFileSync(join(mine, 'aapt2'), `#!/bin/bash
real=${quote(join(tools, 'aapt2'))}
"$real" "$@" || exit
[ "$1" = link ] || exit 0
again=() was= ours=
for a in "$@"; do
  if [ "$was" = -o ]; then case "$a" in */unsigned.apk) ours=1 ;; esac; again+=(${quote(kept)})
  elif [ "$was" = --manifest ]; then sed -e 's/<application/<application android:icon="@mipmap\\/icon"/' -e ${quote(`s~</application>~${sheet}${choice}${widget}</application>~`)} "$a" > ${quote(kept + '.xml')}; again+=(${quote(kept + '.xml')})
  else again+=("$a"); fi
  was=$a
done
[ -z "$ours" ] || "$real" "\${again[@]}" ${added.map(quote).join(' ')}
`, { mode: 0o755 });
  return { sdk: ours, tools };
}

/** Puts the icon into the checked app, and signs it again with the same key. */
function dress(apk, kept, tools, root) {
  const parts = join(dirname(work), 'parts');
  mkdirSync(parts);
  execFileSync('unzip', ['-q', kept, 'AndroidManifest.xml', 'resources.arsc', 'res/*', '-d', parts]);
  // What only the manifest names must have survived Exact's shrinker (see tellShare in Inbox.kt).
  execFileSync('unzip', ['-q', apk, '*.dex', '-d', parts]);
  const code = readdirSync(parts).filter((f) => f.endsWith('.dex')).map((f) => execFileSync(join(tools, 'dexdump'), [join(parts, f)], { encoding: 'utf8', maxBuffer: 1 << 30 })).join('');
  for (const name of ['ShareActivity', 'TodayWidget', 'TodayChoice']) {
    if (!new RegExp(`\\(in Lexact/local/notient/${name};\\)\\s+name\\s+: '<init>'\\s+type\\s+: '\\(\\)V'`).test(code)) throw new Error(`build-android: ${name} is missing, or cannot be made`);
  }
  // Android reads the table where it lies, so it stays uncompressed; the new files lose the old signature.
  execFileSync('zip', ['-q', '-0', '-r', apk, 'AndroidManifest.xml', 'resources.arsc', 'res'], { cwd: parts });
  execFileSync(join(tools, 'zipalign'), ['-f', '-P', '16', '4', apk, `${kept}.aligned`]);
  execFileSync(join(tools, 'apksigner'), ['sign', '--v1-signing-enabled', 'false', '--ks', join(root, 'target/android/debug.keystore'), '--ks-pass', 'pass:android', '--ks-key-alias', 'exact', '--key-pass', 'pass:android', '--out', apk, `${kept}.aligned`]);
  execFileSync(join(tools, 'apksigner'), ['verify', apk], { stdio: 'inherit' });
  rmSync(`${apk}.idsig`, { force: true });
}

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
  delete manifest.icons; // or Exact puts in its own, and an app takes one
  writeFileSync(file, JSON.stringify(manifest, null, 2));
  if (args.includes('--check')) execFileSync('exact', ['check', 'android', 'app.contract'], { cwd: work, stdio: 'inherit' });
  else {
    mkdirSync(dirname(out), { recursive: true });
    const root = process.env.EXACT_ROOT;
    const kept = join(dirname(work), 'dressed.apk');
    const made = join(dirname(work), 'made.apk');
    const { sdk, tools } = sdkThatKeeps(kept);
    // From Exact's folder, so rustup takes the Rust version Exact pins.
    execFileSync('sh', [join(root, 'android/hybrid/build.sh'), work, '--out', made, '--core', '--profile', args.includes('--quick') ? 'host-dev' : 'release', ...(server.startsWith('http://') ? ['--allow-cleartext'] : [])], { cwd: root, stdio: 'inherit', env: { ...process.env, ANDROID_HOME: sdk, EXACT_VERSION: `3.0.${number}`, EXACT_BUILD_NUMBER: `${number}` } });
    dress(made, kept, tools, root);
    cpSync(made, out);
    console.log(out);
  }
} finally {
  rmSync(dirname(work), { recursive: true, force: true });
}
