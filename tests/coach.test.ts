import { readFileSync } from 'node:fs'
import { expect, test, vi } from 'vitest'

// The performance overlay's coach, the page's side (coach.ts): what it keeps of each game, and what
// Rust gets. A word Rust doesn't know would stop the whole overlay.

vi.mock('../src/i18n', () => ({ t: (text: string, vars: Record<string, unknown> = {}) => text.replace(/\{(\w+)\}/g, (whole, name) => String(vars[name] ?? whole)) }))
let keys: string | undefined = 'Ctrl+Alt+T'
vi.mock('../src/shortcuts', () => ({ workingShortcutText: () => keys, onShortcutsChange: () => {} }))
let tell: (event: { payload: unknown }) => void = () => {}
let start = tell
vi.mock('../src/appearance', () => ({ currentZoom: () => 1 }))
const files: Record<string, string | null> = {} // the games' settings files, by the game's id
vi.mock('../src/platform', async () => ({ ...(await vi.importActual<object>('../src/platform')), isPcApp: () => true }))
vi.mock('../src/invoke', () => ({ invoke: async (_: string, { id }: { id: string }) => (files[id] ? { text: files[id], open: true, saved: null, changes: {} } : null) }))
const open = { apps: [] as object[], wanted: [20] }
vi.mock('../src/openApps', async () => ({ ...(await vi.importActual<object>('../src/openApps')), askOpenApps: async () => open }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async (event: string, run: typeof tell) => void (event === 'coach-playing' ? (start = run) : (tell = run)) }))
const stored = new Map<string, string>([['syncr.coachGames', '[{"exe":"Old.exe","found":true,"quiet":true,"last":{"verdict":"heavy","shown":70}},{"broken":1},null]']])
vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) })

const { FAR_UNDER, IDEAL, LEAST, aimHighest, coachConfig, forgetGame, gameName, nameFrom, onScale, readGameIcons, resultOf, resultWords, saveCoach, startCoach, withReport } = await import('../src/coach')
const { gameLook } = await import('../src/coachGames')

const report = (more: object) => ({ exe: 'Game.exe', verdict: null, shown: 0, load: 0, held: null, minutes: 1, found: false, closed: false, told: false, room: null, ...more })
const after = (...reports: object[]) => reports.reduce<ReturnType<typeof withReport>>((list, more) => withReport(list, report(more)), [])[0]

test('a game stays quiet once found or closed', () => {
  expect(after({}).quiet).toBeFalsy()
  expect(after({ verdict: 'heavy', minutes: 30 }).quiet).toBeFalsy()
  expect(after({ closed: true }, {}).quiet).toBe(true)
  expect(after({ found: true }, {})).toMatchObject({ quiet: true, found: true })
})

