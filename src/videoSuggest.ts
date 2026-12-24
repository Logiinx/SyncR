import type { LearnedClues, RuleDoes, VideoClue, VideoFolder, VideoPlace } from './db'

// Which folder a To sort video probably belongs in (user, 2026-12-08: "important, must be well
// done"). Plain functions, no database: tests/videoSuggest.test.ts. Clues: the video's channel and
// title words, learned from the videos you sorted into each folder, plus your own words per folder.
// No suggestion when no folder is clearly ahead: better nothing than a bad guess.

// ---------- Words ----------

// Small words that say nothing about a topic, English and French (compared without accents)
const SMALL_WORDS = new Set(( // i18n-ok
  'the and for with from your this that how why what when who are was you our its into out over than then them they not but all can has have get got just very ever every best most one two three way ways day days year part new old tested explained really actually ' +
  'les des une pour dans avec est qui que sur pas plus mon mes ton tes son ses aux cette ces comment pourquoi quoi quand tout tous toute toutes tres mais donc car nous vous ils elle elles leur leurs notre votre faire fait avoir etre sont ont par entre sans sous apres avant encore deja aussi bien meme alors jamais vraiment partie jour jours annee ' + // i18n-ok
  'video videos episode full official' // i18n-ok
).split(' '))

// Lower case, no accents (é = e), so French titles match whatever was typed
const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

// A word's base, so its forms match: hike, hikes, hiked, hiking → "hik"; jeu, jeux → "jeu".
// Rough on purpose: the same rule runs on both sides, so it only has to be consistent. Plurals
// first, so strings and string both end as "str". A step leaving under 3 letters is undone.
export function stem(word: string) {
  const step = (from: string, to: string) => (to.length >= 3 ? to : from)
  let base = step(word, word.replace(/(es|(?<!s)s|x)$/, '')) // class keeps its s
  if (base === word) base = step(word, word.replace(/e$/, ''))
  const before = base
  base = base.replace(/(ing|(?<!e)ed)$/, '') // speed keeps its ed
  if (base === before) return base
  // running → runn → run (but falling → fall, missed → miss)
  if (/([^aeiouyls])\1$/.test(base)) base = base.slice(0, -1)
  return step(before, base)
}

