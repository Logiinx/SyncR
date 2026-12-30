import { expect, test, vi } from 'vitest'
import { aboutFor, findGame, isChange, KNOWN_GAMES, loadList, matchingGames, profilesOf, settingsFor, settingsOf, setupFor, type GameAbout, type GameSettings, type GameTip } from '../src/gameSettings'
import allAbout from '../src/gameSettingsAbout.json'
import data from '../src/gameSettingsList.json'
import allTips from '../src/gameSettingsTips.json'

vi.mock('../src/i18n', () => ({})) // needs a page

// The settings to lower in each game: the list itself, and finding a game in it

const list = data as unknown as GameSettings[]
const id = (exe: string, name?: string) => findGame(list, exe, name)?.id

test('a game is found by its program', () => {
  expect(id('Sekiro.exe')).toBe('sekiro')
  expect(id('SEKIRO.EXE', 'Something else')).toBe('sekiro')
  expect(id('b1-Win64-Shipping.exe')).toBe('wukong')
  expect(id('FortniteClient-Win64-Shipping.exe')).toBe('fortnite')
})

test('else by its exact name', () => {
  expect(id('renamed.exe', '  SILENT HILL 2 ')).toBe('sh2')
  expect(id('renamed.exe', 'HELLDIVERS™ 2')).toBe('helldivers2')
  expect(id('renamed.exe', 'God of War Ragnarok')).toBe('gow')
  expect(id('renamed.exe', "Marvel's Spider-Man 2")).toBe('spider')
  // Another game of the same series, or a name that only starts the same
  expect(id('nightreign.exe', 'ELDEN RING NIGHTREIGN')).toBeUndefined()
  expect(id('GTA5.exe', 'Grand Theft Auto V')).toBeUndefined()
  expect(id('SILENT HILL.exe', 'Silent Hill')).toBeUndefined()
  for (const name of ['', '   ', '™', undefined]) expect(id('Game.exe', name)).toBeUndefined()
})

test('a program two games share needs the name too', () => {
  for (const exe of ['PathOfExileSteam.exe', 'PathOfExile_x64Steam.exe']) {
    expect(id(exe, 'Path of Exile 2')).toBe('poe2')
    expect(id(exe, 'Path of Exile')).toBeUndefined()
    expect(id(exe)).toBeUndefined()
  }
  expect(id('KingdomCome.exe', 'Kingdom Come: Deliverance')).toBeUndefined()
  expect(id('KingdomCome.exe', 'Kingdom Come: Deliverance II')).toBe('kcd')
})

test('all the games: how many, and what the search finds', async () => {
  expect(KNOWN_GAMES, 'KNOWN_GAMES in gameSettings.ts').toBe((await loadList()).length)
  const found = (query: string) => matchingGames(list, query).map((game) => game.id)
  expect(found('')).toHaveLength(list.length)
  expect(found('  ')).toHaveLength(list.length)
  expect(found('spiderman').sort()).toEqual(['spider', 'spidermanremastered'])
  expect(found('assassins creed').sort()).toEqual(['blackflag', 'shadows'])
  expect(found('RAGNAROK')).toEqual(['gow'])
  expect(found('hunt witcher')).toEqual(['witcher'])
  expect(found('rdr2')).toEqual(['rdr2'])
  expect(found('zzz')).toEqual([])
})

test('the list is loaded when asked', async () => {
  expect((await settingsFor('eldenring.exe'))?.name).toBe('Elden Ring')
  expect(await settingsFor('Game.exe', 'Some game')).toBeUndefined()
  // Nightreign isn't one of the site's: its own entry, never taken for Elden Ring itself
  for (const game of [await settingsFor('nightreign.exe'), await settingsFor('renamed.exe', 'ELDEN RING NIGHTREIGN')]) expect(game).toMatchObject({ id: 'nightreign', like: 'eldenring' })
})

