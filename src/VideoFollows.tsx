import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { ChevronsRight, Pencil, Trash2, X } from 'lucide-react'
import PopupBell from './PopupBell'
import CloseButton from './CloseButton'
import Dialog from './Dialog'
import ErrorBox, { FieldError } from './ErrorBox'
import { FieldProblem } from './fieldProblem'
import { FormCheck, FormGroupTitle } from './FormParts'
import InfoTip from './InfoTip'
import { withIcon } from './richText'
import SubmitButton from './SubmitButton'
import VideoLogo, { ChannelPicture } from './VideoLogo'
import Window from './Window'
import { type VideoFollow } from './db'
import { plural, t } from './i18n'
import { addFollow, findChannel, looksLikeYouTube, minuteCount, removeFollow, sameGame, setFollowNotify, tidyChannelLink, updateFollow, useFollows, wordList, type PastChoice, type VideoChannel } from './video'
import { addVideos, linksIn, type SkippedLink } from './videoPaste'
import { addPlaylist } from './videoPlaylists'
import { channelGames, searchTwitchGames } from './videoTwitch'

// Whether the window was closed (Cancel, Escape): what it was still looking up is then not added
function useClosed() {
  const closed = useRef(false)
  useEffect(() => {
    closed.current = false
    return () => void (closed.current = true)
  }, [])
  return closed
}