// Every word of a text, as stems (your words are matched against these: nothing left out)
export const allStems = (text: string) => plain(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(stem)

// The words of a title that can be learned: 3 letters or more, not a small word, not a number
// alone. Each stem once, with the first form seen (to show in a reason).
export function titleWords(text: string) {
  const words = new Map<string, string>()
  for (const word of plain(text).split(/[^\p{L}\p{N}]+/u)) {
    if (word.length < 3 || /^\p{N}+$/u.test(word) || SMALL_WORDS.has(word)) continue
    const base = stem(word)
    if (!SMALL_WORDS.has(base) && !words.has(base)) words.set(base, word)
  }
  return words
}

// A video's words: from both its titles (user, 2026-12-09), the site's and DeArrow's
function videoWords(video: { title: string; betterTitle?: string }) {
  const words = titleWords(video.title)
  for (const [base, shown] of titleWords(video.betterTitle ?? '')) if (!words.has(base)) words.set(base, shown)
  return words
}
const videoStems = (video: { title: string; betterTitle?: string }) => new Set([...allStems(video.title), ...allStems(video.betterTitle ?? '')])

// ---------- Learning ----------

// A video sorted into a folder by hand
export interface Teacher {
  folderId: string
  clue: VideoClue
}

// "Mostly there": the share of a channel's (or word's) teaching videos that must be in the folder
const MOSTLY = 0.6

export interface SuggestModel {
  folders: VideoFolder[] // those that may be suggested
  learned: Map<string, LearnedClues>
  parentOf: Map<string, string | null> // every folder's, holding ones too (a folder inside one is still inside its parents)
  sortedBy: Map<string, Map<string, number>> // channel → folder → its videos sorted there by hand (PUT_BACK: back to To sort)
}

const PUT_BACK = '' // in sortedBy, in place of a folder's id

// What each folder has learned. folders: those that may be suggested (your own, not deleted, not in
// Rewatch or Music); a holding one (suggests: false) teaches and learns nothing. Teachers in any other
// folder are left out too, so a catch-all folder can't blur the others' clues. putBack: videos put back
// in To sort by hand: they teach no folder, but make a channel less sure (channelDoes).
export function learn(folders: VideoFolder[], teachers: Teacher[], putBack: VideoClue[] = []): SuggestModel {
  const active = folders.filter((folder) => folder.suggests !== false)
  const activeIds = new Set(active.map((folder) => folder.id))
  const memory = teachers.filter((teacher) => activeIds.has(teacher.folderId)).map((teacher) => ({ ...teacher, words: videoWords(teacher.clue) }))
  const channelTotal = new Map<string, number>()
  const wordTotal = new Map<string, number>()
  for (const teacher of memory) {
    channelTotal.set(teacher.clue.channel, (channelTotal.get(teacher.clue.channel) ?? 0) + 1)
    for (const base of teacher.words.keys()) wordTotal.set(base, (wordTotal.get(base) ?? 0) + 1)
  }
  const sortedBy = new Map<string, Map<string, number>>()
  for (const [channel, place] of [...memory.map((teacher) => [teacher.clue.channel, teacher.folderId]), ...putBack.map((clue) => [clue.channel, PUT_BACK])]) {
    const places = sortedBy.get(channel) ?? new Map<string, number>()
    places.set(place, (places.get(place) ?? 0) + 1)
    sortedBy.set(channel, places)
  }
  // A frozen folder's clues stay its own: the others don't learn them
  const frozen = active.filter((folder) => folder.frozen)
  const takenChannels = (folder: VideoFolder) => new Set(frozen.filter((other) => other !== folder).flatMap((other) => other.frozen!.channels.map((channel) => channel.key)))
  const takenWords = (folder: VideoFolder) => new Set(frozen.filter((other) => other !== folder).flatMap((other) => other.frozen!.words.map((word) => word.stem)))
  const learned = new Map<string, LearnedClues>()
  for (const folder of active) {
    if (folder.frozen) {
      learned.set(folder.id, folder.frozen)
      continue
    }
    const channels = new Map<string, { key: string; name: string; count: number }>()
    const words = new Map<string, { stem: string; shown: string; count: number }>()
    for (const { clue, words: its } of memory.filter((teacher) => teacher.folderId === folder.id)) {
      const channel = channels.get(clue.channel) ?? { key: clue.channel, name: clue.channelName, count: 0 }
      channel.count++
      channels.set(clue.channel, channel)
      for (const [base, shown] of its) {
        const word = words.get(base) ?? { stem: base, shown, count: 0 }
        word.count++
        words.set(base, word)
      }
    }
    const noChannels = takenChannels(folder)
    const noWords = takenWords(folder)
    learned.set(folder.id, {
      // A channel: mostly in this folder. A word: in 2 titles or more here, and mostly here.
      channels: [...channels.values()].filter((channel) => !noChannels.has(channel.key) && channel.count / channelTotal.get(channel.key)! >= MOSTLY),
      words: [...words.values()].filter((word) => !noWords.has(word.stem) && word.count >= 2 && word.count / wordTotal.get(word.stem)! >= MOSTLY),
    })
  }
  // Then what was set by hand: a channel or word counts in its folder even if never learned there, and
  // a channel set to "Files here" leaves the folders where it isn't set
  for (const folder of active) {
    const clues = learned.get(folder.id)!
    const channelRules = folder.channelRules ?? []
    const elsewhere = (key: string) => active.some((other) => other !== folder && other.channelRules?.some((rule) => rule.key === key && rule.does === 'files'))
    const channels = clues.channels.filter((channel) => channelRules.some((rule) => rule.key === channel.key) || !elsewhere(channel.key))
    const words = [...clues.words]
    for (const rule of channelRules) {
      if (!channels.some((channel) => channel.key === rule.key)) channels.push({ key: rule.key, name: rule.name, count: sortedBy.get(rule.key)?.get(folder.id) ?? 0 })
    }
    for (const rule of folder.wordRules ?? []) {
      // Your own words have their own list (folder.words)
      if (words.some((word) => word.stem === rule.word) || folder.words?.some((typed) => wordKey(typed) === rule.word)) continue
      words.push({ stem: rule.word, shown: rule.shown, count: memory.filter((teacher) => teacher.folderId === folder.id && teacher.words.has(rule.word)).length })
    }
    learned.set(folder.id, { channels, words })
  }
  return { folders: active, learned, parentOf: new Map(folders.map((folder) => [folder.id, folder.parentId])), sortedBy }
}

// A word's name in wordRules: "Hiking trails" and "hike trail" are the same one
export const wordKey = (typed: string) => allStems(typed).join(' ')

// The places of videos sorted by hand into a folder (VideoPlace.clue, db.ts)
export const teachersOf = (places: VideoPlace[]): Teacher[] => places.flatMap((place) => (place.folderId && place.clue ? [{ folderId: place.folderId, clue: place.clue }] : []))

// The clues of videos put back in To sort by hand (moved out of a folder, not by an Undo, which leaves none)
export const putBackOf = (places: VideoPlace[]): VideoClue[] => places.flatMap((place) => (!place.folderId && place.clue ? [place.clue] : []))

// What a folder has learned (shown in its Edit window, and what "Keep what it has learned" freezes)
export const learnedBy = (model: SuggestModel, folderId: string): LearnedClues => model.learned.get(folderId) ?? { channels: [], words: [] }

// What a folder would have learned with these changes to it (videoRules.ts: without its rules set by hand)
export function learnedWith(folders: VideoFolder[], teachers: Teacher[], edited: VideoFolder) {
  return learnedBy(learn(folders.map((folder) => (folder.id === edited.id ? edited : folder)), teachers), edited.id)
}

// The names of ignored clues (only their keys and stems are saved): from any video that taught
// them, else the key itself (no video teaches it any more)
export const channelNameOf = (teachers: Teacher[], key: string) => teachers.find((teacher) => teacher.clue.channel === key)?.clue.channelName ?? key
export function wordShownOf(teachers: Teacher[], base: string) {
  for (const teacher of teachers) {
    const shown = videoWords(teacher.clue).get(base)
    if (shown) return shown
  }
  return base
}

// ---------- Suggesting ----------

// Points (mockup 9): a learned channel 5, +1 per other video of it there (7 at most); each of your
// words 4; each learned word 2. Suggested with 3 or more, 2 ahead of the next folder ("Balanced").
const CHANNEL = 5
const CHANNEL_MAX = 7
const YOUR_WORD = 4
const LEARNED_WORD = 2
const ENOUGH = 3
const AHEAD = 2

export interface Suggestion {
  folderId: string
  points: number
  // The reason, shown short: same channel, then the words that matched (yours as typed, learned
  // ones as in this video's title)
  sameChannel: boolean
  yourWords: string[]
  learnedWords: string[]
}

// The video to place: its channel key and titles
export interface ToPlace {
  channel: string
  title: string
  betterTitle?: string
}

// Every folder's points for this video
export function scores(model: SuggestModel, video: ToPlace): Suggestion[] {
  const words = videoWords(video)
  const stems = videoStems(video)
  return model.folders.map((folder) => {
    const clues = learnedBy(model, folder.id)
    let points = 0
    const channel = clues.channels.find((one) => one.key === video.channel && !folder.ignoredChannels?.includes(one.key))
    // Set by hand with nothing sorted here yet: as a first video sorted
    if (channel) points += Math.min(CHANNEL + Math.max(channel.count, 1) - 1, CHANNEL_MAX)
    // Yours: every word of what you typed is in the title (a phrase: all its words)
    const yourWords = (folder.words ?? []).filter((typed) => {
      const its = allStems(typed)
      return its.length > 0 && its.every((base) => stems.has(base))
    })
    points += YOUR_WORD * yourWords.length
    const yourStems = new Set(yourWords.flatMap(allStems))
    const learnedWords = clues.words.filter((word) => words.has(word.stem) && !yourStems.has(word.stem) && !folder.ignoredWords?.includes(word.stem))
    // One set to "Files here" counts as one of yours
    for (const word of learnedWords) points += ruleOf(folder, word.stem) === 'files' ? YOUR_WORD : LEARNED_WORD
    return { folderId: folder.id, points, sameChannel: !!channel, yourWords, learnedWords: learnedWords.map((word) => words.get(word.stem)!) }
  })
}

// ---------- Filing by itself ----------

// Much surer than a suggestion (user, 2026-12-24): a channel with 3 videos or more sorted there by
// hand and almost none elsewhere (at most 1 in 10), or one of your own words. A learned word only suggests.
const SURE_COUNT = 3
const SURE_SHARE = 0.9

const ruleOf = (folder: VideoFolder, word: string): RuleDoes | undefined => folder.wordRules?.find((rule) => rule.word === word)?.does

// A channel's videos sorted by hand anywhere but in this folder (put back in To sort counts)
export const sortedElsewhere = (model: SuggestModel, folderId: string, key: string) =>
  [...(model.sortedBy.get(key) ?? [])].reduce((sum, [place, videos]) => sum + (place === folderId ? 0 : videos), 0)

// What a channel's rule does in a folder, set by hand or Automatic (the folder's own switch aside).
// null: the folder doesn't know this channel.
export function channelDoes(model: SuggestModel, folder: VideoFolder, key: string): RuleDoes | 'ignored' | null {
  if (folder.ignoredChannels?.includes(key)) return 'ignored'
  const set = folder.channelRules?.find((rule) => rule.key === key)
  if (set) return set.does
  const count = learnedBy(model, folder.id).channels.find((channel) => channel.key === key)?.count
  if (count === undefined) return null
  const away = sortedElsewhere(model, folder.id, key)
  return count >= SURE_COUNT && count / (count + away) >= SURE_SHARE ? 'files' : 'suggests'
}

// The same for a word. yours: one you typed (never ignored: it's removed instead).
export function wordDoes(folder: VideoFolder, word: string, yours: boolean): RuleDoes | 'ignored' {
  if (!yours && folder.ignoredWords?.includes(word)) return 'ignored'
  return ruleOf(folder, word) ?? (yours ? 'files' : 'suggests')
}

// The folder a new video goes into by itself, or null: To sort, as before. Better there than in a wrong
// folder, so null too when two folders are sure, or when another one fits as well as a suggestion
// needs (unless this one's rule was set by hand to "Files here").
export function fileInto(model: SuggestModel, video: ToPlace): Suggestion | null {
  const folderOf = new Map(model.folders.map((folder) => [folder.id, folder]))
  const all = scores(model, video).map((one) => {
    const folder = folderOf.get(one.folderId)!
    const channel = one.sameChannel && channelDoes(model, folder, video.channel) === 'files'
    const yours = one.yourWords.map(wordKey).filter((word) => wordDoes(folder, word, true) === 'files')
    const others = one.learnedWords.map(wordKey).filter((word) => wordDoes(folder, word, false) === 'files')
    const byHand = (channel && !!folder.channelRules?.some((rule) => rule.key === video.channel)) || [...yours, ...others].some((word) => ruleOf(folder, word) === 'files')
    return { one, folder, byHand, sure: channel || yours.length > 0 || others.length > 0 }
  })
  // Of a sure folder and a sure one inside it: the inner one (more precise)
  const sure = all.filter((a) => a.sure && !all.some((b) => b.sure && isInside(model, b.folder.id, a.folder.id)))
  if (sure.length !== 1) return null
  const [best] = sure
  if (!best.folder.files) return null
  const rival = all.some((other) => other !== best && other.one.points >= ENOUGH && !isInside(model, best.folder.id, other.folder.id))
  return rival && !best.byHand ? null : best.one
}

// Whether a folder is inside another, at any depth. Steps capped: folders in a loop (see
// liveFolders) can't go round forever.
function isInside({ parentOf }: SuggestModel, id: string, ancestor: string) {
  let at = parentOf.get(id)
  for (let steps = 0; at && steps < parentOf.size; steps++) {
    if (at === ancestor) return true
    at = parentOf.get(at)
  }
  return false
}

// ---------- The folder to suggest ----------

// The folder to suggest, or null when none is clearly ahead
export function suggestFolder(model: SuggestModel, video: ToPlace): Suggestion | null {
  const all = scores(model, video)
  const inside = (id: string, ancestor: string) => isInside(model, id, ancestor)
  // A folder and one inside it both fit about as well: the inner one (more precise) wins
  const left = all.filter((one) => !all.some((other) => other !== one && other.points >= ENOUGH && other.points >= one.points - 1 && inside(other.folderId, one.folderId)))
  // Clearly ahead of every other folder but its own parents (also those set aside above for a
  // folder inside them: 3 levels deep, an outer one could fit as well as best) and those inside it
  // (the same topic, more precise)
  const clearlyAhead = (one: Suggestion) => {
    const others = all.filter((other) => other !== one && !inside(one.folderId, other.folderId) && !inside(other.folderId, one.folderId))
    return one.points >= ENOUGH && one.points - Math.max(0, ...others.map((other) => other.points)) >= AHEAD
  }
  const [best] = left.sort((a, b) => b.points - a.points)
  if (!best) return null
  if (clearlyAhead(best)) return best
  // The inner one isn't clearly ahead, but a folder around it may be (user, 2026-12-09): the best of those
  return all.filter((other) => inside(best.folderId, other.folderId)).sort((a, b) => b.points - a.points).find(clearlyAhead) ?? null
}

// ---------- Try a video ----------

// What would happen to a new video, for "Try a video" on the rules' page. both: folders that fit about
// as well; weak: something matches, not enough to suggest it.
export type Tried =
  | { goes: 'files' | 'suggests'; into: Suggestion }
  | { goes: 'both' | 'weak'; folderIds: string[] }
  | { goes: 'none' }

export function tryVideo(model: SuggestModel, video: ToPlace): Tried {
  const filed = fileInto(model, video)
  if (filed) return { goes: 'files', into: filed }
  const suggested = suggestFolder(model, video)
  if (suggested) return { goes: 'suggests', into: suggested }
  const matching = scores(model, video).filter((one) => one.points > 0).sort((a, b) => b.points - a.points)
  const strong = matching.filter((one) => one.points >= ENOUGH)
  if (strong.length > 1) return { goes: 'both', folderIds: strong.map((one) => one.folderId) }
  return matching.length ? { goes: 'weak', folderIds: matching.map((one) => one.folderId) } : { goes: 'none' }
}
