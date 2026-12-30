import { expect, test, vi } from 'vitest'
import { toLower, toRaise, type Named } from '../src/gameAdvice'
import { bestOf, FILES, isKnown, levelsOf, type Current } from '../src/gameFiles'
import { loadList, settingsOf } from '../src/gameSettings'

vi.mock('../src/i18n', () => ({})) // needs a page

// Which of a game's settings the coach's box names

const list = await loadList()
const game = (id: string) => list.find((one) => one.id === id)!
const said = (named: Named[]) => named.map(([name, now, to]) => `${name}: ${now} → ${to}`)
// Every setting that can be read, at one level: 0 the lowest, 1 the highest
const allAt = (id: string, level: 0 | 1): Current =>
  Object.fromEntries(Object.keys(FILES[id].keys).map((name) => [name, levelsOf(id, name).at(level ? -1 : 0)!]))

// The user's own (2026-12-30)
const SEKIRO: Current = { 'Texture Quality': 'Max', 'Antialiasing Application': 'On', SSAO: 'Max', 'Depth of Field': 'Low', 'Motion Blur': 'Low', 'Shadow Quality': 'Max', 'Lighting Quality': 'Max', 'Effects Quality': 'Max', 'Volumetric Quality': 'Max', 'Reflection Quality': 'Max', 'Water Surface Quality': 'High', 'Shader Quality': 'High' }
const NIGHTREIGN: Current = { 'Texture Quality': 'Medium', 'Antialiasing Quality': 'High', SSAO: 'Off', 'Depth of Field': 'Off', 'Motion Blur': 'Off', 'Shadow Quality': 'Medium', 'Lighting Quality': 'Medium', 'Effects Quality': 'Medium', 'Volumetric Quality': 'Medium', 'Reflection Quality': 'High', 'Water Surface Quality': 'High', 'Shader Quality': 'High', 'Global Illumination Quality': 'High', 'Grass Quality': 'Medium' }

test('only what is too high, then the next ones once those are lowered', () => {
  const now = { ...SEKIRO }
  const rounds = []
  for (let named = toLower(game('sekiro'), false, now); named.length; named = toLower(game('sekiro'), false, now)) {
    rounds.push(said(named))
    for (const [name, , to] of named) now[name] = to
  }
  expect(rounds).toEqual([
    ['Shadow Quality: Max → Medium', 'Volumetric Quality: Max → Medium', 'Effects Quality: Max → High', 'Lighting Quality: Max → High'],
    ['Reflection Quality: Max → High', 'SSAO: Max → Medium', 'Shader Quality: High → Medium', 'Motion Blur: Low → Off'],
    ['Water Surface Quality: High → Low', 'Texture Quality: Max → High'], // the textures last
  ])
})

test('nothing too high: the lower values that are fine too, then nothing', () => {
  const named = toLower(game('nightreign'), false, NIGHTREIGN)
  expect(said(named)).toEqual(['Effects Quality: Medium → Low', 'Lighting Quality: Medium → Low'])
  const lowered = { ...NIGHTREIGN, 'Effects Quality': 'Low', 'Lighting Quality': 'Low' }
  expect([toLower(game('nightreign'), false, lowered), toLower(game('nightreign'), true, lowered)]).toEqual([[], []])
})

test('a little: the profile for the looks first, a lot: the one for the frames', () => {
  const now = { ...NIGHTREIGN, 'Shadow Quality': 'Maximum', 'Grass Quality': 'High' }
  expect(said(toLower(game('eldenring'), false, now))).toEqual(['Shadow Quality: Maximum → High'])
  expect(said(toLower(game('eldenring'), true, now))).toEqual(['Shadow Quality: Maximum → Medium', 'Grass Quality: High → Medium'])
  // Quality is reached: on to Performance
  expect(said(toLower(game('eldenring'), false, { ...now, 'Shadow Quality': 'High' }))).toEqual(['Shadow Quality: High → Medium', 'Grass Quality: High → Medium'])
  // Ray tracing costs the most
  expect(said(toLower(game('eldenring'), false, { ...now, 'Ray Tracing Quality': 'High' }))[0]).toBe('Ray Tracing Quality: High → Off')
})

test('Path of Exile 2: Bloom at 75 % is lower than the recommended 100 %', () => {
  for (const Bloom of ['0%', '25%', '50%', '75%']) {
    expect(toLower(game('poe2'), false, { Bloom }).map(([name]) => name)).not.toContain('Bloom')
    expect(said(toRaise(game('poe2'), { Bloom }))).toEqual([`Bloom: ${Bloom} → 100%`])
  }
})

test('ambient occlusion, however the game writes it', () => {
  expect(toLower(game('cs2'), false).map(([name, , to]) => `${name}: ${to}`)).toContain('Ambient Occlusion: Medium')
  const now = { ...allAt('cyberpunk', 0), 'Ambient Occlusion': 'High', 'Cascaded Shadows Range': 'High' }
  expect(said(toLower(game('cyberpunk'), false, now))).toEqual(['Cascaded Shadows Range: High → Medium', 'Ambient Occlusion: High → Medium'])
})

