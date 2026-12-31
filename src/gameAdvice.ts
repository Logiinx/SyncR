import { bestOf, differs, isKnown, stepTo, withoutSide, type Current } from './gameFiles'
import { settingsOf, setupFor, type GameSetting, type GameSettings, type GameSetup } from './gameSettings'

// Which of a game's settings the coach's box names (coach.ts; PC; user, 2026-12-30, mockup
// .claude/mockups/coach-box-now.html): up to 4, then the next ones once those are changed. In a game SyncR can
// read (gameFiles.ts), only the ones worth a change, from yours to the recommended one. In the others, to what at most.

export type Named = [name: string, now: string, to: string] // now: empty when it can't be read

// By their name in the game's menu, what gives the most frames first (the coach's advice: shadows first, then fog
// and effects). Not the textures: they take the card's memory, not its frames.
const SHADOWS = /shadow/i
const FOG = /fog|volumetric|cloud|atmospher/i
const EFFECTS = /effect|particle|vfx/i
const LIGHT = /light|illumination/i
const REFLECTIONS = /reflection/i
const PLANTS = /grass|foliage|vegetation/i
const OCCLUSION = /ambient occlusion|AO\b/i
const FIRST = [SHADOWS, FOG, EFFECTS, LIGHT, REFLECTIONS, PLANTS, OCCLUSION]
const SHADING = /shader|shading/i
const PROCESSOR = /level of detail|distance|draw|population|crowd|traffic|density/i // costs it more than the card
const TERRAIN = /terrain|geometry|geometric|mesh|detail/i
const TEXTURES = /texture/i
const RAYS = /ray trac|path trac/i
const OTHERS = /^(?!.*texture)/i
const MOST = 4

// The first one of each group in turn: a group that's there twice can give two
function pick(settings: Named[], groups: RegExp[]) {
  const picked: Named[] = []
  for (const group of groups) {
    const next = settings.find((setting) => group.test(setting[0]) && !picked.includes(setting))
    if (next && picked.length < MOST) picked.push(next)
  }
  return picked
}
const all = (group: RegExp) => Array<RegExp>(MOST).fill(group)

const LOOKS: GameSetup['profile'][] = ['optimized', 'quality', 'performance', 'competitive']
const FRAMES: GameSetup['profile'][] = ['competitive', 'performance', 'optimized', 'quality']

// A game's lists, in this order of its profiles. Without ray tracing: whether it's on isn't known.
const listsOf = (game: GameSettings, profiles: GameSetup['profile'][]) =>
  profiles.flatMap((profile) => {
    const setup = setupFor(game, profile, 'off')
    return setup < 0 ? [] : [settingsOf(game, setup).filter(({ note }) => note !== 'taste' && note !== 'broken')]
  })

// What to lower. a lot: with its profile for the most frames. now: what the game is set to, none if it can't be read.
export function toLower(game: GameSettings, lot: boolean, now: Current = {}): Named[] {
  const lists = listsOf(game, lot ? FRAMES : LOOKS)
  const lowered = (list: GameSetting[], to: (setting: GameSetting, mine: string) => string | undefined) =>
    list.flatMap((setting): Named[] => {
      const mine = now[setting.name]
      const value = mine && to(setting, mine)
      return value && stepTo(game.id, setting.name, mine, value) < 0 ? [[setting.name, mine, withoutSide(value)]] : []
    })
  const groups = [RAYS, ...FIRST, ...FIRST, SHADING, PROCESSOR, TERRAIN, ...all(OTHERS), ...all(TEXTURES)]
  // Too high for a profile; then, with none left, the lower values the site is fine with too
  const tooHigh = lists.map((list) => lowered(list, (setting, mine) => (differs(game.id, setting, mine) ? bestOf(game.id, setting) : undefined)))
  const fineToo = lists.map((list) => lowered(list, ({ name, to }, mine) => to.findLast(({ text }) => isKnown(game.id, name, text) && stepTo(game.id, name, mine, text) < 0)?.text))
  const some = [...tooHigh, ...fineToo].find((list) => list.length)
  return some ? pick(some, groups) : atMost(lists[0] ?? [], now)
}

// "Never at most High or above", nor another way to draw it ("Screen Space Reflections" for Ultra)
const UNCLEAR = /above|below|custom|n\/a|dependent|screen space/i

// The ones that can't be read
function atMost(list: GameSetting[], now: Current) {
  const lower = list.flatMap(({ name, from, to }): Named[] => {
    // The tested value. When that is the highest one, the one before it, if any: they go from low to high.
    const value = to.slice(0, to.findIndex(({ tested }) => tested) + 1).map(({ text }) => text.split(' / ')[0]).findLast((text) => text !== from)
    return name in now || !from || !value || TEXTURES.test(name) || UNCLEAR.test(value) ? [] : [[name, '', value]]
  })
  return pick(lower, [...FIRST, ...FIRST, SHADING, PROCESSOR, TERRAIN])
}

// What to raise when there's room, to the profile for the looks: what should cost the fewest frames first, the
// shadows last. Not what costs the processor, which may be what holds the frames back; when it surely is (cardOnly),
// not the ones that cost both either.
const COSTLY = [LIGHT, EFFECTS, FOG, SHADOWS]
const BOTH = [SHADOWS, PLANTS]
export function toRaise(game: GameSettings, now: Current, cardOnly = false): Named[] {
  const [list = []] = listsOf(game, LOOKS)
  const higher = list.flatMap((setting): Named[] => {
    const [mine, best] = [now[setting.name], bestOf(game.id, setting)]
    const can = mine && best && differs(game.id, setting, mine) && !setting.note?.startsWith('memory') && !PROCESSOR.test(setting.name)
    const costsBoth = cardOnly && BOTH.some((group) => group.test(setting.name))
    return can && !costsBoth && stepTo(game.id, setting.name, mine, best) > 0 ? [[setting.name, mine, withoutSide(best)]] : []
  })
  const isCostly = ([name]: Named) => COSTLY.some((group) => group.test(name))
  const cheap = pick(higher.filter((setting) => !isCostly(setting)), [TEXTURES, PLANTS, OCCLUSION, REFLECTIONS, ...all(OTHERS)])
  return [...cheap, ...pick(higher.filter(isCostly), COSTLY.flatMap(all))].slice(0, MOST)
}
