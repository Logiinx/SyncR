import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'

// Steps nothing else warns about when one is forgotten: the app builds, then fails (or leaks) once it runs.

const read = (name: string) => readFileSync(name, 'utf8')
const filesIn = (folder: string, kind: RegExp) =>
  (readdirSync(folder, { recursive: true }) as string[]).filter((name) => kind.test(name)).map((name) => read(join(folder, name)))
const missing = (wanted: Iterable<string>, list: Iterable<string>) => {
  const have = new Set(list)
  return [...new Set(wanted)].filter((name) => !have.has(name))
}

// A Rust command: made with #[tauri::command], handed to the app (lib.rs, one list for the phone, one for
// the PC), named in build.rs, allowed in a window's capability. One missing = refused at run time.
const rust = filesIn('src-tauri/src', /\.rs$/).join('\n')
const made = rust.split('#[tauri::command').slice(1).map((after) => after.match(/\bfn (\w+)/)![1])
const handled = [...read('src-tauri/src/lib.rs').matchAll(/generate_handler!\[([^\]]*)\]/g)]
  .map(([, list]) => list.replace(/\/\/.*/g, '').replace(/#\[[^\]]*\]/g, '').split(',').map((name) => name.trim().split('::').pop()!).filter(Boolean))
const named = [...read('src-tauri/build.rs').match(/\.commands\(&\[([^\]]*)\]/)![1].matchAll(/"(\w+)"/g)].map(([, name]) => name)
const capabilities = filesIn('src-tauri/capabilities', /\.json$/).map((text) => JSON.parse(text) as { platforms?: string[]; permissions: (string | object)[] })
const allowed = (phone: boolean) =>
  capabilities.filter(({ platforms }) => !platforms || platforms.includes('android') === phone).flatMap(({ permissions }) => permissions)
    .filter((one): one is string => typeof one === 'string').map((one) => one.replace(/^allow-/, '').replaceAll('-', '_'))

test('the lists of commands were found', () => {
  expect(handled).toHaveLength(2)
  expect(Math.min(made.length, handled[1].length, named.length)).toBeGreaterThan(100)
})

test('every command is handed to the app and named in build.rs', () => {
  expect(missing(made, handled.flat()), 'not in generate_handler (lib.rs)').toEqual([])
  expect(missing(handled.flat(), named), 'not in build.rs').toEqual([])
  expect(missing(named, handled.flat()), 'in build.rs, but no longer a command').toEqual([])
})

test('every command is allowed in a window', () => {
  const phone = handled.find((list) => list.includes('update_permission'))!
  const pc = handled.find((list) => list !== phone)!
  expect(missing(phone, allowed(true)), 'phone').toEqual([])
  expect(missing(pc, allowed(false)), 'PC').toEqual([])
})

const calledIn = (code: string) => [...code.matchAll(/\binvoke(?:<[^(]*>)?\(\s*'(\w+)'/g)].map(([, name]) => name)

test('every command the pages call exists', () => {
  const called = calledIn([...filesIn('src', /\.tsx?$/), ...filesIn('public', /\.(js|html)$/)].join('\n'))
  expect(called.length).toBeGreaterThan(100)
  expect(missing(called, named)).toEqual([])
})

// A command of the main window that a small window calls too must be allowed there as well.
// Only what the window's own file calls: not the files it shares with others, nor a name put together
// (so not the pop-up and the player's bar: theirs are all of that kind).
test.each([
  ['virustotal', 'src/virustotalWindow.tsx'],
  ['quick-card', 'src/quickCard.tsx'],
  ['widget-menu', 'src/widgetMenu.tsx'],
  ['video-menu', 'public/video-menu.html'],
])('the window %s may call its commands', (name, page) => {
  const own = JSON.parse(read(`src-tauri/capabilities/${name}.json`)) as { permissions: (string | object)[] }
  const called = calledIn(read(page))
  expect(called.length, 'commands found in its page').toBeGreaterThan(0)
  expect(missing(called, own.permissions.map((one) => String(one).replace(/^allow-/, '').replaceAll('-', '_')))).toEqual([])
})

// A saved password or key (secrets.ts): read at start, and behind the PIN lock
test('every saved key is read at start and behind the PIN lock', () => {
  const code = read('src/secrets.ts')
  const listed = (name: string) => code.match(new RegExp(`const ${name} = \\[([^\\]]*)\\]`))![1].split(',').map((one) => one.trim())
  const secrets = [...code.matchAll(/^export const (\w+_SECRET)\b/gm)].map(([, name]) => name)
  expect(secrets.length).toBeGreaterThan(5)
  expect(missing(secrets, listed('KEYS')), 'not in KEYS').toEqual([])
  // Not the local database's: it opens the database the lock screen itself needs
  expect(missing(secrets, [...listed('PIN_KEYS'), 'LOCAL_KEY_SECRET']), 'not in PIN_KEYS').toEqual([])
})
