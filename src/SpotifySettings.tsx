import { useEffect, useState } from 'react'
import { availableMonitors } from '@tauri-apps/api/window'
import { X } from 'lucide-react'
import Dialog from './Dialog'
import { ModuleSwitch, SettingRow } from './SettingsCard'
import { loadBackground } from './desktop'
import { STRIP_SIZES, type StripSize, fullScreenAbout } from './hardware'
import { t } from './i18n'
import { withIcon } from './richText'
import { type Room, SHOW_AS, type ShowAs, type SpotifySettings, THEMES, saveSpotify, useSpotify, useSpotifySong } from './spotify'

// ⏮ ⏭ on the strip: its right edge is held by the battery, so their room comes from the left.
// On the widget, "Strip widens" acts as "Space kept" (nothing moves under the mouse). None: no ⏮ ⏭
// on either, ⏯ on the cover stays.
const ROOM: [Room, () => string][] = [
  ['grow', () => t('Strip widens')],
  ['keep', () => t('Space kept')],
  ['none', () => t('None')],
]

// Settings → Spotify (spotify.ts): on or off, strip or widget, and what's playing now
export default function SpotifySection() {
  const settings = useSpotify()
  const song = useSpotifySong(settings.on)
  // Turning it on while ✕ quits SyncR warns once: the song only shows while SyncR runs
  const [quitWarning, setQuitWarning] = useState(false)
  // "Use the other screen in full screen" needs a second monitor (counted when Settings opens)
  const [monitors, setMonitors] = useState(2)
  useEffect(() => {
    availableMonitors().then((list) => setMonitors(list.length), console.error)
  }, [])
  function toggle(on: boolean) {
    const warn = on && !settings.warned && !loadBackground().closeToTray
    saveSpotify(warn ? { on, warned: true } : { on })
    if (warn) setQuitWarning(true)
  }

  return (
    <>
      <ModuleSwitch
        name={t('Spotify')}
        about={t('Shows the song the Spotify app is playing, in the taskbar or in a small widget on your desktop. SyncR reads it from Windows, so no Spotify sign-in is needed.')}
        on={settings.on}
        onChange={toggle}
      />
      <fieldset className="settings-part" disabled={!settings.on}>
        <SettingRow label={t('Show as')}>
          <select value={settings.showAs} onChange={(e) => saveSpotify({ showAs: e.target.value as ShowAs })}>
            {SHOW_AS.map(([id, name]) => (
              <option key={id} value={id}>
                {name()}
              </option>
            ))}
          </select>
        </SettingRow>
        {/* Strip only, then widget only (indented under Show as, grayed for the other), then both */}
        <SettingRow sub off={settings.showAs !== 'strip'} label={t('Strip size')} about={t('Size of the taskbar strip. The floating widget’s size is in its right-click menu.')}>
          <select value={settings.stripSize} disabled={settings.showAs !== 'strip'} onChange={(e) => saveSpotify({ stripSize: e.target.value as StripSize })}>
            {STRIP_SIZES.map(([id, name]) => (
              <option key={id} value={id}>
                {name()}
              </option>
            ))}
          </select>
        </SettingRow>
        <SettingRow
          sub
          off={settings.showAs !== 'strip' || monitors < 2}
          label={t('Use the other screen in full screen')}
          value={monitors < 2 ? t('Needs 2 screens') : undefined}
          about={t('When a game or video fills the main screen, the taskbar hides, and the strip with it. The song then shows as a widget on your other screen until it ends.')}
        >
          <input type="checkbox" checked={settings.floatFullScreen} disabled={settings.showAs !== 'strip' || monitors < 2} onChange={(e) => saveSpotify({ floatFullScreen: e.target.checked })} />
        </SettingRow>
        <SettingRow sub off={settings.showAs !== 'widget'} label={t('Theme')} about={t('The floating widget’s background. Black is pure black, which turns OLED pixels off.')}>
          <select value={settings.theme} disabled={settings.showAs !== 'widget'} onChange={(e) => saveSpotify({ theme: e.target.value as SpotifySettings['theme'] })}>
            {THEMES.map(([theme, label]) => (
              <option key={theme} value={theme}>
                {label()}
              </option>
            ))}
          </select>
        </SettingRow>
        <SettingRow sub off={settings.showAs !== 'widget'} label={t('Colors from the cover')} about={t('The floating widget’s background takes a dark shade of the album cover’s main color.')}>
          <input type="checkbox" checked={settings.coverColors} disabled={settings.showAs !== 'widget'} onChange={(e) => saveSpotify({ coverColors: e.target.checked })} />
        </SettingRow>
        <SettingRow sub off={settings.showAs !== 'widget' || !settings.onTop} label={t('Hide during full screen')} about={fullScreenAbout()}>
          <input type="checkbox" checked={settings.hideFullScreen} disabled={settings.showAs !== 'widget' || !settings.onTop} onChange={(e) => saveSpotify({ hideFullScreen: e.target.checked })} />
        </SettingRow>
        <SettingRow sub off={settings.showAs !== 'widget'} label={t('Fade when paused')} about={t('After 2 minutes paused, the floating widget fades. It comes back when you point at it or the music plays.')}>
          <input type="checkbox" checked={settings.fadePaused} disabled={settings.showAs !== 'widget'} onChange={(e) => saveSpotify({ fadePaused: e.target.checked })} />
        </SettingRow>
        <SettingRow label={t('Previous and next buttons')} about={t('Strip widens: it grows to the left when you point at it. Space kept: their space is always there, so nothing moves (the widget always works this way). None: only play/pause, on the cover.')}>
          <select value={settings.room} onChange={(e) => saveSpotify({ room: e.target.value as Room })}>
            {ROOM.map(([id, name]) => (
              <option key={id} value={id}>
                {name()}
              </option>
            ))}
          </select>
        </SettingRow>
        <SettingRow label={t('Scroll long names')} about={t('Names too long to fit slide to show the rest: once when the song changes, then while you point at them.')}>
          <input type="checkbox" checked={settings.scrollNames} onChange={(e) => saveSpotify({ scrollNames: e.target.checked })} />
        </SettingRow>
        <SettingRow label={t('Now playing')}>
          {!settings.on ? (
            <span className="settings-status">—</span>
          ) : song === undefined ? (
            <span className="settings-status">…</span>
          ) : song === null ? (
            <span className="settings-status">{t('Nothing playing in Spotify')}</span>
          ) : (
            <span className={`spotify-now${song.playing ? '' : ' paused'}`} title={[song.title, song.artist, song.album].filter(Boolean).join('\n')}>
              {song.cover ? <img className="spotify-now-cover" src={song.cover} alt="" /> : <span className="spotify-now-cover" />}
              <span className="spotify-now-text">
                <span className="spotify-now-title">{song.title}</span>
                <span className="spotify-now-artist">{song.playing ? song.artist : song.artist ? t('Paused · {artist}', { artist: song.artist }) : t('Paused')}</span>
              </span>
            </span>
          )}
        </SettingRow>
      </fieldset>
      {quitWarning && (
        <Dialog
          request={{
            title: t('The song only shows while SyncR runs'),
            message: withIcon(t('Closing SyncR with {close} quits it, and the song goes too. To keep it, turn on “Close to the tray” in Settings → App.'), 'close', <X size={13} aria-label={t('Close')} />),
            confirmLabel: 'OK',
            noCancel: true,
            onConfirm: () => {},
          }}
          onClose={() => setQuitWarning(false)}
        />
      )}
    </>
  )
}
