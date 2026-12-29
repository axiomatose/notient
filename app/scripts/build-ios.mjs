/**
 * Component: the iPhone and iPad build (Exact 3)
 * Documentation: documentation/frontend/exact3-data.md
 *
 * usage: node scripts/build-ios.mjs <out folder> [--device] [--id <bundle id>] [--name <name>] [--build <number>] [--server <address>] [--no-share] [--check]
 *        needs EXACT_ROOT and `exact` on the PATH
 *
 * Builds from a copy of the app (ios-source.mjs takes the desktop out of it). The app brings its own Swift, so it is a whole
 * build and not a stamped host: `exact-apple-tool prebuild simulator` (or `device`) comes first, once per Exact version.
 * Exact makes the icon from the 1024 px PNG in app.json, which is Android's; ours is the Icon Composer one (assets/ios-mac.icon).
 * A device build is an unsigned .ipa, for AppDrop or another signer. `--id` and `--name` make a test app that sits beside
 * the real one.
 *
 * The sheet for sharing to Notient (ios-share) and the widgets (ios-widgets) are programs of their own inside the app, which
 * Exact does not know of; they are built here. They need an app group, which AppDrop's signing does not give: `--no-share` leaves both out.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const value = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : '');
const [id, name] = [value('--id'), value('--name')];
const build = value('--build'); // AppDrop wants a higher one for each upload
const device = args.includes('--device');
const share = !args.includes('--no-share');
const out = resolve(args.find((a, i) => !a.startsWith('--') && !['--id', '--name', '--build', '--server'].includes(args[i - 1])) ?? join(app, 'dist-ios'));

// modules/apple is Exact 2's Swift, which Exact 3 would compile along; only our own module is copied.
// The folder's name becomes part of the build's own names, so it stays the same from one build to the next.
const work = join(mkdtempSync(join(tmpdir(), 'notient-ios-')), 'notient');
mkdirSync(work);
const parts = ['app.contract', 'app.forma', 'app.json', 'app.ts', '.env', 'data', 'modules/notient', 'assets', 'package.json', 'tsconfig.json'];

function icon(bundle) {
  const [tmp, plist] = [mkdtempSync(join(tmpdir(), 'notient-icon-')), join(bundle, 'Info.plist')];
  try {
    const source = join(tmp, 'AppIcon.icon');
    const made = join(tmp, 'made');
    mkdirSync(made);
    cpSync(join(app, 'assets/ios-mac.icon'), source, { recursive: true });
    execFileSync('xcrun', ['actool', source, '--compile', made, '--app-icon', 'AppIcon', '--platform', device ? 'iphoneos' : 'iphonesimulator', '--target-device', 'iphone', '--target-device', 'ipad', '--minimum-deployment-target', '17.0', '--output-partial-info-plist', join(tmp, 'icon.plist')], { stdio: ['ignore', 'ignore', 'inherit'] });
    if (!existsSync(join(made, 'Assets.car'))) throw new Error('build-ios: no icon was made');
    for (const f of readdirSync(bundle)) if (/^AppIcon.*\.png$/.test(f)) rmSync(join(bundle, f));
    cpSync(made, bundle, { recursive: true });
    const keys = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', join(tmp, 'icon.plist')]));
    for (const [k, v] of Object.entries(keys)) execFileSync('plutil', ['-replace', k, '-json', JSON.stringify(v), plist]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const read = (plist, key) => execFileSync('plutil', ['-extract', key, 'raw', plist], { encoding: 'utf8' }).trim();

const sdk = device ? 'iphoneos' : 'iphonesimulator';
const target = `arm64-apple-ios17.0${device ? '' : '-simulator'}`;

/** A program inside the app, as PlugIns/<name>.appex with the id `<app>.<name>`. Its versions are the app's: Apple refuses others. */
function plugIn(bundle, name, sources, keys, ...flags) {
  const made = join(bundle, `PlugIns/${name}.appex`);
  mkdirSync(made, { recursive: true });
  const plist = join(bundle, 'Info.plist');
  const info = {
    CFBundleDevelopmentRegion: 'en',
    CFBundleDisplayName: read(plist, 'CFBundleName'),
    CFBundleExecutable: name,
    CFBundleIdentifier: `${read(plist, 'CFBundleIdentifier')}.${name.toLowerCase()}`,
    CFBundleInfoDictionaryVersion: '6.0',
    CFBundleName: name,
    CFBundlePackageType: 'XPC!',
    CFBundleShortVersionString: read(plist, 'CFBundleShortVersionString'),
    CFBundleSupportedPlatforms: [device ? 'iPhoneOS' : 'iPhoneSimulator'],
    CFBundleVersion: read(plist, 'CFBundleVersion'),
    MinimumOSVersion: '17.0',
    NSAppTransportSecurity: { NSAllowsLocalNetworking: true },
    UIDeviceFamily: [1, 2],
    ...keys,
  };
  writeFileSync(join(made, 'Info.plist'), JSON.stringify(info));
  execFileSync('plutil', ['-convert', 'xml1', join(made, 'Info.plist')]);
  execFileSync('xcrun', ['--sdk', sdk, 'swiftc', '-target', target, '-O', '-swift-version', '5', '-enable-bare-slash-regex', '-parse-as-library', '-application-extension', '-module-name', name,
    ...sources.map((f) => join(app, f)), ...flags, '-Xlinker', '-e', '-Xlinker', '_NSExtensionMain', '-o', join(made, name)], { stdio: 'inherit' });
  return made;
}