test('the settings of each setup', () => {
  const witcher = list.find((game) => game.id === 'witcher')!
  const setup = (profile: string, ray: string) => settingsOf(witcher, witcher.setups.findIndex((one) => one.profile === profile && one.ray === ray))
  const one = (settings: ReturnType<typeof setup>, name: string) => settings.find((setting) => setting.name === name)
  expect(one(setup('performance', 'off'), 'Screen Space Reflections')).toEqual({ name: 'Screen Space Reflections', from: 'High', to: [{ text: 'Low', tested: true }], note: undefined })
  expect(one(setup('performance', 'on'), 'Screen Space Reflections')?.to[0].text).toBe('High')
  expect(one(setup('quality', 'off'), 'Grass Density')?.to).toEqual([{ text: 'Medium', tested: true }, { text: 'High', tested: false }])
  expect(one(setup('quality', 'off'), 'Water Quality')?.to).toEqual([{ text: 'High or above', tested: true }])
  expect(one(setup('quality', 'off'), 'Terrain Quality')?.note).toBe('broken')
  // Ray tracing's own settings only when it's on
  expect(one(setup('quality', 'off'), 'Ray Traced Shadows')).toBeUndefined()
  expect(one(setup('quality', 'on'), 'Ray Traced Shadows')?.to[0].text).toBe('Off')
})

test('what to change from the highest settings', () => {
  const setting = (from: string, ...to: string[]) => isChange({ name: '', from, to: to.map((text) => ({ text, tested: true })) })
  expect(setting('Ultra', 'High')).toBe(true)
  expect(setting('Ultra', 'Ultra')).toBe(false)
  expect(setting('Ultra', 'High', 'Ultra')).toBe(true) // the lower one is fine too
  expect(setting('', 'Quality')).toBe(true) // the highest isn't known
  expect(setting('Default')).toBe(false) // your choice
})

test('each profile can be picked with each ray tracing mode, with the same settings in the same order', () => {
  for (const game of list) {
    const { profiles, rays } = profilesOf(game)
    for (const ray of rays) {
      const names = profiles.map((profile) => {
        const setup = setupFor(game, profile, ray)
        expect(setup, `${game.name}, ${profile}, ${ray}`).toBeGreaterThanOrEqual(0)
        return settingsOf(game, setup).map(({ name }) => name).join()
      })
      expect(new Set(names).size, game.name).toBe(1)
    }
  }
})

test('every game in the list is complete', () => {
  expect(list.length).toBeGreaterThan(40)
  const files = list.flatMap((game) => game.files)
  expect(new Set(files).size).toBe(files.length)
  expect(new Set(list.map((game) => game.id)).size).toBe(list.length)
  const notes = ['taste', 'broken', 'memory', 'memory8', 'memory8medium', 'memory8at1440', 'memory8highWithRay', 'memory8noRay', 'memory12withRay']
  for (const game of list) {
    expect(game.files.join(), game.name).toBe(game.files.join().toLowerCase())
    // Each profile once per ray tracing mode
    expect(new Set(game.setups.map(({ profile, ray }) => profile + ray)).size, game.name).toBe(game.setups.length)
    for (const [name, ...parts] of game.rows) for (const part of parts) if (Array.isArray(part)) expect(part, `${game.name}, ${name}`).toHaveLength(game.setups.length)
    game.setups.forEach(({ fps }, setup) => {
      const settings = settingsOf(game, setup)
      expect(settings.length, game.name).toBeGreaterThan(3)
      expect(settings.some(({ from, to }) => to[0]?.text !== from), game.name).toBe(true)
      for (const { name, from, to, note } of settings) {
        expect(`${name}${from}${to.map(({ text }) => text)}`, `${game.name}, ${name}`).not.toMatch(/[↑↓*—]|undefined|nconfirmed|N\/A|Not applicable|dependent|optional/)
        if (!to.length) expect(note).toBe('taste')
        if (note) expect(notes).toContain(note)
      }
      if (fps) expect(fps.to > 20 && (fps.from === undefined ? fps.gain === undefined : fps.gain! > 0 && Math.abs((fps.to / fps.from - 1) * 100 - fps.gain!) < 2.5), `${game.name}: ${fps.from} to ${fps.to}, ${fps.gain}%`).toBe(true)
    })
  }
})

