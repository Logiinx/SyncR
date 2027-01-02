import 'fake-indexeddb/auto' // an in-memory database in place of the browser's (first, before Dexie loads)
import { describe, expect, test, vi } from 'vitest'
import fc from 'fast-check'
import type { VideoClue, VideoFolder } from '../src/db'

// Folder suggestions in the Video tab (videoSuggest.ts, step 4 of "To watch, folders and
// suggestions"): word forms, what a folder learns, and when a folder is suggested. The cases are
// mockup 9's (.claude/mockups/video-topics-8.html).

vi.mock('../src/i18n', () => ({ t: (text: string) => text, textKey: (text: string) => text }))
vi.mock('../src/localState', () => ({ read: (_key: string, fallback: unknown) => fallback, write: () => {} }))

const { allStems, channelDoes, channelNameOf, fileInto, learn, putBackOf, scores, stem, suggestFolder, teachersOf, titleWords, wordKey, wordShownOf } = await import('../src/videoSuggest')
const { suggestionFolders } = await import('../src/videoFolders')

const folder = (id: string, more: Partial<VideoFolder> = {}): VideoFolder => ({ id, name: id, parentId: null, channel: null, deleted: false, updatedAt: 1, ...more })
const clue = (channelName: string, title: string, betterTitle?: string): VideoClue => ({ channel: `youtube ${channelName}`, channelName, title, ...(betterTitle ? { betterTitle } : {}) })
const sorted = (folderId: string, channelName: string, title: string) => ({ folderId, clue: clue(channelName, title) })
const video = (channelName: string, title: string, betterTitle?: string) => ({ channel: `youtube ${channelName}`, title, betterTitle })

// Mockup 9's folders and the videos sorted into them
const FOLDERS = [
  folder('food'), folder('learning'), folder('history', { parentId: 'learning' }), folder('tech'), folder('games'),
  folder('outdoors'), folder('hiking', { parentId: 'outdoors', words: ['hike'] }), folder('hotline'),
  folder('old', { suggests: false }),
]
const SORTED = [
  sorted('food', 'Cook With Sam', 'Pasta from scratch, 3 ways'), sorted('food', 'Cook With Sam', 'The 10-minute ramen'), sorted('food', 'Coffee Lab', 'The perfect pour-over, tested'),
  sorted('learning', 'Pocket Physics', 'Why ice is slippery (it is weird)'), sorted('learning', 'Space Desk', 'Watching a rocket land, explained'),
  sorted('history', 'History Bites', 'The bridge that sank twice'), sorted('history', 'History Bites', 'A day in Roman London'),
  sorted('tech', 'Desk Setup', 'A cable-free desk in one weekend'), sorted('tech', 'Quiet Machines', 'The silent mechanical keyboard'),
  sorted('games', 'Speedrun Archive', 'The 4-minute run'), sorted('games', 'Speedrun Archive', 'Every glitch in one route'),
  sorted('outdoors', 'Garden Hour', 'Growing tomatoes on a balcony'),
  sorted('hiking', 'Wild Trails', 'Hiking the longest ridge in Europe'), sorted('hiking', 'Wild Trails', 'Three passes in one day'),
  sorted('hotline', 'Late Line Radio', 'Hotline call #12: the lost cat'), sorted('hotline', 'Late Line Radio', 'Hotline call #13: wrong number'), sorted('hotline', 'Call-in Classics', 'Best hotline calls of 2025'),
  // A catch-all: teaches nothing, even with many videos of a channel that's elsewhere too
  ...['Breakfast tacos', 'Lunch box', 'Dinner party', 'Snack time'].map((title) => sorted('old', 'Cook With Sam', title)),
]
const suggested = (title: string, channelName = 'Someone New', folders = FOLDERS, teachers = SORTED) => suggestFolder(learn(folders, teachers), video(channelName, title))?.folderId ?? null

