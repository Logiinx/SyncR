import { useState } from 'react'
import { X } from 'lucide-react'
import Dialog from './Dialog'
import { Column, ModuleSwitch, SettingRow, SettingsPart } from './SettingsCard'
import { loadBackground } from './desktop'
import { STRIP_SIZES, type StripSize, fullScreenDesc } from './hardware'
import { t } from './i18n'
import { withIcon } from './richText'
import { FRAMES, type Room, SHOW_AS, type ShowAs, type SpotifySettings, THEMES, saveSpotify, useSpotify, useSpotifySong } from './spotify'
import { useMonitorCount } from './useMonitorCount'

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
  const monitors = useMonitorCount() // "Use the other screen in full screen" needs a second one
  function toggle(on: boolean) {
    const warn = on && !settings.warned && !loadBackground().closeToTray
    saveSpotify(warn ? { on, warned: true } : { on })
    if (warn) setQuitWarning(true)
  }
  const strip = settings.showAs === 'strip'
  const widget = settings.showAs === 'widget'
  const standIn = strip && settings.floatFullScreen && monitors > 1 // the widget shows during full screen, with its own look
  const widgetUsed = widget || standIn

  return (
    <>
      <ModuleSwitch
        name={t('Spotify')}
        desc={t('The song playing in Spotify, in the taskbar or a widget.')}
        about={t('SyncR reads it from Windows, so no Spotify sign-in is needed.')}
        on={settings.on}
        onChange={toggle}
      />
      <SettingsPart disabled={!settings.on}>
        <SettingRow label={t('Show as')}>
          <select value={settings.showAs} onChange={(e) => saveSpotify({ showAs: e.target.value as ShowAs })}>
            {SHOW_AS.map(([id, name]) => (
              <option key={id} value={id}>
                {name()}
              </option>
            ))}
          </select>
        </SettingRow>
        <SettingRow label={t('Now playing')}>
          {!settings.on ? (
            <span className="settings-status">–</span>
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
        <Column />
        {/* A group for the strip, one for the widget (grayed while it can't show), then both */}
        <h4 className={`settings-card-sub${strip ? '' : ' off'}`}>{t('Taskbar strip')}</h4>
        <SettingRow off={!strip} label={t('Size')} about={t('The floating widget’s size is in its right-click menu.')}>
          <select value={settings.stripSize} disabled={!strip} onChange={(e) => saveSpotify({ stripSize: e.target.value as StripSize })}>
            {STRIP_SIZES.map(([id, name]) => (
              <option key={id} value={id}>
                {name()}
              </option>
            ))}
          </select>
        </SettingRow>
        <SettingRow
          off={!strip || monitors < 2}
          label={t('Other screen in full screen')}
          value={monitors < 2 ? t('Needs 2 screens') : undefined}
          desc={t('The song moves to a widget on your other screen.')}
          about={t('When a game or video fills the main screen, the taskbar hides, and the strip with it. The widget stays until the song ends.')}
        >
          <input type="checkbox" checked={settings.floatFullScreen} disabled={!strip || monitors < 2} onChange={(e) => saveSpotify({ floatFullScreen: e.target.checked })} />
        </SettingRow>
        <Column />
        <h4 className={`settings-card-sub${widgetUsed ? '' : ' off'}`}>{t('Floating widget')}</h4>
        <SettingRow off={!widgetUsed} label={t('Theme')} desc={t('OLED: pure black, so the screen’s pixels stay off.')}>
          <select value={settings.theme} disabled={!widgetUsed} onChange={(e) => saveSpotify({ theme: e.target.value as SpotifySettings['theme'] })}>
            {THEMES.map(([theme, label]) => (
              <option key={theme} value={theme}>
                {label()}
              </option>
            ))}
          </select>
        </SettingRow>
        <SettingRow off={!widgetUsed} label={t('Frame')} about={t('Cover color: the main color of the song’s cover, or gray when it has none. Fading: it turns gray under the text.')}>
          <select value={settings.frame} disabled={!widgetUsed} onChange={(e) => saveSpotify({ frame: e.target.value as SpotifySettings['frame'] })}>
            {FRAMES.map(([frame, label]) => (
              <option key={frame} value={frame}>
                {label()}
              </option>
            ))}
          </select>
        </SettingRow>
        <SettingRow off={!widgetUsed} label={t('Colors from the cover')} desc={t('A dark shade of the cover’s main color.')}>
          <input type="checkbox" checked={settings.coverColors} disabled={!widgetUsed} onChange={(e) => saveSpotify({ coverColors: e.target.checked })} />
        </SettingRow>
        <SettingRow off={!widget || !settings.onTop} label={t('Hide during full screen')} desc={fullScreenDesc()}>
          <input type="checkbox" checked={settings.hideFullScreen} disabled={!widget || !settings.onTop} onChange={(e) => saveSpotify({ hideFullScreen: e.target.checked })} />
        </SettingRow>
        <SettingRow off={!widgetUsed} label={t('Fade when paused')} desc={t('After 2 minutes paused.')} about={t('It comes back when you point at it or the music plays.')}>
          <input type="checkbox" checked={settings.fadePaused} disabled={!widgetUsed} onChange={(e) => saveSpotify({ fadePaused: e.target.checked })} />
        </SettingRow>
        <h4 className="settings-card-sub">{t('Both')}</h4>
        <SettingRow
          label={t('Previous and next buttons')}
          desc={t('How the ⏮ ⏭ buttons show.')}
          about={t('Strip widens: it grows to the left when you point at it. Space kept: their space is always there, so nothing moves (the widget always works this way). None: only play/pause, on the cover.')}
        >
          <select value={settings.room} onChange={(e) => saveSpotify({ room: e.target.value as Room })}>
            {ROOM.map(([id, name]) => (
              <option key={id} value={id}>
                {name()}
              </option>
            ))}
          </select>
        </SettingRow>
        <SettingRow label={t('Scroll long names')} desc={t('Names too long to fit slide to show the rest.')} about={t('Once when the song changes, then while you point at them.')}>
          <input type="checkbox" checked={settings.scrollNames} onChange={(e) => saveSpotify({ scrollNames: e.target.checked })} />
        </SettingRow>
        <SettingRow
          label={t('Pause during videos')}
          desc={t('Until you close SyncR’s video player.')}
          about={t('Also for game trailers, not for a muted video. The music only goes on if it was playing. Started by hand during a video, it’s left alone until the next one.')}
        >
          <input type="checkbox" checked={settings.pauseForVideos} onChange={(e) => saveSpotify({ pauseForVideos: e.target.checked })} />
        </SettingRow>
      </SettingsPart>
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