const shareSheet = (bundle) => plugIn(bundle, 'Share', ['scripts/ios-share/ShareSheet.swift', 'modules/notient/apple/Inbox.swift'], {
  NSExtension: {
    NSExtensionPointIdentifier: 'com.apple.share-services',
    NSExtensionPrincipalClass: 'ShareView',
    NSExtensionAttributes: { NSExtensionActivationRule: { NSExtensionActivationSupportsText: true, NSExtensionActivationSupportsWebURLWithMaxCount: 1, NSExtensionActivationSupportsImageWithMaxCount: 20, NSExtensionActivationSupportsFileWithMaxCount: 20 } },
  },
});

/** The widgets. A button in one runs an App Intent, which the system only finds by the description Xcode's own tool makes. */
function widgets(bundle) {
  const tmp = mkdtempSync(join(tmpdir(), 'notient-widgets-'));
  try {
    const sources = ['scripts/ios-widgets/Widgets.swift', 'modules/notient/apple/Inbox.swift', 'modules/notient/apple/Today.swift'];
    const [protocols, values, files, lists] = ['protocols.json', 'widgets.swiftconstvalues', 'sources', 'values'].map((f) => join(tmp, f));
    writeFileSync(protocols, '["AppIntent","AppEntity","EntityQuery"]');
    const made = plugIn(bundle, 'Widgets', sources, {
      NSExtension: { NSExtensionPointIdentifier: 'com.apple.widgetkit-extension' },
      NotientScheme: read(join(bundle, 'Info.plist'), 'CFBundleURLTypes.0.CFBundleURLSchemes.0'), // what a tap opens the app with
    }, '-wmo', '-Xfrontend', '-const-gather-protocols-file', '-Xfrontend', protocols, '-emit-const-values-path', values);
    writeFileSync(files, sources.map((f) => `${join(app, f)}\n`).join(''));
    writeFileSync(lists, `${values}\n`);
    const told = (...cmd) => execFileSync('xcrun', cmd, { encoding: 'utf8' }).trim();
    execFileSync('xcrun', ['appintentsmetadataprocessor', '--force', '--quiet-warnings', '--module-name', 'Widgets', '--output', made, '--toolchain-dir', resolve(told('--find', 'swiftc'), '../../..'),
      '--xcode-version', told('xcodebuild', '-version').split(/\s+/).at(-1), '--sdk-root', told('--sdk', sdk, '--show-sdk-path'), '--platform-family', 'iOS', '--deployment-target', '17.0', '--target-triple', target,
      '--source-file-list', files, '--swift-const-vals-list', lists], { stdio: ['ignore', 'ignore', 'inherit'] });
    if (!readFileSync(join(made, 'Metadata.appintents/extract.actionsdata'), 'utf8').includes('FinishTask')) throw new Error('build-ios: the widget has no button to check a task off');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * A simulator takes an app signed by nobody. It reads the app's rights from inside the program, where Exact wrote them; the app
 * group goes in there too, in the same room. A phone goes by the signature, which comes later (sign-ios.mjs).
 */
function allowGroup(bundle) {
  const file = join(bundle, read(join(bundle, 'Info.plist'), 'CFBundleExecutable'));
  const id = read(join(bundle, 'Info.plist'), 'CFBundleIdentifier');
  const bytes = readFileSync(file);
  const end = '</plist>\n';
  let at = -1;
  let stop = -1;
  while ((at = bytes.indexOf('<?xml version="1.0" encoding="UTF-8"?>', at + 1)) >= 0) {
    stop = bytes.indexOf(end, at) + end.length;
    if (stop - at < 2000 && bytes.subarray(at, stop).includes('application-identifier')) break;
  }
  const rights = `<plist version="1.0"><dict><key>application-identifier</key><string>${id}</string><key>keychain-access-groups</key><array><string>${id}</string></array><key>com.apple.security.application-groups</key><array><string>group.${id}.share</string></array></dict></plist>`;
  if (at < 0 || rights.length > stop - at) throw new Error('build-ios: no room for the app group in the program (a shorter --id may fit)');
  bytes.write(rights.padEnd(stop - at, '\n'), at);
  writeFileSync(file, bytes);
}

function sign(bundle) {
  const tmp = mkdtempSync(join(tmpdir(), 'notient-rights-'));
  try {
    const rights = join(tmp, 'rights.plist');
    writeFileSync(rights, JSON.stringify({ 'com.apple.security.application-groups': [`group.${read(join(bundle, 'Info.plist'), 'CFBundleIdentifier')}.share`] }));
    execFileSync('plutil', ['-convert', 'xml1', rights]);
    if (share) allowGroup(bundle);
    if (share) for (const part of [join(bundle, 'PlugIns/Share.appex'), join(bundle, 'PlugIns/Widgets.appex'), bundle]) execFileSync('codesign', ['--force', '--sign', '-', '--entitlements', rights, '--generate-entitlement-der', part], { stdio: 'inherit' });
    else execFileSync('codesign', ['--force', '--sign', '-', '--preserve-metadata=entitlements', bundle], { stdio: 'inherit' });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

try {
  for (const p of parts) if (existsSync(join(app, p))) cpSync(join(app, p), join(work, p), { recursive: true });
  execFileSync(process.execPath, [join(app, 'scripts/ios-source.mjs'), work], { stdio: 'inherit' });
  if (value('--server')) writeFileSync(join(work, '.env'), `API_BASE_URL=${value('--server')}\n`); // a test build never meets the real one
  if (id || name) {
    const file = join(work, 'app.json');
    const manifest = JSON.parse(readFileSync(file, 'utf8'));
    if (id) manifest.id = manifest.app.id = id;
    if (name) manifest.name = manifest.short_name = manifest.app.name = name;
    writeFileSync(file, JSON.stringify(manifest, null, 2));
  }
  if (args.includes('--check')) {
    execFileSync('exact', ['check', 'ios', 'app.contract'], { cwd: work, stdio: 'inherit' });
  } else {
    const told = spawnSync('cargo', ['run', '--locked', '-p', 'exact-apple-tool', '--', 'build', device ? 'device' : 'simulator', '--app', join(work, 'app.contract')], { cwd: process.env.EXACT_ROOT, stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 1 << 28 });
    const answer = JSON.parse(told.stdout.toString().trim().split('\n').at(-1));
    for (const f of answer.findings) console.error(`${f.severity ?? 'error'}: ${f.message ?? JSON.stringify(f)}`);
    if (answer.verdict !== 'pass') throw new Error('build-ios: the build failed');
    mkdirSync(out, { recursive: true });
    const made = join(out, basename(answer.result.bundle));
    rmSync(made, { recursive: true, force: true });
    execFileSync('ditto', [answer.result.bundle, made]);
    if (build) execFileSync('plutil', ['-replace', 'CFBundleVersion', '-string', build, join(made, 'Info.plist')]);
    icon(made);
    if (share) shareSheet(made);
    if (share) widgets(made);
    if (!device) sign(made);
    if (device) {
      // An .ipa is a zip with the app in a folder named Payload.
      const payload = join(dirname(work), 'Payload');
      mkdirSync(payload);
      execFileSync('ditto', [made, join(payload, basename(made))]);
      const ipa = made.replace(/\.app$/, '.ipa');
      rmSync(ipa, { force: true });
      execFileSync('ditto', ['-c', '-k', '--norsrc', '--keepParent', payload, ipa]);
      console.log(ipa);
    } else console.log(made);
  }
} finally {
  rmSync(dirname(work), { recursive: true, force: true });
}
