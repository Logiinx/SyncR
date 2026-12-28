import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

const { version } = JSON.parse(readFileSync('./package.json', 'utf8'))

// Builds dist/sw.js from src/sw.js, with the list of all app files to keep on the phone.
// The version changes whenever a file changes, so phones notice there's a new version.
function serviceWorker(): Plugin {
  return {
    name: 'syncr-service-worker',
    apply: 'build',
    generateBundle(_options, bundle) {
      const publicFiles = readdirSync('public', { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => `${entry.parentPath}/${entry.name}`.replace(/\\/g, '/').replace(/^public\//, ''))
      // index.html is written after this step, so it's added by hand
      const files = [...new Set(['index.html', ...Object.keys(bundle), ...publicFiles])].sort()
      const template = readFileSync('src/sw.js', 'utf8')
      // index.html isn't in the bundle yet, so its source counts instead
      const hash = createHash('sha256').update(template).update(readFileSync('index.html'))
      for (const file of publicFiles) hash.update(file).update(readFileSync(`public/${file}`))
      hash.update(files.join('\n')).update(version)
      const source = template
        .replace('__VERSION__', hash.digest('hex').slice(0, 12))
        .replace('__FILES__', JSON.stringify(files))
      this.emitFile({ type: 'asset', fileName: 'sw.js', source })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), serviceWorker()],
  // Makes the version from package.json available in the app as __APP_VERSION__
  define: {
    __APP_VERSION__: JSON.stringify(version),
    // A test build of the apps (Tauri says so while building): the Android app's sign-ins then
    // come back through the dev server on the PC (signIn.ts)
    __TEST_BUILD__: JSON.stringify(process.env.TAURI_ENV_DEBUG === 'true'),
  },
  // Dev server only: check files for changes regularly. The normal file watcher
  // sometimes missed edits on Windows and served old code.
  server: {
    watch: { usePolling: true, interval: 300 },
  },
  // Four pages: the app, and three PC only ones with a window of their own: the widgets' right-click
  // menu (widgetMenu.tsx), the quick card's box (quickCard.tsx) and VirusTotal's (virustotalWindow.tsx)
  build: {
    rolldownOptions: {
      input: { main: 'index.html', widgetMenu: 'widget-menu.html', quickCard: 'quick-card.html', virustotal: 'virustotal.html' },
    },
  },
})
