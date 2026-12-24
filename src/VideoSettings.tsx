import { useEffect, useState, type ReactNode } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Ellipsis, ListStart, Puzzle, Repeat, RefreshCw, Settings, Trash2 } from 'lucide-react'
import Dialog from './Dialog'
import ContextMenu from './ContextMenu'
import { colorMenuItems } from './cardColors'
import { ModuleSwitch, RulerSlider, SettingRow } from './SettingsCard'
import { DrawnGroup, FolderButtonDrawing, PlayerBarDrawing } from './SettingsDrawings'
import { setModuleOn, useModuleOn } from './modules'
import { withIcon } from './richText'
import { loadPlayerSettings, savePlayerSettings, SUBTITLE_LANGUAGES, YOUTUBE_QUALITIES, type PlayerSettings } from './videoPlayer'
import { percentText, t } from './i18n'
import { loadAppearance } from './appearance'
import { type QueuePlace, setAutoRewatch, setColumnRight, setFolderButton, setQueuePlace, useAutoRewatch, useColumnRight, useFolderButton, useQueuePlace } from './videoFolders'
import { setCardPiece, useCardPieces, type CardPiece } from './videoCards'
import { setDeArrow, useDeArrow } from './videoTitles'
import { KEEP_WATCHED, saveKeepWatched, useKeepWatched } from './videoTidy'
import { clearVideoAlerts, setPopupCardSize, usePopupCardSize, type PopupCardSize } from './videoAlerts'
import { deleteMutedSound, mutedSoundSpace } from './mutedSound'
import { fileSize } from './mailFiles'
import { saveSectionColors, sectionColor, useSectionColors, type SectionName } from './videoSections'
import { isPcApp } from './platform'
import { useShortcutText } from './shortcuts'