describe('word forms', () => {
  test('forms of one word share a base', () => {
    const same = [['hike', 'hikes', 'hiked', 'hiking'], ['string', 'strings'], ['speed', 'speeds'], ['run', 'runs', 'running'], ['fall', 'falls', 'falling'], ['class', 'classes'], ['jeu', 'jeux'], ['game', 'games', 'gaming'], ['hotline', 'hotlines'], ['cuisine', 'cuisines']]
    for (const forms of same) expect(new Set(forms.map(stem)).size, forms.join(' ')).toBe(1)
  })

  test('short words stay whole', () => {
    for (const word of ['bus', 'red', 'bed', 'king', 'thing', 'box', 'ai']) expect(stem(stem(word)).length).toBeGreaterThanOrEqual(Math.min(word.length, 3))
  })

  test('titles: accents, capitals, small words and numbers alone left out', () => {
    expect([...titleWords('Randonnée dans les Alpes : 3 jours, 2025').keys()]).toEqual([stem('randonnee'), stem('alpes')])
    expect([...titleWords('How I built a PS5 cooler, the best way').keys()]).toEqual([stem('built'), 'ps5', stem('cooler')])
    expect(titleWords('Vidéo officielle').get('video')).toBeUndefined()
  })

  test('your words: nothing left out', () => {
    expect(allStems('AI')).toEqual(['ai'])
    expect(allStems('Lo-fi')).toEqual(['lo', 'fi'])
  })
})

describe('mockup 9', () => {
  test('your word, any form: Hiking the Scottish islands goes to Hiking (inside Outdoors)', () => {
    expect(suggested('Hiking the Scottish islands', 'Hill Walks')).toBe('hiking')
  })

  test('same channel: a new Cook With Sam video goes to Food, though more of them are in a holding folder', () => {
    const best = suggestFolder(learn(FOLDERS, SORTED), video('Cook With Sam', 'Weeknight curry in 20 minutes'))
    expect(best?.folderId).toBe('food')
    expect(best?.sameChannel).toBe(true)
    expect(best?.points).toBe(6) // 5, +1 for its second video there
  })

  test('learned words: a hotline call from a new channel goes to Hotline', () => {
    const best = suggestFolder(learn(FOLDERS, SORTED), video('Phone Tales', 'Hotline call #15: the night shift'))
    expect(best?.folderId).toBe('hotline')
    expect(best?.learnedWords).toEqual(['hotline', 'call'])
  })

  test('nothing clear: no suggestion', () => {
    expect(suggested('Why bridges fall down', 'Bridge Lab')).toBeNull()
    expect(suggested('10 hours of rain on a tent', 'Rain Room')).toBeNull()
  })

  test('a holding folder is never suggested and learns nothing', () => {
    const model = learn(FOLDERS, SORTED)
    expect(model.folders.map((one) => one.id)).not.toContain('old')
    expect(suggested('Breakfast tacos, again')).toBeNull()
  })

  test('the inner folder wins when it fits about as well', () => {
    expect(suggested('The lost city under the lake', 'History Bites')).toBe('history')
    // Both fit: the parent by a word, its sub-folder by the channel
    const folders = [folder('outdoors', { words: ['trail'] }), folder('hiking', { parentId: 'outdoors' })]
    expect(suggested('Trail running at dawn', 'Wild Trails', folders, [sorted('hiking', 'Wild Trails', 'Three passes in one day')])).toBe('hiking')
  })

  test('the inner folder not clearly ahead: the folder around it, when that one is', () => {
    // outdoors 8 (two of your words), hiking inside it 7 (its channel, 3 videos), running 6 (a word of
    // yours + a learned one): hiking is only 1 ahead of running, outdoors 2
    const folders = [folder('outdoors', { words: ['trail', 'dawn'] }), folder('hiking', { parentId: 'outdoors' }), folder('running', { words: ['crew'] })]
    const teachers = [
      sorted('hiking', 'Wild Trails', 'Three passes'),
      sorted('hiking', 'Wild Trails', 'Ridge walk'),
      sorted('hiking', 'Wild Trails', 'Summit fog'),
      sorted('running', 'Club Channel', 'Running club meetup'),
      sorted('running', 'Shoe Channel', 'Running shoes review'),
    ]
    const points = Object.fromEntries(scores(learn(folders, teachers), video('Wild Trails', 'Trail running at dawn with the crew')).map((one) => [one.folderId, one.points]))
    expect(points).toEqual({ outdoors: 8, hiking: 7, running: 6 })
    expect(suggested('Trail running at dawn with the crew', 'Wild Trails', folders, teachers)).toBe('outdoors')
    // The folder around it not clearly ahead either (running 8, as much as outdoors): nothing
    const close = [folders[0], folders[1], folder('running', { words: ['crew', 'dawn'] })]
    expect(suggested('Trail running at dawn with the crew', 'Wild Trails', close, teachers.slice(0, 3))).toBeNull()
  })
})

