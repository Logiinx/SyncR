import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'

// The Android release build removes code nothing seems to use, and Kotlin functions called only
// from Rust (by name) look unused: each such class needs its line in proguard-rules.pro. A
// missing one breaks only the release app, never the test app (files from the phone, v2.11.0 to v3.0.0).

const RUST = 'src-tauri/src'
const rules = readFileSync('src-tauri/gen/android/app/proguard-rules.pro', 'utf8')

test('every Kotlin class Rust calls by name is kept in the release app', () => {
  const classes = readdirSync(RUST, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.rs'))
    .flatMap((file) => [...readFileSync(join(RUST, file), 'utf8').matchAll(/find_class\("com\/logiinx\/syncr\/(\w+)"\)/g)])
    .map((match) => match[1])
  expect(classes).toContain('FileTransfers') // the search still finds them
  const missing = classes.filter((name) => !rules.includes(`\n-keep class com.logiinx.syncr.${name} { public static *; }`))
  expect(missing).toEqual([])
})