const FOREVER = 'forever' // i18n-ok: the dropdown's value for "Forever"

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
// onFolderRules: opens the page of folder rules in this one's place (VideoRulesPage.tsx)
export default function VideoSection({ onFolderRules }: { onFolderRules: () => void }) {
  const linkKeys = useShortcutText('videoLink')
  const [player, setPlayer] = useState(loadPlayerSettings)
  // The app's black background makes the player black too (playerBlack): the switch shows it, grayed
  const appBlack = loadAppearance().background !== 'gray' // i18n-ok
  const columnRight = useColumnRight()
  const queuePlace = useQueuePlace()
  const folderButton = useFolderButton()
  const deArrow = useDeArrow()
  const keepWatched = useKeepWatched()
  const keepText = (days: number | null) =>
    days === 7 ? t('1 week') : days === 30 ? t('1 month') : days === 91 ? t('3 months') : days === 365 ? t('1 year') : t('Forever')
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
        desc={t('YouTube and Twitch follows, played in SyncR.')}
        about={t('New videos in the pop-up too. Off: the tab closes, links open in your browser and nothing is checked. This device only.')}
        on={on}
        onChange={(next) => {
          setModuleOn('video', next)
          if (!next) clearVideoAlerts()
        }}
      />
      <fieldset className="settings-part" disabled={!on}>
        <h4 className="settings-card-sub">{t('Layout')}</h4>
        <SettingRow
          label={t('Column')}
          desc={t('Your folders, months and channels: which side.')}
          about={t('It stays at the window’s edge.')}
        >
          <select value={columnRight ? 'right' : 'left'} onChange={(e) => setColumnRight(e.target.value === 'right')}>
            <option value="left">{t('On the left')}</option>
            <option value="right">{t('On the right')}</option>
          </select>
        </SettingRow>
        <SettingRow
          label={t('Queue')}
          desc={t('Where the Queue stays in view.')}
          about={t('On top, it stays above the list while it scrolls; the Board open or a narrow window puts it there too.')}
        >
          <select value={queuePlace} onChange={(e) => setQueuePlace(e.target.value as QueuePlace)}>
            <option value="right">{t('On the right')}</option>
            <option value="left">{t('On the left')}</option>
            <option value="top">{t('On top of the list')}</option>
          </select>
        </SettingRow>
        {sections && (
          <>
            <SettingRow label={t('Colored sections')} synced desc={t('The Queue and Rewatch in their own color.')}>
              <input type="checkbox" checked={sections.on} onChange={(e) => void saveSectionColors({ on: e.target.checked })} />
            </SettingRow>
            <SettingRow label={t('Section colors')} sub off={!sections.on}>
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
          </>
        )}
        <h4 className="settings-card-sub">{t('Videos')}</h4>
        <DrawnGroup draw={() => <FolderButtonDrawing on={folderButton} />}>
          <SettingRow
            label={t('Move finished playlists to Rewatch')}
            desc={t('Once they stop being checked for new videos.')}
            about={t('Not those in one of your folders. Off: they stay where they are.')}
          >
            <input type="checkbox" checked={autoRewatch} onChange={(e) => void setAutoRewatch(e.target.checked)} />
          </SettingRow>
          <SettingRow
            label={t('Folder button on hover')}
            desc={t('On the video under the mouse, to move it to a folder.')}
            about={t('Off: right-click the video instead.')}
          >
            <input type="checkbox" checked={folderButton} onChange={(e) => setFolderButton(e.target.checked)} />
          </SettingRow>
          <SettingRow
            className="video-rules-row"
            label={t('Sorting into folders')}
            synced
            desc={t('What your folders learned, and what they do with it.')}
            about={t('Which channels and words point to each folder, and whether it only suggests or files by itself.')}
          >
            <button className="setting-button" onClick={onFolderRules}>{t('Rules…')}</button>
          </SettingRow>
          <SettingRow
            label={t('Clearer YouTube titles (DeArrow)')}
            desc={t('Less clickbait titles, picked by DeArrow’s users.')}
            about={t('The hover card still shows YouTube’s own title under it.')}
          >
            <input type="checkbox" checked={deArrow} onChange={(e) => setDeArrow(e.target.checked)} />
          </SettingRow>
          <SettingRow
            label={t('Watched videos')}
            synced
            desc={t('How long they stay once watched.')}
            about={t('Then they’re removed, with those you removed from Watched. Videos you put in a folder or a playlist stay, and so do your channels’ latest videos. Forever: none are removed.')}
          >
            {keepWatched !== undefined && (
              <select
                value={keepWatched === null ? FOREVER : String(keepWatched)}
                onChange={(e) => void saveKeepWatched(e.target.value === FOREVER ? null : Number(e.target.value))}
              >
                {KEEP_WATCHED.map((days) => (
                  <option key={String(days)} value={days === null ? FOREVER : String(days)}>
                    {keepText(days)}
                  </option>
                ))}
              </select>
            )}
          </SettingRow>
        </DrawnGroup>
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
        <SettingRow
          label={t('New video cards')}
          desc={t('New videos from channels with the bell.')}
          about={t('Large: like the hover cards.')}
        >
          <select value={popupCards} onChange={(e) => setPopupCardSize(e.target.value as PopupCardSize)}>
            <option value="large">{t('Large')}</option>
            <option value="compact">{t('Compact')}</option>
          </select>
        </SettingRow>
        {/* The player's rows in small groups, each with a dim line saying what it does (user, 2026-12-11) */}
        <h4 className="settings-card-sub">{t('Opening a video')}</h4>
        <SettingRow
          label={t('Pasted video link')}
          desc={t('What Ctrl+V does with a copied video link.')}
          about={linkKeys ? t('In the Video tab. {keys} does the same anywhere in Windows.', { keys: linkKeys }) : t('In the Video tab.')}
        >
          <select value={player.copiedLink} onChange={(e) => updatePlayer({ copiedLink: e.target.value as PlayerSettings['copiedLink'] })}>
            <option value="queue">{t('First in the Queue')}</option>
            <option value="play">{t('Plays right away')}</option>
          </select>
        </SettingRow>
        <SettingRow
          label={t('Fit the window to the video')}
          desc={t('The window takes the video’s shape: no black bars.')}
          about={withIcon(t('Off: it keeps the size you give it. Also in the player’s {more} menu.'), 'more', <Ellipsis size={13} aria-label={t('More')} />)}
        >
          <input
            type="checkbox"
            checked={player.fitWindow}
            onChange={(e) => {
              updatePlayer({ fitWindow: e.target.checked })
              invoke('video_player_fit', { on: e.target.checked }).catch(() => {}) // the window open now follows
            }}
          />
        </SettingRow>
        <SettingRow
          label={t('Normal volume')}
          value={percentText(player.normalVolume ?? 100)}
          desc={t('Where a channel starts until you change it.')}
          about={t('Change the volume in the player and that channel keeps it. Applies from the next video you open.')}
        >
          <RulerSlider
            min={5}
            max={100}
            step={5}
            mark={100}
            value={player.normalVolume ?? 100}
            aria-label={t('Normal volume')}
            onChange={(e) => updatePlayer({ normalVolume: Number(e.target.value) })}
          />
        </SettingRow>
        <h4 className="settings-card-sub">{t('Look')}</h4>
        <DrawnGroup draw={() => <PlayerBarDrawing dim={player.dimBar} black={player.black || appBlack} watchedSide={player.watchedSide} />}>
          <SettingRow
            label={t('Watched button')}
            desc={t('Where it sits in the player’s bar.')}
            about={t('Left: after the menu. Right: after the title. Applies from the next video you open.')}
          >
            <select value={player.watchedSide} onChange={(e) => updatePlayer({ watchedSide: e.target.value as PlayerSettings['watchedSide'] })}>
              <option value="left">{t('Left')}</option>
              <option value="right">{t('Right')}</option>
            </select>
          </SettingRow>
          <SettingRow
            label={t('Black player')}
            desc={appBlack ? t('Always on with a black background (Appearance).') : t('Pure black bar and menus, kind to OLED screens.')}
            about={appBlack ? undefined : t('Its error screen too, which turns OLED pixels off. Applies from the next video you open.')}
          >
            <input type="checkbox" checked={player.black || appBlack} disabled={appBlack} onChange={(e) => updatePlayer({ black: e.target.checked })} />
          </SettingRow>
          <SettingRow
            label={t('Dim the bar when the mouse is away')}
            desc={t('Darkens after 3 seconds, to spare OLED screens.')}
            about={t('When the mouse leaves the window or stops over the video. Applies from the next video you open.')}
          >
            <input type="checkbox" checked={player.dimBar} onChange={(e) => updatePlayer({ dimBar: e.target.checked })} />
          </SettingRow>
        </DrawnGroup>
        <h4 className="settings-card-sub">{t('When a video ends')}</h4>
        <SettingRow label={t('Play the next video')} desc={t('The next in its playlist, or the list it’s from.')}>
          <select value={player.autoNext} onChange={(e) => updatePlayer({ autoNext: e.target.value as PlayerSettings['autoNext'] })}>
            <option value="off">{t('Never')}</option>
            <option value="playlists">{t('Only in playlists')}</option>
            <option value="always">{t('Always')}</option>
          </select>
        </SettingRow>
        <SettingRow label={t('Close the player')} desc={t('When no next video plays after it.')}>
          <input type="checkbox" checked={player.endCloses} onChange={(e) => updatePlayer({ endCloses: e.target.checked })} />
        </SettingRow>
        <h4 className="settings-card-sub">{t('Mark as watched')}</h4>
        <SettingRow label={t('Near the end, by itself')} desc={t('With 2 minutes or 5% left. Undo it on the bar.')} about={t('Whichever is less: 2 minutes, or 5% of the video.')}>
          <input type="checkbox" checked={player.watchedNearEnd} onChange={(e) => updatePlayer({ watchedNearEnd: e.target.checked })} />
        </SettingRow>
        <SettingRow label={t('Close the player when you mark it')} desc={t('Clicking Watched on the bar closes the player.')}>
          <input type="checkbox" checked={player.watchedCloses} onChange={(e) => updatePlayer({ watchedCloses: e.target.checked })} />
        </SettingRow>
        <h4 className="settings-card-sub">YouTube</h4>
        <SettingRow
          label={t('Quality')}
          desc={t('Each video starts in it, or the closest one below.')}
          about={t('You can still change it in the player for one video.')}
        >
          <select value={player.quality} onChange={(e) => updatePlayer({ quality: e.target.value as PlayerSettings['quality'] })}>
            {YOUTUBE_QUALITIES.map(([value, label]) => (
              <option key={value} value={value}>{label || t('Auto')}</option>
            ))}
          </select>
        </SettingRow>
        <SettingRow label={t('Subtitle language')} desc={t('On or off in the player, kept for each channel.')}>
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
          <>
            <h4 className="settings-card-sub">Twitch</h4>
            <SettingRow
              label={t('Saved sound')}
              value={soundSpace ? fileSize(soundSpace) : undefined}
              desc={t('The sound of muted parts, kept while their video is in your list.')}
              about={t('Only for channels with “Save the sound of muted parts” on. Past 2 GB, the oldest goes first.')}
            >
              <button className="setting-button" disabled={!soundSpace} onClick={() => setDeletingSound(true)}>
                {t('Delete')}
              </button>
            </SettingRow>
          </>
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
