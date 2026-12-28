import { useEffect, useState } from 'react'
import { ICON_SIZES } from './appIcons'
import { AppIcon, appColor } from './AppRuleLine'
import PickWindow from './PickWindow'
import { t } from './i18n'
import { matchingApps, type OpenApp } from './openApps'

// Pick one of the apps running now (mockup .claude/mockups/add-app-window.html, option B): those with
// a window, then those in the background. onFile: choose a program's file. played: games you've played,
// first (the games never recorded: RecordingSettings.tsx, mockup recording-exclude.html, round 2).
export default function AddAppWindow({ title = t('Add an app'), played = [], read, onPick, onFile, onClose }: {
  title?: string
  played?: OpenApp[]
  read: () => Promise<OpenApp[]>
  onPick: (app: OpenApp) => void
  onFile: () => void
  onClose: () => void
}) {
  const [apps, setApps] = useState<OpenApp[] | null>(null) // null: not read yet

  useEffect(() => {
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

  const itemOf = (app: OpenApp, index: number) => ({
    key: `${app.exe}\n${app.name}`,
    icon: <span className="add-app-icon" style={{ '--app-color': appColor(index) } as React.CSSProperties}><AppIcon app={app} size={ICON_SIZES.list} letter /></span>,
    name: app.name,
    detail: app.title || app.exe,
    title: `${app.name}\n${app.title || app.exe}`,
    onPick: () => onPick(app),
  })

  return (
    <PickWindow
      title={title}
      placeholder={t('Search apps')}
      itemsFor={(query) => {
        if (!apps) return null
        const found = matchingApps(apps, query)
        return [
          { name: t('Games you’ve played'), items: matchingApps(played, query).map(itemOf) },
          { name: t('Open now'), items: found.filter((app) => !app.background).map(itemOf) },
          { name: t('In the background'), items: found.filter((app) => app.background).map(itemOf) },
        ]
      }}
      loading={t('Looking for running apps…')}
      none={t('No other app is running')}
      noMatch={t('No app matches')}
      foot={
        <>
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
        </>
      }
      onClose={onClose}
    />
  )
}
