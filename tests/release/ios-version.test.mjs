// The iPhone build that starts by itself (codemagic.yaml) and the version
// number it gives itself (scripts/ios-version.mjs). Nothing here talks to
// Apple or to Codemagic: App Store Connect is a stand-in that answers what the
// test tells it to. Whether a push really starts a build, and whether Apple
// takes it, is seen only on Codemagic.
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { ROOT } from '../lib/harness.mjs'
import { checks } from '../lib/checks.mjs'

const V = await import(ROOT + 'scripts/ios-version.mjs')
const PBX = ROOT + 'app/ios/App/App.xcodeproj/project.pbxproj'

test('the version number of the next iPhone build', () => {
  const { ok, finish } = checks()
  ok('1.10 is higher than 1.9, 1.2 is not higher than 1.2', V.higher('1.10', '1.9') && !V.higher('1.2', '1.2') && V.higher('2.0', '1.12') && !V.higher('1.2', '1.2.1'))
  ok('the next one: 1.2 → 1.3, 1.9 → 1.10, 1.2.1 → 1.3', V.next('1.2') === '1.3' && V.next('1.9') === '1.10' && V.next('1.2.1') === '1.3')
  ok('the live version is found in App Store Connect\'s JSON, highest first',
    V.versionsIn('[{"type":"appStoreVersions","attributes":{"versionString":"1.2","appStoreState":"READY_FOR_SALE"}},{"attributes":{"versionString": "1.10"}}]').join() === '1.10,1.2')
  ok('and in its plain lines', V.versionsIn('Platform: IOS\nVersion string: 1.4\nApp store state: READY_FOR_SALE').join() === '1.4')
  ok('an answer without a version gives none', V.versionsIn('[]').length === 0 && V.versionsIn('error: unauthorized').length === 0)

  let d = V.decide('1.1', '1.2')
  ok('the project fell behind the store (1.1 in the repo, 1.2 live): the build takes 1.3', d.version === '1.3', JSON.stringify(d))
  d = V.decide('1.3', '1.3')
  ok('the project\'s version is the live one: the next', d.version === '1.4', JSON.stringify(d))
  d = V.decide('1.3', '1.2')
  ok('the project is already ahead: kept', d.version === '1.3', JSON.stringify(d))
  d = V.decide('2.0', '1.7')
  ok('a jump written in the project by hand is kept', d.version === '2.0', JSON.stringify(d))
  d = V.decide('1.3', null)
  ok('nobody answers: the project\'s own number, as before', d.version === '1.3', JSON.stringify(d))

  const pbx = readFileSync(PBX, 'utf8')
  const changed = V.withVersion(pbx, '9.9')
  ok('the Xcode project carries the version in two places, and both are set', (pbx.match(/MARKETING_VERSION = /g) ?? []).length === 2 && (changed.match(/MARKETING_VERSION = 9\.9;/g) ?? []).length === 2)
  ok('nothing else in the project changes', changed.replace(/MARKETING_VERSION = 9\.9;/g, '') === pbx.replace(/MARKETING_VERSION = [0-9.]+;/g, ''))
  ok('the app\'s identifier is read from the project', V.bundleId(pbx) === 'com.rudeen.pilates')
  finish()
})

test('the script, with App Store Connect answering', () => {
  const { ok, finish } = checks()
  const bin = mkdtempSync(tmpdir() + '/rudeen-asc-')
  const before = readFileSync(PBX, 'utf8')
  try {
    // a stand-in for Codemagic's tool: it answers that 7.4 is live, and notes how it was called
    writeFileSync(bin + '/app-store-connect', `#!/bin/sh\necho "$@" > "${bin}/called"\necho '[{"type": "appStoreVersions", "attributes": {"versionString": "7.4", "appStoreState": "READY_FOR_SALE"}}]'\n`)
    chmodSync(bin + '/app-store-connect', 0o755)
    const out = execFileSync(process.execPath, [ROOT + 'scripts/ios-version.mjs', '--dry-run'],
      { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, APP_APPLE_ID: '123' } })
    ok('it asks App Store Connect for the live iPhone version of this app', readFileSync(bin + '/called', 'utf8').trim() === 'apps app-store-versions --platform IOS --state READY_FOR_SALE --json 123', readFileSync(bin + '/called', 'utf8'))
    ok('and takes the one after it', out.includes('iPhone version: 7.5') && out.includes('asked App Store Connect'), out)
    ok('a dry run leaves the project file alone', readFileSync(PBX, 'utf8') === before)
  } finally { rmSync(bin, { recursive: true, force: true }) }
  finish()
})

test('codemagic.yaml: the iPhone build starts by itself and stops at TestFlight', () => {
  const { ok, finish } = checks()
  const yaml = readFileSync(ROOT + 'codemagic.yaml', 'utf8')
  const ios = yaml.slice(yaml.indexOf('\n  ios:'))
  ok('it starts on a push to main', /triggering:\s+events:\s+- push\s+branch_patterns:\s+- pattern: 'main'\s+include: true/.test(ios), ios.slice(0, 600))
  ok('only when the app itself changed', /when:\s+changeset:\s+includes:\s+- 'app\/'/.test(ios))
  ok('the other workflows still wait to be started by hand', !yaml.slice(0, yaml.indexOf('\n  ios:')).includes('triggering:'))
  const at = (s) => ios.indexOf(s)
  ok('the version is set after the signing files and before the build', at('node scripts/ios-version.mjs') > at('xcode-project use-profiles') && at('node scripts/ios-version.mjs') < at('xcode-project build-ipa'))
  ok('the build goes to TestFlight', /submit_to_testflight: true/.test(ios))
  // the owner's decision of 2026-11-29: sending a build to Apple's review stays a step taken by hand
  ok('and is NOT sent to App Store review by itself', !/submit_to_app_store/.test(yaml))
  finish()
})