test('textures: never the ones the test used as the highest, a note about 8 GB on the right value', () => {
  const of = (id: string, name: string) => settingsOf(list.find((game) => game.id === id)!, 0).find((setting) => setting.name === name)!
  for (const [id, name] of [['tlou2', 'Characters Texture Quality'], ['spider', 'Texture Quality'], ['re9', 'Texture Quality'], ['indy', 'Texture Pool Size']]) {
    expect(of(id, name).from, id).toBe('')
    expect(isChange(of(id, name)), id).toBe(true) // one to set, not to leave as it is
  }
  for (const game of list) for (const [name, from] of game.rows) if (/textur.*(quality|resolution)|pool/i.test(name)) expect(from, `${game.name}, ${name}`).not.toMatch(/^(Low|Medium)$/)
  // On the site: "Use Medium on 8 GB GPUs", "Very High or Ultra if VRAM permits"
  expect(of('phantom', 'Environment Texture Quality')).toMatchObject({ note: 'memory8medium', to: [{ text: 'Very High' }, { text: 'Ultra' }] })
  // One test for two profiles that aren't the same
  expect(list.find((game) => game.id === 'poe2')!.setups.map(({ fps }) => fps?.about)).toEqual(['shared', 'shared'])
})

test('the tips: every game has some, in both languages, short, each about a setting of its list or with a title', () => {
  const tips = allTips as unknown as Record<string, GameTip[]>
  expect(Object.keys(tips).sort()).toEqual(list.map((game) => game.id).sort())
  for (const { id, rows } of list) {
    const names = rows.map(([name]) => name)
    expect(tips[id].length, id).toBeGreaterThan(1)
    // One per setting or title: only the first would show
    expect(new Set(tips[id].map(([about]) => String(about))).size, id).toBe(tips[id].length)
    for (const [about, en, fr] of tips[id]) {
      const where = `${id}, ${about}`
      if (typeof about === 'string') expect(names, where).toContain(about)
      else {
        expect(about, where).toHaveLength(2)
        expect(names, where).not.toContain(about[0]) // it has a line to go under
      }
      expect(en.length > 10 && en.length <= 105, `${where}: ${en.length}`).toBe(true)
      expect(fr.length > 10 && fr.length <= 120, `${where}: ${fr.length}`).toBe(true)
      expect(en + fr, where).not.toMatch(/['"]| {2}/)
      expect(fr, where).not.toMatch(/\d (%|Go)|\d%|[^ ][:;!?]/) // French spacing
      expect(en.match(/\d+/g)?.join(), where).toBe(fr.replace(/(\d),(\d)/g, '$1.$2').match(/\d+/g)?.join()) // the same numbers
      expect(en.endsWith('.') && fr.endsWith('.'), where).toBe(true)
    }
  }
})

test('what each setting does: all of them, in both languages, short, and none for a setting no game has', async () => {
  for (const game of await loadList()) {
    const about = await aboutFor(game)
    for (const [name] of game.rows) expect(about.has(name), `${game.name}, ${name}`).toBe(true)
  }
  for (const [id, group] of Object.entries(allAbout as unknown as Record<string, GameAbout[]>)) {
    const games = list.filter((game) => id === 'all' || game.id === id)
    const names = group.flatMap(([names]) => names)
    expect(new Set(names).size, id).toBe(names.length) // only the last one would show
    for (const name of names) expect(games.some(({ rows }) => rows.some(([row]) => row === name)), `${id}, ${name}`).toBe(true)
    for (const [[name], en, fr] of group) {
      const where = `${id}, ${name}`
      expect(en.length > 10 && en.length <= 150, `${where}: ${en.length}`).toBe(true)
      expect(fr.length > 10 && fr.length <= 165, `${where}: ${fr.length}`).toBe(true)
      expect(en + fr, where).not.toMatch(/['"]| {2}/)
      expect(fr, where).not.toMatch(/\d%|[^ ][:;!?]/) // French spacing
      expect(en.endsWith('.') && fr.endsWith('.'), where).toBe(true)
    }
  }
})

test('a name that means something else in a game has its own words there', async () => {
  const words = async (id: string, name: string) => (await aboutFor((await loadList()).find((game) => game.id === id)!)).get(name)![1]
  expect(await words('kcd', 'Texture Quality')).toContain('In this game')
  expect(await words('ghost', 'Texture Quality')).not.toContain('In this game')
  expect(await words('nightreign', 'Shader Quality')).toBe(await words('eldenring', 'Shader Quality')) // its settings are Elden Ring's
  expect(await words('sekiro', 'Shader Quality')).not.toBe(await words('eldenring', 'Shader Quality'))
})