test('what can’t be read comes last, to what at most', () => {
  const now = allAt('rdr2', 0)
  expect(toLower(game('rdr2'), false, now)).toEqual([['Grass Level of Detail', '', '5–6 steps'], ['Geometry Level of Detail', '', '3/5']])
  expect(toLower(game('rdr2'), false, { ...now, 'Reflection Quality': 'Ultra' })).toEqual([['Reflection Quality', 'Ultra', 'Medium']])
})

test('what to raise: textures first, shadows last, never what costs the processor', () => {
  expect(said(toRaise(game('nightreign'), NIGHTREIGN))).toEqual(['Texture Quality: Medium → Maximum', 'Grass Quality: Medium → High', 'SSAO: Off → Maximum', 'Reflection Quality: High → Maximum'])
  const raised = { ...NIGHTREIGN, 'Texture Quality': 'Maximum', 'Grass Quality': 'High', SSAO: 'Maximum', 'Reflection Quality': 'Maximum' }
  expect(said(toRaise(game('nightreign'), raised))).toEqual(['Lighting Quality: Medium → Maximum', 'Shadow Quality: Medium → High'])
  expect(toRaise(game('nightreign'), { ...raised, 'Lighting Quality': 'Low', 'Shadow Quality': 'High' })).toEqual([]) // Low is fine too
  expect(toRaise(game('nightreign'), {})).toEqual([])
  // Held back by the processor: not the grass and the shadows either
  expect(said(toRaise(game('nightreign'), NIGHTREIGN, true))).toEqual(['Texture Quality: Medium → Maximum', 'SSAO: Off → Maximum', 'Reflection Quality: High → Maximum', 'Lighting Quality: Medium → Maximum'])
  expect(said(toRaise(game('nightreign'), raised, true))).toEqual(['Lighting Quality: Medium → Maximum'])
})

test('every game that can be read: never a setting of taste, always to a value its file knows, and it ends', () => {
  for (const id of Object.keys(FILES)) {
    const taste = settingsOf(game(id), 0).filter(({ note }) => note === 'taste' || note === 'broken').map(({ name }) => name)
    for (const [level, next] of [[1, (now: Current) => toLower(game(id), false, now)], [1, (now: Current) => toLower(game(id), true, now)], [0, (now: Current) => toRaise(game(id), now)]] as const) {
      const now = allAt(id, level)
      let rounds = 0
      for (let named = next(now).filter(([, mine]) => mine); named.length; named = next(now).filter(([, mine]) => mine)) {
        expect(named.length, id).toBeLessThanOrEqual(4)
        for (const [name, mine, to] of named) {
          expect(taste, id).not.toContain(name)
          expect([mine, isKnown(id, name, to)], `${id}, ${name}`).toEqual([now[name], true])
          expect(to, `${id}, ${name}`).not.toBe(mine)
          now[name] = to
        }
        expect(++rounds, id).toBeLessThan(20)
      }
      // From the lowest: up to the profile for the looks, but for what costs the processor or needs the card's memory
      if (!level) for (const setting of settingsOf(game(id), 0)) if (/shadow quality|texture quality/i.test(setting.name) && !setting.note?.startsWith('memory')) expect(now[setting.name], `${id}, ${setting.name}`).toBe(bestOf(id, setting))
    }
  }
})

test('a game that can’t be read: up to 4, shadows, then fog and effects', () => {
  const lower = (id: string, lot = false) => toLower(game(id), lot).map(([name, , to]) => `${name}: ${to}`)
  expect(lower('witcher')).toEqual(['Shadow Quality: High', 'Foliage Visibility Range: High', 'GTAO Quality: High', 'Grass Density: Medium'])
  expect(lower('witcher', true)).toContain('Screen Space Reflections: Low') // its profile for the most frames
  expect(lower('kcd')).toEqual(['Shadow Quality: High', 'Volumetric Effects Detail: High', 'Particles: Medium', 'Lighting: High'])
  // The tested value is the highest: the lower one the site is fine with too
  expect(lower('rdr2')).toContain('Shadow Quality: High')
  const words = ['Off', 'Lowest', 'Very Low', 'Low', 'Medium', 'Normal', 'High', 'Very High', 'Ultra', 'Ultra+']
  for (const game of list) {
    for (const lot of [false, true]) {
      const picked = toLower(game, lot)
      expect(picked.length > 1 && picked.length <= 4, `${game.name}: ${picked}`).toBe(true)
      expect(new Set(picked.map(([name]) => name)).size, game.name).toBe(picked.length)
      for (const [name, now, value] of picked) {
        expect(now).toBe('')
        expect(`${name}${value}`, game.name).not.toMatch(/texture|above|custom|\*/i)
        expect(value, game.name).not.toContain('/') // one value. A name can have one: "Sky/Cloud Quality"
        expect(value.length, `${game.name}: ${value}`).toBeLessThan(16) // its row has room for it
        // Never higher than the game's highest settings
        const setups = game.setups.flatMap(({ ray }, setup) => (ray === 'off' ? [setup] : []))
        for (const { from } of setups.flatMap((setup) => settingsOf(game, setup).filter((one) => one.name === name))) {
          if (words.includes(from) && words.includes(value)) expect(words.indexOf(value), `${game.name}, ${name}: ${from} to ${value}`).toBeLessThan(words.indexOf(from))
        }
      }
    }
  }
})
