import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { RotateCcw, X } from 'lucide-react'
import type { LearnedClues, VideoFolder } from './db'
import { decimal, plural, t } from './i18n'
import InfoTip from './InfoTip'
import { wordList } from './video'
import type { FolderLearning } from './videoFolders'
import { channelNameOf, learnedWith, type Teacher, wordShownOf } from './videoSuggest'
import Window from './Window'
import { withIcon } from './richText'
import { COLORS } from './cardColors'
import { FOLDER_ICONS, FolderIcon, folderCircleStyle, GRAY } from './folderIcons'
import { FormCheck, FormGroupTitle } from './FormParts'
import type { FolderLook } from './videoFolders'

// What a folder may be suggested from (videoSuggest.ts). folder: the one edited (none: a new one,
// which has learned nothing yet). Left out for folders in Rewatch or Music: never suggested.
export interface FolderSuggestions {
  folder?: VideoFolder
  folders: VideoFolder[]
  teachers: Teacher[]
}

// A Video folder's window: + New folder, New folder inside and Edit…: name, look (icon, color, tinted
// circle: folderIcons.tsx) and what it uses
// for suggestions, in groups like a Settings page (FormParts.tsx). A form, so Cancel and no ✕ (like every window that asks); nothing saved before
// Create or Save. Taller than the app's window: it scrolls inside (every .dialog does).
export default function VideoFolderWindow({ title, confirmLabel, name: startName, look: startLook, suggestions, onSave, onClose }: {
  title: string
  confirmLabel: string
  name: string
  look: { icon: string; color?: string; tinted?: boolean }
  suggestions?: FolderSuggestions
  onSave: (name: string, look: FolderLook, learning: FolderLearning) => void
  onClose: () => void
}) {
  const fieldId = useId()
  const folder = suggestions?.folder
  const [name, setName] = useState(startName)
  const [icon, setIcon] = useState(startLook.icon)
  const [color, setColor] = useState(startLook.color ?? GRAY)
  const [tinted, setTinted] = useState(!!startLook.tinted)
  const [suggests, setSuggests] = useState(folder?.suggests !== false)
  const [files, setFiles] = useState(!!folder?.files)
  const [words, setWords] = useState(folder?.words?.join(', ') ?? '')
  const [ignoredChannels, setIgnoredChannels] = useState(folder?.ignoredChannels ?? [])
  const [ignoredWords, setIgnoredWords] = useState(folder?.ignoredWords ?? [])
  const [frozen, setFrozen] = useState(folder?.frozen)
  const nameRef = useRef<HTMLInputElement>(null)
  useEffect(() => nameRef.current?.select(), [])

  // Its clues as they'd be with this window's changes
  const edited = folder && { ...folder, suggests, frozen }
  const live = (frozenToo: boolean): LearnedClues =>
    suggestions && edited ? learnedWith(suggestions.folders, suggestions.teachers, frozenToo ? edited : { ...edited, frozen: undefined }) : { channels: [], words: [] }
  const learned = live(true)
  const taughtBy = folder ? (suggestions?.teachers ?? []).filter((teacher) => teacher.folderId === folder.id).length : 0
  const nothingLearned = learned.channels.length + learned.words.length === 0

  function save(event: FormEvent) {
    event.preventDefault()
    if (!name.trim()) return
    const yours = wordList(words)
    // Lists left empty and Suggest on aren't written (as on folders from before)
    const learning: FolderLearning = suggestions
      ? {
          suggests: suggests ? undefined : false,
          files: files || undefined,
          words: yours.length ? yours : undefined,
          ignoredChannels: ignoredChannels.length ? ignoredChannels : undefined,
          ignoredWords: ignoredWords.length ? ignoredWords : undefined,
          frozen,
        }
      : {}
    // Gray and not tinted aren't written (as on new folders)
    onSave(name.trim(), { icon, color: color === GRAY ? undefined : color, tinted: tinted || undefined }, learning)
    onClose()
  }

  const channelName = (key: string) => learned.channels.find((channel) => channel.key === key)?.name ?? channelNameOf(suggestions?.teachers ?? [], key)
  const wordShown = (base: string) => learned.words.find((word) => word.stem === base)?.shown ?? wordShownOf(suggestions?.teachers ?? [], base)
  const ignored = [
    ...ignoredChannels.map((key) => ({ key, name: channelName(key), back: () => setIgnoredChannels((now) => now.filter((one) => one !== key)) })),
    ...ignoredWords.map((base) => ({ key: `word ${base}`, name: wordShown(base), back: () => setIgnoredWords((now) => now.filter((one) => one !== base)) })), // i18n-ok
  ]

  return (
    <Window className="dialog video-follow-dialog" label={title} onClose={onClose} onSubmit={save}>
      <h2>{title}</h2>
      <label className="video-field">
        {t('Name')}
        <span className="video-folder-name">
          {/* As the column will show it */}
          <span className="video-folder-picked" style={folderCircleStyle(color, tinted)} aria-hidden>
            <FolderIcon icon={icon} size={18} />
          </span>
          <input ref={nameRef} value={name} placeholder={t('Folder name')} onChange={(e) => setName(e.target.value)} />
        </span>
      </label>
      <FormGroupTitle>{t('Look')}</FormGroupTitle>
      <div className="video-field">
        {t('Color')}
        <div className="video-icon-grid" role="radiogroup" aria-label={t('Color')}>
          {COLORS.map(({ id, name: colorName }) => (
            <button
              key={id}
              type="button"
              role="radio"
              title={t(colorName)}
              aria-label={t(colorName)}
              aria-checked={id === color}
              className={id === color ? 'selected' : undefined}
              onClick={() => setColor(id)}
            >
              <span className="video-folder-color" style={{ background: id === GRAY ? 'var(--text-dim)' : `var(--text-${id})` }} />
            </button>
          ))}
        </div>
      </div>
      <div className="video-field">
        {t('Icon')}
        <div className="video-icon-grid" role="radiogroup" aria-label={t('Icon')}>
          {FOLDER_ICONS.map(([one]) => (
            <button
              key={one}
              type="button"
              role="radio"
              aria-checked={one === icon}
              className={one === icon ? 'selected' : undefined}
              onClick={() => setIcon(one)}
            >
              <FolderIcon icon={one} color={color} size={18} />
            </button>
          ))}
        </div>
      </div>
      <FormCheck label={t('Tinted circle')} desc={t('A soft shade of its color behind the icon.')} checked={tinted} onChange={setTinted} />
      {suggestions && (
        <>
          <FormGroupTitle>{t('Suggestions')}</FormGroupTitle>
          <FormCheck
            label={t('Suggest this folder')}
            desc={t('For videos in To sort, from what you sort into it.')}
            about={t('It also learns from videos once watched. Off: a holding folder, never suggested, learning nothing.')}
            aboutLabel={t('About suggesting this folder')}
            checked={suggests}
            onChange={setSuggests}
          />
          {/* Never suggested, it files nothing: the switch keeps its choice for later */}
          <FormCheck
            label={t('File by itself')}
            desc={t('New videos that clearly belong here skip To sort.')}
            about={t('Clearly: you sorted 3 videos of that channel here and almost none elsewhere, or the title has one of your words. Once watched, they’re removed like those in no folder.')}
            aboutLabel={t('About filing by itself')}
            checked={files && suggests}
            disabled={!suggests}
            onChange={setFiles}
          />
          {suggests && (
            <label className="video-field" htmlFor={`${fieldId}-words`}>
              <span className="video-field-name">
                {t('Your words')}
                <InfoTip label={t('Your words')}>{t('Separate them with commas. Their other forms count too: hike also finds hiking.')}</InfoTip>
              </span>
              <input id={`${fieldId}-words`} value={words} placeholder={t('hike, mountain')} onChange={(e) => setWords(e.target.value)} />
              <span className="form-desc">{t('A title with one of these words points here.')}</span>
            </label>
          )}
          {suggests && folder && (
            <div className="video-learned">
              <FormGroupTitle>{t('What it has learned')}</FormGroupTitle>
              {/* Nothing to keep yet: on, it would never learn anything */}
              <FormCheck
                label={t('Keep what it has learned')}
                desc={taughtBy ? plural(taughtBy, 'From {n} video you sorted here. On: no more changes.', 'From {n} videos you sorted here. On: no more changes.') : t('Nothing sorted here yet.')}
                about={withIcon(t('Sorting and watching no longer change the clues below, and other folders don’t learn them. Your words and {ignore} still work.'), 'ignore', <X size={13} aria-label={t('Ignore it')} />)}
                aboutLabel={t('About keeping what it has learned')}
                checked={!!frozen}
                disabled={!frozen && nothingLearned}
                onChange={(on) => setFrozen(on ? live(false) : undefined)}
              />
              <ClueTags
                label={t('Channels')}
                empty={learned.channels.length ? t('All ignored|channels') : t('None yet')}
                clues={learned.channels.filter((channel) => !ignoredChannels.includes(channel.key)).map((channel) => ({ key: channel.key, name: channel.name, count: channel.count }))}
                onIgnore={(key) => setIgnoredChannels((now) => [...now, key])}
              />
              <ClueTags
                label={t('Words in titles')}
                empty={learned.words.length ? t('All ignored|words') : t('None yet: a word needs 2 titles or more here')}
                clues={learned.words.filter((word) => !ignoredWords.includes(word.stem)).map((word) => ({ key: word.stem, name: word.shown, count: word.count }))}
                onIgnore={(base) => setIgnoredWords((now) => [...now, base])}
              />
              {ignored.length > 0 && (
                <div className="video-field">
                  {t('Ignored')}
                  <div className="pick-tags">
                    {ignored.map((clue) => (
                      <span key={clue.key} className="pick-tag ignored" title={clue.name}>
                        <span>{clue.name}</span>
                        <button type="button" aria-label={t('Use {name} again', { name: clue.name })} title={t('Use it again')} onClick={clue.back}>
                          <RotateCcw size={12} />
                        </button>
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}
      <div className="dialog-buttons">
        <button type="button" onClick={onClose}>{t('Cancel')}</button>
        <button type="submit" className="primary" disabled={!name.trim()}>{confirmLabel}</button>
      </div>
    </Window>
  )
}

// A folder's learned channels or words: tags with their count (its videos here) and ✕ to ignore one
function ClueTags({ label, empty, clues, onIgnore }: {
  label: string
  empty: string
  clues: { key: string; name: string; count: number }[]
  onIgnore: (key: string) => void
}) {
  return (
    <div className="video-field">
      {label}
      {clues.length ? (
        <div className="pick-tags">
          {clues.map((clue) => (
            <span key={clue.key} className="pick-tag" title={plural(clue.count, '{name}: in {n} video here', '{name}: in {n} videos here', { name: clue.name })}>
              <span>{clue.name}</span>
              <span className="video-clue-count">{decimal(clue.count, 0)}</span>
              <button type="button" aria-label={t('Ignore {name}', { name: clue.name })} title={t('Ignore it')} onClick={() => onIgnore(clue.key)}>
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
      ) : (
        <span>{empty}</span>
      )}
    </div>
  )
}
