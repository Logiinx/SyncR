import { type FormEvent, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { ChevronRight, Plus, X } from 'lucide-react'
import { db, type VideoFolder } from './db'
import { FolderIcon, folderIconName } from './folderIcons'
import { plural, t } from './i18n'
import InfoTip from './InfoTip'
import PickWindow, { type PickItem } from './PickWindow'
import { fillIn } from './richText'
import { aboutLabel, SettingRow } from './SettingsCard'
import { channelKey, searchMatches, wordList } from './video'
import { changeRules, suggestionFolders } from './videoFolders'
import VideoLogo, { ChannelPicture } from './VideoLogo'
import { addWords, type FolderRule, folderRules, folderTree, isRemovable, learnedAlone, removeRule, type RuleChoice, ruleChoices, setRule } from './videoRules'
import { inOrder, useSectionOrder } from './videoSections'
import { learn, putBackOf, type Suggestion, teachersOf, tryVideo } from './videoSuggest'
import { clueReason } from './videoWhy'

// A channel as the page shows it: its follow's name and picture, else what a video of it said
interface Channel {
  key: string
  name: string
  icon: string | null
  followed: boolean
}
const platformOf = (key: string) => (key.startsWith('twitch ') ? 'twitch' : 'youtube')

// The folder last shown, until the app closes
let lastFolder: string | null = null

// Settings → Video → Sorting into folders (user, 2026-12-24, mockup video-folder-rules.html A): your
// folders on the left with what they do, the rules of one on the right: each channel and word that
// points to it, what it does now and why, and its list to change that. Saved right away, synced.
// folderId: the one shown (none: the last one, or the first). What the rules mean: videoRules.ts, videoSuggest.ts.
export default function VideoRulesPage({ folderId, onFolder, onBack }: { folderId?: string; onFolder: (id: string) => void; onBack: () => void }) {
  const shownId = folderId ?? lastFolder
  const [addingChannel, setAddingChannel] = useState(false)
  const [addingWord, setAddingWord] = useState(false)
  const order = useSectionOrder('towatch')
  const data = useLiveQuery(async () => {
    const [allFolders, places, follows, added] = await Promise.all([db.videoFolders.toArray(), db.videoPlaces.toArray(), db.videoFollows.toArray(), db.addedVideos.toArray()])
    // Songs never go in these folders
    const music = new Set(follows.filter((follow) => !follow.deleted && follow.music).map(channelKey))
    const teachers = teachersOf(places)
    const channels = new Map<string, Channel>()
    for (const { clue } of teachers) channels.set(clue.channel, { key: clue.channel, name: clue.channelName, icon: null, followed: false })
    for (const video of added) if (video.channel) channels.set(channelKey(video), { key: channelKey(video), name: video.channel, icon: video.channelIcon, followed: false })
    for (const follow of follows) if (!follow.deleted) channels.set(channelKey(follow), { key: channelKey(follow), name: follow.name, icon: follow.icon, followed: true })
    return { folders: suggestionFolders(allFolders), teachers, putBack: putBackOf(places), channels, music }
  }, [])
  const model = useMemo(() => data && learn(data.folders, data.teachers, data.putBack), [data])

  const crumb = (
    <div className="video-rules-crumb">
      <button onClick={onBack}>{t('Video')}</button>
      <ChevronRight size={15} aria-hidden />
      <h3>{t('Sorting into folders')}</h3>
    </div>
  )
  if (!data || !model) return crumb
  const { folders, teachers, putBack, channels, music } = data
  const tree = folderTree(folders, (ids) => inOrder(order, ids))
  const folder = tree.find((one) => one.folder.id === shownId)?.folder ?? tree[0]?.folder
  if (!folder) {
    return (
      <>
        {crumb}
        <p className="video-rules-intro">{t('No folders yet. Make one in the Video tab: its rules show here.')}</p>
      </>
    )
  }
  const rules = folderRules(folders, teachers, putBack, folder)
  const suggests = folder.suggests !== false
  const taughtBy = teachers.filter((teacher) => teacher.folderId === folder.id).length
  const alone = learnedAlone(folders, teachers, folder)
  const nothingLearned = !folder.frozen && !alone.channels.length && !alone.words.length

  function show(id: string) {
    lastFolder = id
    onFolder(id)
    setAddingWord(false)
  }
  const choose = (rule: Pick<FolderRule, 'kind' | 'key' | 'name' | 'yours'>, choice: RuleChoice) =>
    void changeRules(folder.id, (now) => setRule(now, rule, choice), rule.kind === 'channel' && choice === 'files' ? rule.key : undefined)
  const channelPicks = (query: string) => {
    const left = [...channels.values()]
      .filter((channel) => !music.has(channel.key) && !rules.channels.some((rule) => rule.key === channel.key) && (!query.trim() || searchMatches(query, [channel.name])))
      .sort((a, b) => a.name.localeCompare(b.name))
    const itemOf = (channel: Channel): PickItem => ({
      key: channel.key,
      icon: <ChannelPicture src={channel.icon} />,
      name: channel.name,
      detail: platformOf(channel.key) === 'twitch' ? 'Twitch' : 'YouTube',
      onPick: () => choose({ kind: 'channel', key: channel.key, name: channel.name, yours: false }, 'files'),
    })
    return [
      { name: t('Followed'), items: left.filter((channel) => channel.followed).map(itemOf) },
      { name: t('Not followed'), items: left.filter((channel) => !channel.followed).map(itemOf) },
    ]
  }
  const ruleRow = (rule: FolderRule) => (
    <RuleRow
      key={rule.key}
      rule={rule}
      folder={folder}
      channel={rule.kind === 'channel' ? (channels.get(rule.key) ?? { key: rule.key, name: rule.name, icon: null, followed: false }) : undefined}
      onChoose={(choice) => choose(rule, choice)}
      onRemove={() => void changeRules(folder.id, (now) => removeRule(now, rule))}
    />
  )

  return (
    <>
      {crumb}
      <p className="video-rules-intro">{t('What SyncR learned from the videos you sorted, and what it does with it.')}</p>
      <div className="video-rules-width">
        <div className="video-rules">
          <nav className="video-rules-folders" aria-label={t('Folders')}>
            {tree.map(({ folder: one, depth }) => (
              <button key={one.id} className={one === folder ? 'on' : undefined} aria-current={one === folder ? 'true' : undefined} style={{ paddingLeft: 8 + depth * 14 }} title={one.name} onClick={() => show(one.id)}>
                <FolderIcon icon={folderIconName(one)} color={one.color} size={18} />
                <span>
                  <span className="video-rules-name">{one.name}</span>
                  <FolderState folder={one} />
                </span>
              </button>
            ))}
          </nav>
          <div className="video-rules-one">
            <SettingRow
              label={t('Suggest this folder')}
              desc={t('For videos in To sort, from what you sort into it.')}
              about={t('It also learns from videos once watched. Off: a holding folder, never suggested, learning nothing.')}
            >
              <input type="checkbox" checked={suggests} onChange={(e) => { const on = e.target.checked; void changeRules(folder.id, () => ({ suggests: on ? undefined : false })) }} />
            </SettingRow>
            <SettingRow
              label={t('File by itself')}
              desc={t('New videos that clearly belong here skip To sort.')}
              about={t('Those with a rule that says “Files” below. Once watched, they’re removed like those in no folder.')}
              off={!suggests}
            >
              <input type="checkbox" checked={!!folder.files && suggests} disabled={!suggests} onChange={(e) => { const on = e.target.checked; void changeRules(folder.id, () => ({ files: on || undefined })) }} />
            </SettingRow>
            {suggests ? (
              <>
                {/* Nothing to keep yet: on, it would never learn anything */}
                <SettingRow
                  label={t('Keep what it has learned')}
                  desc={taughtBy ? plural(taughtBy, 'From {n} video you sorted here. On: no more changes.', 'From {n} videos you sorted here. On: no more changes.') : t('Nothing sorted here yet.')}
                  about={t('Sorting and watching no longer change what it learned, and other folders don’t learn the same. You can still change its rules.')}
                  off={nothingLearned}
                >
                  <input
                    type="checkbox"
                    checked={!!folder.frozen}
                    disabled={nothingLearned}
                    onChange={(e) => {
                      const on = e.target.checked
                      void changeRules(folder.id, (now) => ({ frozen: on ? learnedAlone(folders, teachers, { ...now, frozen: undefined }) : undefined }))
                    }}
                  />
                </SettingRow>
                <RulesTitle
                  name={t('Channels')}
                  about={t('Automatic: it files once you sorted 3 of its videos here and almost none elsewhere; until then, it only suggests.')}
                  add={t('Add a channel')}
                  onAdd={() => setAddingChannel(true)}
                />
                {rules.channels.map(ruleRow)}
                {!rules.channels.length && <p className="video-rules-none">{t('None yet')}</p>}
                <RulesTitle
                  name={t('Words in titles')}
                  about={t('Automatic: your words file, those it learned only suggest. Their other forms count too: hike also finds hiking.')}
                  add={t('Add a word')}
                  onAdd={() => setAddingWord(true)}
                />
                {addingWord && <WordBox key={folder.id} folder={folder} onClose={() => setAddingWord(false)} />}
                {rules.words.map(ruleRow)}
                {!rules.words.length && !addingWord && <p className="video-rules-none">{t('None yet: a word needs 2 titles or more here')}</p>}
              </>
            ) : (
              <p className="video-rules-none">{t('It learns nothing and is never suggested, so it has no rules.')}</p>
            )}
          </div>
        </div>
      </div>
      <TryVideo model={model} folders={folders} channels={[...channels.values()].filter((channel) => !music.has(channel.key))} />
      {addingChannel && (
        <PickWindow
          title={t('Add a channel')}
          placeholder={t('Search channels')}
          itemsFor={channelPicks}
          none={t('No other channel to add')}
          noMatch={t('No channel matches')}
          onClose={() => setAddingChannel(false)}
        />
      )}
    </>
  )
}

function FolderState({ folder }: { folder: VideoFolder }) {
  if (folder.suggests === false) return <span className="video-rules-state">{t('Off')}</span>
  return folder.files ? <span className="video-rules-state files">{t('Files by itself')}</span> : <span className="video-rules-state">{t('Suggests')}</span>
}

// A group's title, with its ⓘ and its + at the line's end
function RulesTitle({ name, about, add, onAdd }: { name: string; about: string; add: string; onAdd: () => void }) {
  return (
    <h4 className="settings-card-sub video-rules-title">
      <span>
        {name}
        <InfoTip label={aboutLabel(name)}>{about}</InfoTip>
      </span>
      <button onClick={onAdd}>
        <Plus size={14} /> {add}
      </button>
    </h4>
  )
}

const choiceName = (choice: RuleChoice) =>
  choice === 'auto' ? t('Automatic') : choice === 'files' ? t('Files here') : choice === 'suggests' ? t('Only suggests') : t('Ignored|choice')

// Why a rule does what it does now
function whyOf(rule: FolderRule, folder: VideoFolder) {
  // Set by hand, but the folder doesn't file: said, or its list and what it does seem to disagree
  const off = rule.choice === 'files' && !folder.files ? t('“File by itself” is off') : ''
  if (rule.kind === 'word') {
    const from = rule.yours ? t('Your word') : rule.count ? plural(rule.count, 'In {n} title here', 'In {n} titles here') : off ? '' : t('Set by you')
    return [from, off].filter(Boolean).join(' · ')
  }
  if (!rule.total) return off || t('Added by you|rule')
  const sorted = plural(rule.count, '{n} of {total} sorted here|one', '{n} of {total} sorted here', { total: rule.total })
  if (rule.choice !== 'auto' || rule.does === 'files') return [sorted, off].filter(Boolean).join(' · ')
  // Automatic, and it only suggests: what's missing for it to file
  if (rule.count < rule.total) return t('{sorted}, the others elsewhere', { sorted })
  return folder.files ? t('{sorted}, files from 3', { sorted }) : sorted
}

function RuleRow({ rule, folder, channel, onChoose, onRemove }: {
  rule: FolderRule
  folder: VideoFolder
  channel?: Channel
  onChoose: (choice: RuleChoice) => void
  onRemove: () => void
}) {
  const name = channel?.name ?? rule.name
  const files = rule.does === 'files' && !!folder.files
  const why = whyOf(rule, folder)
  return (
    <div className={`video-rule${rule.choice === 'ignored' ? ' ignored' : ''}`}>
      {channel ? <ChannelPicture src={channel.icon} /> : <span className="video-rule-word" aria-hidden>Aa</span> /* i18n-ok */}
      <span className="video-rule-text">
        <span className="video-rules-name" title={name}>{name}</span>
        <span className="video-rule-why">
          {channel && <VideoLogo platform={platformOf(channel.key)} size={12} />}
          <span className={files ? 'files' : undefined}>{files ? t('Files|rule') : rule.does === 'ignored' ? (channel ? t('Ignored|channel') : t('Ignored|word')) : t('Suggests')}</span>
          {` · ${why}`}
        </span>
      </span>
      {isRemovable(rule) && (
        <button className="video-rule-remove" title={t('Remove')} aria-label={t('Remove {name}', { name })} onClick={onRemove}>
          <X size={14} />
        </button>
      )}
      <select value={rule.choice} aria-label={name} onChange={(e) => onChoose(e.target.value as RuleChoice)}>
        {ruleChoices(rule).map((choice) => (
          <option key={choice} value={choice}>{choiceName(choice)}</option>
        ))}
      </select>
    </div>
  )
}

// + Add a word: one or more, with commas. Enter or Add saves, Escape closes it (not Settings).
function WordBox({ folder, onClose }: { folder: VideoFolder; onClose: () => void }) {
  const [typed, setTyped] = useState('')
  const [known, setKnown] = useState(false)
  function save(event: FormEvent) {
    event.preventDefault()
    const words = wordList(typed)
    if (!words.length) return
    if (!addWords(folder, words)) return setKnown(true)
    void changeRules(folder.id, (now) => addWords(now, words) ?? {})
    onClose()
  }
  return (
    <form
      className="video-rules-box"
      onSubmit={save}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        e.stopPropagation()
        onClose()
      }}
    >
      <input
        autoFocus
        value={typed}
        placeholder={t('hike, mountain')}
        aria-label={t('Add a word')}
        onChange={(e) => {
          setTyped(e.target.value)
          setKnown(false)
        }}
      />
      <button type="submit" className="setting-button" disabled={!wordList(typed).length}>{t('Add')}</button>
      <button type="button" className="setting-button" onClick={onClose}>{t('Cancel')}</button>
      {known && <p className="video-rules-none">{t('Already one of its words.')}</p>}
    </form>
  )
}

