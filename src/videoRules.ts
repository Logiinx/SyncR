import type { RuleDoes, VideoClue, VideoFolder } from './db'
import { channelDoes, channelNameOf, learn, learnedBy, learnedWith, sortedElsewhere, type Teacher, wordDoes, wordKey, wordShownOf } from './videoSuggest'

// A folder's rules as the page in Settings → Video shows and changes them (VideoRulesPage.tsx): each
// channel or word that points to it, learned or added by hand. Plain functions, no database:
// tests/videoRules.test.ts. What a rule means when a video comes: videoSuggest.ts.

export type RuleChoice = 'auto' | RuleDoes | 'ignored'

export interface FolderRule {
  kind: 'channel' | 'word'
  key: string // a channel's key, a word's wordKey
  name: string
  choice: RuleChoice // what's picked in its list
  does: RuleDoes | 'ignored' // what that comes to now, the folder's own switch aside
  count: number // videos sorted here with it
  total: number // a channel: its videos sorted anywhere by hand
  yours: boolean // a word you typed
  known: boolean // still there with nothing set by hand: learned, or typed
}

// What a change of rules writes. undefined removes the list (Dexie), as on folders from before.
export type RuleChange = Partial<Pick<VideoFolder, 'words' | 'channelRules' | 'wordRules' | 'ignoredChannels' | 'ignoredWords'>>

// What a folder learned by itself, without what was set by hand in it (also what "Keep what it has
// learned" keeps, its own frozen clues aside)
export const learnedAlone = (folders: VideoFolder[], teachers: Teacher[], folder: VideoFolder) =>
  learnedWith(folders, teachers, { ...folder, channelRules: undefined, wordRules: undefined })

// Yours first, then the most sorted here; ignored ones last
const inRuleOrder = (rules: FolderRule[]) =>
  rules.sort((a, b) => Number(a.choice === 'ignored') - Number(b.choice === 'ignored') || Number(b.yours) - Number(a.yours) || b.count - a.count || a.name.localeCompare(b.name))

export function folderRules(folders: VideoFolder[], teachers: Teacher[], putBack: VideoClue[], folder: VideoFolder) {
  if (folder.suggests === false) return { channels: [], words: [] }
  const model = learn(folders, teachers, putBack)
  const clues = learnedBy(model, folder.id)
  const alone = learnedAlone(folders, teachers, folder)

  const channel = (key: string, name: string, count: number): FolderRule => {
    const does = channelDoes(model, folder, key) ?? 'suggests'
    const choice = does === 'ignored' ? does : folder.channelRules?.find((rule) => rule.key === key)?.does ?? 'auto'
    const known = alone.channels.some((one) => one.key === key)
    return { kind: 'channel', key, name, choice, does, count, total: count + sortedElsewhere(model, folder.id, key), yours: false, known }
  }
  const channels = clues.channels.map((one) => channel(one.key, one.name, one.count))
  // Ignored, and no longer learned: still listed, or it couldn't be undone
  for (const key of folder.ignoredChannels ?? []) {
    if (!channels.some((one) => one.key === key)) channels.push(channel(key, channelNameOf(teachers, key), 0))
  }

  const word = (key: string, name: string, count: number, yours: boolean): FolderRule => {
    const does = wordDoes(folder, key, yours)
    const choice = does === 'ignored' ? does : folder.wordRules?.find((rule) => rule.word === key)?.does ?? 'auto'
    return { kind: 'word', key, name, choice, does, count, total: count, yours, known: yours || alone.words.some((one) => one.stem === key) }
  }
  const words: FolderRule[] = []
  const add = (rule: FolderRule) => {
    if (rule.key && !words.some((one) => one.key === rule.key)) words.push(rule)
  }
  for (const typed of folder.words ?? []) add(word(wordKey(typed), typed, 0, true))
  for (const one of clues.words) add(word(one.stem, one.shown, one.count, false))
  for (const base of folder.ignoredWords ?? []) add(word(base, wordShownOf(teachers, base), 0, false))
  return { channels: inRuleOrder(channels), words: inRuleOrder(words) }
}

