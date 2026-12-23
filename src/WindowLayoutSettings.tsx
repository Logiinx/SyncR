import { useEffect, useState } from 'react'
import { ChevronDown, Trash2 } from 'lucide-react'
import { AdminHelperRow } from './AdminHelperSettings'
import ContextMenu from './ContextMenu'
import { firstLetter } from './MailCards'
import { ModuleSwitch, SettingRow } from './SettingsCard'
import { t } from './i18n'
import { ScreenNames, layout, pictureStyle, screenStyle, screenTitle, useMonitors, workStyle, type Drawn } from './ScreensDrawing'
import { FillSwitch } from './tabLines'
import { ICON_SIZES, appOn, changeWindowApp, checkIconSizes, deleteWindowApp, iconFor, retryTakenKeys, setHideBorders, setWindowLayoutOn, useTakenKeys, useWindowLayout, type WindowApp } from './windowLayout'

// Settings → Window Layout (PC; mockup .claude/mockups/window-layout.html, option C): on or off,
// the three shortcuts, then the saved windows (windowLayout.ts): the picture of the screens with
// each saved window drawn where it goes, and a line per app that opens its settings under it

// Set in window_layout.rs; the same names in every language
const SAVE_KEY = 'Ctrl+Alt+S' // i18n-ok
const RESTORE_KEY = 'Ctrl+Alt+R' // i18n-ok
const RESTORE_ALL_KEY = 'Ctrl+Alt+Shift+R' // i18n-ok

// Each saved app's color, in the list's order (its window on the picture, its letter until it has an icon)
const COLORS = ['blue', 'green', 'orange', 'purple', 'pink', 'yellow', 'red'] // i18n-ok
const appColor = (index: number) => `var(--text-${COLORS[index % COLORS.length]})`

// The corner keys, by the name window_layout.rs gives them, in the order shown
const cornerKeys = () => [
  { name: 'home', label: t('Home|key') }, // i18n-ok
  { name: 'pageUp', label: t('PgUp|key') }, // i18n-ok
  { name: 'end', label: t('End|key') }, // i18n-ok
  { name: 'pageDown', label: t('PgDn|key') }, // i18n-ok
]

export default function WindowLayoutSection({ onShowHelper }: { onShowHelper: () => void }) {
  const settings = useWindowLayout()
  const taken = useTakenKeys() // shortcuts another app already has: tried again each time this opens
  useEffect(checkIconSizes, [])
  useEffect(retryTakenKeys, [])
  const key = (name: string) => `settings-key${taken.includes(name) ? ' taken' : ''}`
  const takenLine = (text: string) => <span className="settings-key-taken">{text}</span>
  const corners = cornerKeys().filter(({ name }) => taken.includes(name)).map(({ label }) => label)
  const takenCorners = t('{keys}: taken by another app', { keys: corners.join(', ') }) // i18n-ok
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
        <AdminHelperRow page="windows" onShow={onShowHelper} />
        <h4 className="settings-card-sub">{t('Shortcuts')}</h4>
        <SettingRow label={t('Save the window in front')} desc={taken.includes('save') ? takenLine(t('Taken by another app')) : t('Works in any app.')}>
          <kbd className={key('save')}>{SAVE_KEY}</kbd>
        </SettingRow>
        <SettingRow label={t('Put it back')} desc={taken.includes('restore') && takenLine(t('Taken by another app'))}>
          <kbd className={key('restore')}>{RESTORE_KEY}</kbd>
        </SettingRow>
        <SettingRow label={t('Put back every saved window')} desc={taken.includes('restoreAll') ? takenLine(t('Taken by another app')) : t('One window of each saved app.')}>
          <kbd className={key('restoreAll')}>{RESTORE_ALL_KEY}</kbd>
        </SettingRow>
        <SettingRow label={t('Move it to a corner')} desc={corners.length ? takenLine(takenCorners) : t('Ctrl+Alt and the key at that corner. Again: the next screen.')}
          about={t('On the screen it’s on, then on the next one each time you press again. Just above the taskbar. It keeps its size, shrunk only if it doesn’t fit.')}>
          <span className="settings-keys-corners">
            {cornerKeys().map(({ name, label }) => (
              <kbd key={name} className={key(name)}>{label}</kbd>
            ))}
          </span>
        </SettingRow>
        <SettingRow label={t('Hide the border off-screen')} desc={t('No gap when a tool hides window borders.')} sub
          about={t('Windows keeps a thin border around each window. If a tool hides it, a 1–2 px gap shows at the screen edge: this moves the border just past it. Off: the border touches the edge, as Windows does.')}>
          <input type="checkbox" checked={settings.hideBorders} onChange={(e) => setHideBorders(e.target.checked)} />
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
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null) // right-click: Delete
  const onMenu = (id: string) => (e: React.MouseEvent) => {
    e.preventDefault()
    setMenu({ id, x: e.clientX, y: e.clientY })
  }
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
                  appOn(app) &&
                  screenOf(app) === screen && (
                    <button
                      key={app.id}
                      type="button"
                      className={`window-layout-window${app.position ? '' : ' size-only'}${hot === app.id ? ' hot' : ''}`}
                      style={{ ...windowStyle(app, screen), '--app-color': appColor(index) } as React.CSSProperties}
                      title={`${app.name}\n${where(app, screen)}`}
                      onMouseEnter={() => setHot(app.id)}
                      onMouseLeave={() => setHot(null)}
                      onClick={() => setOpen(app.id)}
                      onContextMenu={onMenu(app.id)}
                    >
                      <span className="window-layout-label">
                        <AppIcon app={app} size={ICON_SIZES.picture} />
                        <span>{app.name}</span>
                      </span>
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
          onMenu={onMenu(app.id)}
        />
      ))}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[{ label: t('Delete'), icon: Trash2, danger: true, onClick: () => deleteWindowApp(menu.id) }]}
        />
      )}
    </>
  )
}

