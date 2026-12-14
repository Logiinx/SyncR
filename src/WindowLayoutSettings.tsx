import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { ModuleSwitch, SettingRow } from './SettingsCard'
import { t } from './i18n'
import { ScreenNames, layout, pictureStyle, screenStyle, screenTitle, useMonitors, workStyle, type Drawn } from './ScreensDrawing'
import { changeWindowApp, deleteWindowApp, setWindowLayoutOn, useWindowLayout, type WindowApp } from './windowLayout'

// Settings → Window Layout (PC; mockup .claude/mockups/window-layout.html, option C): on or off,
// the three shortcuts, then the saved windows (windowLayout.ts): the picture of the screens with
// each saved window drawn where it goes, and a line per app that opens its settings under it

// Set in window_layout.rs; the same names in every language
const SAVE_KEY = 'Ctrl+Alt+S' // i18n-ok
const RESTORE_KEY = 'Ctrl+Alt+R' // i18n-ok
const RESTORE_ALL_KEY = 'Ctrl+Alt+Shift+R' // i18n-ok

// Each saved app's color, in the list's order (its letter and its window on the picture)
const COLORS = ['blue', 'green', 'orange', 'purple', 'pink', 'yellow', 'red'] // i18n-ok
const appColor = (index: number) => `var(--text-${COLORS[index % COLORS.length]})`

export default function WindowLayoutSection() {
  const settings = useWindowLayout()
  return (
    <>
      <ModuleSwitch
        name={t('Window Layout')}
        desc={t('Puts your windows back where you want them.')}
        about={t('Save a window’s place with Ctrl+Alt+S: it goes back there by itself each time the app opens. Off: windows are left alone.')}
        on={settings.on}
        onChange={setWindowLayoutOn}
      />
      <fieldset className="settings-part" disabled={!settings.on}>
        <h4 className="settings-card-sub">{t('Shortcuts')}</h4>
        <SettingRow label={t('Save the window in front')} desc={t('Works in any app.')}>
          <kbd className="settings-key">{SAVE_KEY}</kbd>
        </SettingRow>
        <SettingRow label={t('Put it back')}>
          <kbd className="settings-key">{RESTORE_KEY}</kbd>
        </SettingRow>
        <SettingRow label={t('Put back every saved window')} desc={t('One window of each saved app.')}>
          <kbd className="settings-key">{RESTORE_ALL_KEY}</kbd>
        </SettingRow>
        <h4 className="settings-card-sub">{t('Saved windows')}</h4>
        {settings.apps.length ? (
          <SavedWindows apps={settings.apps} />
        ) : (
          <p className="window-layout-empty">{t('No saved windows yet. Press Ctrl+Alt+S on a window to save it.')}</p>
        )}
      </fieldset>
    </>
  )
}

function SavedWindows({ apps }: { apps: WindowApp[] }) {
  const { monitors, main, names } = useMonitors()
  const { screens, ratio } = layout(monitors, main, names)
  const [open, setOpen] = useState<string | null>(null) // the app whose settings show
  const [hot, setHot] = useState<string | null>(null) // the app under the mouse, on the picture or in the list
  const screenOf = (app: WindowApp) => screens.find((screen) => screen.monitor && screen.path === app.place.screen)

  return (
    <>
      <div className="window-layout-picture">
        <div className="screens-picture" style={pictureStyle(ratio, true)}>
          {screens.map((screen) => (
            <div key={screen.key} className="screen-picture" title={screenTitle(screen)} style={screenStyle(screen)}>
              <div className="screen-picture-work" style={workStyle(screen)}>
                <ScreenNames screen={screen} />
              </div>
              {apps.map(
                (app, index) =>
                  screenOf(app) === screen && (
                    <button
                      key={app.id}
                      type="button"
                      className={`window-layout-window${app.sizeOnly ? ' size-only' : ''}${hot === app.id ? ' hot' : ''}`}
                      style={{ ...windowStyle(app, screen), '--app-color': appColor(index) } as React.CSSProperties}
                      title={`${app.name}\n${where(app, screen)}`}
                      onMouseEnter={() => setHot(app.id)}
                      onMouseLeave={() => setHot(null)}
                      onClick={() => setOpen(app.id)}
                    >
                      <span>{app.name}</span>
                    </button>
                  ),
              )}
            </div>
          ))}
        </div>
      </div>
      {apps.map((app, index) => (
        <SavedWindow
          key={app.id}
          app={app}
          color={appColor(index)}
          screen={screenOf(app)}
          open={open === app.id}
          hot={hot === app.id}
          onOpen={() => setOpen(open === app.id ? null : app.id)}
          onHot={(on) => setHot(on ? app.id : null)}
        />
      ))}
    </>
  )
}

