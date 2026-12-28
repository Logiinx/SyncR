import 'fake-indexeddb/auto' // an in-memory database in place of the browser's (first, before Dexie loads)
import { beforeEach, describe, expect, test, vi } from 'vitest'
import fc from 'fast-check'
import type { VideoFolder } from '../src/db'

// "What goes here…" (videoRules.ts): what the window lists for a folder, and what each click saves.

vi.mock('../src/i18n', () => ({ t: (text: string) => text, textKey: (text: string) => text }))
vi.mock('../src/localState', () => ({ read: (_key: string, fallback: unknown) => fallback, write: () => {} }))
;(globalThis as { window?: EventTarget }).window ??= new EventTarget() // changed() sends an event

const { addWords, bringBack, dropRule, folderRules, makeAlways, modeOf, setMode } = await import('../src/videoRules')
const { stem, wordKey } = await import('../src/videoSuggest')
const { changeRules } = await import('../src/videoFolders')
const { db } = await import('../src/db')

const folder = (id: string, more: Partial<VideoFolder> = {}): VideoFolder => ({ id, name: id, parentId: null, channel: null, deleted: false, updatedAt: 1, ...more })
const sorted = (folderId: string, channelName: string, title: string) => ({ folderId, clue: { channel: `youtube ${channelName}`, channelName, title } })
const many = (folderId: string, channelName: string, count: number) => Array.from({ length: count }, (_, i) => sorted(folderId, channelName, `Clip ${i}`))
const KRAIG = 'youtube Kraig'
const channel = { kind: 'channel', key: KRAIG, name: 'Kraig' } as const
const rulesOf = (one: VideoFolder, teachers: ReturnType<typeof sorted>[], others: VideoFolder[] = []) => folderRules([one, ...others], teachers, [], one)
const names = (one: VideoFolder, teachers: ReturnType<typeof sorted>[]) => {
  const { always, noticed, removed } = rulesOf(one, teachers)
  return [always, noticed, removed].map((list) => list.map((rule) => rule.name))
}
const TRAILS = [sorted('hike', 'A', 'A trail'), sorted('hike', 'B', 'The trail')]

describe('what the window lists', () => {
  test('a noticed channel: its counts, and sure only from 3 with almost none elsewhere', () => {
    const teachers = [...many('hike', 'Kraig', 7), ...many('tech', 'Kraig', 1)]
    expect(rulesOf(folder('hike'), teachers, [folder('tech')]).noticed[0]).toMatchObject({ ...channel, count: 7, total: 8, sure: false, learned: true })
    expect(rulesOf(folder('hike'), many('hike', 'Kraig', 3)).noticed[0]).toMatchObject({ count: 3, total: 3, sure: true })
  })

  test('yours, noticed and removed: each in one list only, channels before words', () => {
    const hike = folder('hike', { words: ['hike', 'hiking', 'mountain hut'], channelRules: [{ key: KRAIG, name: 'Kraig', does: 'files' }], ignoredChannels: ['youtube A'], ignoredWords: [stem('ridge')] })
    const teachers = [sorted('hike', 'A', 'Hiking the ridge by a trail'), sorted('hike', 'B', 'A hike on the ridge trail')]
    expect(names(hike, teachers)).toEqual([['Kraig', 'hike', 'mountain hut'], ['B', 'trail'], ['A', 'ridge']])
  })

  test('removed ones stay listed when no video teaches them any more', () => {
    expect(names(folder('hike', { ignoredChannels: [KRAIG], ignoredWords: ['zzz'] }), [])).toEqual([[], [], [KRAIG, 'zzz']])
  })

  test('an old "Only suggests": noticed again, also with nothing sorted; one of your words: yours', () => {
    const hike = folder('hike', {
      words: ['camp'],
      channelRules: [{ key: KRAIG, name: 'Kraig', does: 'suggests' }],
      wordRules: [{ word: wordKey('camp'), shown: 'camp', does: 'suggests' }, { word: wordKey('trail'), shown: 'trail', does: 'suggests' }],
    })
    expect(names(hike, [])).toEqual([['camp'], ['Kraig', 'trail'], []])
  })

  test('a folder that does nothing has none', () => {
    expect(rulesOf(folder('old', { suggests: false, words: ['a'] }), many('old', 'Kraig', 4))).toEqual({ always: [], noticed: [], removed: [] })
  })
})

