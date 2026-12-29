import { useEffect, useState } from 'react'
import { ChevronLeft } from 'lucide-react'
import { createPortal } from 'react-dom'
import { ICON_SIZES, type Icons } from './appIcons'
import { AppIcon } from './AppRuleLine'
import CloseButton from './CloseButton'
import { gameName, type CoachGame } from './coach'
import { detailsOf, differs, readCurrent, stepTo, type Current, type GameDetails } from './gameFiles'
import { isChange, profilesOf, settingsFor, settingsOf, setupFor, tipText, tipTitle, type GameNote, type GameSetting, type GameSettings, type GameSetup, type GameTip, type SettingsFps } from './gameSettings'
import { percentText, plural, t } from './i18n'
import { openLink } from './links'
import { SettingRow } from './SettingsCard'
import { FillSwitch } from './tabLines'
import Window from './Window'

// What to choose in a game's own settings (PC; user, 2026-12-29, mockup .claude/mockups/game-settings.html,
// B), from savemyframes.com (gameSettings.ts): a row under the game in Settings → Performance overlay → Your
// games, only when it's one of the site's, which opens a window: every setting, in the order of the game's menu.
// What yours is set to now stands beside it when SyncR can read the game's file (gameFiles.ts; 2026-12-30,
// mockup game-settings-now.html), else what the highest settings have.
// All the site's games, played or not: KnownGames.tsx.

export default function RecommendedSettings({ game, color }: { game: CoachGame; color: string }) {
  const [found, setFound] = useState<GameSettings>()
  const [open, setOpen] = useState<GameDetails | null>(null)
  useEffect(() => {
    let gone = false
    settingsFor(game.exe, game.name)
      .then((settings) => !gone && setFound(settings))
      .catch((error) => console.error('Settings of a game:', error))
    return () => {
      gone = true
    }
  }, [game.exe, game.name])

  if (!found) return null
  const show = () => detailsOf(found).then(setOpen).catch((error) => console.error('Settings of a game:', error))
  return (
    <>
      <SettingRow
        sub
        label={t('Recommended settings')}
        desc={t('What to choose in the game’s own menu.')}
        about={
          found.like
            ? t('Elden Ring’s settings from SaveMyFrames.com, not tested in this game. The list is inside SyncR: nothing is asked from the site.')
            : t('Tested by SaveMyFrames.com, for more frames with little change to the looks. The list is inside SyncR: nothing is asked from the site.')
        }
      >
        <button type="button" className="setting-button" onClick={() => void show()}>
          {t('Show')}
        </button>
      </SettingRow>
      {/* Out of Settings' page, like the other windows over it (AddAppRow.tsx) */}
      {open && createPortal(<SettingsWindow name={gameName(game)} icons={game.icons} color={color} {...open} onClose={() => setOpen(null)} />, document.body)}
    </>
  )
}

export const profileName = (profile: GameSetup['profile']) =>
  ({ optimized: t('Optimized'), quality: t('Quality'), performance: t('Performance'), competitive: t('Competitive') })[profile]
const rayName = (ray: GameSetup['ray']) => ({ off: t('Ray tracing off'), on: t('On|ray tracing'), pt: t('Path tracing') })[ray]

interface Shown extends GameDetails {
  name: string
  icons?: Icons
  color: string
  onBack?: () => void // to the list of all the games
  onClose: () => void
}

export const windowLabel = (name: string) => t('Recommended settings for {name}', { name })
export const WINDOW_CLASS = 'dialog game-settings' // i18n-ok

const SettingsWindow = (shown: Shown) => <Window className={WINDOW_CLASS} label={windowLabel(shown.name)} onClose={shown.onClose}><SettingsContent {...shown} /></Window>

