import 'fake-indexeddb/auto' // an in-memory database in place of the browser's (first, before Dexie loads)
import { beforeEach, describe, expect, test, vi } from 'vitest'
import fc from 'fast-check'
import type { VideoFolder } from '../src/db'

// The rules' page (videoRules.ts): what it lists for a folder, what each choice saves, and "Try a video".

vi.mock('../src/i18n', () => ({ t: (text: string) => text, textKey: (text: string) => text }))
vi.mock('../src/localState', () => ({ read: (_key: string, fallback: unknown) => fallback, write: () => {} }))
;(globalThis as { window?: EventTarget }).window ??= new EventTarget() // changed() sends an event

const { addWords, folderRules, folderTree, isRemovable, learnedAlone, removeRule, ruleChoices, setRule } = await import('../src/videoRules')
const { learn, stem, tryVideo, wordKey } = await import('../src/videoSuggest')
const { changeRules } = await import('../src/videoFolders')
const { db } = await import('../src/db')

const folder = (id: string, more: Partial<VideoFolder> = {}): VideoFolder => ({ id, name: id, parentId: null, channel: null, deleted: false, updatedAt: 1, ...more })
const sorted = (folderId: string, channelName: string, title: string) => ({ folderId, clue: { channel: `youtube ${channelName}`, channelName, title } })
const many = (folderId: string, channelName: string, count: number) => Array.from({ length: count }, (_, i) => sorted(folderId, channelName, `Clip ${i}`))
const KRAIG = 'youtube Kraig'
const rulesOf = (one: VideoFolder, teachers: ReturnType<typeof sorted>[], others: VideoFolder[] = []) => folderRules([one, ...others], teachers, [], one)
const kraigIn = (one: VideoFolder, teachers: ReturnType<typeof sorted>[], others?: VideoFolder[]) => rulesOf(one, teachers, others).channels.find((rule) => rule.key === KRAIG)
const channel = { kind: 'channel', key: KRAIG, name: 'Kraig', yours: false } as const

describe('what the page lists', () => {
  test('a learned channel: Automatic, with its counts here and anywhere', () => {
    const teachers = [...many('hike', 'Kraig', 7), ...many('tech', 'Kraig', 1)]
    expect(kraigIn(folder('hike'), teachers, [folder('tech')])).toMatchObject({ choice: 'auto', does: 'suggests', count: 7, total: 8, known: true })
    expect(kraigIn(folder('hike'), many('hike', 'Kraig', 3))).toMatchObject({ does: 'files', count: 3, total: 3 })
  })

  test('an added channel can be removed, not ignored; a learned one the other way round', () => {
    const added = kraigIn({ ...folder('hike'), ...setRule(folder('hike'), channel, 'files') }, [])!
    expect(added).toMatchObject({ choice: 'files', does: 'files', count: 0, total: 0, known: false })
    expect([isRemovable(added), ruleChoices(added)]).toEqual([true, ['files', 'suggests']])
    const learned = kraigIn(folder('hike'), many('hike', 'Kraig', 1))!
    expect([isRemovable(learned), ruleChoices(learned)]).toEqual([false, ['auto', 'files', 'suggests', 'ignored']])
  })

  test('ignored ones stay listed, last, also when no video teaches them any more', () => {
    const hike = folder('hike', { ignoredChannels: [KRAIG], ignoredWords: [stem('trail')] })
    const { channels, words } = rulesOf(hike, many('hike', 'Other', 1))
    expect(channels.map((rule) => rule.choice)).toEqual(['auto', 'ignored'])
    expect(words).toMatchObject([{ key: stem('trail'), choice: 'ignored', known: false }])
    for (const rule of [channels[1], words[0]]) {
      expect(isRemovable(rule)).toBe(true)
      expect(ruleChoices(rule)).toContain('ignored')
    }
  })

  test('your words first, once each, also when the same word was learned', () => {
    const hike = folder('hike', { words: ['hike', 'hiking', 'mountain hut'] })
    const teachers = [sorted('hike', 'A', 'Hiking by a trail'), sorted('hike', 'B', 'A hike on the trail')]
    const { words } = rulesOf(hike, teachers)
    expect(words.map((rule) => [rule.name, rule.yours, rule.does])).toEqual([['hike', true, 'files'], ['mountain hut', true, 'files'], ['trail', false, 'suggests']])
    expect(ruleChoices(words[0])).toEqual(['auto', 'files', 'suggests'])
  })

  test('a holding folder has none', () => {
    expect(rulesOf(folder('old', { suggests: false, words: ['a'] }), many('old', 'Kraig', 4))).toEqual({ channels: [], words: [] })
  })

  test('folders under their parent, in the order given; one whose parent is not there: at the top', () => {
    const folders = [folder('a'), folder('b'), folder('b1', { parentId: 'b' }), folder('b2', { parentId: 'b1' }), folder('was added', { parentId: 'added' })]
    expect(folderTree(folders, (ids) => [...ids].reverse()).map((one) => `${one.folder.id} ${one.depth}`)).toEqual(['was added 0', 'b 0', 'b1 1', 'b2 2', 'a 0'])
  })
})

