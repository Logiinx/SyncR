import { useEffect, useState, type ReactNode } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { ListStart, Puzzle, Repeat, RefreshCw, Settings, Trash2 } from 'lucide-react'
import Dialog from './Dialog'
import ContextMenu from './ContextMenu'
import { colorMenuItems } from './cardColors'
import { aboutLabel, ModuleSwitch, SettingRow } from './SettingsCard'
import { setModuleOn, useModuleOn } from './modules'
import InfoTip from './InfoTip'
import { loadPlayerSettings, savePlayerSettings, SUBTITLE_LANGUAGES, YOUTUBE_QUALITIES, type PlayerSettings } from './videoPlayer'
import { t } from './i18n'
import { loadAppearance } from './appearance'
import { type QueuePlace, setAutoRewatch, setBigPictures, setColumnRight, setFolderButton, setMusicName, setQueuePlace, setRewatchSection, useAutoRewatch, useBigPictures, useColumnRight, useFolderButton, useMusicName, useQueuePlace, useRewatchSection } from './videoFolders'
import { setCardPiece, useCardPieces, type CardPiece } from './videoCards'
import { setDeArrow, useDeArrow } from './videoTitles'
import { clearVideoAlerts, setPopupCardSize, usePopupCardSize, type PopupCardSize } from './videoAlerts'
import { deleteMutedSound, mutedSoundSpace } from './mutedSound'
import { fileSize } from './mailFiles'
import { saveSectionColors, sectionColor, useSectionColors, type SectionName } from './videoSections'
import { isPcApp } from './platform'

// As video_extensions.rs sends them
type ExtensionRow = {
  folder: string
  name: string
  version: string
  icon: string | null
  enabled: boolean
  has_settings: boolean
  error: string | null
}

function problemText(problem: unknown): string {
  const text = String(problem)
  if (text === 'no-manifest') return t('This folder has no manifest.json at its top. For a Chrome or Brave extension, choose the version folder inside it.')
  if (text === 'other-extension') return t('This folder holds a different extension.')
  if (text === 'not-loaded') return t('This extension couldn’t be loaded. It may be damaged, or made for another browser.')
  if (text === 'in-use') return t('The extension is busy. Close the video window and try again.')
  return t('That didn’t work: {why}', { why: text })
}

