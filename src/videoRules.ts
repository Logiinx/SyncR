import type { VideoClue, VideoFolder } from './db'
import { channelDoes, channelNameOf, learn, learnedBy, sortedElsewhere, type Teacher, wordDoes, wordKey, wordShownOf } from './videoSuggest'

// What goes in a folder, as its window shows and changes it (VideoFolderSorting.tsx): each channel or
// word that points to it, yours or noticed from what you sorted. Plain functions, no database:
// tests/videoRules.test.ts. What a rule means when a video comes: videoSuggest.ts.

export interface FolderRule {
  kind: 'channel' | 'word'
  key: string // a channel's key, a word's wordKey
  name: string
  count: number // videos sorted here with it
  total: number // a channel: its videos sorted anywhere by hand
  sure: boolean // a folder that moves videos moves its own, else it only suggests
  learned: boolean // noticed by itself: once removed, it has to be ignored or it comes back
}
export type RuleName = Pick<FolderRule, 'kind' | 'key' | 'name'>

export interface FolderRules {
  always: FolderRule[] // yours
  noticed: FolderRule[]
  removed: RuleName[]
}

// What a change writes. undefined removes the list (Dexie), as on folders from before.
export type RuleChange = Partial<Pick<VideoFolder, 'suggests' | 'files' | 'words' | 'channelRules' | 'wordRules' | 'ignoredChannels' | 'ignoredWords'>>

// What a folder does with a new video that looks right for it
export type FolderMode = 'none' | 'suggest' | 'move'
export const modeOf = (folder: VideoFolder): FolderMode => (folder.suggests === false ? 'none' : folder.files ? 'move' : 'suggest')
export const setMode = (mode: FolderMode): RuleChange => ({ suggests: mode === 'none' ? false : undefined, files: mode === 'move' || undefined })

// Channels first, then the most sorted here
const inRuleOrder = (rules: FolderRule[]) =>
  rules.sort((a, b) => Number(a.kind === 'word') - Number(b.kind === 'word') || b.count - a.count || a.name.localeCompare(b.name))

export function folderRules(folders: VideoFolder[], teachers: Teacher[], putBack: VideoClue[], folder: VideoFolder): FolderRules {
  if (folder.suggests === false) return { always: [], noticed: [], removed: [] }
  const model = learn(folders, teachers, putBack)
  const clues = learnedBy(model, folder.id)
  // What it learned by itself, without what was set by hand in it
  const bare = { ...folder, channelRules: undefined, wordRules: undefined }
  const alone = learnedBy(learn(folders.map((one) => (one.id === folder.id ? bare : one)), teachers), folder.id)

  const always: FolderRule[] = []
  const noticed: FolderRule[] = []
  for (const { key, name, count } of clues.channels) {
    if (folder.ignoredChannels?.includes(key)) continue
    const yours = !!folder.channelRules?.some((rule) => rule.key === key && rule.does === 'files')
    const learned = alone.channels.some((one) => one.key === key)
    const total = count + sortedElsewhere(model, folder.id, key)
    ;(yours ? always : noticed).push({ kind: 'channel', key, name, count, total, sure: channelDoes(model, folder, key) === 'files', learned })
  }
  const addWord = (key: string, name: string, count: number, typed: boolean) => {
    if (!key || always.some((one) => one.kind === 'word' && one.key === key)) return
    const does = wordDoes(folder, key, typed)
    if (does === 'ignored') return
    const sure = does === 'files'
    ;(sure ? always : noticed).push({ kind: 'word', key, name, count, total: count, sure, learned: alone.words.some((one) => one.stem === key) })
  }
  for (const typed of folder.words ?? []) addWord(wordKey(typed), typed, 0, true)
  for (const one of clues.words) addWord(one.stem, one.shown, one.count, false)
  const removed: RuleName[] = [
    ...(folder.ignoredChannels ?? []).map((key): RuleName => ({ kind: 'channel', key, name: channelNameOf(teachers, key) })),
    ...(folder.ignoredWords ?? [])
      .filter((key) => !always.some((one) => one.kind === 'word' && one.key === key))
      .map((key): RuleName => ({ kind: 'word', key, name: wordShownOf(teachers, key) })),
  ]
  return { always: inRuleOrder(always), noticed: inRuleOrder(noticed), removed }
}

const orNone = <T>(list: T[]) => (list.length ? list : undefined)
const without = <T>(list: T[] | undefined, gone: (one: T) => boolean) => orNone((list ?? []).filter((one) => !gone(one)))

// + Always, or a channel added
export function makeAlways(folder: VideoFolder, { kind, key, name }: RuleName): RuleChange {
  const back = bringBack(folder, { kind, key })
  if (kind === 'channel') return { ...back, channelRules: [...(folder.channelRules ?? []).filter((rule) => rule.key !== key), { key, name, does: 'files' }] }
  return { ...back, wordRules: [...(folder.wordRules ?? []).filter((rule) => rule.word !== key), { word: key, shown: name, does: 'files' }] }
}

// Its ✕. What the folder noticed by itself would come back, so it's ignored from then on.
export function dropRule(folder: VideoFolder, { kind, key, learned }: Pick<FolderRule, 'kind' | 'key' | 'learned'>): RuleChange {
  const ignored = (list: string[] = []) => orNone([...list.filter((one) => one !== key), ...(learned ? [key] : [])])
  if (kind === 'channel') return { channelRules: without(folder.channelRules, (rule) => rule.key === key), ignoredChannels: ignored(folder.ignoredChannels) }
  return {
    words: without(folder.words, (typed) => wordKey(typed) === key),
    wordRules: without(folder.wordRules, (rule) => rule.word === key),
    ignoredWords: ignored(folder.ignoredWords),
  }
}

// A removed one: noticed again
export const bringBack = (folder: VideoFolder, { kind, key }: Pick<RuleName, 'kind' | 'key'>): RuleChange =>
  kind === 'channel' ? { ignoredChannels: without(folder.ignoredChannels, (one) => one === key) } : { ignoredWords: without(folder.ignoredWords, (one) => one === key) }

// Your words, as typed. null: nothing new in them (already yours, or no letter or number).
export function addWords(folder: VideoFolder, typed: string[]): RuleChange | null {
  // A noticed one made "Always" is yours too
  const have = new Set([...(folder.words ?? []).map(wordKey), ...(folder.wordRules ?? []).filter((rule) => rule.does === 'files').map((rule) => rule.word)])
  const fresh: string[] = []
  for (const one of typed) {
    const key = wordKey(one)
    if (!key || have.has(key)) continue
    have.add(key)
    fresh.push(one)
  }
  if (!fresh.length) return null
  const keys = new Set(fresh.map(wordKey))
  return {
    words: [...(folder.words ?? []), ...fresh],
    wordRules: without(folder.wordRules, (rule) => keys.has(rule.word)),
    ignoredWords: without(folder.ignoredWords, (one) => keys.has(one)),
  }
}

// A channel that always goes in one folder no longer does in the others (it can only go to one):
// what each of those writes
export function filesOnlyIn(folders: VideoFolder[], folderId: string, channel: string): { id: string; change: RuleChange }[] {
  return folders
    .filter((folder) => folder.id !== folderId && folder.channelRules?.some((rule) => rule.key === channel && rule.does === 'files'))
    .map((folder) => ({ id: folder.id, change: { channelRules: without(folder.channelRules, (rule) => rule.key === channel) } }))
}
