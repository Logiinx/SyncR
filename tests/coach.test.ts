import { readFileSync } from 'node:fs'
import { expect, test, vi } from 'vitest'

// The performance overlay's coach, the page's side (coach.ts): what it keeps of each game, and what
// Rust gets. A word Rust doesn't know would stop the whole overlay.

vi.mock('../src/i18n', () => ({ t: (text: string, vars: Record<string, unknown> = {}) => text.replace(/\{(\w+)\}/g, (whole, name) => String(vars[name] ?? whole)) }))
let keys: string | undefined = 'Ctrl+Alt+T'
vi.mock('../src/shortcuts', () => ({ workingShortcutText: () => keys, onShortcutsChange: () => {} }))
let tell: (event: { payload: unknown }) => void = () => {}
vi.mock('@tauri-apps/api/event', () => ({ listen: async (_: string, run: typeof tell) => void (tell = run) }))
const stored = new Map<string, string>([['syncr.coachGames', '[{"exe":"Old.exe","found":true,"quiet":true,"last":{"verdict":"heavy","shown":70}},{"broken":1},null]']])
vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) })

const { coachConfig, startCoach, withReport } = await import('../src/coach')

const report = (more: object) => ({ exe: 'Game.exe', verdict: null, shown: 0, minutes: 1, found: false, closed: false, told: false, ...more })
const after = (...reports: object[]) => reports.reduce<ReturnType<typeof withReport>>((list, more) => withReport(list, report(more)), [])[0]

test('a game stays quiet once found or closed', () => {
  expect(after({}).quiet).toBeFalsy()
  expect(after({ verdict: 'heavy', minutes: 30 }).quiet).toBeFalsy()
  expect(after({ closed: true }, {}).quiet).toBe(true)
  expect(after({ found: true }, {})).toMatchObject({ quiet: true, found: true })
})

test('a long session without its balance is said once', () => {
  const heavy = { verdict: 'heavy', shown: 70, minutes: 12 }
  const last = { verdict: 'heavy', shown: 70 }
  expect(after({ found: true }, { ...heavy, minutes: 5 }).last).toBeUndefined() // too short
  expect(after({ found: true }, heavy)).toMatchObject({ found: true, last })
  // Found again later in that session: nothing to say
  expect(after({ found: true }, heavy, { ...heavy, found: true }).last).toBeUndefined()
  // Said: no longer "found", so the next one like it isn't said
  expect(after({ found: true }, heavy, { told: true })).toMatchObject({ found: false, last: undefined })
  expect(after({ found: true }, heavy, { told: true }, heavy)).toMatchObject({ found: false, quiet: true, last })
  // The next session is short: still to say
  expect(after({ found: true }, heavy, {}).last).toEqual(last)
})

test('one line per game, the last played first, the rest kept', () => {
  const list = [{ exe: 'Other.exe' }, { exe: 'GAME.exe', highest: true }]
  expect(withReport(list, report({}))).toMatchObject([{ exe: 'GAME.exe', highest: true }, { exe: 'Other.exe' }])
})

test('Rust gets what it knows', () => {
  let sent = 0
  startCoach(() => sent++)
  expect(coachConfig().games).toEqual([{ exe: 'Old.exe', highest: false, quiet: true, last: { verdict: 'heavy', shown: 70 } }])
  tell({ payload: report({ closed: true, verdict: 'heavy', shown: 70, minutes: 20 }) })
  expect(sent).toBe(1)
  // Never found: its last session isn't worth a word
  expect(coachConfig().games[0]).toEqual({ exe: 'Game.exe', highest: false, quiet: true, last: null })
  expect(JSON.parse(stored.get('syncr.coachGames')!)).toHaveLength(2)

  const rust = readFileSync('src-tauri/src/performance_coach_box.rs', 'utf8')
  const names = (block: string) => [...rust.split(block)[1].split('\n}')[0].matchAll(/^ {2}(\w+)[,:]/gm)].map(([, name]) => name)
  const { messages, ...words } = coachConfig().words
  expect(Object.keys(messages).sort()).toEqual(names('enum Message {').map((name) => name[0].toLowerCase() + name.slice(1)).sort())
  expect(['messages', ...Object.keys(words)].sort()).toEqual(names('struct Words {').map((name) => name.replace(/_(\w)/g, (_, letter) => letter.toUpperCase())).sort())
  // {n} is left only where Rust fills it
  expect(Object.entries(messages).filter(([, texts]) => texts.join().includes('{')).map(([name]) => name)).toEqual(['lastSlow', 'lastRoom', 'lastFaster'])
})

test('no keys, no words about them', () => {
  expect(coachConfig().words).toMatchObject({ done: 'Ctrl+Alt+T: done', close: 'Ctrl+Alt+T: close', again: 'Ctrl+Alt+T: tune it again' })
  keys = undefined
  expect(coachConfig().words).toMatchObject({ done: '', close: '', again: '', least: 'At least 90', between: '90 to 160' })
})
