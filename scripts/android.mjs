// Runs `tauri android …` (npm run android -- build) with the Android tools found in their usual
// place (%LOCALAPPDATA%\Android: jdk-17, Sdk, Sdk\ndk\<newest>), so nothing has to be set in
// Windows' environment variables. Variables already set (e.g. on GitHub) win.
// Test builds (`build --debug`, `dev`) answer syncr-dev:// sign-in links instead of syncr:// (signIn.ts),
// so the test app and the release app don't both answer the same link.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const base = join(process.env.LOCALAPPDATA ?? '', 'Android')
const env = { ...process.env }
env.JAVA_HOME ??= join(base, 'jdk-17')
env.ANDROID_HOME ??= join(base, 'Sdk')
if (!env.NDK_HOME) {
  const ndk = join(env.ANDROID_HOME, 'ndk')
  const newest = existsSync(ndk) ? readdirSync(ndk).sort().pop() : undefined
  if (newest) env.NDK_HOME = join(ndk, newest)
}

const args = process.argv.slice(2)
const testBuild = args[0] === 'dev' || args.includes('--debug')
const scheme = testBuild ? 'syncr-dev' : 'syncr'
if (testBuild) {
  // The app checks links against its settings too: the test build's get the test link (the
  // quick settings tiles' link stays the same, as in tauri.conf.json)
  const mobile = [{ scheme: [scheme], host: 'signin', appLink: false }, { scheme: ['syncr-tile'], appLink: false }]
  const link = { 'deep-link': { mobile } }
  // Through a file: quotes in an inline JSON get lost on the way through the Windows shell
  const conf = resolve('src-tauri/target/test-build.conf.json')
  mkdirSync('src-tauri/target', { recursive: true })
  writeFileSync(conf, JSON.stringify({ plugins: link }))
  args.push('--config', conf)
}
// The deep-link plugin writes the link into Android's app description only when its settings
// change, so a second test build in a row wouldn't: write it here, and put the release one back
// after (the file is in git)
const manifest = 'src-tauri/gen/android/app/src/main/AndroidManifest.xml'
const manifestBefore = readFileSync(manifest, 'utf8')
writeFileSync(manifest, manifestBefore.replace(/android:scheme="syncr(-dev)?"/, `android:scheme="${scheme}"`))

// Ctrl+C stops the build too: Node then waits for it to end instead of quitting at once, so the
// release link is still put back below
process.on('SIGINT', () => {})
// Node runs the tauri command's own file, without a shell: a shell would split the --config path
// in two when the project's folder has a space in its name
const tauri = resolve('node_modules/@tauri-apps/cli/tauri.js')
const result = spawnSync(process.execPath, [tauri, 'android', ...args], { stdio: 'inherit', env })
if (testBuild) writeFileSync(manifest, manifestBefore.replace(/android:scheme="syncr(-dev)?"/, 'android:scheme="syncr"'))
if (result.error) console.error(result.error.message)
process.exit(result.status ?? 1)