const ANY = '' // Try a video: a channel no rule knows

// Try a video: a title and a channel, and where such a new video would go
function TryVideo({ model, folders, channels }: { model: ReturnType<typeof learn>; folders: VideoFolder[]; channels: Channel[] }) {
  const [title, setTitle] = useState('')
  const [channel, setChannel] = useState(ANY)
  const nameOf = (id: string) => folders.find((folder) => folder.id === id)?.name ?? ''
  const why = (into: Suggestion) => clueReason({ sameChannel: into.sameChannel, words: [into.yourWords, into.learnedWords] })
  function answer() {
    if (!title.trim() && !channel) return t('Type a title or pick a channel to see where a new video would go.')
    const tried = tryVideo(model, { channel, title })
    if (tried.goes === 'none') return t('Stays in To sort: no rule matches.')
    if ('folderIds' in tried) {
      const names = tried.folderIds.map(nameOf).join(', ')
      return tried.goes === 'both' ? t('Stays in To sort: {names} match about as well.', { names }) : t('Stays in To sort: not enough to suggest {names}.', { names })
    }
    const text = tried.goes === 'files' ? t('Goes into {folder}: {why}', { why: why(tried.into) }) : t('Stays in To sort, with {folder} suggested: {why}', { why: why(tried.into) })
    return fillIn(text, '{folder}', <strong className={tried.goes === 'files' ? 'files' : undefined}>{nameOf(tried.into.folderId)}</strong>)
  }
  return (
    <>
      <h4 className="settings-card-sub">{t('Try a video')}</h4>
      <div className="video-rules-box">
        <input value={title} placeholder={t('A video’s title')} aria-label={t('A video’s title')} onChange={(e) => setTitle(e.target.value)} />
        <select value={channel} aria-label={t('Channel|one')} onChange={(e) => setChannel(e.target.value)}>
          <option value={ANY}>{t('Another channel')}</option>
          {[...channels].sort((a, b) => a.name.localeCompare(b.name)).map((one) => (
            <option key={one.key} value={one.key}>{one.name}</option>
          ))}
        </select>
      </div>
      <p className="video-rules-answer" aria-live="polite">{answer()}</p>
    </>
  )
}
