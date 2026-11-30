// Runs `tauri android …` (npm run android -- build) with the Android tools found in their usual
// place (%LOCALAPPDATA%\Android: jdk-17, Sdk, Sdk\ndk\<newest>), so nothing has to be set in
// Windows' environment variables. Variables already set (e.g. on GitHub) win.
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const base = join(process.env.LOCALAPPDATA ?? '', 'Android')
const env = { ...process.env }
env.JAVA_HOME ??= join(base, 'jdk-17')
env.ANDROID_HOME ??= join(base, 'Sdk')
if (!env.NDK_HOME) {
  const ndk = join(env.ANDROID_HOME, 'ndk')
  const newest = existsSync(ndk) ? readdirSync(ndk).sort().pop() : undefined
  if (newest) env.NDK_HOME = join(ndk, newest)
}

const result = spawnSync('npx', ['tauri', 'android', ...process.argv.slice(2)], { stdio: 'inherit', env, shell: true })
process.exit(result.status ?? 1)