// Add a follow, or change one: which channel (only when adding), which of its videos count, and
// (only when adding) how far back to start. Grouped like a Settings page (FormParts.tsx): which
// videos get into the list, then what happens while watching.
// startLink: a pasted channel link, already in the field
// channel: a new follow of a channel already known (its latest videos are showing), no link to type
export function FollowDialog({ follow, startLink, channel, onClose }: { follow?: VideoFollow; startLink?: string; channel?: VideoChannel; onClose: () => void }) {
  // Each label names its input: without that it takes the first thing it can inside it, the ⓘ
  // button, which then lights up when the mouse is anywhere on the field and opens on its click
  const fieldId = useId()
  const [link, setLink] = useState(startLink ?? '')
  const [only, setOnly] = useState(follow?.onlyWords.join(', ') ?? '')
  const [except, setExcept] = useState(follow?.exceptWords.join(', ') ?? '')
  const [games, setGames] = useState(follow?.onlyGames ?? [])
  const typedGame = useRef('') // in the games box, not added with Enter yet
  const [minutes, setMinutes] = useState(follow?.minMinutes ? String(follow.minMinutes) : '')
  const [hideShorts, setHideShorts] = useState(follow?.hideShorts ?? true)
  const [music, setMusic] = useState(!!follow?.music)
  const [autoSkip, setAutoSkip] = useState(!!follow?.autoSkip)
  const [saveMuted, setSaveMuted] = useState(!!follow?.saveMuted)
  const [past, setPast] = useState<PastChoice>('today')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ text: string; field: boolean } | null>(null) // field: about the link, shown under it
  const closed = useClosed()
  const known = follow ?? channel
  const youtube = known ? known.platform === 'youtube' : looksLikeYouTube(link)
  const title = follow ? t('Edit follow') : t('Add a follow')

  async function save(event: FormEvent) {
    event.preventDefault()
    if (busy || (!known && !link.trim())) return
    setBusy(true)
    setError(null)
    // A game typed but not added yet counts, as with Enter: it isn't dropped without a word
    const typed = typedGame.current.trim()
    const allGames = typed && !games.some((game) => sameGame(game, typed)) ? [...games, typed] : games
    const settings = { onlyWords: wordList(only), exceptWords: wordList(except), onlyGames: youtube ? [] : allGames, minMinutes: minuteCount(minutes), hideShorts, music: youtube && music, autoSkip, saveMuted: !youtube && saveMuted }
    try {
      if (follow) await updateFollow(follow.id, settings)
      else {
        const found = channel ?? (await findChannel(link))
        if (closed.current) return
        await addFollow(found, settings, past)
      }
      if (!closed.current) onClose()
    } catch (e) {
      setError({ text: e instanceof Error ? e.message : String(e), field: !known && e instanceof FieldProblem })
      setBusy(false)
    }
  }

  return (
    <Window className="dialog video-follow-dialog" label={title} onClose={onClose} onSubmit={save}>
      <h2>{title}</h2>
      {known ? (
        <p className="video-follow-channel" title={known.name}>{known.name}</p>
      ) : (<>
        <label className="video-field">
          {t('Channel link')}
          <input
            autoFocus
            value={link}
            aria-invalid={error?.field || undefined}
            placeholder={t('name for Twitch, @name for YouTube, or a link')}
            onChange={(e) => setLink(e.target.value)}
            onBlur={() => setLink(tidyChannelLink)}
            onPaste={(e) => {
              if (link) return // Pasted in the middle of what's there: tidied when leaving the field
              e.preventDefault()
              setLink(tidyChannelLink(e.clipboardData.getData('text')))
            }}
          />
        </label>
        {error?.field && <FieldError>{error.text}</FieldError>}
      </>)}
      <FormGroupTitle>{t('Which videos')}</FormGroupTitle>
      <label className="video-field" htmlFor={`${fieldId}-only`}>
        <span className="video-field-name">
          {t('Only titles with')}
          <InfoTip label={t('Only titles with')}>{t('Separate them with commas. Capitals and accents don’t matter.')}</InfoTip>
        </span>
        <input id={`${fieldId}-only`} autoFocus={!!known} value={only} placeholder={t('hotline, talk show')} onChange={(e) => setOnly(e.target.value)} />
        <span className="form-desc">{t('Keeps a video if its title has one. Empty: all titles.')}</span>
      </label>
      <label className="video-field" htmlFor={`${fieldId}-except`}>
        {t('Except titles with')}
        <input id={`${fieldId}-except`} value={except} placeholder={t('trailer, best of')} onChange={(e) => setExcept(e.target.value)} />
        <span className="form-desc">{t('Leaves a video out, even with a word from above.')}</span>
      </label>
      {!youtube && <GamePicker id={`${fieldId}-games`} channelId={follow?.channelId} games={games} onChange={setGames} onTyped={(text) => (typedGame.current = text)} />}
      <label className="video-field" htmlFor={`${fieldId}-minutes`}>
        <span className="video-field-name">
          {t('Hide videos shorter than (minutes)')}
          <InfoTip label={t('Hide videos shorter than (minutes)')}>{t('Each piece becomes a video with the same title. Empty: show them all.')}</InfoTip>
        </span>
        {/* No min, max or step: the browser would refuse the form with its own bubble; minuteCount cleans up */}
        <input id={`${fieldId}-minutes`} type="number" value={minutes} placeholder={t('Off')} onChange={(e) => setMinutes(e.target.value)} />
        <span className="form-desc">{t('For streams that broke into short pieces.')}</span>
      </label>
      {youtube && <FormCheck label={t('Hide Shorts')} checked={hideShorts} onChange={setHideShorts} />}
      {youtube && (
        <FormCheck
          label={t('Music channel')}
          desc={t('Its videos go to the Music list, not To watch.')}
          about={t('Ticking a video in the Music list removes it.')}
          aboutLabel={t('About music channels')}
          checked={music}
          onChange={setMusic}
        />
      )}
      {!follow && (
        <label className="video-field">
          {t('Include past videos')}
          <select value={past} onChange={(e) => setPast(e.target.value as PastChoice)}>
            <option value="today">{t('No, start from today')}</option>
            <option value="30">{t('Last 30 days')}</option>
            <option value="60">{t('Last 60 days')}</option>
            <option value="all">{t('All that are still available')}</option>
          </select>
        </label>
      )}
      <FormGroupTitle>{t('Watching')}</FormGroupTitle>
      {/* Music videos never get it (DECISIONS.md "VOD start skip"): grayed, the switch kept */}
      <FormCheck
        label={t('Skip the waiting screen by itself')}
        desc={t('Jumps past “starting soon” once it knows the screen.')}
        about={withIcon(t('Until then the {skip} button shows, and using it once teaches it (so does “Remember as waiting screen”, in the video’s right-click menu).'), 'skip', <ChevronsRight size={13} aria-label={t('Skip the waiting screen')} />)}
        aboutLabel={t('About skipping the waiting screen')}
        checked={autoSkip}
        disabled={youtube && music}
        onChange={setAutoSkip}
      />
      {!youtube && (
        <FormCheck
          label={t('Save the sound of muted parts')}
          desc={t('Twitch deletes it within hours: SyncR keeps a copy.')}
          about={t('While SyncR is open, it saves that sound from this channel’s new videos once the stream is over. Kept on this PC until the video leaves your list.')}
          aboutLabel={t('About saving the sound of muted parts')}
          checked={saveMuted}
          onChange={setSaveMuted}
        />
      )}
      {error && !error.field && <ErrorBox title={follow ? t('Couldn’t save the changes') : t('Couldn’t add this channel')} detail={error.text} />}
      <div className="dialog-buttons">
        <button type="button" onClick={onClose}>{t('Cancel')}</button>
        <SubmitButton busy={busy} disabled={!known && !link.trim()} label={follow ? t('Save') : t('Add')} />
      </div>
    </Window>
  )
}

