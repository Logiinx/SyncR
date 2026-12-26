import { useState } from 'react'
import { ChevronDown, Trash2 } from 'lucide-react'
import { iconFor, type Icons } from './appIcons'
import ContextMenu from './ContextMenu'
import { firstLetter } from './MailCards'
import { SettingRow } from './SettingsCard'
import { FillSwitch } from './tabLines'
import { t } from './i18n'

// The pieces of a list of apps in Settings: Window Layout's saved windows, Keyboard language's apps,
// Performance overlay's

// Each app's color, in the list's order (its letter until it has an icon, its window on the picture)
const COLORS = ['blue', 'green', 'orange', 'purple', 'pink', 'yellow', 'red'] // i18n-ok
export const appColor = (index: number) => `var(--text-${COLORS[index % COLORS.length]})`

// One app's line: arrow, icon, name with
// its title if one is matched, what the rule does in dim under it, then a switch that turns the rule
// off without deleting it (user, 2026-12-23, mockup keyboard-language-apps.html B). A click anywhere
// else on the line opens its settings under it (children, grayed while it's off). No settings (no
// onOpen): no arrow, and the click flips the switch, as on the other rows with one. side: something else
// in the switch's place (the coach's games: how each one runs).
export default function AppRuleLine({ icon, name, title, detail, on = true, onChange, side, open = false, onOpen, hot, onHot, onMenu, color, children }: {
  icon: React.ReactNode
  name: string
  title?: string
  detail: string
  on?: boolean
  onChange?: (on: boolean) => void
  side?: React.ReactNode
  open?: boolean
  onOpen?: () => void
  hot?: boolean // lit from elsewhere too (its window on the picture)
  onHot?: (on: boolean) => void
  onMenu: (e: React.MouseEvent) => void
  color?: string
  children?: React.ReactNode
}) {
  // The line isn't a button itself (the switch is inside): nothing while the module is off
  const usable = (e: React.MouseEvent) => !e.currentTarget.closest('fieldset:disabled')
  const Name = onOpen ? 'button' : 'span'
  return (
    <div className={`app-rule${on ? '' : ' turned-off'}`} style={{ '--app-color': color } as React.CSSProperties}>
      <div
        className={`settings-row app-rule-line${hot ? ' hot' : ''}`}
        onClick={(e) => usable(e) && !(e.target as Element).closest('input') && (onOpen ? onOpen() : onChange?.(!on))}
        onContextMenu={(e) => usable(e) && onMenu(e)}
        onMouseEnter={() => onHot?.(true)}
        onMouseLeave={() => onHot?.(false)}
      >
        <Name className="settings-row-label app-rule-open" {...(onOpen && { type: 'button', 'aria-expanded': open })}>
          {onOpen && <ChevronDown size={14} className={`app-rule-chevron${open ? '' : ' closed'}`} />}
          {icon}
          <span className="app-rule-who">
            <span className="app-rule-name" title={title ? `${name}\n${title}` : name}>
              {name}
              {title && <span className="tag-dim">{t('“{word}”', { word: title })}</span>}
            </span>
            <span className="app-rule-detail">{detail}</span>
          </span>
        </Name>
        <span className="settings-row-control">
          {side ?? <input type="checkbox" aria-label={name} checked={on} onChange={(e) => onChange?.(e.target.checked)} />}
        </span>
      </div>
      {open && <fieldset className="settings-part" disabled={!on}>{children}</fieldset>}
    </div>
  )
}

// Right-click on an app's line: Delete (no question: quickly added again). onMenu(id) goes on the
// line, deleteMenu in the list.
export function useDeleteMenu(onDelete: (id: string) => void) {
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const onMenu = (id: string) => (e: React.MouseEvent) => {
    e.preventDefault()
    setMenu({ id, x: e.clientX, y: e.clientY })
  }
  const deleteMenu = menu && (
    <ContextMenu
      x={menu.x}
      y={menu.y}
      onClose={() => setMenu(null)}
      items={[{ label: t('Delete'), icon: Trash2, danger: true, onClick: () => onDelete(menu.id) }]}
    />
  )
  return { onMenu, deleteMenu }
}

// An app's icon, saved at exactly the screen pixels it's drawn at (appIcons.ts iconFor). None yet
// (Window Layout: filled when the app next opens): its colored letter in the list.
export function AppIcon({ app, size, letter }: { app: { name: string; icons: Icons }; size: number; letter?: boolean }) {
  const icon = iconFor(app.icons, size)
  if (icon) return <img className="app-rule-icon" src={icon} alt="" width={size} height={size} draggable={false} />
  return letter ? <span className="app-rule-letter">{firstLetter(app.name)}</span> : null
}

// "Match the title": its switch, then the title and how it's matched, in an app's opened settings
interface TitleMatch {
  title: string
  matchTitle: boolean
  exactTitle: boolean
}

export function TitleRows({ app, about, onChange }: { app: TitleMatch; about: string; onChange: (change: Partial<TitleMatch>) => void }) {
  const [title, setTitle] = useState(app.title) // typed, saved when the box is left
  // Another title came meanwhile (the window saved again, sync): leaving the box would bring the old one back
  const [shown, setShown] = useState(app.title)
  if (shown !== app.title) {
    setShown(app.title)
    setTitle(app.title)
  }
  const saveTitle = () => {
    if (title.trim() && title.trim() !== app.title) onChange({ title: title.trim() })
    else setTitle(app.title) // emptied: back to the saved text
  }
  const options = [
    { value: 'part', label: t('Title contains'), disabled: !app.matchTitle },
    { value: 'exact', label: t('Exact title'), disabled: !app.matchTitle },
  ]
  return (
    <>
      <SettingRow sub label={t('Match the title')} desc={t('Only windows with this title.')} about={about}>
        <input type="checkbox" checked={app.matchTitle} onChange={(e) => onChange({ matchTitle: e.target.checked })} />
      </SettingRow>
      <div className={`settings-row settings-row-sub app-rule-title${app.matchTitle ? '' : ' settings-row-off'}`}>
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
          className="app-rule-match"
          label={t('Match the title')}
          options={options}
          value={app.exactTitle ? 'exact' : 'part'}
          onChange={(value) => onChange({ exactTitle: value === 'exact' })}
        />
      </div>
    </>
  )
}
