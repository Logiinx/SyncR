import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { Plus, X } from 'lucide-react'
import CloseButton from './CloseButton'
import { db, type VideoFolder } from './db'
import { FolderIcon, folderIconName } from './folderIcons'
import { FormChoice, FormGroupTitle } from './FormParts'
import { plural, t } from './i18n'
import PickWindow, { type PickItem } from './PickWindow'
import { channelKey, searchMatches, wordList } from './video'
import { fileWaiting, fittingIn } from './videoFiling'
import { changeRules, putPlacesBack, type ShownVideo, suggestionFolders } from './videoFolders'
import { ChannelPicture } from './VideoLogo'
import { addWords, bringBack, dropRule, type FolderMode, type FolderRule, folderRules, makeAlways, modeOf, setMode } from './videoRules'
import { learn, putBackOf, teachersOf } from './videoSuggest'
import Window from './Window'

// A channel as the window shows it: its follow's name and picture, else what a video of it said
interface Channel {
  key: string
  name: string
  icon: string | null
  followed: boolean
}

const SHOWN = 8 // noticed ones shown before "Show all"

// "What goes here…" on a folder's right-click (user, 2026-12-28, mockup video-folder-sorting.html A):
// what the folder does with a new video that looks right for it, then the channels and words that point
// to it: yours ("Always"), those noticed from what you sorted, and the removed ones. Saved right away,
// synced. What the rules mean: videoRules.ts, videoSuggest.ts. toSort: the videos To sort shows; the
// folder can take those that fit it (user, 2026-12-30, mockup video-folder-sort-now.html A).
export default function VideoFolderSorting({ folderId, toSort, onClose }: { folderId: string; toSort: ShownVideo[]; onClose: () => void }) {
  const boxRef = useRef<HTMLElement>(null)
  const [addingChannel, setAddingChannel] = useState(false)
  const [addingWord, setAddingWord] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const [moved, setMoved] = useState<{ before: Awaited<ReturnType<typeof fileWaiting>>; undone?: boolean } | null>(null)
  const moving = useRef(false)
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
  // The button clicked goes with its line: the window takes the focus back, so Escape still closes it
  useEffect(() => {
    if (document.activeElement === document.body) boxRef.current?.focus({ preventScroll: true })
  })

  const folder = data?.folders.find((one) => one.id === folderId)
  const gone = !!data && !folder // deleted or moved to Rewatch on another device
  useEffect(() => {
    if (gone) onClose()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gone])
  if (!data || !folder) return null

  const { folders, teachers, putBack, channels, music } = data
  const mode = modeOf(folder)
  const { always, noticed, removed } = folderRules(folders, teachers, putBack, folder)
  const shown = showAll ? noticed : noticed.slice(0, SHOWN)
  const nameOf = (rule: Pick<FolderRule, 'kind' | 'key' | 'name'>) => (rule.kind === 'channel' ? (channels.get(rule.key)?.name ?? rule.name) : rule.name)
  const keep = (rule: Pick<FolderRule, 'kind' | 'key' | 'name'>) => void changeRules(folderId, (now) => makeAlways(now, rule), rule.kind === 'channel' ? rule.key : undefined)
  const drop = (rule: FolderRule) => void changeRules(folderId, (now) => dropRule(now, rule))
  const title = t('What goes in {name}', { name: folder.name })

  // What To sort has for this folder. The list follows a move or its Undo a moment later: until then
  // the line stays as it is, or the window would change height twice.
  const justMoved = new Set(moved?.before.map((video) => video.videoId))
  const movedShown = !!moved && !(moved.undone && toSort.some((video) => justMoved.has(video.id)))
  const fitting = mode === 'move' ? fittingIn(learn(folders, teachers, putBack), folderId, toSort).filter((video) => moved?.undone || !justMoved.has(video.videoId)) : []
  async function moveFitting() {
    if (moving.current) return // a double click: the second would take the places just given for the old ones
    moving.current = true
    try {
      setMoved({ before: await fileWaiting(folderId, fitting) })
    } finally {
      moving.current = false
    }
  }
  async function undoMove() {
    if (!moved) return
    await putPlacesBack(moved.before)
    setMoved({ ...moved, undone: true })
  }

  const channelPicks = (query: string) => {
    const left = [...channels.values()]
      .filter((channel) => !music.has(channel.key) && !always.some((rule) => rule.key === channel.key) && (!query.trim() || searchMatches(query, [channel.name])))
      .sort((a, b) => a.name.localeCompare(b.name))
    const itemOf = (channel: Channel): PickItem => ({
      key: channel.key,
      icon: <ChannelPicture src={channel.icon} />,
      name: channel.name,
      detail: channel.key.startsWith('twitch ') ? 'Twitch' : 'YouTube',
      onPick: () => keep({ kind: 'channel', key: channel.key, name: channel.name }),
    })
    return [
      { name: t('Followed'), items: left.filter((channel) => channel.followed).map(itemOf) },
      { name: t('Not followed'), items: left.filter((channel) => !channel.followed).map(itemOf) },
    ]
  }

  return (
    <>
      <Window ref={boxRef} className="dialog video-sorting" label={title} onClose={onClose}>
        <div className="dialog-head">
          <FolderIcon icon={folderIconName(folder)} color={folder.color} size={18} />
          <h2 title={title}>{title}</h2>
          <CloseButton onClick={onClose} />
        </div>
        <FormChoice<FolderMode>
          label={t('When a new video looks right for this folder:')}
          value={mode}
          onChange={(picked) => void changeRules(folderId, () => setMode(picked))}
          choices={[
            { value: 'none', label: t('Do nothing'), desc: t('For a folder you fill by hand.') },
            { value: 'suggest', label: t('Suggest this folder'), desc: t('The video waits in To sort, this folder one click away.') },
            { value: 'move', label: t('Move it here'), desc: t('It skips To sort. When SyncR isn’t sure, it only suggests.') },
          ]}
        />
        {mode === 'none' ? (
          <p className="video-sorting-none">{t('Nothing is suggested or moved, so there’s nothing to set.')}</p>
        ) : (
          <>
            <FormGroupTitle>{mode === 'move' ? t('Always moved here') : t('Always suggested')}</FormGroupTitle>
            <div className="pick-tags">
              {always.map((rule) => (
                <span key={`${rule.kind} ${rule.key}`} className="pick-tag" title={nameOf(rule)}>
                  {rule.kind === 'channel' && <ChannelPicture src={channels.get(rule.key)?.icon ?? null} />}
                  <span>{rule.kind === 'word' ? t('“{word}”', { word: rule.name }) : nameOf(rule)}</span>
                  <DropButton name={nameOf(rule)} tip={t('Remove')} onClick={() => drop(rule)} />
                </span>
              ))}
              <AddTag onClick={() => setAddingChannel(true)}>{t('Channel|add')}</AddTag>
              {!addingWord && <AddTag onClick={() => setAddingWord(true)}>{t('Word in the title')}</AddTag>}
            </div>
            {addingWord && <WordBox folder={folder} onClose={() => setAddingWord(false)} />}
            {movedShown && (
              <div className="video-sorting-now">
                <span className="video-sorting-moved">{plural(moved.before.length, '{n} video moved here from To sort', '{n} videos moved here from To sort')}</span>
                <button className="text-link" onClick={() => void undoMove()}>{t('Undo')}</button>
              </div>
            )}
            {fitting.length > 0 && (
              <div className="video-sorting-now">
                <span>{plural(fitting.length, '{n} video in To sort fits here', '{n} videos in To sort fit here')}</span>
                <button className="setting-button" onClick={() => void moveFitting()}>{fitting.length > 1 ? t('Move them here') : t('Move it here')}</button>
              </div>
            )}
            <FormGroupTitle>{t('Noticed from your sorting')}</FormGroupTitle>
            {shown.map((rule) => (
              <div key={`${rule.kind} ${rule.key}`} className="video-rule">
                {rule.kind === 'channel' ? <ChannelPicture src={channels.get(rule.key)?.icon ?? null} /> : <span className="video-rule-word" aria-hidden>Aa</span> /* i18n-ok */}
                <span className="video-rule-text">
                  <span className="video-rule-name" title={nameOf(rule)}>{nameOf(rule)}</span>
                  <span className="video-rule-why">
                    {whyOf(rule)}
                    {/* In a folder that only suggests, they all do */}
                    {mode === 'move' && <> · {rule.sure ? <span className="sure">{t('moved here')}</span> : t('suggested')}</>}
                  </span>
                </span>
                <button className="video-rule-always" title={t('Always goes here, whatever you sort later')} aria-label={t('Always: {name}', { name: nameOf(rule) })} onClick={() => keep(rule)}>
                  <Plus size={14} /> {t('Always')}
                </button>
                <DropButton name={nameOf(rule)} tip={t('Doesn’t belong here')} onClick={() => drop(rule)} />
              </div>
            ))}
            {shown.length < noticed.length && (
              <button className="text-link video-sorting-all" onClick={() => setShowAll(true)}>{t('Show all {n}', { n: noticed.length })}</button>
            )}
            {!noticed.length && <p className="video-sorting-none">{t('Nothing yet: move a few videos here, SyncR learns from them.')}</p>}
            {removed.length > 0 && (
              <p className="video-sorting-removed">
                {t('Removed, click to bring back:')}{' '}
                {removed.map((rule, index) => (
                  <span key={`${rule.kind} ${rule.key}`}>
                    {index > 0 && ', '}
                    <button className="text-link" onClick={() => void changeRules(folderId, (now) => bringBack(now, rule))}>{nameOf(rule)}</button>
                  </span>
                ))}
              </p>
            )}
          </>
        )}
      </Window>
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

// Why it's noticed
function whyOf(rule: FolderRule) {
  if (rule.kind === 'word') return rule.count ? plural(rule.count, 'In {n} title here', 'In {n} titles here') : t('Added by you|rule')
  return rule.total ? t('You put {n} of {total} here', { n: rule.count, total: rule.total }) : t('Added by you|rule')
}

function DropButton({ name, tip, onClick }: { name: string; tip: string; onClick: () => void }) {
  return (
    <button className="video-rule-remove" title={tip} aria-label={t('Remove {name}', { name })} onClick={onClick}>
      <X size={14} />
    </button>
  )
}

function AddTag({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button className="pick-tag pick-tag-add" onClick={onClick}>
      <Plus size={13} /> {children}
    </button>
  )
}

// + Word in the title: one or more, with commas. Enter or Add saves, Escape closes it (not the window).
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
      <p>{known ? t('Already one of its words.') : t('Their other forms count too: hike also finds hiking.')}</p>
    </form>
  )
}
