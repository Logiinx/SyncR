import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { ICON_SIZES } from './appIcons'
import { AppIcon, appColor } from './AppRuleLine'
import { useCoachGames } from './coach'
import { detailsOf, type GameDetails } from './gameFiles'
import { findGame, KNOWN_GAMES, loadList, matchingGames, profilesOf, settingsOf, type GameSettings } from './gameSettings'
import { fpsText, howText, profileName, SettingsContent, windowLabel, WINDOW_CLASS } from './GameSettingsWindow'
import { percentText, t } from './i18n'
import PickWindow from './PickWindow'
import { SettingRow } from './SettingsCard'

// All the games whose settings are known (gameSettings.ts), played or not (PC; user, 2026-12-29, mockup
// .claude/mockups/game-settings-browse.html, 1B 2A 3A): a row over Your games, which opens a list with a search
// box. A game's settings take the list's place in the same window.
export default function KnownGames() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <SettingRow label={t('Known optimized games')} desc={t('{n} games and what to choose in their menu.', { n: KNOWN_GAMES })}>
        <button type="button" className="setting-button" onClick={() => setOpen(true)}>
          {t('Show')}
        </button>
      </SettingRow>
      {open && createPortal(<GamesWindow onClose={() => setOpen(false)} />, document.body)}
    </>
  )
}

function GamesWindow({ onClose }: { onClose: () => void }) {
  const [games, setGames] = useState<GameSettings[] | null>(null) // null: not loaded yet
  const [picked, setPicked] = useState<GameDetails | null>(null)
  const played = useCoachGames()
  useEffect(() => {
    loadList()
      .then((list) => setGames(list.toSorted((a, b) => a.name.localeCompare(b.name))))
      .catch((error) => console.error('Known games:', error))
  }, [])

  // The icon of one you've played, else its letter
  const iconsOf = (settings: GameSettings) => played.find(({ exe, name }) => findGame([settings], exe, name))?.icons
  const colorOf = (settings: GameSettings) => appColor(games?.indexOf(settings) ?? 0)
  const pick = (settings: GameSettings) => detailsOf(settings).then(setPicked).catch((error) => console.error('Settings of a game:', error))

  const itemOf = (settings: GameSettings) => {
    const { name, setups } = settings
    const { profiles, rays } = profilesOf(settings)
    const fps = setups[0].fps
    return {
      key: settings.id,
      icon: <span className="add-app-icon" style={{ '--app-color': colorOf(settings) } as React.CSSProperties}><AppIcon app={{ name, icons: iconsOf(settings) ?? {} }} size={ICON_SIZES.list} letter /></span>,
      name,
      detail: [t('{n} settings', { n: settingsOf(settings, 0).length }), profiles.length > 1 && profiles.map(profileName).join(' / '), rays.length > 1 && t('Ray tracing'), settings.like && t('from Elden Ring')].filter(Boolean).join(' · '),
      title: [name, fps && [fpsText(fps), fps.about && howText(fps.about)].filter(Boolean).join(', '), fps && t('On the test PC, not yours')].filter(Boolean).join('\n'),
      side: fps?.gain !== undefined && <span className="gain">+{percentText(fps.gain)}</span>,
      onPick: () => void pick(settings),
    }
  }

  return (
    <PickWindow
      title={t('Known optimized games')}
      className="known-games"
      placeholder={t('Search {n} games', { n: KNOWN_GAMES })}
      itemsFor={(query) => games && [{ name: '', items: matchingGames(games, query).map(itemOf) }]}
      none={t('No games found')}
      noMatch={t('No games found')}
      inside={picked && {
        label: windowLabel(picked.settings.name),
        className: WINDOW_CLASS,
        content: <SettingsContent {...picked} name={picked.settings.name} icons={iconsOf(picked.settings)} color={colorOf(picked.settings)} onBack={() => setPicked(null)} onClose={onClose} />,
        onBack: () => setPicked(null),
      }}
      onClose={onClose}
    />
  )
}