// What the window has in it
export function SettingsContent({ name, icons, color, settings, tips, now: first, onBack, onClose }: Shown) {
  const [now, setNow] = useState(first)
  // Back from the game: maybe changed there. Not readable at that moment: what was read before stays.
  useEffect(() => {
    const look = () => void readCurrent(settings.id).then((read) => read && setNow(read))
    window.addEventListener('focus', look)
    return () => window.removeEventListener('focus', look)
  }, [settings.id])
  const [picked, setPicked] = useState({ profile: settings.setups[0].profile, ray: settings.setups[0].ray })
  const { profiles, rays } = profilesOf(settings)
  const setup = setupFor(settings, picked.profile, picked.ray)
  const rows = settingsOf(settings, setup)
  // The other profile's, for the dots. With ray tracing on, the site has one list for both.
  const others = profiles.filter((profile) => profile !== picked.profile).map((profile) => settingsOf(settings, setupFor(settings, profile, picked.ray)))
  const hasDot = (row: GameSetting, index: number) => others.some((other) => JSON.stringify(other[index].to) !== JSON.stringify(row.to))
  const same = !rows.some(hasDot)
  return (
    <>
      <div className="dialog-head" style={{ '--app-color': color } as React.CSSProperties}>
        {onBack && (
          <button type="button" className="icon-button" title={t('Back')} aria-label={t('Back')} onClick={onBack}>
            <ChevronLeft size={18} />
          </button>
        )}
        <AppIcon app={{ name, icons: icons ?? {} }} size={ICON_SIZES.list} letter />
        <h2 title={name}>{name}</h2>
        <CloseButton onClick={onClose} />
      </div>
      {(profiles.length > 1 || rays.length > 1) && (
        <div className="game-settings-switches">
          {profiles.length > 1 && (
            <FillSwitch
              className="game-settings-switch"
              label={t('Profile')}
              title={same ? t('The same settings with ray tracing on') : undefined}
              options={profiles.map((profile) => ({ value: profile, label: profileName(profile), disabled: same }))}
              value={picked.profile}
              onChange={(profile) => setPicked({ ...picked, profile })}
            />
          )}
          {rays.length > 1 && (
            <FillSwitch
              className="game-settings-switch"
              label={t('Ray tracing')}
              options={rays.map((ray) => ({ value: ray, label: rayName(ray) }))}
              value={picked.ray}
              onChange={(ray) => setPicked({ ...picked, ray })}
            />
          )}
        </div>
      )}
      <div className={now ? 'game-settings-list with-current' : 'game-settings-list'}>
        {settings.like ? (
          <div className="game-settings-pc">
            {t('Elden Ring’s settings, not tested in this game')}
            <small>{t('The two games have nearly the same ones. The frames you gain may differ.')}</small>
          </div>
        ) : (
          <TestPc fps={settings.setups[setup].fps} />
        )}
        {tips.map((tip) => tipTitle(tip) && (
          <div key={tipTitle(tip)} className="game-settings-tip">
            {tipTitle(tip)}
            <small>{tipText(tip)}</small>
          </div>
        ))}
        <div className="game-settings-head">
          <b>{now ? differText(settings.id, rows, now) : t('Set {highest}, then change {n} of {all}', { highest: settings.base, n: rows.filter(isChange).length, all: rows.length })}</b>
          <span>{t('Setting')}</span>
          <span>{now ? t('Current|setting') : t('Highest|setting')}</span>
          <span>{t('Recommended|setting')}</span>
        </div>
        {rows.map((row, index) => (
          // Two of a game's settings can have the same name: the tip goes under the first
          <SettingLine
            key={`${row.name} ${rows.slice(0, index).filter(({ name }) => name === row.name).length}`}
            game={settings.id}
            setting={row}
            current={now}
            dot={hasDot(row, index)}
            tip={rows.findIndex(({ name }) => name === row.name) === index ? tips.find(([about]) => about === row.name) : undefined}
          />
        ))}
        <p>
          <button type="button" className="text-link" onClick={() => openLink(`https://savemyframes.com/${settings.page}`)}>
            {t('By SaveMyFrames.com')}
          </button>
        </p>
      </div>
    </>
  )
}

