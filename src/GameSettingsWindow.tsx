import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronLeft, ChevronsDown, ChevronsUp, ChevronUp } from 'lucide-react'
import { createPortal } from 'react-dom'
import { ICON_SIZES, type Icons } from './appIcons'
import { AppIcon } from './AppRuleLine'
import CloseButton from './CloseButton'
import { gameName } from './coach'
import type { CoachGame } from './coachGames'
import { clockTime, nearDay, shortDate } from './dates'
import { ErrorLine } from './ErrorBox'
import { bestOf, canSet, detailsOf, differs, FILES, isSetTo, readFile, setInFile, settingsIn, stepTo, type Current, type GameDetails, type GameFile, type Refused } from './gameFiles'
import { isChange, profilesOf, settingsFor, settingsOf, setupFor, tipText, tipTitle, type GameAbout, type GameNote, type GameSetting, type GameSettings, type GameSetup, type GameTip, type SettingsFps } from './gameSettings'
import { lowerFirst, percentText, plural, t } from './i18n'
import InfoTip from './InfoTip'
import { openLink } from './links'
import { aboutLabel, SettingRow } from './SettingsCard'
import { FillSwitch } from './tabLines'
import Window from './Window'

// What to choose in a game's own settings (PC; user, 2026-12-29, mockup .claude/mockups/game-settings.html,
// B), from savemyframes.com (gameSettings.ts): a row under the game in Settings → Performance overlay → Your
// games, only when it's one of the site's, which opens a window: every setting, in the order of the game's menu.
// What yours is set to stands beside it when SyncR can read the game's file (gameFiles.ts; 2026-12-30, mockup
// game-settings-now.html), else what the highest settings have. Yours and the recommended one are the cells of a
// table (mockup game-settings-arrows.html): a click sets the game to that one straight away, the blue one is in use.
// What a setting does is in an ⓘ after its name, on the line under the mouse (mockup game-settings-values.html, 3B).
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
export function SettingsContent({ name, icons, color, settings, tips, about, file: first, onBack, onClose }: Shown) {
  const { file, problem, set } = useGameFile(settings.id, first)
  const now = file && settingsIn(settings.id, file)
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
          <b>{now ? differText(settings.id, rows, now.current) : t('Set {highest}, then change {n} of {all}', { highest: settings.base, n: rows.filter(isChange).length, all: rows.length })}</b>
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
            now={now}
            onSet={file?.open ? undefined : set}
            dot={hasDot(row, index)}
            about={about.get(row.name)}
            tip={rows.findIndex(({ name }) => name === row.name) === index ? tips.find(([about]) => about === row.name) : undefined}
          />
        ))}
        <p>
          <button type="button" className="text-link" onClick={() => openLink(`https://savemyframes.com/${settings.page}`)}>
            {t('By SaveMyFrames.com')}
          </button>
        </p>
      </div>
      <Foot game={settings.id} rows={rows} file={file} now={now} problem={problem} onSet={set} />
    </>
  )
}

// The game's file, read again every 2 s and when you come back to SyncR (changed in the game, the game closed), and
// changed. One at a time: a click right after another one starts from what that one wrote.
function useGameFile(game: string, first: GameFile | null) {
  const [file, setFile] = useState(first)
  const [problem, setProblem] = useState<Refused | 'failed' | null>(null)
  const latest = useRef(first)
  const last = useRef<Promise<unknown>>(Promise.resolve())
  const keep = (read: GameFile | null) => {
    if (!read || JSON.stringify(read) === JSON.stringify(latest.current)) return
    latest.current = read
    setFile(read)
  }

  useEffect(() => {
    if (!FILES[game]) return
    let works = !!latest.current
    let looking = false // one at a time: a slow folder would make a line of them, and a click waits behind it
    const look = () => {
      if (looking) return
      looking = true
      last.current = last.current.then(async () => {
        const read = await readFile(game)
        looking = false
        works = !!read // it can't be read: only tried again when you come back, what was read before stays
        keep(read)
      })
    }
    const timer = setInterval(() => works && !document.hidden && look(), 2000)
    window.addEventListener('focus', look)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', look)
    }
  }, [game])

  const set = (wanted: Record<string, string | null>) => {
    last.current = last.current.then(async () => {
      if (!latest.current) return
      try {
        const { file, refused } = await setInFile(game, latest.current, wanted)
        keep(file)
        setProblem(refused)
      } catch (error) {
        console.error('Changing a game’s settings:', error)
        setProblem('failed')
      }
    })
  }
  return { file, problem, set }
}