describe('clues', () => {
  test('a channel split between two folders teaches neither', () => {
    const teachers = [sorted('a', 'Mixed', 'Alpha'), sorted('a', 'Mixed', 'Beta'), sorted('b', 'Mixed', 'Gamma'), sorted('b', 'Mixed', 'Delta')]
    expect(suggested('Epsilon', 'Mixed', [folder('a'), folder('b')], teachers)).toBeNull()
  })

  test('a word in one title only is not learned', () => {
    const model = learn([folder('a')], [sorted('a', 'X', 'Volcano trip'), sorted('a', 'Y', 'Beach day')])
    expect(model.learned.get('a')!.words).toEqual([])
  })

  test('✕ ignores a learned channel or word', () => {
    const teachers = [sorted('a', 'Late Line Radio', 'Hotline call one'), sorted('a', 'Late Line Radio', 'Hotline call two')]
    const plain = suggestFolder(learn([folder('a')], teachers), video('Late Line Radio', 'Hotline call three'))
    expect(plain?.points).toBe(6 + 2 + 2)
    const ignored = folder('a', { ignoredChannels: ['youtube Late Line Radio'], ignoredWords: [stem('hotline')] })
    // Only call is left: 2 points, not enough
    const [left] = scores(learn([ignored], teachers), video('Late Line Radio', 'Hotline call three'))
    expect(left).toMatchObject({ points: 2, sameChannel: false, learnedWords: ['call'] })
    expect(suggestFolder(learn([ignored], teachers), video('Late Line Radio', 'Hotline call three'))).toBeNull()
  })

  test('your word counts once, not again as a learned word', () => {
    const teachers = [sorted('a', 'X', 'Hike one'), sorted('a', 'Y', 'Hike two')]
    const best = suggestFolder(learn([folder('a', { words: ['hiking'] })], teachers), video('Z', 'A long hike'))
    expect(best).toMatchObject({ points: 4, yourWords: ['hiking'], learnedWords: [] })
  })

  test('a phrase you typed needs all its words', () => {
    const folders = [folder('music', { words: ['lo-fi'] })]
    expect(suggested('3 hours of Lo-Fi beats', 'X', folders, [])).toBe('music')
    expect(suggested('Fi and friends', 'X', folders, [])).toBeNull()
    expect(suggested('AI news this week', 'X', [folder('ai', { words: ['AI'] })], [])).toBe('ai')
  })

  test("DeArrow's title counts too, on both sides", () => {
    const teachers = [{ folderId: 'a', clue: clue('X', 'You won’t believe this', 'Volcano eruption filmed up close') }, sorted('a', 'Y', 'Another volcano')]
    const model = learn([folder('a')], teachers)
    expect(model.learned.get('a')!.words.map((word) => word.stem)).toContain(stem('volcano'))
    expect(scores(model, video('Z', 'SHOCKING footage', 'A volcano from the air'))[0]).toMatchObject({ points: 2, learnedWords: ['volcano'] })
  })

  test('a tie: no suggestion', () => {
    const folders = [folder('a', { words: ['cat'] }), folder('b', { words: ['dog'] })]
    expect(suggested('Cat meets dog', 'X', folders, [])).toBeNull()
  })

  test('only places in a folder with a clue teach', () => {
    const place = (folderId: string | null, clue?: VideoClue | null) => ({ id: 'p', folderId, clue, updatedAt: 1 })
    expect(teachersOf([place('a', clue('X', 'T')), place(null, clue('X', 'T')), place('a', null), place('a')])).toHaveLength(1)
  })
})

