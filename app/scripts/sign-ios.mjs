/**
 * Component: signing the iPhone and iPad build for the App Store and TestFlight
 * Documentation: documentation/frontend/exact3-data.md
 *
 * usage: node scripts/sign-ios.mjs <Notient.app> <profile.mobileprovision>... <out.ipa> [--validate | --upload]
 *
 * One profile for the app and one for each program inside it (the share sheet); which is whose is in the profiles.
 * Takes the unsigned app of `build-ios.mjs --device`. Adds what Apple wants of a store build and Exact leaves out (the SDK's
 * keys in Info.plist, the privacy list), then signs it with the certificate on this Mac that the profile names.
 * --validate asks Apple whether it would take the build; --upload does that and then sends it to TestFlight. Both read
 * ASC_KEY_ID and ASC_ISSUER_ID, and altool finds AuthKey_<key id>.p8 in ~/.appstoreconnect/private_keys.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const paths = args.filter((a) => !a.startsWith('--')).map((a) => resolve(a));
const [source, profiles, out] = [paths[0], paths.slice(1, -1), paths.at(-1)];
const send = args.includes('--upload');
const check = send || args.includes('--validate');
const { ASC_KEY_ID: key, ASC_ISSUER_ID: issuer } = process.env;
if (profiles.length === 0) throw new Error('usage: sign-ios.mjs <Notient.app> <profile.mobileprovision>... <out.ipa> [--validate | --upload]');
if (check && !(key && issuer)) throw new Error('sign-ios: set ASC_KEY_ID and ASC_ISSUER_ID');

const run = (cmd, ...rest) => execFileSync(cmd, rest, { encoding: 'utf8', maxBuffer: 1 << 26 }).trim();
const tmp = mkdtempSync(join(tmpdir(), 'notient-sign-'));

try {
  const app = join(tmp, 'Payload', basename(source));
  mkdirSync(dirname(app));
  run('ditto', source, app);
  const mine = run('security', 'find-identity', '-v', '-p', 'codesigning');
  // A profile holds dates and certificates, which JSON can't, so each part is taken out on its own.
  const known = profiles.map((path, i) => {
    const about = join(tmp, `profile-${i}.plist`);
    run('security', 'cms', '-D', '-i', path, '-o', about);
    const rights = JSON.parse(run('plutil', '-extract', 'Entitlements', 'json', '-o', '-', about));
    const named = Array.from({ length: Number(run('plutil', '-extract', 'DeveloperCertificates', 'raw', about)) }, (_, at) =>
      createHash('sha1').update(Buffer.from(run('plutil', '-extract', `DeveloperCertificates.${at}`, 'raw', about), 'base64')).digest('hex').toUpperCase());
    return { path, rights, who: named.find((hash) => mine.includes(hash)) };
  });

  const [sdk, sdkBuild] = ['--show-sdk-version', '--show-sdk-build-version'].map((what) => run('xcrun', '--sdk', 'iphoneos', what));
  const [, major, minor, patch = '0', xcode] = run('xcodebuild', '-version').match(/^Xcode (\d+)\.(\d+)(?:\.(\d+))?\s+Build version (\S+)/);
  const keys = {
    BuildMachineOSBuild: run('sw_vers', '-buildVersion'),
    CFBundleDevelopmentRegion: 'en',
    CFBundleInfoDictionaryVersion: '6.0',
    CFBundleSupportedPlatforms: ['iPhoneOS'],
    DTCompiler: 'com.apple.compilers.llvm.clang.1_0',
    DTPlatformBuild: sdkBuild,
    DTPlatformName: 'iphoneos',
    DTPlatformVersion: sdk,
    DTSDKBuild: sdkBuild,
    DTSDKName: `iphoneos${sdk}`,
    DTXcode: major.padStart(2, '0') + minor + patch,
    DTXcodeBuild: xcode,
    ITSAppUsesNonExemptEncryption: false, // HTTPS and Apple's own only; look again if the app ever encrypts by itself
    LSRequiresIPhoneOS: true,
    UIRequiredDeviceCapabilities: ['arm64'],
  };
  function sign(bundle) {
    const plist = join(bundle, 'Info.plist');
    const id = run('plutil', '-extract', 'CFBundleIdentifier', 'raw', plist);
    const mineOf = (p) => `${p.rights['com.apple.developer.team-identifier']}.${id}`;
    const profile = known.find((p) => p.rights['application-identifier'] === mineOf(p));
    if (!profile) throw new Error(`sign-ios: no profile for ${id}; there are: ${known.map((p) => p.rights['application-identifier']).join(', ')}`);
    if (!profile.who) throw new Error(`sign-ios: none of the certificates in ${id}'s profile is on this Mac`);
    const rights = { ...profile.rights };
    if (rights['keychain-access-groups']) rights['keychain-access-groups'] = [mineOf(profile)]; // the profile allows every group of the team
    for (const [name, value] of Object.entries(keys)) run('plutil', '-replace', name, '-json', JSON.stringify(value), plist);
    copyFileSync(join(here, 'ios-privacy.xcprivacy'), join(bundle, 'PrivacyInfo.xcprivacy'));
    copyFileSync(profile.path, join(bundle, 'embedded.mobileprovision'));
    run('xattr', '-cr', bundle);
    const entitlements = join(tmp, 'entitlements.plist');
    writeFileSync(entitlements, JSON.stringify(rights));
    run('plutil', '-convert', 'xml1', entitlements);
    for (const f of inside(bundle, 'Frameworks')) run('codesign', '-f', '-s', profile.who, '--timestamp=none', f);
    run('codesign', '-f', '-s', profile.who, '--entitlements', entitlements, '--generate-entitlement-der', '--timestamp=none', bundle);
  }
  const inside = (bundle, folder) => (existsSync(join(bundle, folder)) ? readdirSync(join(bundle, folder)).map((f) => join(bundle, folder, f)) : []);
  // What is inside comes first: the app's own signature covers it.
  for (const part of inside(app, 'PlugIns')) sign(part);
  sign(app);
  run('codesign', '--verify', '--deep', '--strict', app);
  rmSync(out, { force: true });
  run('ditto', '-c', '-k', '--norsrc', '--keepParent', dirname(app), out);
  console.log(out);

  const altool = (...what) => execFileSync('xcrun', ['altool', ...what, '--api-key', key, '--api-issuer', issuer], { stdio: 'inherit' });
  if (check) altool('--validate-app', out);
  if (send) altool('--upload-app', '-f', out);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