describe('what a choice saves', () => {
  test('every choice shows back as picked, and Automatic leaves nothing behind', () => {
    const teachers = [...many('hike', 'Kraig', 4), sorted('hike', 'A', 'A trail'), sorted('hike', 'B', 'The trail')]
    const kinds = ['auto', 'files', 'suggests', 'ignored'] as const
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.boolean(), fc.constantFrom(...kinds)), { minLength: 1, maxLength: 8 }), (picks) => {
        let hike = folder('hike')
        const last = { channel: 'auto', word: 'auto' }
        const its = () => ({ channel: kraigIn(hike, teachers)!, word: rulesOf(hike, teachers).words.find((rule) => rule.key === stem('trail'))! })
        for (const [isWord, choice] of picks) {
          const kind = isWord ? 'word' : 'channel'
          hike = { ...hike, ...setRule(hike, its()[kind], choice) }
          last[kind] = choice
          expect({ channel: its().channel.choice, word: its().word.choice }).toEqual(last)
        }
        for (const kind of ['channel', 'word'] as const) hike = { ...hike, ...setRule(hike, its()[kind], 'auto') }
        expect(JSON.parse(JSON.stringify(hike))).toEqual(folder('hike'))
      }),
    )
  })

  test('your words: added once, removed with every form of them and their rule', () => {
    const hike = folder('hike', { words: ['hike'], wordRules: [{ word: stem('trail'), shown: 'trail', does: 'suggests' }] })
    expect(addWords(hike, ['Hiking', '!!'])).toBeNull()
    const more = { ...hike, ...addWords(hike, ['trails', 'trail', 'mountain hut']) }
    expect(more.words).toEqual(['hike', 'trails', 'mountain hut'])
    expect(more.wordRules).toBeUndefined() // starts Automatic
    const both = { ...hike, words: ['hike', 'hikes', 'camp'], wordRules: [{ word: wordKey('hike'), shown: 'hike', does: 'suggests' as const }] }
    expect(removeRule(both, rulesOf(both, []).words.find((rule) => rule.key === wordKey('hike'))!)).toEqual({ words: ['camp'], wordRules: undefined })
  })

  test('kept clues are what it learned, not what was added by hand', () => {
    const hike = folder('hike', { channelRules: [{ key: 'youtube Added', name: 'Added', does: 'files' }], wordRules: [{ word: 'x', shown: 'x', does: 'files' }] })
    const kept = learnedAlone([hike], many('hike', 'Kraig', 2), hike)
    expect(kept.channels.map((one) => one.name)).toEqual(['Kraig'])
    expect(kept.words.some((one) => one.stem === 'x')).toBe(false)
  })
})

describe('saved', () => {
  beforeEach(() => db.videoFolders.clear())

  test('Files here takes the channel from the other folder it was set in, and only that', async () => {
    const other = { key: 'youtube Other', name: 'Other', does: 'files' as const }
    await db.videoFolders.bulkPut([
      folder('tech', { channelRules: [{ key: KRAIG, name: 'Kraig', does: 'files' }, other] }),
      folder('soft', { channelRules: [{ key: KRAIG, name: 'Kraig', does: 'suggests' }] }),
      folder('hike', { words: ['hike'] }),
    ])
    await changeRules('hike', (now) => setRule(now, channel, 'files'), KRAIG)
    const [hike, soft, tech] = await db.videoFolders.orderBy('id').toArray()
    expect(hike).toMatchObject({ words: ['hike'], channelRules: [{ key: KRAIG, does: 'files' }] })
    expect(hike.updatedAt).toBeGreaterThan(1)
    expect(tech.channelRules).toEqual([other])
    expect(soft).toEqual(folder('soft', { channelRules: [{ key: KRAIG, name: 'Kraig', does: 'suggests' }] })) // not touched, not synced
  })

  test('two quick changes: both kept; a list left empty is removed', async () => {
    await db.videoFolders.put(folder('hike'))
    await Promise.all([changeRules('hike', (now) => addWords(now, ['hike']) ?? {}), changeRules('hike', (now) => addWords(now, ['camp']) ?? {})])
    expect((await db.videoFolders.get('hike'))?.words).toEqual(['hike', 'camp'])
    await changeRules('hike', () => ({ words: undefined }))
    expect('words' in (await db.videoFolders.get('hike'))!).toBe(false)
  })
})

test('Try a video: files, suggests, two alike, not enough, nothing', () => {
  const hike = folder('hike', { files: true, words: ['hike'] })
  const teachers = [sorted('tech', 'A', 'New laptop'), sorted('tech', 'B', 'A laptop again')]
  const tried = (title: string, folders = [hike, folder('tech', { words: ['desk'] })]) => tryVideo(learn(folders, teachers), { channel: '', title })
  expect(tried('A hike')).toMatchObject({ goes: 'files', into: { folderId: 'hike' } })
  expect(tried('My desk')).toMatchObject({ goes: 'suggests', into: { folderId: 'tech' } })
  expect(tried('A desk on a hike')).toEqual({ goes: 'both', folderIds: ['hike', 'tech'] })
  expect(tried('My laptop')).toEqual({ goes: 'weak', folderIds: ['tech'] })
  expect(tried('Something')).toEqual({ goes: 'none' })
})
