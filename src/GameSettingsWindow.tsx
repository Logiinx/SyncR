import { useEffect, useState } from 'react'
import { ChevronLeft } from 'lucide-react'
import { createPortal } from 'react-dom'
import { ICON_SIZES, type Icons } from './appIcons'
import { AppIcon } from './AppRuleLine'
import CloseButton from './CloseButton'
import { gameName, type CoachGame } from './coach'
import { isChange, profilesOf, settingsFor, settingsOf, setupFor, tipsFor, tipText, tipTitle, type GameNote, type GameSetting, type GameSettings, type GameSetup, type GameTip, type SettingsFps } from './gameSettings'
import { percentText, t } from './i18n'
import { openLink } from './links'
import { SettingRow } from './SettingsCard'
import { FillSwitch } from './tabLines'
import Window from './Window'

// What to choose in a game's own settings (PC; user, 2026-12-29, mockup .claude/mockups/game-settings.html,
// B), from savemyframes.com (gameSettings.ts): a row under the game in Settings → Performance overlay → Your
// games, only when it's one of the site's, which opens a window: every setting, in the order of the game's menu.
// All the site's games, played or not: KnownGames.tsx.

export default function RecommendedSettings({ game, color }: { game: CoachGame; color: string }) {
  const [found, setFound] = useState<{ settings: GameSettings; tips: GameTip[] }>()
  const [open, setOpen] = useState(false)
  useEffect(() => {
    let gone = false
    const find = async () => {
      const settings = await settingsFor(game.exe, game.name)
      const tips = settings && (await tipsFor(settings.id))
      if (!gone) setFound(settings && tips && { settings, tips })
    }
    find().catch((error) => console.error('Settings of a game:', error))
    return () => {
      gone = true
    }
  }, [game.exe, game.name])

  if (!found) return null
  return (
    <>
      <SettingRow
        sub
        label={t('Recommended settings')}
        desc={t('What to choose in the game’s own menu.')}
        about={t('Tested by SaveMyFrames.com, for more frames with little change to the looks. The list is inside SyncR: nothing is asked from the site.')}
      >
        <button type="button" className="setting-button" onClick={() => setOpen(true)}>
          {t('Show')}
        </button>
      </SettingRow>
      {/* Out of Settings' page, like the other windows over it (AddAppRow.tsx) */}
      {open && createPortal(<SettingsWindow name={gameName(game)} icons={game.icons} color={color} {...found} onClose={() => setOpen(false)} />, document.body)}
    </>
  )
}

export const profileName = (profile: GameSetup['profile']) =>
  ({ optimized: t('Optimized'), quality: t('Quality'), performance: t('Performance'), competitive: t('Competitive') })[profile]
const rayName = (ray: GameSetup['ray']) => ({ off: t('Ray tracing off'), on: t('On|ray tracing'), pt: t('Path tracing') })[ray]

interface Shown {
  name: string
  icons?: Icons
  color: string
  settings: GameSettings
  tips: GameTip[]
  onBack?: () => void // to the list of all the games
  onClose: () => void
}

export const windowLabel = (name: string) => t('Recommended settings for {name}', { name })
export const WINDOW_CLASS = 'dialog game-settings' // i18n-ok

const SettingsWindow = (shown: Shown) => <Window className={WINDOW_CLASS} label={windowLabel(shown.name)} onClose={shown.onClose}><SettingsContent {...shown} /></Window>

// What the window has in it
export function SettingsContent({ name, icons, color, settings, tips, onBack, onClose }: Shown) {
  const [picked, setPicked] = useState({ profile: settings.setups[0].profile, ray: settings.setups[0].ray })
  const { profiles, rays } = profilesOf(settings)
  const setup = setupFor(settings, picked.profile, picked.ray)
  const rows = settingsOf(settings, setup)
  // The other profile's, for the dots. With ray tracing on, the site has one list for both.
  const others = profiles.filter((profile) => profile !== picked.profile).map((profile) => settingsOf(settings, setupFor(settings, profile, picked.ray)))
  const differs = (row: GameSetting, index: number) => others.some((other) => JSON.stringify(other[index].to) !== JSON.stringify(row.to))
  const same = !rows.some(differs)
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
      <div className="game-settings-list">
        <TestPc fps={settings.setups[setup].fps} />
        {tips.map((tip) => tipTitle(tip) && (
          <div key={tipTitle(tip)} className="game-settings-tip">
            {tipTitle(tip)}
            <small>{tipText(tip)}</small>
          </div>
        ))}
        <div className="game-settings-head">
          <b>{t('Set {highest}, then change {n} of {all}', { highest: settings.base, n: rows.filter(isChange).length, all: rows.length })}</b>
          <span>{t('Setting')}</span>
          <span>{t('Highest|setting')}</span>
          <span>{t('Choose|setting')}</span>
        </div>
        {rows.map((row, index) => (
          // Two of a game's settings can have the same name: the tip goes under the first
          <SettingLine
            key={`${row.name} ${rows.slice(0, index).filter(({ name }) => name === row.name).length}`}
            setting={row}
            dot={differs(row, index)}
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

function SettingLine({ setting, dot, tip }: { setting: GameSetting; dot: boolean; tip?: GameTip }) {
  const { name, from, to, note } = setting
  const changed = isChange(setting)
  return (
    <div className="game-setting">
      <span>
        {name}
        {dot && <i title={t('Not the same in Quality and Performance')} />}
      </span>
      <span className="dim">{changed && (from || '–')}</span>
      {changed ? (
        <span>
          {to.map(({ text, tested }, index) => (
            <span key={text}>
              {index > 0 && <span className="other"> {t('or|choice')} </span>}
              {tested ? <b>{text}</b> : <span className="other">{text}</span>}
            </span>
          ))}
        </span>
      ) : (
        <span className="dim">{to[0]?.text ?? t('Your choice')}</span>
      )}
      {tip && <small className="tip">{tipText(tip)}</small>}
      {note && to.length > 0 && <small>{noteText(note)}</small>}
    </div>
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