const MAX_SUGGESTIONS = 8
const SEARCH_DELAY = 250 // ms after the last key before asking Twitch

// Twitch follows: the games that keep a stream, as removable tags, and a box to add one. While
// typing, suggestions: the games this channel played (newest first), then Twitch's matches.
// ↑ ↓ choose, Enter adds (the text as typed when nothing is chosen), Esc closes the list.
// onTyped: what the box holds, which the window's Add or Save adds too.
function GamePicker(props: { id: string; channelId?: string; games: string[]; onChange: (games: string[]) => void; onTyped: (text: string) => void }) {
  const { id, channelId, games, onChange, onTyped } = props
  const [text, setTypedText] = useState('')
  const setText = (value: string) => {
    setTypedText(value)
    onTyped(value)
  }
  const [open, setOpen] = useState(false)
  const [played, setPlayed] = useState<string[]>([])
  const [found, setFound] = useState<string[]>([])
  const [selected, setSelected] = useState(-1)
  const pointerDown = useRef(false)

  useEffect(() => {
    if (channelId) channelGames(channelId).then(setPlayed, () => {})
  }, [channelId])

  // Whether the mouse button is held: see onBlur
  useEffect(() => {
    const down = () => (pointerDown.current = true)
    const up = () => (pointerDown.current = false)
    window.addEventListener('pointerdown', down, true)
    window.addEventListener('pointerup', up, true)
    return () => {
      window.removeEventListener('pointerdown', down, true)
      window.removeEventListener('pointerup', up, true)
    }
  }, [])

  useEffect(() => {
    const typed = text.trim()
    setFound([])
    if (!typed) return
    let current = true
    const timer = window.setTimeout(() => {
      searchTwitchGames(typed).then((names) => current && setFound(names), () => {})
    }, SEARCH_DELAY)
    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [text])

  const typed = text.trim().toLowerCase()
  const suggestions = [...played.filter((name) => name.toLowerCase().includes(typed)), ...found]
    .filter((name, i, all) => !games.some((game) => sameGame(game, name)) && all.findIndex((other) => sameGame(other, name)) === i)
    .slice(0, MAX_SUGGESTIONS)
  const shown = open && suggestions.length > 0

  function add(name: string) {
    const clean = name.trim()
    if (clean && !games.some((game) => sameGame(game, clean))) onChange([...games, clean])
    setText('')
    setSelected(-1)
  }

  return (
    <div className="video-field">
      <label className="video-field-name" htmlFor={id}>
        {t('Only streams with these games')}
        <InfoTip label={t('Only streams with these games')}>{t('With title words too, either one keeps it.')}</InfoTip>
      </label>
      {games.length > 0 && (
        <div className="pick-tags">
          {games.map((game) => (
            <span key={game} className="pick-tag" title={game}>
              <span>{game}</span>
              <button type="button" title={t('Remove')} aria-label={t('Remove {name}', { name: game })} onClick={() => onChange(games.filter((other) => other !== game))}>
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="video-game-box">
        <input
          id={id}
          value={text}
          placeholder={t('Type a game')}
          autoComplete="off"
          role="combobox"
          aria-expanded={shown}
          onChange={(e) => {
            setText(e.target.value)
            setOpen(true)
            setSelected(-1)
          }}
          onFocus={() => setOpen(true)}
          // A click elsewhere: the list closes once the button is released. Closing it at once would
          // make the window shorter and center it again, moving the button away from the pointer.
          onBlur={() => {
            if (!pointerDown.current) return setOpen(false)
            window.addEventListener('pointerup', () => window.setTimeout(() => setOpen(false)), { once: true })
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              if (!shown) return
              e.preventDefault()
              const last = suggestions.length - 1
              if (e.key === 'ArrowDown') setSelected(selected >= last ? 0 : selected + 1)
              else setSelected(selected <= 0 ? last : selected - 1)
            } else if (e.key === 'Enter') {
              if (!text.trim() && selected < 0) return // an empty box: Enter saves the window
              e.preventDefault()
              add((shown && suggestions[selected]) || text)
            } else if (e.key === 'Escape' && shown) {
              e.preventDefault()
              e.stopPropagation()
              setOpen(false)
            }
          }}
        />
        {shown && (
          <div className="slash-menu video-game-list" role="listbox">
            {suggestions.map((name, i) => (
              <button
                key={name}
                type="button"
                role="option"
                aria-selected={i === selected}
                className={i === selected ? 'selected' : undefined}
                title={name}
                // Before the box loses focus, which closes the list
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => add(name)}
              >
                {name}
              </button>
            ))}
          </div>
        )}
      </div>
      <span className="form-desc">{t('Keeps a stream if one is played in it at any point.')}</span>
    </div>
  )
}

// What a follow keeps, in words, e.g. "Only: hotline · Under 15 min hidden"
function followSummary(follow: VideoFollow) {
  const rules = [
    follow.music ? t('Music channel') : '',
    follow.onlyWords.length ? t('Only: {words}', { words: follow.onlyWords.join(', ') }) : '',
    follow.onlyGames?.length ? t('Games: {games}', { games: follow.onlyGames.join(', ') }) : '',
    follow.exceptWords.length ? t('Except: {words}', { words: follow.exceptWords.join(', ') }) : '',
    follow.minMinutes ? t('Under {minutes} min hidden', { minutes: follow.minMinutes }) : '',
    follow.platform === 'youtube' && !follow.hideShorts ? t('Shorts shown') : '',
  ].filter(Boolean)
  return (rules.length ? rules : [t('All videos')]).join(' · ')
}

// One or many videos by their links, put in To sort or a folder (DECISIONS.md "To watch, folders and
// suggestions", step 6). places: where they can go ('' = To sort), each label (its name: a list
// can't show icons) and indent. Some added: onAdded with what was skipped, and it closes. None: it stays open, saying why.
export type AddPlace = { id: string; label: string; depth: number }
export type AddedVideos = { added: { followId: string; videoId: string }[]; skipped: SkippedLink[] }
export function AddVideosDialog({ places, start, text, onAdded, onClose }: {
  places: AddPlace[]
  start: string
  text?: string // links pasted in the tab (Ctrl+V with several)
  onAdded: (result: AddedVideos, folderId: string | null) => void
  onClose: () => void
}) {
  const [links, setLinks] = useState(text ?? '')
  const [place, setPlace] = useState(start)
  const [done, setDone] = useState<number | null>(null) // while adding: how many are done
  const [skipped, setSkipped] = useState<SkippedLink[]>([])
  const fieldId = useId()
  const found = linksIn(links)
  const closed = useClosed() // while adding: it stops after the link being read

  async function save(event: FormEvent) {
    event.preventDefault()
    if (done !== null || !found.length) return
    setSkipped([])
    const result = await addVideos(found, place || null, setDone, () => closed.current)
    if (closed.current) {
      // Those added before it stopped stay: the tab still says so
      if (result.added.length) onAdded(result, place || null)
      return
    }
    setDone(null)
    if (result.added.length) {
      onAdded(result, place || null)
      onClose()
    } else setSkipped(result.skipped)
  }

  return (
    <Window className="dialog video-follow-dialog" label={t('Add videos')} onClose={onClose} onSubmit={save}>
      <h2>{t('Add videos')}</h2>
      <label className="video-field">
        {t('Links')}
        <textarea autoFocus rows={5} value={links} placeholder={t('Paste one or more YouTube or Twitch video links')} onChange={(e) => setLinks(e.target.value)} />
      </label>
      <label className="video-field" htmlFor={`${fieldId}-place`}>
        <span className="video-field-name">
          {t('Put them in')}
          <InfoTip label={t('Put them in')}>
            {t('Videos added straight into a folder don’t teach its suggestions: only moving them there yourself does.')}
          </InfoTip>
        </span>
        <select id={`${fieldId}-place`} value={place} onChange={(e) => setPlace(e.target.value)}>
          <option value="">{t('To sort')}</option>
          {places.map((one) => (
            <option key={one.id} value={one.id}>{'   '.repeat(one.depth) + one.label}</option>
          ))}
        </select>
      </label>
      {skipped.length > 0 && (
        <ErrorBox
          title={plural(skipped.length, 'Nothing added, {n} link skipped', 'Nothing added, {n} links skipped')}
          detail={<SkippedList skipped={skipped} />}
        />
      )}
      <div className="dialog-buttons">
        <button type="button" onClick={onClose}>{t('Cancel')}</button>
        <SubmitButton
          busy={done !== null}
          busyLabel={found.length > 1 ? t('Adding {n} of {total}…', { n: Math.min((done ?? 0) + 1, found.length), total: found.length }) : t('Adding…')}
          disabled={!found.length}
          label={found.length > 1 ? plural(found.length, 'Add {n} video', 'Add {n} videos') : t('Add')}
        />
      </div>
    </Window>
  )
}

// The links Add videos skipped, each with why: in its window, and in the message once some were added
export function SkippedList({ skipped }: { skipped: SkippedLink[] }) {
  return (
    <ul className="video-skipped">
      {skipped.map((one, index) => (
        <li key={index}>
          <span className="video-skipped-link" title={one.link}>{one.link}</span>
          <span className="video-skipped-reason">{one.reason}</span>
        </li>
      ))}
    </ul>
  )
}

export function AddPlaylistDialog({ onAdded, onClose }: { onAdded: (playlistId: string) => void; onClose: () => void }) {
  const [link, setLink] = useState('')
  const [keepChecking, setKeepChecking] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ text: string; field: boolean } | null>(null) // field: about the link, shown under it
  const closed = useClosed()

  async function save(event: FormEvent) {
    event.preventDefault()
    if (busy || !link.trim()) return
    setBusy(true)
    setError(null)
    try {
      const id = await addPlaylist(link, keepChecking, () => closed.current)
      if (!id || closed.current) return
      onAdded(id)
      onClose()
    } catch (e) {
      setError({ text: e instanceof Error ? e.message : String(e), field: e instanceof FieldProblem })
      setBusy(false)
    }
  }

  return (
    <Window className="dialog video-follow-dialog" label={t('Add a playlist')} onClose={onClose} onSubmit={save}>
      <h2>{t('Add a playlist')}</h2>
      <label className="video-field">
        {t('Playlist link')}
        <input autoFocus value={link} aria-invalid={error?.field || undefined} placeholder={t('Paste a YouTube playlist’s link')} onChange={(e) => setLink(e.target.value)} />
      </label>
      {error?.field && <FieldError>{error.text}</FieldError>}
      <FormCheck label={t('Check for new videos once a day')} checked={keepChecking} onChange={setKeepChecking} />
      {error && !error.field && <ErrorBox title={t('Couldn’t add this playlist')} detail={error.text} />}
      <div className="dialog-buttons">
        <button type="button" onClick={onClose}>{t('Cancel')}</button>
        <SubmitButton busy={busy} disabled={!link.trim()} label={t('Add')} />
      </div>
    </Window>
  )
}

// The channels you follow: change or remove them
export function FollowsWindow({ onClose }: { onClose: () => void }) {
  const follows = useFollows()
  const [editing, setEditing] = useState<VideoFollow | null>(null)
  const [removing, setRemoving] = useState<VideoFollow | null>(null)
  const boxRef = useRef<HTMLElement>(null)
  // The focus has to be inside the window for Escape to close it, also after a window on top closed
  useEffect(() => {
    if (!editing && !removing) boxRef.current?.focus()
  }, [editing, removing])

  return (
    <>
      <Window className="dialog video-follows" label={t('Follows')} onClose={onClose} ref={boxRef}>
        <div className="dialog-head">
          <h2>{t('Follows')}</h2>
          <CloseButton onClick={onClose} />
        </div>
        {follows?.length === 0 && <p>{t('No follows yet')}</p>}
        <ul className="video-follow-list">
          {follows?.map((follow) => {
            const summary = followSummary(follow)
            return (
              <li key={follow.id} className="video-follow-row">
                <ChannelPicture src={follow.icon} />
                <span className="video-follow-text">
                  <span className="video-follow-title">
                    <span className="video-follow-name" title={follow.name}>{follow.name}</span>
                    {/* A pop-up card for each new video (PC): lit when on */}
                    <PopupBell
                      on={!!follow.notify}
                      onChange={(on) => void setFollowNotify(follow.id, on)}
                      title={follow.notify ? t('New videos in the pop-up: on') : t('New videos in the pop-up: off')}
                    />
                  </span>
                  <span className="video-follow-line">
                    <VideoLogo platform={follow.platform} />
                    <span className="video-follow-summary" title={summary}>{summary}</span>
                  </span>
                </span>
                <button onClick={() => setEditing(follow)} title={t('Edit')}>
                  <Pencil size={15} />
                </button>
                <button onClick={() => setRemoving(follow)} title={t('Remove')}>
                  <Trash2 size={15} />
                </button>
              </li>
            )
          })}
        </ul>
      </Window>
      {editing && <FollowDialog follow={editing} onClose={() => setEditing(null)} />}
      {removing && (
        <Dialog
          request={{
            title: t('Stop following {name}?', { name: removing.name }),
            confirmLabel: t('Remove'),
            danger: true,
            onConfirm: () => void removeFollow(removing.id),
          }}
          onClose={() => setRemoving(null)}
        />
      )}
    </>
  )
}
