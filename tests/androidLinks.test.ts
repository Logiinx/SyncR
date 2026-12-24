import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

// At each Android build the deep-link plugin writes SyncR's links (sign-in, tiles) before every
// "</activity>" it finds. In "Send to PC" or "Add to Board", Android would ask which of them
// opens a sign-in coming back: their closing tag is written "</activity >", which it skips.

const manifest = readFileSync('src-tauri/gen/android/app/src/main/AndroidManifest.xml', 'utf8')

test('only the main activity takes the links', () => {
  const parts = manifest.split('</activity>')
  expect(parts).toHaveLength(2)
  const opened = parts[0].slice(parts[0].search(/<activity\s(?![\s\S]*<activity\s)/))
  expect(opened).toContain('android:name=".MainActivity"')
  // Nor were they already written into another one
  expect(parts[1]).not.toMatch(/android:scheme="syncr/)
})