// The choices in a rule's list. Automatic: only when it would still be there without a rule set by
// hand. Ignored: only a learned one (yours, or one added, is removed instead).
export function ruleChoices(rule: FolderRule): RuleChoice[] {
  const choices: RuleChoice[] = rule.known ? ['auto', 'files', 'suggests'] : ['files', 'suggests']
  return (rule.known && !rule.yours) || rule.choice === 'ignored' ? [...choices, 'ignored'] : choices
}
export const isRemovable = (rule: FolderRule) => rule.yours || !rule.known

const orNone = <T>(list: T[]) => (list.length ? list : undefined)

export function setRule(folder: VideoFolder, { kind, key, name, yours }: Pick<FolderRule, 'kind' | 'key' | 'name' | 'yours'>, choice: RuleChoice): RuleChange {
  const ignored = (list: string[] = []) => orNone([...list.filter((one) => one !== key), ...(choice === 'ignored' ? [key] : [])])
  const does = choice === 'files' || choice === 'suggests' ? choice : null
  if (kind === 'channel') {
    const others = (folder.channelRules ?? []).filter((rule) => rule.key !== key)
    return { channelRules: orNone(does ? [...others, { key, name, does }] : others), ignoredChannels: ignored(folder.ignoredChannels) }
  }
  const others = (folder.wordRules ?? []).filter((rule) => rule.word !== key)
  const wordRules = orNone(does ? [...others, { word: key, shown: name, does }] : others)
  // The same word, learned and ignored before you typed it, stays ignored for when yours is removed
  return yours ? { wordRules } : { wordRules, ignoredWords: ignored(folder.ignoredWords) }
}

export function removeRule(folder: VideoFolder, rule: FolderRule): RuleChange {
  const cleared = setRule(folder, rule, 'auto')
  return rule.yours ? { ...cleared, words: orNone((folder.words ?? []).filter((typed) => wordKey(typed) !== rule.key)) } : cleared
}

// Your words, as typed. null: nothing new in them (already yours, or no letter or number).
export function addWords(folder: VideoFolder, typed: string[]): RuleChange | null {
  const have = new Set((folder.words ?? []).map(wordKey))
  const fresh: string[] = []
  for (const one of typed) {
    const key = wordKey(one)
    if (!key || have.has(key)) continue
    have.add(key)
    fresh.push(one)
  }
  if (!fresh.length) return null
  // What was set on the learned one goes: yours starts Automatic
  const keys = new Set(fresh.map(wordKey))
  return { words: [...(folder.words ?? []), ...fresh], wordRules: orNone((folder.wordRules ?? []).filter((rule) => !keys.has(rule.word))) }
}

// A channel set to "Files here" in one folder is no longer set so in the others (it can only go to
// one): what each of those writes
export function filesOnlyIn(folders: VideoFolder[], folderId: string, channel: string): { id: string; change: RuleChange }[] {
  return folders
    .filter((folder) => folder.id !== folderId && folder.channelRules?.some((rule) => rule.key === channel && rule.does === 'files'))
    .map((folder) => ({ id: folder.id, change: { channelRules: orNone(folder.channelRules!.filter((rule) => rule.key !== channel)) } }))
}

// The folders as the column shows them: each under its parent, one step further right per level.
// order: puts the ids of one level in the column's order.
export function folderTree(folders: VideoFolder[], order: (ids: string[]) => string[]): { folder: VideoFolder; depth: number }[] {
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  const level = (inside: VideoFolder[], depth: number): { folder: VideoFolder; depth: number }[] =>
    order(inside.map((folder) => folder.id)).flatMap((id) => [{ folder: byId.get(id)!, depth }, ...level(folders.filter((folder) => folder.parentId === id), depth + 1)])
  return level(folders.filter((folder) => !folder.parentId || !byId.has(folder.parentId)), 0)
}
