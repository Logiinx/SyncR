import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Plus, X } from 'lucide-react'
import { plural, t } from './i18n'
import { ErrorLine } from './ErrorBox'
import { SettingRow } from './SettingsCard'
import { parseSites, siteSuggestions } from './linkPreviews'

const MAX_SUGGESTIONS = 6

// Settings → Links → "Sites" (synced): the sites whose links get a card. Tags with ✕ (the shared
// `.pick-tag` look, like Postpone choices), then "+ Add", which turns into a box; while it's open,
// the sites your notes link to most (not listed yet) show under it, like the Twitch games picker:
// ↑ ↓ choose, Enter adds the chosen one or what's typed (several: commas), Escape closes the list,
// then the box. The last site can't be removed: an empty list means the default sites.
export default function SitesSetting({ sites, disabled, onChange }: { sites: string[]; disabled: boolean; onChange: (sites: string[]) => void }) {
  const [adding, setAdding] = useState(false)
  const [text, setText] = useState('')
  const [found, setFound] = useState<{ site: string; links: number }[]>([])
  const [open, setOpen] = useState(true)
  const [selected, setSelected] = useState(-1)

  // Counted again each time the box opens or the list changes (a site added leaves the suggestions)
  useEffect(() => {
    if (!adding) return
    let current = true
    siteSuggestions(sites).then((list) => current && setFound(list), () => {})
    return () => {
      current = false
    }
  }, [adding, sites])

  const typed = text.trim().toLowerCase()
  const suggestions = found.filter(({ site }) => site.includes(typed)).slice(0, MAX_SUGGESTIONS)
  const shown = adding && open && suggestions.length > 0
  const list = useRef<HTMLSpanElement>(null)

  // The row is near the page's bottom: the list opening below it scrolls into view
  useEffect(() => {
    if (shown) list.current?.scrollIntoView({ block: 'nearest' })
  }, [shown])
  const covered = (site: string) => sites.some((listed) => site === listed || site.endsWith(`.${listed}`))
  const parsed = parseSites(text)
  const problem = !typed ? undefined
    : parsed.some((site) => !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(site)) ? t('Not a site. Type it like reddit.com')
    : parsed.every(covered) ? t('Already in the list')
    : undefined

  const close = () => {
    setAdding(false)
    setText('')
    setSelected(-1)
  }
  const add = (more: string[]) => {
    const added = more.filter((site) => !covered(site))
    if (added.length) onChange([...sites, ...added])
    setText('')
    setSelected(-1)
  }
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!shown) return
      e.preventDefault()
      const last = suggestions.length - 1
      if (e.key === 'ArrowDown') setSelected(selected >= last ? 0 : selected + 1)
      else setSelected(selected <= 0 ? last : selected - 1)
    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault()
      if (shown && selected >= 0) add([suggestions[selected].site])
      else if (typed && !problem) add(parsed)
    } else if (e.key === 'Escape') {
      e.stopPropagation() // closes only the list or the box, not Settings
      if (shown) setOpen(false)
      else close()
    }
  }

  return (
    <SettingRow
      className="tags-row"
      label={t('Sites')}
      synced
      sub
      off={disabled}
      desc={t('Links to these sites get a card.')}
      about={t('A site’s subdomains count too (x.com covers m.x.com).')}
    >
      <span className={disabled ? 'tags-setting off' : 'tags-setting'}>
        <span className="pick-tags">
          {sites.map((site) => {
            const last = sites.length === 1
            return (
              <span key={site} className="pick-tag" title={site}>
                <span>{site}</span>
                <button
                  type="button"
                  disabled={disabled || last}
                  aria-label={t('Remove {name}', { name: site })}
                  title={last ? t('The only site in the list') : t('Remove')}
                  onClick={() => onChange(sites.filter((other) => other !== site))}
                >
                  <X size={12} />
                </button>
              </span>
            )
          })}
          {adding && !disabled ? (
            <input
              className="pick-tag pick-tag-field"
              value={text}
              autoFocus
              placeholder={t('Site, e.g. reddit.com')}
              aria-label={t('Add a site')}
              autoComplete="off"
              role="combobox"
              aria-expanded={shown}
              onChange={(e) => {
                setText(e.target.value.replace(/\s*[\r\n]+\s*/g, ', ')) // pasted lines
                setOpen(true)
                setSelected(-1)
              }}
              onFocus={() => setOpen(true)}
              onKeyDown={onKey}
              onBlur={() => (text.trim() ? setOpen(false) : close())}
            />
          ) : (
            <button type="button" className="pick-tag pick-tag-add" disabled={disabled} onClick={() => setAdding(true)}>
              <Plus size={13} />
              {t('Add')}
            </button>
          )}
        </span>
        {shown && (
          <span ref={list} className="slash-menu sites-list" role="listbox">
            {suggestions.map(({ site, links }, i) => (
              <button
                key={site}
                type="button"
                role="option"
                aria-selected={i === selected}
                className={i === selected ? 'selected' : undefined}
                // Before the box loses focus, which closes the list
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => add([site])}
              >
                <span>{site}</span>
                <span className="sites-list-count">{plural(links, '{n} link', '{n} links')}</span>
              </button>
            ))}
          </span>
        )}
        {typed && !(problem && shown) && (
          <span className="tags-setting-hint">
            {problem ? <ErrorLine>{problem}</ErrorLine> : t('Enter adds “{name}”', { name: parsed.filter((site) => !covered(site)).join(', ') })}
          </span>
        )}
      </span>
    </SettingRow>
  )
}