// One saved app: its line (icon, name, where it goes), and once opened its settings under it.
// Right-click: Delete (no question: Ctrl+Alt+S saves it again).
function SavedWindow({ app, color, screen, open, hot, onOpen, onHot, onMenu }: {
  app: WindowApp
  color: string
  screen: Drawn | undefined
  open: boolean
  hot: boolean
  onOpen: () => void
  onHot: (on: boolean) => void
  onMenu: (e: React.MouseEvent) => void
}) {
  const [title, setTitle] = useState(app.title) // typed, saved when the box is left
  const saveTitle = () => {
    if (title.trim() && title.trim() !== app.title) changeWindowApp(app.id, { title: title.trim() })
    else setTitle(app.title) // emptied: back to the saved text
  }
  const matchOptions = [
    { value: 'part', label: t('Title contains'), disabled: !app.matchTitle },
    { value: 'exact', label: t('Exact title'), disabled: !app.matchTitle },
  ]
  return (
    <div className={`window-layout-app${appOn(app) ? '' : ' turned-off'}`} style={{ '--app-color': color } as React.CSSProperties}>
      <button
        type="button"
        className={`window-layout-line${hot ? ' hot' : ''}`}
        aria-expanded={open}
        onClick={onOpen}
        onContextMenu={onMenu}
        onMouseEnter={() => onHot(true)}
        onMouseLeave={() => onHot(false)}
      >
        <ChevronDown size={14} className={`window-layout-chevron${open ? '' : ' closed'}`} />
        <AppIcon app={app} size={ICON_SIZES.list} letter />
        <span className="window-layout-who">
          <span className="window-layout-name">
            {app.name}
            {app.matchTitle && app.title && <span className="tag-dim">{t('“{word}”', { word: app.title })}</span>}
          </span>
          <span className="window-layout-where">{where(app, screen)}</span>
        </span>
      </button>
      {open && (
        <>
          <SettingRow sub label={t('Mode')} desc={app.remember ? t('Saved each time you move or close it.') : t('Changes only with Ctrl+Alt+S.')}>
            <select value={app.remember ? 'left' : 'fixed'} onChange={(e) => changeWindowApp(app.id, { remember: e.target.value === 'left' })}>
              <option value="fixed">{t('Fixed|window layout')}</option>
              <option value="left">{t('Where I left it')}</option>
            </select>
          </SettingRow>
          <SettingRow sub label={t('Position')} desc={t('Puts it back in its place.')}>
            <input type="checkbox" checked={app.position} onChange={(e) => changeWindowApp(app.id, { position: e.target.checked })} />
          </SettingRow>
          <SettingRow sub label={t('Size')} desc={t('Gives it back its size.')}>
            <input type="checkbox" checked={app.size} onChange={(e) => changeWindowApp(app.id, { size: e.target.checked })} />
          </SettingRow>
          <SettingRow
            sub
            label={t('Match the title')}
            desc={t('Only windows with this title.')}
            about={t('Only the app’s windows with this title are put back, like a browser’s picture-in-picture next to its main window. Off: any window of the app. Its title when saved: “{title}”', { title: app.savedTitle })}
          >
            <input type="checkbox" checked={app.matchTitle} onChange={(e) => changeWindowApp(app.id, { matchTitle: e.target.checked })} />
          </SettingRow>
          <div className={`settings-row settings-row-sub window-layout-title${app.matchTitle ? '' : ' settings-row-off'}`}>
            <input
              type="text"
              aria-label={t('Match the title')}
              value={title}
              disabled={!app.matchTitle}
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
            <FillSwitch
              className="window-layout-match"
              label={t('Match the title')}
              options={matchOptions}
              value={app.exactTitle ? 'exact' : 'part'}
              onChange={(value) => changeWindowApp(app.id, { exactTitle: value === 'exact' })}
            />
          </div>
        </>
      )}
    </div>
  )
}

// "Screen 2 · 1280 × 1400 · where I left it · size only"
function where(app: WindowApp, screen: Drawn | undefined) {
  const parts = [screen ? screen.name : t('Screen not connected')]
  parts.push(app.place.maximized ? t('maximized') : `${app.place.width} × ${app.place.height}`) // i18n-ok
  if (!appOn(app)) return [...parts, t('off|window layout')].join(' · ') // i18n-ok
  if (app.remember) parts.push(t('where I left it'))
  if (!app.position) parts.push(t('size only'))
  else if (!app.size) parts.push(t('place only'))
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

// The app's icon, saved at exactly the screen pixels it's drawn at (windowLayout.ts iconFor). None
// yet (saved before icons, filled when the app next opens): its colored letter in the list.
function AppIcon({ app, size, letter }: { app: WindowApp; size: number; letter?: boolean }) {
  const icon = iconFor(app, size)
  if (icon) return <img className="window-layout-icon" src={icon} alt="" width={size} height={size} draggable={false} />
  return letter ? <span className="window-layout-letter">{firstLetter(app.name)}</span> : null
}
