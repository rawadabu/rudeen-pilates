#!/usr/bin/env node
// The version number of the next iPhone build (1.3, 1.4 …), set by the build
// itself.
//
// Apple refuses a build whose version is already in the App Store. Until now
// somebody raised MARKETING_VERSION in the Xcode project by hand after every
// release; forgetting it once left the repo at 1.1 while 1.2 was live. The
// build starts by itself now (codemagic.yaml), so it also finds its number:
// it asks which version is live and, when the project's own number is not
// higher, takes the next one (1.2 live → 1.3). A number written in the project
// that is already higher is kept: a jump (2.0) is made there, by hand.
//
// Who is asked: App Store Connect through Codemagic's own tool, when the build
// has it (APP_APPLE_ID set); otherwise, and whenever that gives nothing, the
// App Store's public listing. With no answer at all the project's number is
// used as it is, which is what happened before this file existed.
//
//   node scripts/ios-version.mjs             writes the number into the project
//   node scripts/ios-version.mjs --dry-run   only says what it would write
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

const PBX = fileURLToPath(new URL('../app/ios/App/App.xcodeproj/project.pbxproj', import.meta.url))

const parts = (v) => String(v).split('.').map((n) => Number(n) || 0)
/** is version a higher than version b? (1.10 is higher than 1.9) */
export function higher(a, b) {
  const x = parts(a), y = parts(b)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0)
  }
  return false
}
/** the version after this one: 1.2 → 1.3, 1.9 → 1.10, 1.2.1 → 1.3 */
export function next(v) {
  const [major, minor = 0] = parts(v)
  return `${major}.${minor + 1}`
}
/** every version named in what App Store Connect answered (JSON or plain lines), highest first */
export function versionsIn(text) {
  const found = [...String(text).matchAll(/version[ _]?string["']?\s*[:=]\s*["']?(\d+(?:\.\d+)*)/gi)].map((m) => m[1])
  return found.sort((a, b) => (higher(a, b) ? -1 : higher(b, a) ? 1 : 0))
}
/** the number the build must carry, and why */
export function decide(project, live) {
  if (!live) return { version: project, why: `nobody could say which version is live: the project's own ${project} is used` }
  if (higher(project, live)) return { version: project, why: `${live} is live, the project already says ${project}` }
  return { version: next(live), why: `${live} is live and the project says ${project}: the next one` }
}
/** the project file with that version in it (both build settings) */
export function withVersion(pbx, version) {
  return pbx.replace(/MARKETING_VERSION = [0-9.]+;/g, `MARKETING_VERSION = ${version};`)
}
export const projectVersion = (pbx) => pbx.match(/MARKETING_VERSION = ([0-9.]+);/)?.[1] ?? null
export const bundleId = (pbx) => pbx.match(/PRODUCT_BUNDLE_IDENTIFIER = ([A-Za-z0-9.-]+);/)?.[1] ?? null

function liveFromConnect() {
  const app = process.env.APP_APPLE_ID
  if (!app) return null
  try {
    const out = execFileSync('app-store-connect', ['apps', 'app-store-versions', '--platform', 'IOS', '--state', 'READY_FOR_SALE', '--json', app],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 90_000 })
    return versionsIn(out)[0] ?? null
  } catch {
    return null
  }
}
async function liveFromStore(bundle) {
  if (!bundle) return null
  try {
    const res = await fetch(`https://itunes.apple.com/lookup?bundleId=${encodeURIComponent(bundle)}&country=il`, { signal: AbortSignal.timeout(15_000) })
    const v = (await res.json())?.results?.[0]?.version
    return /^\d+(\.\d+)*$/.test(v ?? '') ? v : null
  } catch {
    return null
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dry = process.argv.includes('--dry-run')
  const pbx = readFileSync(PBX, 'utf8')
  const project = projectVersion(pbx)
  if (!project) { console.error('No MARKETING_VERSION in the Xcode project.'); process.exit(1) }
  const asked = liveFromConnect()
  const live = asked ?? (await liveFromStore(bundleId(pbx)))
  const { version, why } = decide(project, live)
  console.log(`iPhone version: ${version} (${why}; asked ${asked ? 'App Store Connect' : live ? 'the public App Store listing' : 'nobody'})`)
  if (version !== project && !dry) writeFileSync(PBX, withVersion(pbx, version))
  if (dry) console.log('Dry run: the project file was not changed.')
}
