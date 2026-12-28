import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Ban, RotateCcw } from 'lucide-react'
import { t } from './i18n'
import { ErrorLine } from './ErrorBox'
import { SettingRow } from './SettingsCard'
import {
  CORNERS, checkKeys, cornerName, defaultKeys, heldText, keysText, onKeysRefused, resetShortcut, retryTakenShortcuts, setShortcut, shortcutKeys, shortcutName, useChangedShortcuts,
  useTakenShortcuts, waitForKeys, type ShortcutId,
} from './shortcuts'

// A shortcut you can change (Settings → Shortcuts, Window Layout and Black screen, mockup rebind-shortcuts.html
// 1A): click its keys, press the new ones, saved at once. Refused ones say why under the name, and
// the box still waits.

// label: on its module's own page, where its name would say the page's title again. sub: under the
// setting it needs (SettingRow).
export default function ShortcutRow({ id, desc, about, label, sub }: { id: ShortcutId; desc?: string; about?: string; label?: string; sub?: boolean }) {
  return <Row ids={[id]} desc={desc} about={about} label={label} sub={sub} />
}

// The four corners in one row (mockup 2B): click the one to change, ↺ puts all four back
export function CornersRow({ about }: { about?: string }) {
  return <Row ids={CORNERS} desc={t('Again: the next screen.')} about={about} />
}

function Row({ ids, desc, about, label, sub }: { ids: ShortcutId[]; desc?: string; about?: string; label?: string; sub?: boolean }) {
  const all = useChangedShortcuts()
  const changed = ids.some((id) => all[id] !== undefined)
  const takenNow = useTakenShortcuts()
  const [waiting, setWaiting] = useState<ShortcutId | null>(null)
  const [held, setHeld] = useState('') // "Ctrl+Alt+" while only those are down
  const [refused, setRefused] = useState('')
  const controls = useRef<HTMLSpanElement>(null)
  const name = shortcutName(ids[0])
  const several = ids.length > 1
  useEffect(retryTakenShortcuts, [])

  useEffect(() => {
    if (!waiting) return
    const resume = waitForKeys()
    let chosen = false
    const stop = () => {
      setWaiting(null)
      setRefused('')
    }
    const showHeld = (e: KeyboardEvent) => {
      const down = heldText({ ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey })
      setHeld(down.length ? `${down.join('+')}+` : '')
    }
    const refuse = (why: string) => {
      setHeld('')
      setRefused(why)
    }
    const onDown = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopImmediatePropagation()
      if (['Control', 'Alt', 'Shift', 'AltGraph', 'Meta'].includes(e.key)) return showHeld(e) // i18n-ok
      if (e.repeat) return
      if (e.key === 'Escape') return stop()
      const answer = checkKeys(waiting, e)
      if ('refused' in answer) return refuse(answer.refused)
      chosen = true
      setShortcut(waiting, answer.keys)
      stop()
    }
    const onUp = (e: KeyboardEvent) => {
      e.preventDefault()
      showHeld(e)
    }
    const onPointer = (e: PointerEvent) => {
      if (!controls.current?.contains(e.target as Node)) stop()
    }
    const offRefused = onKeysRefused(() => refuse(t('Taken by another app')))
    window.addEventListener('keydown', onDown, true)
    window.addEventListener('keyup', onUp, true)
    window.addEventListener('pointerdown', onPointer, true)
    window.addEventListener('blur', stop)
    return () => {
      resume(chosen)
      offRefused()
      setHeld('')
      window.removeEventListener('keydown', onDown, true)
      window.removeEventListener('keyup', onUp, true)
      window.removeEventListener('pointerdown', onPointer, true)
      window.removeEventListener('blur', stop)
    }
  }, [waiting])

  // ↺ refused: its red line goes at the next click anywhere
  useEffect(() => {
    if (waiting || !refused) return
    const clear = () => setRefused('')
    window.addEventListener('pointerdown', clear, true)
    return () => window.removeEventListener('pointerdown', clear, true)
  }, [waiting, refused])

  // The icon clicked goes away: the cursor moves to the box, or Escape would no longer close Settings
  const focusBox = (id: ShortcutId) => controls.current?.querySelectorAll<HTMLButtonElement>('button.settings-key')[ids.indexOf(id)]?.focus()
  const turnOff = (id: ShortcutId) => {
    setShortcut(id, null)
    setWaiting(null)
    setRefused('')
    focusBox(id)
  }
  const reset = () => {
    setRefused(resetShortcut(...ids))
    focusBox(ids[0])
  }

  const text = (id: ShortcutId) => {
    const keys = shortcutKeys(id)
    return keys ? keysText(keys) : t('Off|shortcut')
  }
  const boxes = ids.map((id) => {
    const look = waiting === id ? ' waiting' : !shortcutKeys(id) ? ' none' : takenNow.includes(id) ? ' taken' : ''
    return (
      <button
        key={id}
        className={`settings-key${look}`}
        aria-label={`${several ? cornerName(id) : name}: ${waiting === id ? t('Press new keys…') : text(id)}`}
        onClick={() => {
          setRefused('')
          setWaiting(waiting === id ? null : id)
        }}
      >
        {waiting === id ? held || t('Press new keys…') : text(id)}
      </button>
    )
  })

  const first = defaultKeys(ids[0])
  let icon: ReactNode = null
  if (waiting && shortcutKeys(waiting)) {
    icon = (
      <button className="icon-button" title={t('Turn off')} onClick={() => turnOff(waiting)}>
        <Ban size={14} />
      </button>
    )
  } else if (!waiting && changed) {
    icon = (
      <button className="icon-button" title={several ? t('Back to default') : t('Back to default: {keys}', { keys: first ? keysText(first) : t('Off|shortcut') })} onClick={reset}>
        <RotateCcw size={14} />
      </button>
    )
  }

  const taken = ids.filter((id) => takenNow.includes(id))
  const red = (why: string) => <span role="alert"><ErrorLine>{why}</ErrorLine></span>
  let line: ReactNode = desc
  if (refused) line = red(refused)
  else if (waiting) line = shortcutKeys(waiting) ? t('Esc: keep {keys}.', { keys: text(waiting) }) : t('Esc: leave it off.')
  else if (taken.length) line = red(several ? t('{keys}: taken by another app', { keys: taken.map(text).join(', ') }) : t('Taken by another app'))
  return (
    <SettingRow sub={sub} label={label ?? name} desc={line} about={about}>
      <span className="settings-keys" ref={controls}>
        {/* The icons after the boxes: they stay lined up, and don't move when clicked */}
        {several ? <span className="settings-keys-corners">{boxes}</span> : boxes}
        {several ? <span className="settings-keys-icon">{icon}</span> : icon}
      </span>
    </SettingRow>
  )
}
