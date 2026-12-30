import { useEffect, useState } from 'react'
import { ICON_SIZES } from './appIcons'
import AppRuleLine, { AppIcon, appColor, useDeleteMenu } from './AppRuleLine'
import { IDEAL, LEAST, aimHighest, forgetGame, gameName, onScale, readGameIcons, resultOf, resultWords, saveCoach, useCoach, useCoachGames } from './coach'
import type { CoachGame } from './coachGames'
import { dayLabel } from './dates'
import GameSessions from './GameSessionsWindow'
import type { Held } from './gameSessions'
import RecommendedSettings from './GameSettingsWindow'
import KnownGames from './KnownGames'
import { heldName } from './SessionGraph'
import { SettingRow } from './SettingsCard'
import ShortcutRow from './ShortcutRow'
import { t } from './i18n'

// Settings → Performance overlay → Coach (PC, coach.ts; mockup .claude/mockups/performance-coach.html,
// round 3, bar: round 2, B): on or off, the two numbers for all games, its shortcut, then a line per
// game played, which opens what to do and what that game aims for.
export default function CoachSettings() {
  const settings = useCoach()
  return (
    <>
      <h4 className="settings-card-sub">{t('Coach')}</h4>
      <SettingRow
        label={t('Game coach')}
        desc={t('What to change in a game’s settings.')}
        about={t('A box under the line. In a new game it opens by itself, until the game is balanced or you close it. “Balanced”: enough frames per second, no regular stutters, and the graphics card well used. Needs an NVIDIA card.')}
      >
        <input type="checkbox" checked={settings.on} onChange={(e) => saveCoach({ on: e.target.checked })} />
      </SettingRow>
      <fieldset className="settings-part" disabled={!settings.on}>
        <SettingRow sub label={t('At least')} desc={t('Under it: too slow.')}>
          <select value={settings.least} onChange={(e) => saveCoach({ least: Number(e.target.value) })}>
            {LEAST.map((least) => (
              <option key={least} value={least}>{t('{n} FPS', { n: least })}</option>
            ))}
          </select>
        </SettingRow>
        <SettingRow sub label={t('Ideally')} desc={t('Over it, better graphics are worth it.')}>
          <select value={settings.ideal} onChange={(e) => saveCoach({ ideal: Number(e.target.value) })}>
            {IDEAL.filter((ideal) => ideal > settings.least).map((ideal) => (
              <option key={ideal} value={ideal}>{t('{n} FPS', { n: ideal })}</option>
            ))}
          </select>
        </SettingRow>
        <ShortcutRow sub id="gameCoach" label={t('Open or close it')} desc={t('In the game.')} />
      </fieldset>
      {/* Works without the coach too */}
      <KnownGames />
      <fieldset className="settings-part" disabled={!settings.on}>
        <h4 className="settings-card-sub">{t('Your games')}</h4>
        <CoachGames />
      </fieldset>
    </>
  )
}

function CoachGames() {
  const games = useCoachGames()
  const [open, setOpen] = useState<string | null>(null) // the game whose settings show
  const { onMenu, deleteMenu } = useDeleteMenu(forgetGame)
  useEffect(() => void readGameIcons().catch(console.error), [])
  if (!games.length) return <p className="app-rule-empty">{t('Each game you play with the overlay shows up here.')}</p>
  return (
    <>
      {games.map((game, index) => (
        <GameLine
          key={game.exe}
          game={game}
          open={open === game.exe}
          onOpen={() => setOpen(open === game.exe ? null : game.exe)}
          onMenu={onMenu(game.exe)}
          color={appColor(index)}
        />
      ))}
      {deleteMenu}
    </>
  )
}

function GameLine({ game, open, onOpen, onMenu, color }: { game: CoachGame; open: boolean; onOpen: () => void; onMenu: (e: React.MouseEvent) => void; color: string }) {
  const name = gameName(game)
  const result = resultOf(game)
  const [state, todo] = (result && resultWords(result)) ?? [t('Not known yet'), t('Play it for a few minutes.')]
  const { shown } = result ?? {}
  const facts: [string, string][] = [[t('What to do'), todo]]
  if (result) facts.push([t('Limited by'), heldName(result.held as Held) ?? '–'])
  if (game.played) facts.push([t('Last played'), dayLabel(game.played)])
  return (
    <AppRuleLine
      icon={<AppIcon app={{ name, icons: game.icons ?? {} }} size={ICON_SIZES.list} letter />}
      name={name}
      detail={shown === undefined ? (game.result ? t('Its goal has changed') : t('Played too little')) : result?.held === 'fps' ? t('{n} FPS, at your limit', { n: shown }) : t('{n} FPS', { n: shown })}
      side={
        <span className="coach-state">
          {state}
          {result && <span className="coach-scale" aria-hidden="true"><i style={{ left: `${onScale(result)}%` }} /></span>}
        </span>
      }
      open={open}
      onOpen={onOpen}
      onMenu={onMenu}
      color={color}
    >
      <dl className="coach-facts">
        {facts.map(([fact, text]) => (
          <div key={fact}>
            <dt>{fact}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
      <SettingRow
        sub
        label={t('What matters most')}
        desc={game.highest ? t('As many frames as possible, whatever the two numbers above.') : t('The best graphics that still run between the two numbers above.')}
      >
        <select value={game.highest ? 'highest' : 'looks'} onChange={(e) => aimHighest(game.exe, e.target.value === 'highest')}>
          <option value="looks">{t('Looks and FPS')}</option>
          <option value="highest">{t('Highest FPS')}</option>
        </select>
      </SettingRow>
      <RecommendedSettings game={game} color={color} />
      <GameSessions game={game} color={color} />
    </AppRuleLine>
  )
}