describe('what a click saves', () => {
  test('the choice on top, from any folder', () => {
    for (const from of [{}, { suggests: false }, { files: true }, { suggests: false, files: true }]) {
      for (const mode of ['none', 'suggest', 'move'] as const) expect(modeOf({ ...folder('hike', from), ...setMode(mode) })).toBe(mode)
    }
    expect(JSON.parse(JSON.stringify({ ...folder('hike', { files: true }), ...setMode('suggest') }))).toEqual(folder('hike'))
  })

  test('any clicks: each one is in the list its last click put it in, and bringing all back leaves nothing', () => {
    const teachers = [...many('hike', 'Kraig', 4), ...TRAILS]
    const its = (hike: VideoFolder, name: string) => {
      const lists = rulesOf(hike, teachers)
      const found = (['always', 'noticed', 'removed'] as const).filter((list) => lists[list].some((rule) => rule.name === name))
      expect(found).toHaveLength(1)
      return { list: found[0], rule: [...lists.always, ...lists.noticed].find((rule) => rule.name === name), any: lists[found[0]].find((rule) => rule.name === name)! }
    }
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.constantFrom('Kraig', 'trail'), fc.boolean()), { maxLength: 8 }), (clicks) => {
        let hike = folder('hike')
        const last: Record<string, string> = { Kraig: 'noticed', trail: 'noticed' }
        for (const [name, up] of clicks) {
          const { list, rule, any } = its(hike, name)
          // up: Always or bring back; else ✕
          if (list === 'removed') hike = up ? { ...hike, ...bringBack(hike, any) } : hike
          else hike = { ...hike, ...(up ? makeAlways(hike, rule!) : dropRule(hike, rule!)) }
          last[name] = up ? (list === 'removed' ? 'noticed' : 'always') : 'removed'
          for (const one of Object.keys(last)) expect(its(hike, one).list).toBe(last[one])
        }
        for (const name of Object.keys(last)) {
          const { list, rule } = its(hike, name)
          if (list !== 'removed') hike = { ...hike, ...dropRule(hike, rule!) }
          hike = { ...hike, ...bringBack(hike, its(hike, name).any) }
        }
        expect(JSON.parse(JSON.stringify(hike))).toEqual(folder('hike'))
      }),
    )
  })

  test('one added by hand and never noticed: its ✕ leaves no trace', () => {
    const hike = folder('hike', { ...makeAlways(folder('hike'), channel), words: ['camp'] })
    let left = hike
    for (const rule of rulesOf(hike, []).always) left = { ...left, ...dropRule(left, rule) }
    expect(JSON.parse(JSON.stringify(left))).toEqual(folder('hike'))
  })

  test('your words: added once, removed with every form of them', () => {
    const hike = folder('hike', { words: ['hike'], wordRules: [{ word: stem('trail'), shown: 'trail', does: 'files' }], ignoredWords: [stem('camp')] })
    expect(addWords(hike, ['Hiking', 'trails', '!!'])).toBeNull()
    const more = { ...hike, ...addWords(hike, ['camps', 'camp', 'mountain hut']) }
    expect(more.words).toEqual(['hike', 'camps', 'mountain hut'])
    expect(more.ignoredWords).toBeUndefined() // typed again: no longer removed
    const both = folder('hike', { words: ['hike', 'hikes', 'camp'] })
    expect(dropRule(both, rulesOf(both, []).always.find((rule) => rule.key === wordKey('hike'))!).words).toEqual(['camp'])
  })

  test('your word that was noticed too: its ✕ removes both', () => {
    const hike = folder('hike', { words: ['trails'] })
    const [rule] = rulesOf(hike, TRAILS).always
    const after = { ...hike, ...dropRule(hike, rule) }
    const [always, noticed, removed] = names(after, TRAILS)
    expect([always, noticed.includes('trail'), removed]).toEqual([[], false, ['trail']])
  })
})

describe('saved', () => {
  beforeEach(() => db.videoFolders.clear())

  test('Always takes the channel from the other folder it was set in, and only that', async () => {
    const other = { key: 'youtube Other', name: 'Other', does: 'files' as const }
    const soft = folder('soft', { channelRules: [{ key: KRAIG, name: 'Kraig', does: 'suggests' }] })
    await db.videoFolders.bulkPut([folder('tech', { channelRules: [{ key: KRAIG, name: 'Kraig', does: 'files' }, other] }), soft, folder('hike', { words: ['hike'] })])
    await changeRules('hike', (now) => makeAlways(now, channel), KRAIG)
    const [hike, stillSoft, tech] = await db.videoFolders.orderBy('id').toArray()
    expect(hike).toMatchObject({ words: ['hike'], channelRules: [{ key: KRAIG, does: 'files' }] })
    expect(hike.updatedAt).toBeGreaterThan(1)
    expect(tech.channelRules).toEqual([other])
    expect(stillSoft).toEqual(soft) // not touched, not synced
  })

  test('two quick changes: both kept; a list left empty is removed', async () => {
    await db.videoFolders.put(folder('hike'))
    await Promise.all([changeRules('hike', (now) => addWords(now, ['hike']) ?? {}), changeRules('hike', (now) => addWords(now, ['camp']) ?? {})])
    expect((await db.videoFolders.get('hike'))?.words).toEqual(['hike', 'camp'])
    await changeRules('hike', () => ({ words: undefined }))
    expect('words' in (await db.videoFolders.get('hike'))!).toBe(false)
  })
})