// Settings → Video (also the Video tab's gear): the list, hover cards, player, YouTube and the
// video window's extensions. The extensions' files and everything else: video_extensions.rs
export default function VideoSection() {
  const [player, setPlayer] = useState(loadPlayerSettings)
  // The app's black background makes the player black too (playerBlack): the switch shows it, grayed
  const appBlack = loadAppearance().background !== 'gray' // i18n-ok
  const rewatchSection = useRewatchSection()
  const columnRight = useColumnRight()
  const queuePlace = useQueuePlace()
  const musicName = useMusicName()
  const bigPictures = useBigPictures()
  const folderButton = useFolderButton()
  const deArrow = useDeArrow()
  const autoRewatch = useAutoRewatch()
  const shows = useCardPieces()
  const popupCards = usePopupCardSize()
  const sections = useSectionColors()
  const [sectionMenu, setSectionMenu] = useState<{ name: SectionName; x: number; y: number } | null>(null)
  const sectionNames: Record<SectionName, string> = { queue: t('Queue'), rewatch: t('Rewatch') }
  const sectionIcons: Record<SectionName, ReactNode> = { queue: <ListStart size={16} />, rewatch: <Repeat size={16} /> }
  // One checkbox per piece of the hover cards (videoCards.ts)
  const pieceRow = (piece: CardPiece, label: string) => (
    <SettingRow key={piece} label={label}>
      <input type="checkbox" checked={shows(piece)} onChange={(e) => setCardPiece(piece, e.target.checked)} />
    </SettingRow>
  )
  function updatePlayer(change: Partial<PlayerSettings>) {
    savePlayerSettings(change)
    setPlayer(loadPlayerSettings())
  }
  const [rows, setRows] = useState<ExtensionRow[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [removing, setRemoving] = useState<ExtensionRow | null>(null)
  const on = useModuleOn('video')
  // Twitch muted parts' saved sound (mutedSound.ts): its space in bytes, null until known
  const [soundSpace, setSoundSpace] = useState<number | null>(null)
  const [deletingSound, setDeletingSound] = useState(false)
  const readSoundSpace = () => mutedSoundSpace().then(setSoundSpace, () => setSoundSpace(0))

  // One thing at a time; the list is read again after each, also if it failed
  async function run(action: () => Promise<unknown>) {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (problem) {
      setError(problemText(problem))
    }
    try {
      setRows(await invoke<ExtensionRow[]>('video_extensions_list'))
    } catch (problem) {
      setError(problemText(problem))
      setRows((shown) => shown ?? [])
    }
    setBusy(false)
  }

  // The extensions need the desktop app (Rust): in a browser, no Extensions part
  const extensions = isPcApp()
  useEffect(() => {
    if (!extensions) return
    void run(async () => {})
    void readSoundSpace()
    return () => void invoke('video_extensions_done')
  }, [])

  const pick = (folder?: string) =>
    run(() => invoke('video_extension_add', { title: t('Choose the extension’s folder'), folder }))

  return (
    <>
      <ModuleSwitch
        name={t('Video')}
        about={t('A Video tab with your YouTube and Twitch follows, new videos in the pop-up, and video links played in SyncR’s player. Off: the tab closes, links open in your browser and nothing is checked. This device only.')}
        on={on}
        onChange={(next) => {
          setModuleOn('video', next)
          if (!next) clearVideoAlerts()
        }}
      />
      <fieldset className="settings-part" disabled={!on}>
        <h4 className="settings-card-sub">{t('List')}</h4>
        <SettingRow label={t('Column')} about={t('To watch’s column: your folders, months and channels. It stays at the window’s edge.')}>
          <select value={columnRight ? 'right' : 'left'} onChange={(e) => setColumnRight(e.target.value === 'right')}>
            <option value="left">{t('On the left')}</option>
            <option value="right">{t('On the right')}</option>
          </select>
        </SettingRow>
        <SettingRow label={t('Queue')} about={t('On a side, it stays in view next to the list. On top, it stays above the list while it scrolls; a narrow window puts it there too.')}>
          <select value={queuePlace} onChange={(e) => setQueuePlace(e.target.value as QueuePlace)}>
            <option value="right">{t('On the right')}</option>
            <option value="left">{t('On the left')}</option>
            <option value="top">{t('On top of the list')}</option>
          </select>
        </SettingRow>
        <SettingRow label={t('Show Rewatch inside To watch')} about={t('Rewatch becomes a section at the bottom of To watch, instead of its own button between To watch and Watched.')}>
          <input type="checkbox" checked={rewatchSection} onChange={(e) => setRewatchSection(e.target.checked)} />
        </SettingRow>
        <SettingRow
          label={t('Move finished playlists to Rewatch')}
          about={t('A playlist that no longer checks for new videos once a day moves to Rewatch, unless it’s in one of your folders. Turning this off leaves them where they are.')}
        >
          <input type="checkbox" checked={autoRewatch} onChange={(e) => void setAutoRewatch(e.target.checked)} />
        </SettingRow>
        <SettingRow label={t('Folder button on hover')} about={t('A button on the video under the mouse, to move it to a folder. Off: right-click the video instead.')}>
          <input type="checkbox" checked={folderButton} onChange={(e) => setFolderButton(e.target.checked)} />
        </SettingRow>
        <SettingRow label={t('Bigger thumbnails')} about={t('Easier to see, but fewer videos fit on the screen.')}>
          <input type="checkbox" checked={bigPictures} onChange={(e) => setBigPictures(e.target.checked)} />
        </SettingRow>
        <SettingRow label={t('Show the Music button’s name')} about={t('Off: only the music note shows, with its name when you point at it.')}>
          <input type="checkbox" checked={musicName} onChange={(e) => setMusicName(e.target.checked)} />
        </SettingRow>
        <SettingRow
          label={t('Clearer YouTube titles (DeArrow)')}
          about={t('Less clickbait titles, picked by DeArrow’s users. The hover card still shows YouTube’s own title under it.')}
        >
          <input type="checkbox" checked={deArrow} onChange={(e) => setDeArrow(e.target.checked)} />
        </SettingRow>
        {sections && (
          <>
            <SettingRow label={t('Colored sections')} synced about={t('The Queue and Rewatch each get their own color. Off: all gray.')}>
              <input type="checkbox" checked={sections.on} onChange={(e) => void saveSectionColors({ on: e.target.checked })} />
            </SettingRow>
            <SettingRow label={t('Section colors')}>
              <span className="tab-color-buttons">
                {(Object.keys(sectionNames) as SectionName[]).map((name) => (
                  <button
                    key={name}
                    className="tab-color-button"
                    style={{ color: sectionColor(name) }}
                    title={sectionNames[name]}
                    aria-label={sectionNames[name]}
                    disabled={!sections.on}
                    onClick={(e) => setSectionMenu({ name, x: e.clientX, y: e.clientY })}
                  >
                    {sectionIcons[name]}
                  </button>
                ))}
              </span>
            </SettingRow>
            <SettingRow label={t('Colored section lines')} about={t('The thin line beside a section’s videos takes its color. Off: gray.')}>
              <input type="checkbox" checked={sections.line} disabled={!sections.on} onChange={(e) => void saveSectionColors({ line: e.target.checked })} />
            </SettingRow>
          </>
        )}
        <h4 className="settings-card-sub">{t('Hover cards: videos')}</h4>
        {pieceRow('videoPicture', t('Bigger picture'))}
        {pieceRow('videoDetails', t('Title, channel and date'))}
        {pieceRow('videoStats', t('Views and likes'))}
        <h4 className="settings-card-sub">{t('Hover cards: playlists, channels and folders')}</h4>
        {pieceRow('listPicture', t('Picture and name'))}
        {pieceRow('listCounts', t('Number of videos'))}
        {pieceRow('listTime', t('Time left'))}
        {pieceRow('listLatest', t('Latest video'))}
        <h4 className="settings-card-sub">{t('Pop-up')}</h4>
        <SettingRow label={t('New video cards')} about={t('How new videos from channels with the bell show in the pop-up. Large: like the hover cards.')}>
          <select value={popupCards} onChange={(e) => setPopupCardSize(e.target.value as PopupCardSize)}>
            <option value="large">{t('Large')}</option>
            <option value="compact">{t('Compact')}</option>
          </select>
        </SettingRow>
        <h4 className="settings-card-sub">{t('Player')}</h4>
        <SettingRow label={t('Pasted video link')} about={t('When you press Ctrl+V in the Video tab, or Ctrl+Alt+Shift+V anywhere in Windows.')}>
          <select value={player.copiedLink} onChange={(e) => updatePlayer({ copiedLink: e.target.value as PlayerSettings['copiedLink'] })}>
            <option value="queue">{t('First in the Queue')}</option>
            <option value="play">{t('Plays right away')}</option>
          </select>
        </SettingRow>
        <SettingRow label={t('Black player')} about={appBlack ? t('Always on with a black background (Appearance → Background).') : t('Makes the player’s bar, its ⋯ menu and its error screen pure black, which turns OLED pixels off. Applies from the next video you open.')}>
          <input type="checkbox" checked={player.black || appBlack} disabled={appBlack} onChange={(e) => updatePlayer({ black: e.target.checked })} />
        </SettingRow>
        <SettingRow label={t('Dim the bar when the mouse is away')} about={t('The bar fades dark 3 seconds after the mouse leaves the window or stops over the video. This protects OLED screens, which wear where something stays lit. Applies from the next video you open.')}>
          <input type="checkbox" checked={player.dimBar} onChange={(e) => updatePlayer({ dimBar: e.target.checked })} />
        </SettingRow>
        <SettingRow label={t('Close the player after Mark as watched')}>
          <input type="checkbox" checked={player.watchedCloses} onChange={(e) => updatePlayer({ watchedCloses: e.target.checked })} />
        </SettingRow>
        <SettingRow label={t('Play the next video')} about={t('When a video ends: the next one in its playlist, or in the list you opened it from.')}>
          <select value={player.autoNext} onChange={(e) => updatePlayer({ autoNext: e.target.value as PlayerSettings['autoNext'] })}>
            <option value="off">{t('Never')}</option>
            <option value="playlists">{t('Only in playlists')}</option>
            <option value="always">{t('Always')}</option>
          </select>
        </SettingRow>
        <SettingRow label={t('Close the player when a video ends')} about={t('Only when no next video plays after it.')}>
          <input type="checkbox" checked={player.endCloses} onChange={(e) => updatePlayer({ endCloses: e.target.checked })} />
        </SettingRow>
        <SettingRow
          label={
            <>
              {t('Mark as watched near the end')}{' '}
              <InfoTip label={aboutLabel(t('Mark as watched near the end'))}>{t('With 2 minutes or 5% left, whichever is less. You can undo it on the player bar.')}</InfoTip>
            </>
          }
        >
          <input type="checkbox" checked={player.watchedNearEnd} onChange={(e) => updatePlayer({ watchedNearEnd: e.target.checked })} />
        </SettingRow>
        <SettingRow label={t('YouTube quality')} about={t('Each video starts in this quality, or the closest one below. You can still change it in the player for one video.')}>
          <select value={player.quality} onChange={(e) => updatePlayer({ quality: e.target.value as PlayerSettings['quality'] })}>
            {YOUTUBE_QUALITIES.map(([value, label]) => (
              <option key={value} value={value}>{label || t('Auto')}</option>
            ))}
          </select>
        </SettingRow>
        <SettingRow label={t('YouTube subtitle language')} about={t('Turn subtitles on or off with the button in the player: SyncR remembers it for each channel.')}>
          <select
            value={player.subtitleLanguage}
            onChange={(e) => updatePlayer({ subtitleLanguage: e.target.value as PlayerSettings['subtitleLanguage'] })}
          >
            {SUBTITLE_LANGUAGES.map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </SettingRow>
        {extensions && (
          <SettingRow
            label={t('Saved Twitch sound')}
            value={soundSpace ? fileSize(soundSpace) : undefined}
            about={t('The sound SyncR saved for muted parts of Twitch videos, for channels with “Save the sound of muted parts” on. Deleted when its video leaves your list; past 2 GB, the oldest goes first.')}
          >
            <button className="setting-button" disabled={!soundSpace} onClick={() => setDeletingSound(true)}>
              {t('Delete')}
            </button>
          </SettingRow>
        )}
        {extensions && (
          <>
            <h4 className="settings-card-sub">{t('Extensions')}</h4>
            <p className="video-extensions-about">{t('They run only in the video window and can’t reach your notes. They never update by themselves.')}</p>
            {rows?.length === 0 && <p className="video-extensions-none">{t('No extensions yet')}</p>}
            <ul className="video-follow-list">
              {rows?.map((row) => (
                <li key={row.folder} className="video-follow-row">
                  {row.icon ? <img className="video-extension-icon" src={row.icon} alt="" /> : <Puzzle className="video-extension-icon none" />}
                  <span className="video-follow-text">
                    <span className="video-follow-name" title={row.name}>{row.name}</span>
                    {row.error ? (
                      <span className="video-follow-summary video-extension-failed" title={row.error}>{t('Didn’t load: {why}', { why: row.error })}</span>
                    ) : (
                      <span className="video-follow-summary">{row.version}</span>
                    )}
                  </span>
                  <input
                    type="checkbox"
                    checked={row.enabled}
                    disabled={busy || !!row.error}
                    title={row.enabled ? t('On') : t('Off')}
                    aria-label={row.name}
                    onChange={(event) => {
                      const on = event.target.checked
                      void run(() => invoke('video_extension_enable', { folder: row.folder, on }))
                    }}
                  />
                  <button
                    disabled={busy || !row.has_settings || !!row.error}
                    title={row.has_settings ? t('Settings') : t('This extension has no settings page')}
                    onClick={() => void run(() => invoke('video_extension_settings', { folder: row.folder }))}
                  >
                    <Settings size={15} />
                  </button>
                  <button disabled={busy} title={t('Update from a folder')} onClick={() => void pick(row.folder)}>
                    <RefreshCw size={15} />
                  </button>
                  <button disabled={busy} title={t('Remove')} onClick={() => setRemoving(row)}>
                    <Trash2 size={15} />
                  </button>
                </li>
              ))}
            </ul>
            {error && <p className="dialog-error">{error}</p>}
            <div className="video-extensions-foot">
              <button className="setting-button" disabled={busy} onClick={() => void pick()}>
                {t('Add from a folder…')}
              </button>
            </div>
          </>
        )}
      </fieldset>
      {sectionMenu && sections && (
        <ContextMenu
          x={sectionMenu.x}
          y={sectionMenu.y}
          onClose={() => setSectionMenu(null)}
          header={{ title: sectionNames[sectionMenu.name] }}
          items={colorMenuItems(
            sections.colors[sectionMenu.name],
            (color) => color && void saveSectionColors({ colors: { ...sections.colors, [sectionMenu.name]: color } }),
            false,
          )}
        />
      )}
      {removing && (
        <Dialog
          request={{
            title: t('Remove {name}?', { name: removing.name }),
            message: t('Its settings are deleted too.'),
            confirmLabel: t('Remove'),
            danger: true,
            onConfirm: () => void run(() => invoke('video_extension_remove', { folder: removing.folder })),
          }}
          onClose={() => {
            setRemoving(null)
          }}
        />
      )}
      {deletingSound && (
        <Dialog
          request={{
            title: t('Delete the saved sound?'),
            message: t('Those videos’ muted parts will play silent again, unless Twitch still has their sound. New streams keep being saved.'),
            confirmLabel: t('Delete'),
            danger: true,
            onConfirm: () => void deleteMutedSound().catch((e) => console.warn('Deleting muted sound failed', e)).then(readSoundSpace),
          }}
          onClose={() => {
            setDeletingSound(false)
          }}
        />
      )}
    </>
  )
}