describe('its window', () => {
  test('ignored clues keep a readable name, even once no video teaches them', () => {
    expect(channelNameOf(SORTED, 'youtube Wild Trails')).toBe('Wild Trails')
    expect(channelNameOf(SORTED, 'youtube Gone')).toBe('youtube Gone')
    expect(wordShownOf(SORTED, stem('hotline'))).toBe('hotline')
    expect(wordShownOf(SORTED, 'zzz')).toBe('zzz')
  })
})

describe('filing by itself', () => {
  const files = (id: string, more: Partial<VideoFolder> = {}) => folder(id, { files: true, ...more })
  const many = (folderId: string, channelName: string, count: number) => Array.from({ length: count }, (_, i) => sorted(folderId, channelName, `${channelName}${i} ${folderId}${i}`))
  const filed = (folders: VideoFolder[], teachers: ReturnType<typeof sorted>[], channelName = 'Kraig', title = 'Something new', putBack: VideoClue[] = []) =>
    fileInto(learn(folders, teachers, putBack), video(channelName, title))?.folderId ?? null
  const kraig = 'youtube Kraig'

  test('a channel: from 3 videos sorted there, though 1 is enough to suggest', () => {
    for (const count of [1, 2]) {
      expect(filed([files('hike')], many('hike', 'Kraig', count))).toBeNull()
      expect(suggested('Something new', 'Kraig', [files('hike')], many('hike', 'Kraig', count))).toBe('hike')
    }
    expect(filed([files('hike')], many('hike', 'Kraig', 3))).toBe('hike')
  })

  test('the switch off: never, only suggested', () => {
    expect(filed([folder('hike')], many('hike', 'Kraig', 9))).toBeNull()
    expect(filed([files('hike', { suggests: false })], many('hike', 'Kraig', 9))).toBeNull()
  })

  test('almost none elsewhere: 1 in 10 is fine, 1 in 9 not', () => {
    const folders = [files('hike'), folder('tech')]
    expect(filed(folders, [...many('hike', 'Kraig', 9), ...many('tech', 'Kraig', 1)])).toBe('hike')
    expect(filed(folders, [...many('hike', 'Kraig', 8), ...many('tech', 'Kraig', 1)])).toBeNull()
  })

  test('putting one back in To sort counts against its channel; a holding folder does not', () => {
    expect(filed([files('hike')], many('hike', 'Kraig', 3), 'Kraig', 'Something new', [clue('Kraig', 'Wrong one')])).toBeNull()
    expect(filed([files('hike'), folder('old', { suggests: false })], [...many('hike', 'Kraig', 3), ...many('old', 'Kraig', 5)])).toBe('hike')
  })

  test('only places moved out by hand count as put back, not those of an Undo', () => {
    const place = (id: string, folderId: string | null, its?: VideoClue | null) => ({ id, folderId, clue: its, updatedAt: 1 })
    expect(putBackOf([place('a', null, clue('Kraig', 'Out')), place('b', null), place('c', null, null), place('d', 'hike', clue('Kraig', 'In'))])).toEqual([clue('Kraig', 'Out')])
  })

  test('your word files, a learned word only suggests', () => {
    expect(filed([files('hike', { words: ['hike'] })], [], 'Someone', 'Hiking in Iceland')).toBe('hike')
    const learned = [sorted('hike', 'A', 'The ridge trail'), sorted('hike', 'B', 'A trail over the ridge')]
    expect(suggested('Trail and ridge', 'Someone', [files('hike')], learned)).toBe('hike')
    expect(filed([files('hike')], learned, 'Someone', 'Trail and ridge')).toBeNull()
  })

  const always = { channelRules: [{ key: kraig, name: 'Kraig', does: 'files' as const }] }

  test('a word of yours in two folders that move videos: To sort; a folder that only suggests never holds it back', () => {
    const hike = files('hike', { words: ['hike'] })
    expect(filed([hike, files('tech', { words: ['gps'] })], [], 'Someone', 'Hiking with a GPS')).toBeNull()
    expect(filed([hike, folder('tech', { words: ['gps'] })], [], 'Someone', 'Hiking with a GPS')).toBe('hike')
    expect(filed([files('hike', always), folder('tech', { words: ['gps'] })], [], 'Kraig', 'With a GPS')).toBe('hike')
  })

  test('a word of yours wins over a channel only noticed elsewhere, then over a channel of yours', () => {
    const tech = files('tech', { words: ['gps'] })
    for (const hike of [folder('hike'), files('hike')]) expect(filed([hike, tech], many('hike', 'Kraig', 5), 'Kraig', 'With a GPS')).toBe('tech')
    expect(filed([files('hike', always), tech], [], 'Kraig', 'With a GPS')).toBe('tech')
    expect(filed([files('hike', always), tech], [], 'Kraig', 'Without')).toBe('hike')
    // Nothing set by hand in the one that moves: still not sure enough
    expect(filed([files('hike'), folder('tech', { words: ['gps'] })], many('hike', 'Kraig', 5), 'Kraig', 'With a GPS')).toBeNull()
  })

  test('another folder that would be suggested too: To sort, unless it always goes here (a channel or word of yours)', () => {
    const teachers = [...many('hike', 'Kraig', 3), sorted('tech', 'A', 'Best laptop battery'), sorted('tech', 'B', 'The battery in my laptop')]
    expect(filed([files('hike'), folder('tech')], teachers, 'Kraig', 'My laptop battery')).toBeNull()
    const set = files('hike', { channelRules: [{ key: kraig, name: 'Kraig', does: 'files' }] })
    expect(filed([set, folder('tech')], teachers, 'Kraig', 'My laptop battery')).toBe('hike')
    expect(filed([files('hike', { words: ['camp'] }), folder('tech')], teachers, 'Someone', 'A laptop battery at camp')).toBe('hike')
  })

  test('a folder inside another: the inner one when both move it, else the one where it was set', () => {
    const outer = files('outdoors', { words: ['iceland'] })
    expect(filed([outer, files('hike', { parentId: 'outdoors', words: ['hike'] })], [], 'Someone', 'Hiking in Iceland')).toBe('hike')
    expect(filed([outer, folder('hike', { parentId: 'outdoors', words: ['hike'] })], [], 'Someone', 'Hiking in Iceland')).toBe('outdoors')
    // Your word outside, your channel or a noticed one inside: in the inner one it's in both
    for (const set of [always, {}]) expect(filed([outer, files('hike', { parentId: 'outdoors', ...set })], many('hike', 'Kraig', 3), 'Kraig', 'Iceland')).toBe('hike')
    expect(filed([outer, folder('hike', { parentId: 'outdoors', words: ['hike'] })], [], 'Someone', 'Iceland by car')).toBe('outdoors')
  })

  test('channels set by hand: always from the first video, and only there; ignored wins; an old "Only suggests" counts as not set', () => {
    const rule = (does: 'files' | 'suggests') => ({ channelRules: [{ key: kraig, name: 'Kraig', does }] })
    expect(filed([files('hike', rule('files'))], [])).toBe('hike')
    expect(filed([files('hike', rule('files')), files('tech')], many('tech', 'Kraig', 5))).toBe('hike')
    expect(filed([files('hike', rule('suggests'))], many('hike', 'Kraig', 5))).toBe('hike')
    expect(filed([files('hike', rule('suggests'))], [])).toBeNull()
    expect(suggested('Something new', 'Kraig', [files('hike', rule('suggests'))], [])).toBe('hike')
    expect(filed([files('hike', { ...rule('files'), ignoredChannels: [kraig] })], many('hike', 'Kraig', 5))).toBeNull()
    // Set in two folders (two devices at once): both sure
    expect(filed([files('hike', rule('files')), files('tech', rule('files'))], [])).toBeNull()
  })

  test('words set by hand: a learned one files; an old "Only suggests" on one of yours counts as not set', () => {
    const words = (does: 'files' | 'suggests', shown: string) => ({ wordRules: [{ word: wordKey(shown), shown, does }] })
    expect(filed([files('hike', words('files', 'trails'))], [], 'Someone', 'The long trail')).toBe('hike')
    const soft = files('hike', { words: ['mountain hut'], ...words('suggests', 'Mountain huts') })
    expect(filed([soft], [], 'Someone', 'A hut in the mountains')).toBe('hike')
  })
})