// "10 of 12 differ": of those SyncR can read. A matter of taste isn't counted.
function differText(game: string, rows: GameSetting[], now: Current) {
  const read = rows.filter(({ name }) => now[name] !== undefined)
  const n = read.filter((row) => row.note !== 'taste' && differs(game, row, now[row.name])).length
  return n || read.length < rows.length ? plural(n, '{n} of {all} differs', '{n} of {all} differ', { all: read.length }) : t('All as recommended')
}

// current: what the game is set to now. null: not known, its highest settings stand there instead.
function SettingLine({ game, setting, current, dot, tip }: { game: string; setting: GameSetting; current: Current | null; dot: boolean; tip?: GameTip }) {
  const { name, from, to, note } = setting
  const now = current?.[name]
  const toChange = !current ? isChange(setting) : now === undefined ? to.length > 0 : differs(game, setting, now)
  return (
    <div className="game-setting">
      <span>
        {name}
        {dot && <i title={t('Not the same in Quality and Performance')} />}
      </span>
      {!current ? (
        <span className="dim">{toChange && (from || '–')}</span>
      ) : now === undefined ? (
        <span className="dim" title={t('SyncR can’t read this one')}>–</span>
      ) : (
        <span className={toChange ? undefined : 'dim'}>{now}</span>
      )}
      {toChange ? (
        <span>
          {to.map(({ text, tested }, index) => (
            <span key={text}>
              {index > 0 && <span className="other"> {t('or|choice')} </span>}
              {tested ? <b>{text}</b> : <span className="other">{text}</span>}
              {now !== undefined && <Step to={stepTo(game, name, now, text)} />}
            </span>
          ))}
        </span>
      ) : (
        <span className="dim">{to.map(({ text }) => text).join(` ${t('or|choice')} `) || t('Your choice')}</span>
      )}
      {tip && <small className="tip">{tipText(tip)}</small>}
      {note && to.length > 0 && <small>{noteText(note)}</small>}
    </div>
  )
}

function Step({ to }: { to: number }) {
  if (!to) return null
  return to < 0 ? (
    <span className="lower" title={t('Lower than your current one')}> ↓</span>
  ) : (
    <span className="higher" title={t('Higher than your current one: fewer frames')}> ↑</span>
  )
}

const noteText = (note: GameNote) =>
  ({
    taste: t('A matter of taste'),
    broken: t('May not work well in the game'),
    memory: t('Uses less graphics memory'),
    memory8: t('For a card with 8 GB'),
    memory8medium: t('Medium for a card with 8 GB'),
    memory8at1440: t('For a card with 8 GB, in 1440p'),
    memory8highWithRay: t('High for a card with 8 GB, in 1440p with ray tracing'),
    memory8noRay: t('For a card with 8 GB, without ray tracing'),
    memory12withRay: t('For a card with 12 GB, with ray tracing'),
  })[note]

export const fpsText = ({ from, to, orMore }: SettingsFps) => t('{n} FPS', { n: `${from === undefined ? '' : `${from} → `}${to}${orMore ? '+' : ''}` })
export const howText = (about: NonNullable<SettingsFps['about']>) =>
  ({ estimated: t('estimated'), separate: t('from two separate tests'), shared: t('one test for both profiles'), moment: t('at a single moment'), older: t('on an older version of the game') })[about]

// The frames per second on the site's PC, and which PC that was
function TestPc({ fps }: { fps: SettingsFps | null }) {
  if (!fps) return <div className="game-settings-pc"><small>{t('Frames per second not tested')}</small></div>
  const { gain, about } = fps
  const facts: [string, string | undefined][] = [
    [t('Graphics card'), fps.card],
    [t('Processor'), fps.processor],
    [t('Memory'), fps.memory],
    [t('Resolution'), fps.size],
    [t('Tested by'), fps.by],
  ]
  const how = about && howText(about)
  return (
    <div className="game-settings-pc">
      <b>{fpsText(fps)}</b>
      {gain !== undefined && <span className="gain">+{percentText(gain)}</span>}
      {how && <span className="how">{how}</span>}
      <small>{t('On the test PC, not yours')}</small>
      <dl>
        {facts.map(([fact, text]) => text && (
          <div key={fact}>
            <dt>{fact}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