// A calm start, then the real game: the same session takes its balance back (performance_coach.rs, found)
test('a balance taken back is said at the next start', () => {
  const now = after({ found: true, verdict: 'balanced', shown: 120, held: 'fps', minutes: 4 }, { verdict: 'processor', shown: 83, held: 'cpu', minutes: 30 })
  expect(now).toMatchObject({ found: true, last: { verdict: 'processor', shown: 83 }, result: { verdict: 'processor', shown: 83, sure: true } })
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

// Its busy parts need the settings as they are: nothing to say next time, whatever its calm ones could take
test('room in the calm parts only is no reason to change anything', () => {
  const heavy = { verdict: 'heavy', shown: 70, minutes: 12 }
  const room = { verdict: 'room', shown: 120, load: 60, held: 'fps', minutes: 12 }
  expect(after(heavy, { ...room, room: 'calmOnly' }).last).toBeUndefined()
  expect(after(heavy, { ...room, verdict: 'overIdeal', room: 'calmOnly' }).last).toBeUndefined()
  expect(after(heavy, { ...room, room: 'calmOnly', minutes: 5 }).last).toMatchObject({ verdict: 'heavy' }) // too short
  // "So far": nothing is sure yet, even after a long session
  const soFar = { ...room, room: 'soFar', minutes: 30 }
  expect(after({ ...heavy, held: 'gpu' }, soFar)).toMatchObject({ last: { verdict: 'heavy' }, result: { verdict: 'heavy', sure: true } })
  expect(after(soFar)).toMatchObject({ last: undefined, result: { verdict: 'room', sure: false } })
  for (const size of ['little', 'lot']) expect(after({ ...room, room: size })).toMatchObject({ last: { verdict: 'room' }, result: { room: size } })
  // The processor is still what's slow
  expect(after({ ...room, verdict: 'processor', room: 'calmOnly' }).last).toMatchObject({ verdict: 'processor' })
})

test('a short session never replaces a result that is sure', () => {
  const heavy = { verdict: 'heavy', shown: 70, load: 97, held: 'gpu' }
  const room = { verdict: 'room', shown: 180, load: 60, held: 'cpu' }
  const balanced = { verdict: 'balanced', shown: 120, load: 95, held: 'gpu', found: true }
  expect(after({ minutes: 20 }).result).toBeUndefined()
  expect(after({ ...heavy, minutes: 2 }).result).toMatchObject({ ...heavy, sure: false })
  // Being tuned: the latest one counts
  expect(after({ ...heavy, minutes: 2 }, { ...room, minutes: 5 }).result).toMatchObject(room)
  expect(after(balanced, { ...room, minutes: 5 }, {}).result).toMatchObject({ verdict: 'balanced', sure: true })
  expect(after(balanced, { ...room, minutes: 10 }).result).toMatchObject({ verdict: 'room', sure: true })
  expect(after(balanced).played).toBeGreaterThan(Date.now() - 5000)
})

test('every verdict Rust has gets its words and its place on the scale', () => {
  const rust = readFileSync('src-tauri/src/performance_coach.rs', 'utf8')
  const verdicts = [...rust.matchAll(/Verdict::\w+ => "(\w+)"/g)].map(([, name]) => name)
  expect(verdicts).toHaveLength(9)
  const at = (verdict: string, shown = 120, load = 90, held = 'gpu') => onScale({ verdict, shown, load, held, goal: '', sure: true })
  for (const verdict of verdicts) {
    for (const held of ['gpu', 'cpu', 'fps']) expect(resultWords({ verdict, shown: 1, load: 1, held, goal: '', sure: true })?.join()).not.toMatch(/[{✓]|^$/)
    for (const shown of [0, 40, 89, 500]) {
      const place = at(verdict, shown, 50)
      if (['balanced', 'top', 'stutters'].includes(verdict)) expect(place).toBe(50)
      else if (['room', 'overIdeal'].includes(verdict)) expect(place > 64 && place <= 96).toBe(true)
      else expect(place >= 4 && place < 36).toBe(true)
    }
  }
  expect(at('heavy', 85)).toBeGreaterThan(at('heavy', 60))
  expect(at('room', 120, 45)).toBeGreaterThan(at('room', 120, 75))
  expect(resultWords({ verdict: 'room', shown: 1, load: 1, held: 'fps', goal: '', sure: true })?.[1]).toMatch('same frames')
  expect(resultWords({ verdict: 'something newer', shown: 1, load: 1, held: 'gpu', goal: '', sure: true })).toBeUndefined()
})

test('a little or a lot, with the same numbers as Rust', () => {
  const rust = readFileSync('src-tauri/src/performance_coach.rs', 'utf8')
  const number = (name: string) => Number(rust.match(new RegExp(`const ${name}: f64 = ([0-9.]+);`))?.[1])
  expect(FAR_UNDER).toBe(number('FAR_UNDER'))
  const said = (verdict: string, shown: number, load: number, held = 'gpu', room?: string) => resultWords({ verdict, shown, load, held, room, goal: '', sure: true })![1]
  expect([said('heavy', 71, 97), said('heavy', 73, 97)]).toEqual(['Lower the graphics a lot: shadows first, then fog and effects.', 'Lower the graphics a little: shadows first, then fog and effects.'])
  // Better graphics: as Rust found it, from the busy parts; one kept before that: a little
  expect([said('room', 120, 50, 'cpu', 'lot'), said('room', 120, 50, 'cpu')]).toEqual(['Raise the quality a lot: it should cost few frames.', 'Raise the quality a little: it should cost few frames.'])
  expect([said('room', 120, 50, 'fps', 'lot'), said('room', 120, 50, 'fps', 'little')]).toEqual(['Raise the quality a lot: you should keep the same frames.', 'Raise the quality a little: you should keep the same frames.'])
  expect([said('overIdeal', 300, 97, 'gpu', 'lot'), said('overIdeal', 300, 97, 'gpu', 'little')]).toEqual(['Raise the quality a lot, or set a frame limit around 160.', 'Raise the quality a little, or set a frame limit around 160.'])
  const names = [...rust.matchAll(/Room::\w+ => "(\w+)"/g)].map(([, name]) => name)
  expect(names).toEqual(['soFar', 'calmOnly', 'little', 'lot'])
  const all = (verdict: string) => names.map((room) => resultWords({ verdict, shown: 170, load: 50, held: 'cpu', room, goal: '', sure: true })![0])
  expect(all('room')).toEqual(['Room so far', 'Room in calm parts only', 'Room for better graphics', 'Room for better graphics'])
  expect(all('overIdeal')).toEqual(all('room'))
  expect([said('room', 120, 50, 'cpu', 'calmOnly'), said('overIdeal', 300, 97, 'gpu', 'calmOnly')]).toEqual(['Busy parts use the whole graphics card: keep these settings.', 'Busy parts run slower: keep these settings, or set a frame limit around 160.'])
  // On the scale: still balanced, then just over it
  const place = (room: string) => onScale({ verdict: 'room', shown: 120, load: 50, held: 'fps', room, goal: '', sure: true })
  expect(place('calmOnly') < 64 && place('soFar') > 64 && place('soFar') < place('little')).toBe(true)
  // The processor's: with a card that has room, what to raise too
  expect(names.map((room) => said('processor', 70, 60, 'cpu', room).includes('has room'))).toEqual([false, false, true, true])
  // The others have no size
  expect(said('processor', 20, 20, 'cpu')).toMatch('view distance')
  expect(said('faster', 20, 20, 'fps')).toMatch('Fine if you chose it')
})

test('one line per game, the last played first, the rest kept', () => {
  const list = [{ exe: 'Other.exe' }, { exe: 'GAME.exe', highest: true }]
  expect(withReport(list, report({}))).toMatchObject([{ exe: 'GAME.exe', highest: true }, { exe: 'Other.exe' }])
})

test('Rust gets what it knows', () => {
  let sent = 0
  startCoach(() => sent++)
  expect(coachConfig().games).toEqual([{ exe: 'Old.exe', highest: false, quiet: true, last: { verdict: 'heavy', shown: 70 } }])
  tell({ payload: report({ closed: true, verdict: 'heavy', shown: 70, load: 97, held: 'gpu', minutes: 20 }) })
  expect(sent).toBe(1)
  // Never found: its last session isn't worth a word
  expect(coachConfig().games[0]).toEqual({ exe: 'Game.exe', highest: false, quiet: true, last: null })
  expect(JSON.parse(stored.get('syncr.coachGames')!)).toHaveLength(2)
  const [first] = JSON.parse(stored.get('syncr.coachGames')!)
  expect(resultOf(first)).toMatchObject({ verdict: 'heavy', held: 'gpu' })

  const rust = readFileSync('src-tauri/src/performance_coach_box.rs', 'utf8')
  const names = (block: string) => [...rust.split(block)[1].split('\n}')[0].matchAll(/^ {2}(\w+)[,:]/gm)].map(([, name]) => name)
  const { messages, ...words } = coachConfig().words
  expect(Object.keys(messages).sort()).toEqual(names('enum Message {').map((name) => name[0].toLowerCase() + name.slice(1)).sort())
  expect(['messages', ...Object.keys(words)].sort()).toEqual(names('struct Words {').map((name) => name.replace(/_(\w)/g, (_, letter) => letter.toUpperCase())).sort())
  // {n} is left only where Rust fills it
  expect(Object.entries(messages).filter(([, texts]) => texts.join().includes('{')).map(([name]) => name)).toEqual(['lastSlow', 'lastRoom', 'lastFaster', 'lastStutters'])
})

test('its page changes what Rust gets', async () => {
  let sent = 0
  startCoach(() => sent++)
  const config = (exe: string) => coachConfig().games.find((game) => game.exe === exe)
  const kept = () => JSON.parse(stored.get('syncr.coachGames')!)
  // Another aim: starts afresh, its result waits
  expect(config('Game.exe')?.quiet).toBe(true)
  aimHighest('game.exe', true)
  expect(config('Game.exe')).toEqual({ exe: 'Game.exe', highest: true, quiet: false, last: null })
  expect(resultOf(kept()[0])).toBeUndefined()
  aimHighest('Game.exe', false)
  expect(resultOf(kept()[0])).toMatchObject({ verdict: 'heavy' })
  // The two numbers: "ideally" stays above
  saveCoach({ least: 120 })
  expect(coachConfig()).toMatchObject({ least: 120, ideal: 160 })
  expect(resultOf(kept()[0])).toBeUndefined()
  expect(config('Old.exe')).toMatchObject({ quiet: true, last: null })
  for (const least of LEAST) {
    saveCoach({ ideal: 40 })
    saveCoach({ least })
    expect(coachConfig().ideal).toBeGreaterThan(least)
    expect(IDEAL).toContain(coachConfig().ideal)
  }
  saveCoach({ least: 90, ideal: 160 })
  expect(resultOf(kept()[0])).toMatchObject({ verdict: 'heavy' })
  // Its name and icon come once, from its window
  open.apps = [{ exe: 'GAME.exe', name: 'GameSteam', title: ' My Game ', icons: { 20: 'data:image/png,a' } }]
  tell({ payload: report({}) })
  await vi.waitFor(() => expect(kept()[0]).toMatchObject({ exe: 'Game.exe', name: 'My Game', icons: { 20: 'data:image/png,a' } }))
  open.apps = [{ exe: 'Game.exe', name: 'GameSteam', title: 'Loading', icons: { 20: 'data:image/png,a', 30: 'data:image/png,b' } }]
  tell({ payload: report({}) })
  open.wanted = [30]
  await readGameIcons()
  expect(kept()[0]).toMatchObject({ name: 'My Game', icons: { 30: 'data:image/png,b' } })
  sent = 0
  forgetGame('game.exe')
  expect([sent, kept().map((game: { exe: string }) => game.exe)]).toEqual([1, ['Old.exe']])
})

test('a name keeps only what its title always says', () => {
  const after = (...titles: string[]) => titles.reduce<string | undefined>((kept, title) => nameFrom(kept, { title, name: 'larp' }), undefined)
  const live = (fps: number, ms: number) => `Americas | larp ${fps} fps ${ms} ms/frame 6746 draws/frame`
  expect(after(live(35, 28.6), live(35, 28.4), live(60, 16.6))).toBe('Americas | larp')
  expect(after(live(35, 28.6), live(60, 16.6), live(35, 28.6), '')).toBe('Americas | larp')
  expect(after('Game - Level 1', 'Game - Menu')).toBe('Game')
  expect(after('Game [35fps]', 'Game [60fps]')).toBe('Game')
  // Always the same, a number of its own included
  expect(after(' Path of Exile 2 ', 'Path of Exile 2')).toBe('Path of Exile 2')
  expect(after('S.T.A.L.K.E.R. 2: Heart', 'S.T.A.L.K.E.R. 2: Heart')).toBe('S.T.A.L.K.E.R. 2: Heart')
  // Nothing in common: another window, or it starts with the live number
  expect(after('My Game', 'Loading')).toBe('My Game')
  // Its first words only: another window too
  expect(after('Call of Duty: Modern Warfare 4', 'Call of Duty HQ', 'Call of Duty: Modern Warfare 4')).toBe('Call of Duty: Modern Warfare 4')
  expect(after('Forza Horizon 5', 'Forza Horizon Launcher')).toBe('Forza Horizon 5')
  expect(after('Game', 'Game - Menu')).toBe('Game')
  expect(after('Game | Menu', 'Game')).toBe('Game')
  expect(after('Game (Loading)', 'Game 35 fps')).toBe('Game')
  expect(after('35 fps | Game', '60 fps | Game', '61 fps | Game')).toBe('larp')
  expect(after('')).toBe('larp')
})

test('two games with one name say which is which', () => {
  const [larp, tequila, other] = [{ exe: 'larp.exe', name: 'Americas' }, { exe: 'Tequila.exe', name: 'Americas' }, { exe: 'other.exe' }]
  const names = (...all: { exe: string; name?: string }[]) => all.map((game) => gameName(game, all))
  expect(names(larp, tequila, other)).toEqual(['Americas (larp)', 'Americas (Tequila)', 'other'])
  expect(names(larp, other, { exe: 'third.exe' })).toEqual(['Americas', 'other', 'third'])
  expect(gameLook('LARP.exe', [larp, tequila]).name).toBe('Americas (larp)')
  expect(gameLook('other.exe', [larp, other], { name: 'Added', icons: {} }).name).toBe('Added')
})

test('a live title is corrected while the game is played, and again once deleted', async () => {
  startCoach(() => {})
  const kept = () => JSON.parse(stored.get('syncr.coachGames')!).find((game: { exe: string }) => game.exe === 'live.exe')
  const play = async (title: string, name: string) => {
    open.apps = [{ exe: 'live.exe', name: 'live', title, icons: { 20: 'data:image/png,a' } }]
    tell({ payload: report({ exe: 'live.exe' }) })
    await vi.waitFor(() => expect(kept()?.name).toBe(name))
  }
  await play('Live 35 fps', 'Live 35 fps')
  await play('Live 60 fps', 'Live')
  for (let i = 0; i < 6; i++) await play('Live 60 fps', 'Live') // past the looks it takes
  forgetGame('LIVE.exe')
  await play('Live 40 fps', 'Live 40 fps')
  forgetGame('live.exe')
})

test('a window without a title at first: named once it has one', async () => {
  startCoach(() => {})
  const kept = () => JSON.parse(stored.get('syncr.coachGames')!).find((game: { exe: string }) => game.exe === 'late.exe')
  const look = (title: string) => {
    open.apps = [{ exe: 'late.exe', name: 'LateSteam', title, icons: { 20: 'data:image/png,a' } }]
    tell({ payload: report({ exe: 'late.exe' }) })
    return new Promise((resolve) => setTimeout(resolve))
  }
  await look('')
  expect(kept()).toMatchObject({ icons: { 20: 'data:image/png,a' } })
  expect(kept().name).toBe(undefined)
  await look('Late Game')
  expect(kept().name).toBe('Late Game')
  forgetGame('late.exe')
  // None ever comes: its program's own name, at the last look
  for (let i = 0; i < 4; i++) await look('')
  expect(kept().name).toBe(undefined)
  await look('')
  expect(kept().name).toBe('LateSteam')
  forgetGame('late.exe')
})

test('a game whose settings are known gets its own advice', async () => {
  let sent = 0
  startCoach(() => sent++)
  expect(coachConfig().advice).toEqual([])
  start({ payload: 'ELDENRING.exe' })
  await vi.waitFor(() => expect(sent).toBe(1))
  const [{ exe, says }] = coachConfig().advice
  expect([exe, Object.keys(says)]).toEqual(['eldenring.exe', ['heavy', 'heavyFar', 'faster']])
  expect(says.heavy).toEqual(['Lower the graphics a little. In this game, at most:', [['Shadow Quality', '', 'High'], ['Volumetric Quality', '', 'High'], ['Effects Quality', '', 'Medium'], ['Lighting Quality', '', 'Low']]])
  expect(says.heavyFar).toEqual(['Lower the graphics a lot. In this game, at most:', [['Shadow Quality', '', 'Medium'], ['Volumetric Quality', '', 'Medium'], ['Effects Quality', '', 'Medium'], ['Lighting Quality', '', 'Low']]])
  // Rust takes them for the same messages
  for (const message of Object.keys(says)) expect(Object.keys(coachConfig().words.messages)).toContain(message)
  // Again: nothing new to say. A game that isn't in the list: the general advice.
  start({ payload: 'eldenring.exe' })
  start({ payload: 'Unknown.exe' })
  // Known by its name only, which comes with its first report
  open.apps = [{ exe: 'renamed.exe', name: 'renamed', title: 'SILENT HILL 2', icons: { 20: 'data:image/png,a' } }]
  start({ payload: 'renamed.exe' })
  tell({ payload: report({ exe: 'renamed.exe' }) })
  await vi.waitFor(() => expect(coachConfig().advice.map(({ exe }) => exe)).toEqual(['eldenring.exe', 'renamed.exe']))
  expect(sent).toBe(4) // the two, its report and its name
  forgetGame('renamed.exe')
})

test('a game SyncR can read: only what is worth a change, as it is now', async () => {
  let sent = 0
  startCoach(() => sent++)
  const says = (exe: string): Record<string, unknown> | undefined => coachConfig().advice.find((game) => game.exe === exe)?.says
  const file = (values: Record<string, string>) => `<config>${Object.entries(values).map(([name, value]) => `<${name}>${value}</${name}>`).join('')}</config>`
  // Nightreign has Elden Ring's settings: nothing until its file is read
  start({ payload: 'nightreign.exe' })
  await vi.waitFor(() => expect(sent).toBe(1))
  expect(says('nightreign.exe')).toBeUndefined()
  files.nightreign = file({ ShadowQuality: 'MAX', TextureQuality: 'LOW' })
  start({ payload: 'nightreign.exe' })
  await vi.waitFor(() => expect(sent).toBe(2))
  const raised = [['Texture Quality', 'Low', 'Maximum']]
  expect(says('nightreign.exe')).toEqual({
    heavy: ['Lower the graphics a little. As in Elden Ring:', [['Shadow Quality', 'Maximum', 'High']]],
    heavyFar: ['Lower the graphics a lot. As in Elden Ring:', [['Shadow Quality', 'Maximum', 'Medium']]],
    faster: ['Lower the graphics step by step. As in Elden Ring:', [['Shadow Quality', 'Maximum', 'Medium']]],
    room: ['Raise the quality a little. As in Elden Ring:', raised],
    roomFar: ['Raise the quality a lot. As in Elden Ring:', raised],
    roomLimit: ['Raise the quality a little. As in Elden Ring:', raised],
    roomLimitFar: ['Raise the quality a lot. As in Elden Ring:', raised],
    overIdeal: ['Raise the quality a little, or set a frame limit around 160. As in Elden Ring:', raised],
    overIdealFar: ['Raise the quality a lot, or set a frame limit around 160. As in Elden Ring:', raised],
    processorRoom: ['Try lower view distance, crowds or physics. The graphics card has room: raising this should cost few frames. As in Elden Ring:', raised],
  })
  // Rust takes them for the same messages
  for (const message of Object.keys(says('nightreign.exe')!)) expect(Object.keys(coachConfig().words.messages)).toContain(message)
  // More to raise: 2 for a little, 4 for a lot, and none that costs the processor too when that's what is slow
  files.nightreign = file({ TextureQuality: 'LOW', GrassQuality: 'LOW', SSAO: 'LOW', ReflectionQuality: 'LOW', ShadowQuality: 'LOW' })
  start({ payload: 'nightreign.exe' })
  await vi.waitFor(() => expect(sent).toBe(3))
  const names = (message: string) => (says('nightreign.exe')![message] as [string, string[][]])[1].map(([name]) => name)
  for (const message of ['room', 'roomLimit', 'overIdeal']) expect(names(message)).toEqual(['Texture Quality', 'Grass Quality'])
  for (const message of ['roomFar', 'roomLimitFar', 'overIdealFar']) expect(names(message)).toEqual(['Texture Quality', 'Grass Quality', 'SSAO', 'Reflection Quality'])
  expect(names('processorRoom')).toEqual(['Texture Quality', 'SSAO'])
  // Changed while it's played, seen with its next report. Every other setting unknown: "at most".
  files.nightreign = file({ TextureQuality: 'MAX' })
  tell({ payload: report({ exe: 'nightreign.exe' }) })
  await vi.waitFor(() => expect(says('nightreign.exe')!.heavy).toEqual(['Lower the graphics a little. In this game, at most:', [['Shadow Quality', '', 'High'], ['Volumetric Quality', '', 'High'], ['Effects Quality', '', 'Medium'], ['Lighting Quality', '', 'Low']]]))
  expect(Object.keys(says('nightreign.exe')!)).toEqual(['heavy', 'heavyFar', 'faster']) // nothing to raise: the usual sentence
  // Can't be read for a moment: as it was
  const before = says('nightreign.exe')
  files.nightreign = null
  tell({ payload: report({ exe: 'nightreign.exe' }) })
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(says('nightreign.exe')).toEqual(before)
  // Everything as low as it gets
  files.sekiro = file(Object.fromEntries(['TextureQuality', 'SSAO', 'DepthOfField', 'MotionBlur', 'ShadowQuality', 'LightingQuality', 'EffectsQuality', 'VolumetricEffectQuality', 'ReflectionQuality', 'WaterSurfaceQuality', 'ShadeQuality'].map((name) => [name, 'DISABLE'])))
  start({ payload: 'sekiro.exe' })
  await vi.waitFor(() => expect(says('sekiro.exe')?.heavy).toEqual(['Your settings are already as low as recommended. Try a lower resolution, or DLSS if the game has it.', []]))
  forgetGame('nightreign.exe')
})

test('no keys, no words about them', () => {
  expect(coachConfig().words).toMatchObject({ done: 'Ctrl+Alt+T: done', close: 'Ctrl+Alt+T: close', again: 'Ctrl+Alt+T: tune it again' })
  keys = undefined
  expect(coachConfig().words).toMatchObject({ done: '', close: '', again: '', least: 'At least 90', between: '90 to 160' })
})

test('a goal chosen before the coach knows the game', () => {
  aimHighest('Brand.exe', true)
  aimHighest('BRAND.exe', false)
  expect(coachConfig().games.filter((game) => /^brand/i.test(game.exe))).toMatchObject([{ exe: 'Brand.exe', highest: false }])
  forgetGame('Brand.exe')
})