describe('which folders take part', () => {
  test("your own folders only: not Rewatch's, Music's or deleted ones", () => {
    const all = [
      folder('mine'), folder('inside', { parentId: 'mine' }), folder('gone', { deleted: true }), folder('under gone', { parentId: 'gone' }),
      folder('rewatch one', { parentId: 'rewatch' }), folder('deeper', { parentId: 'rewatch one' }), folder('songs', { parentId: 'music' }),
      folder('was added', { parentId: 'added' }),
    ]
    expect(suggestionFolders(all).map((one) => one.id).sort()).toEqual(['inside', 'mine', 'was added'])
  })
})

describe('any folders and videos', () => {
  const names = ['Alpha', 'Beta', 'Gamma', 'Delta']
  const words = ['hike', 'cook', 'rocket', 'hotline', 'chess', 'the', 'pasta', 'camp']
  const title = fc.array(fc.constantFrom(...words), { minLength: 1, maxLength: 4 }).map((list) => list.join(' '))
  const folders = fc.array(
    fc.record({ holding: fc.boolean(), parent: fc.nat(5), words: fc.array(fc.constantFrom(...words), { maxLength: 2 }) }),
    { minLength: 1, maxLength: 6 },
  ).map((list) => list.map((one, i) => folder(`f${i}`, { suggests: !one.holding, words: one.words, parentId: one.parent < i ? `f${one.parent}` : null })))

  test('a suggestion is a folder that may be suggested, clearly ahead of the others it competes with', () => {
    fc.assert(
      fc.property(folders, fc.array(fc.record({ at: fc.nat(5), ch: fc.constantFrom(...names), title }), { maxLength: 15 }), fc.constantFrom(...names), title, (list, raw, ch, newTitle) => {
        const teachers = raw.filter((one) => one.at < list.length).map((one) => sorted(`f${one.at}`, one.ch, one.title))
        const model = learn(list, teachers)
        const best = suggestFolder(model, video(ch, newTitle))
        if (!best) return
        const its = list.find((one) => one.id === best.folderId)!
        expect(its.suggests).not.toBe(false)
        expect(best.points).toBeGreaterThanOrEqual(3)
        // Ahead by 2 or more of every folder that isn't one of its parents or inside it
        const parentsOf = (id: string) => {
          const parents = new Set<string>()
          for (let at = list.find((one) => one.id === id)?.parentId ?? null; at; at = list.find((one) => one.id === at)?.parentId ?? null) parents.add(at)
          return parents
        }
        const parents = parentsOf(best.folderId)
        for (const other of scores(model, video(ch, newTitle))) {
          if (other.folderId !== best.folderId && !parents.has(other.folderId) && !parentsOf(other.folderId).has(best.folderId)) {
            expect(best.points - other.points).toBeGreaterThanOrEqual(2)
          }
        }
      }),
    )
  })

  test('a video is only filed in a folder with its switch on, and never against the suggestion, but for a word of yours', () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.constantFrom('a', 'b', 'c'), fc.constantFrom('x', 'y'), fc.constantFrom('red', 'blue', 'green')), { maxLength: 25 }), fc.subarray(['a', 'b', 'c']), fc.constantFrom('x', 'y', 'z'), (rows, on, channel) => {
        const folders = [folder('a', { files: on.includes('a') }), folder('b', { files: on.includes('b'), parentId: 'a' }), folder('c', { files: on.includes('c'), words: ['green'] })]
        const model = learn(folders, rows.map(([id, by, word]) => sorted(id, by, word)))
        const into = fileInto(model, video(channel, 'red green'))
        if (!into) return
        expect(on).toContain(into.folderId)
        if (into.folderId !== 'c') expect(suggestFolder(model, video(channel, 'red green'))?.folderId).toBe(into.folderId)
      }),
    )
  })

  test('folders in a loop (two devices nesting each other) never hang it', () => {
    const loop = [folder('a', { parentId: 'b', words: ['cat'] }), folder('b', { parentId: 'a', words: ['dog'] })]
    expect(suggested('cat', 'X', loop, [])).toBe('a')
  })

  test('nothing sorted and no words: never a suggestion', () => {
    fc.assert(fc.property(folders, title, (list, newTitle) => {
      const bare = list.map((one) => ({ ...one, words: [] }))
      expect(suggestFolder(learn(bare, []), video('Alpha', newTitle))).toBeNull()
    }))
  })
})