interface FootProps {
  game: string
  rows: GameSetting[]
  file: GameFile | null
  now: ReturnType<typeof settingsIn> | null
  problem: Refused | 'failed' | null
  onSet: (wanted: Record<string, string | null>) => void
}

// All of them at once, and the backup
function Foot({ game, rows, file, now, problem, onSet }: FootProps) {
  if (!file || !now) return <div className="game-settings-foot">{FILES[game] ? t('This game’s settings aren’t on this PC') : t('SyncR can’t read this game’s settings yet')}</div>
  if (FILES[game].menuOnly) {
    return (
      <div className="game-settings-foot with-current">
        <span>
          {t('Change them in the game’s own menu')}
          <small>{t('From here, the game would put its own back')}</small>
        </span>
      </div>
    )
  }
  const { used, current } = now
  const changed = Object.keys(used).filter((name) => used[name] !== current[name])
  const best = rows.flatMap((row) => {
    const to = row.note === 'taste' ? undefined : bestOf(game, row)
    return to ? [{ row, to }] : []
  })
  const toSet = best.filter(({ row }) => differs(game, row, used[row.name]))
  const steps = best.filter(({ row }) => differs(game, row, current[row.name])).map(({ row, to }) => stepTo(game, row.name, current[row.name], to))
  const [lower, higher] = [-1, 1].map((step) => steps.filter((one) => Math.sign(one) === step).length)
  const day = file.saved && nearDay(file.saved)
  const backup = file.saved
    ? t('Backup made {when}', { when: day ? `${lowerFirst(day)}, ${clockTime(file.saved)}` : shortDate(file.saved) })
    : t('A backup is made before the first change')
  const problems = {
    open: '', // the game runs, which is said already
    changed: t('The game changed its file meanwhile. Try again.'),
    readonly: t('Not changed: its settings file is read-only'),
    failed: t('Couldn’t change its settings file'),
  }
  return (
    <div className="game-settings-foot with-current">
      {file.open ? (
        <span>
          {t('Close the game to change its settings')}
          <small>{t('The game would write its own over them')}</small>
        </span>
      ) : (
        <span>
          {problem && problems[problem] ? (
            <ErrorLine>{problems[problem]}</ErrorLine>
          ) : changed.length > 0 ? (
            plural(changed.length, '{n} changed|setting', '{n} changed|settings')
          ) : (
            lower + higher > 0 && (
              <>
                {t('Recommended:')}
                {lower > 0 && <> <Step by={-1} /> {t('{n} lower', { n: lower })}</>}
                {higher > 0 && <> <Step by={1} /> {t('{n} higher', { n: higher })}</>}
              </>
            )
          )}
          <small>{backup}</small>
        </span>
      )}
      <button type="button" className="setting-button" disabled={file.open || !changed.length} onClick={() => onSet(Object.fromEntries(changed.map((name) => [name, null])))}>
        {t('All current')}
      </button>
      <button type="button" className="setting-button" disabled={file.open || !toSet.length} onClick={() => onSet(Object.fromEntries(toSet.map(({ row, to }) => [row.name, to])))}>
        {t('All recommended')}
      </button>
    </div>
  )
}

// "10 of 12 differ": of those SyncR can read. A matter of taste isn't counted.
function differText(game: string, rows: GameSetting[], now: Current) {
  const read = rows.filter(({ name }) => now[name] !== undefined)
  const n = read.filter((row) => row.note !== 'taste' && differs(game, row, now[row.name])).length
  return n || read.length < rows.length ? plural(n, '{n} of {all} differs', '{n} of {all} differ', { all: read.length }) : t('All as recommended')
}

