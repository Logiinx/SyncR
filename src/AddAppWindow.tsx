import { useEffect, useRef, useState } from 'react'
import { Search, X } from 'lucide-react'
import { ICON_SIZES } from './appIcons'
import { AppIcon } from './AppRuleLine'
import CloseButton from './CloseButton'
import { FormGroupTitle } from './FormParts'
import Spinner from './Spinner'
import Window from './Window'
import { t } from './i18n'
import { matchingApps, type OpenApp } from './openApps'

// Pick one of the apps running now (mockup .claude/mockups/add-app-window.html, option B): a search
// box, then those with a window and those in the background. A click adds the app and closes the
// window; once something is typed, Enter takes the first one. onFile: choose a program's file.
export default function AddAppWindow({ read, onPick, onFile, onClose }: {
  read: () => Promise<OpenApp[]>
  onPick: (app: OpenApp) => void
  onFile: () => void
  onClose: () => void
}) {
  const [apps, setApps] = useState<OpenApp[] | null>(null) // null: not read yet
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
    let gone = false
    read()
      .catch((error): OpenApp[] => {
        console.error(error)
        return []
      })
      .then((found) => !gone && setApps(found))
    return () => {
      gone = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on opening
  }, [])

  const found = matchingApps(apps ?? [], query)
  const groups = [
    { name: t('Open now'), apps: found.filter((app) => !app.background) },
    { name: t('In the background'), apps: found.filter((app) => app.background) },
  ].filter((group) => group.apps.length)
  const first = query.trim() ? groups[0]?.apps[0] : undefined // what Enter takes

  function pick(app: OpenApp) {
    onPick(app)
    onClose()
  }

  return (
    <Window
      className="dialog add-app"
      label={t('Add an app')}
      onClose={onClose}
      onKeyDown={(e) => e.stopPropagation()} // Escape would close Settings under it too
    >
      <div className="dialog-head">
        <h2>{t('Add an app')}</h2>
        <CloseButton onClick={onClose} />
      </div>
      <div className="game-search-bar">
        <Search size={15} />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && first) {
              e.preventDefault() // the press ends here, not on the button that gets the focus
              pick(first)
            }
            if (e.key !== 'Escape' || !query) return
            e.stopPropagation()
            setQuery('')
          }}
          placeholder={t('Search apps')}
          aria-label={t('Search apps')}
          spellCheck={false}
        />
        {query && (
          <button
            className="game-search-clear"
            title={t('Clear')}
            aria-label={t('Clear')}
            onClick={() => {
              setQuery('')
              inputRef.current?.focus()
            }}
          >
            <X size={15} />
          </button>
        )}
      </div>
      <div className="add-app-list">
        {!apps && (
          <p className="loading-line">
            <Spinner />
            {t('Looking for running apps…')}
          </p>
        )}
        {groups.map((group) => (
          <div key={group.name}>
            <FormGroupTitle>{group.name}</FormGroupTitle>
            {group.apps.map((app) => (
              <button
                key={`${app.exe}\n${app.name}`}
                className={`add-app-line${app === first ? ' first' : ''}`}
                title={`${app.name}\n${app.title || app.exe}`}
                onClick={() => pick(app)}
              >
                <AppIcon app={app} size={ICON_SIZES.list} letter />
                <span className="app-rule-who">
                  <span className="app-rule-name">{app.name}</span>
                  <span className="add-app-detail">{app.title || app.exe}</span>
                </span>
              </button>
            ))}
          </div>
        ))}
        {apps && !groups.length && <p>{query.trim() ? t('No app matches') : t('No other app is running')}</p>}
      </div>
      <div className="add-app-foot">
        <span>{t('Not running?')}</span>
        <button
          className="setting-button"
          onClick={() => {
            onClose()
            onFile()
          }}
        >
          {t('Choose a file…')}
        </button>
      </div>
    </Window>
  )
}
