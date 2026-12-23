import { ChevronDown } from 'lucide-react'
import { t } from './i18n'

// One app's line in a list of apps (Settings → Window Layout's saved windows): arrow, icon, name with
// its title if one is matched, what the rule does in dim under it, then a switch that turns the rule
// off without deleting it (user, 2026-12-23, mockup keyboard-language-apps.html B). A click anywhere
// else on the line opens its settings under it (children, grayed while it's off).
export default function AppRuleLine({ icon, name, title, detail, on, onChange, open, onOpen, hot, onHot, onMenu, color, children }: {
  icon: React.ReactNode
  name: string
  title?: string
  detail: string
  on: boolean
  onChange: (on: boolean) => void
  open: boolean
  onOpen: () => void
  hot?: boolean // lit from elsewhere too (its window on the picture)
  onHot?: (on: boolean) => void
  onMenu: (e: React.MouseEvent) => void
  color?: string
  children: React.ReactNode
}) {
  // The line isn't a button itself (the switch is inside): nothing while the module is off
  const usable = (e: React.MouseEvent) => !e.currentTarget.closest('fieldset:disabled')
  return (
    <div className={`app-rule${on ? '' : ' turned-off'}`} style={{ '--app-color': color } as React.CSSProperties}>
      <div
        className={`settings-row app-rule-line${hot ? ' hot' : ''}`}
        onClick={(e) => usable(e) && !(e.target as Element).closest('input') && onOpen()}
        onContextMenu={(e) => usable(e) && onMenu(e)}
        onMouseEnter={() => onHot?.(true)}
        onMouseLeave={() => onHot?.(false)}
      >
        <button type="button" className="settings-row-label app-rule-open" aria-expanded={open}>
          <ChevronDown size={14} className={`app-rule-chevron${open ? '' : ' closed'}`} />
          {icon}
          <span className="app-rule-who">
            <span className="app-rule-name" title={title ? `${name}\n${title}` : name}>
              {name}
              {title && <span className="tag-dim">{t('“{word}”', { word: title })}</span>}
            </span>
            <span className="app-rule-detail">{detail}</span>
          </span>
        </button>
        <span className="settings-row-control">
          <input type="checkbox" aria-label={name} checked={on} onChange={(e) => onChange(e.target.checked)} />
        </span>
      </div>
      {open && <fieldset className="settings-part" disabled={!on}>{children}</fieldset>}
    </div>
  )
}