interface LineProps {
  game: string
  setting: GameSetting
  now: ReturnType<typeof settingsIn> | null // null: not known, its highest settings stand there instead
  onSet?: (wanted: Record<string, string | null>) => void // none: the game runs
  dot: boolean
  about?: GameAbout
  tip?: GameTip
}

function SettingLine({ game, setting, now, onSet, dot, about, tip }: LineProps) {
  const { name, from, to, note } = setting
  const lastWord = name.lastIndexOf(' ') + 1
  const [current, used] = [now?.current[name], now?.used[name]]
  const toChange = !now ? isChange(setting) : current === undefined ? to.length > 0 : differs(game, setting, current)
  // Changed for the other profile: it stays changeable here
  const buttons = current !== undefined && (toChange || used !== current) && to.some(({ text }) => canSet(game, name, text))
  const value = (text: string, set: string | null, on: boolean) => (
    <Value on={on} step={set === null || current === undefined ? 0 : stepTo(game, name, current, text)} onClick={onSet && (() => onSet({ [name]: set }))}>
      {text}
    </Value>
  )
  return (
    <div className="game-setting">
      <div>
        <span className="game-setting-name">
          {name.slice(0, lastWord)}
          {/* Never alone on a second line */}
          <span className="game-setting-end">
            {name.slice(lastWord)}
            {dot && <i title={t('Not the same in Quality and Performance')} />}
            {about && <InfoTip label={aboutLabel(name)}>{tipText(about)}</InfoTip>}
          </span>
        </span>
        {buttons && used !== undefined && used !== current && !to.some(({ text }) => isSetTo(used, text)) && <small>{t('Set to {value} now', { value: used })}</small>}
        {tip && <small className="tip">{tipText(tip)}</small>}
        {note && to.length > 0 && <small>{noteText(note)}</small>}
      </div>
      {!now ? (
        <span className="dim">{toChange && (from || '–')}</span>
      ) : current === undefined ? (
        <span className="dim" title={t('SyncR can’t read this one')}>–</span>
      ) : buttons ? (
        value(current, null, used === current)
      ) : (
        <span className={toChange ? undefined : 'dim'}>{current}</span>
      )}
      {toChange || buttons ? (
        <span className={buttons ? 'game-values' : undefined} title={now && !buttons && !FILES[game]?.menuOnly ? t('Only in the game’s own menu') : undefined}>
          {to.map(({ text, tested }, index) => (
            <span key={text}>
              {index > 0 && !buttons && <span className="other"> {t('or|choice')} </span>}
              {buttons && canSet(game, name, text) && !isSetTo(current, text) ? value(text, text, isSetTo(used, text)) : tested ? <b>{text}</b> : <span className="other">{text}</span>}
            </span>
          ))}
        </span>
      ) : (
        <span className="dim">{to.map(({ text }) => text).join(` ${t('or|choice')} `) || t('Your choice')}</span>
      )}
    </div>
  )
}

// One of the two values: in use when blue. The word alone is centered, its arrow hangs beside it.
function Value({ on, step, onClick, children }: { on: boolean; step: number; onClick?: () => void; children: string }) {
  const title = step < 0 ? t('Lower than your current one') : step > 0 ? t('Higher than your current one: fewer frames') : undefined
  return (
    <button type="button" className={on ? 'game-value on' : 'game-value'} aria-pressed={on} title={title} disabled={!onClick} onClick={onClick}>
      <span>
        {children}
        {step !== 0 && <Step by={step} />}
      </span>
    </button>
  )
}

// Lower or higher, doubled from two steps
function Step({ by }: { by: number }) {
  const Icon = by < 0 ? (by < -1 ? ChevronsDown : ChevronDown) : by > 1 ? ChevronsUp : ChevronUp
  return <Icon size={14} className={by < 0 ? 'lower' : 'higher'} />
}

const noteText = (note: GameNote) =>
  ({
    taste: t('A matter of taste'),
    broken: t('May not work well in the game'),
    memory: t('Uses less GPU memory'),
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