// One saved app: its line (letter, name, where it goes), and once opened its settings under it
function SavedWindow({ app, color, screen, open, hot, onOpen, onHot }: {
  app: WindowApp
  color: string
  screen: Drawn | undefined
  open: boolean
  hot: boolean
  onOpen: () => void
  onHot: (on: boolean) => void
}) {
  const [title, setTitle] = useState(app.title) // typed, saved when the box is left
  const saveTitle = () => {
    if (title.trim() !== app.title) changeWindowApp(app.id, { title: title.trim() })
  }
  return (
    <div className="window-layout-app" style={{ '--app-color': color } as React.CSSProperties}>
      <button
        type="button"
        className={`window-layout-line${hot ? ' hot' : ''}`}
        aria-expanded={open}
        onClick={onOpen}
        onMouseEnter={() => onHot(true)}
        onMouseLeave={() => onHot(false)}
      >
        <ChevronDown size={14} className={`window-layout-chevron${open ? '' : ' closed'}`} />
        <span className="window-layout-letter">{app.name.charAt(0).toUpperCase()}</span>
        <span className="window-layout-who">
          <span className="window-layout-name">
            {app.name}
            {app.title && <span className="tag-dim">{t('“{word}”', { word: app.title })}</span>}
          </span>
          <span className="window-layout-where">{where(app, screen)}</span>
        </span>
      </button>
      {open && (
        <>
          <SettingRow sub label={t('Size only')} desc={t('Keeps its size, not its place.')}>
            <input type="checkbox" checked={app.sizeOnly} onChange={(e) => changeWindowApp(app.id, { sizeOnly: e.target.checked })} />
          </SettingRow>
          <SettingRow
            sub
            label={t('Match the title')}
            desc={t('Only windows whose title has this text.')}
            about={app.savedTitle ? t('Its title when saved: “{title}”', { title: app.savedTitle }) : undefined}
            className="settings-row-field"
          >
            <input
              type="text"
              aria-label={t('Match the title')}
              value={title}
              placeholder={t('Any title')}
              spellCheck={false}
              onChange={(e) => setTitle(e.target.value)}
              onBlur={saveTitle}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur()
                if (e.key === 'Escape' && title !== app.title) {
                  e.stopPropagation() // only undoes the typing, the window stays
                  setTitle(app.title)
                }
              }}
            />
          </SettingRow>
          <SettingRow sub label={t('Remove from the list')} desc={t('Ctrl+Alt+S saves it again.')}>
            <button type="button" className="setting-button" onClick={() => deleteWindowApp(app.id)}>
              {t('Remove')}
            </button>
          </SettingRow>
        </>
      )}
    </div>
  )
}

// "Screen 2 · 1280 × 1400 · size only"
function where(app: WindowApp, screen: Drawn | undefined) {
  const parts = [screen ? screen.name : t('Screen not connected')]
  parts.push(app.place.maximized ? t('maximized') : `${app.place.width} × ${app.place.height}`) // i18n-ok
  if (app.sizeOnly) parts.push(t('size only'))
  return parts.join(' · ') // i18n-ok
}

// Its window's box on its screen: a part of the screen (maximized: the whole part above the taskbar)
function windowStyle(app: WindowApp, screen: Drawn): React.CSSProperties {
  const size = screen.monitor!.size
  const percent = (part: number) => `${Math.max(0, Math.min(1, part)) * 100}%`
  if (app.place.maximized) return { left: 0, top: 0, width: '100%', height: percent(screen.work) }
  return {
    left: percent(app.place.x / size.width),
    top: percent(app.place.y / size.height),
    width: percent(app.place.width / size.width),
    height: percent(app.place.height / size.height),
  }
}
