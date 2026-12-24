import { beforeEach, describe, expect, it, vi } from 'vitest'

// Changing a shortcut's keys (shortcuts.ts): what's refused, what runs, back to default

const fill = (text: string, values?: Record<string, string>) => text.replace(/\{(\w+)\}/g, (_, name) => values?.[name] ?? '')
vi.mock('../src/i18n', () => ({ t: (text: string, values?: Record<string, string>) => fill(text.split('|')[0], values) }))
vi.mock('../src/appLock', () => ({ isLocked: () => false }))
vi.mock('../src/platform', () => ({ isPcApp: () => true }))
// Windows' side (hotkeys.rs): what it was sent, and its events
const { sent, events } = vi.hoisted(() => ({
  sent: [] as { keys: Record<string, { code: number }>; waiting: boolean }[],
  events: new Map<string, (event: { payload: unknown }) => void>(),
}))
const MOVING = [65, 81] // A and Q, between French and English
vi.mock('@tauri-apps/api/core', () => ({ invoke: async (_: string, args: (typeof sent)[number]) => (sent.push(args), MOVING) }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async (name: string, run: (event: { payload: unknown }) => void) => (events.set(name, run), () => {}) }))
vi.stubGlobal('window', new EventTarget())
const stored = new Map<string, string>()
vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) })

const { CORNERS, checkKeys, keysText, onKeysRefused, pressed, resetShortcut, resetShortcuts, retryTakenShortcuts, setShortcut, shortcutKeys, shortcutText, startShortcuts, waitForKeys } = await import('../src/shortcuts')

// press('Ctrl+Shift', 'K', 75): key = what it types, keyCode = Windows' number
const press = (mods: string, key: string, keyCode: number, altGr = false) =>
  ({
    key, keyCode, code: '',
    ctrlKey: mods.includes('Ctrl'), altKey: mods.includes('Alt'), shiftKey: mods.includes('Shift'), metaKey: mods.includes('Win'),
    getModifierState: () => altGr,
  }) as unknown as KeyboardEvent
const refused = (answer: ReturnType<typeof checkKeys>) => ('refused' in answer ? answer.refused : '')
const choose = (id: Parameters<typeof checkKeys>[0], e: KeyboardEvent) => {
  const answer = checkKeys(id, e)
  if ('refused' in answer) throw new Error(answer.refused)
  setShortcut(id, answer.keys)
}

beforeEach(() => resetShortcuts())

describe('choosing keys', () => {
  it('takes Ctrl or Alt with a key in SyncR, two of three in Windows, F keys alone', () => {
    expect(refused(checkKeys('search', press('Ctrl', 'k', 75)))).toBe('')
    expect(refused(checkKeys('search', press('Shift', 'K', 75)))).toContain('Ctrl or Alt')
    expect(refused(checkKeys('quickCard', press('Ctrl', 'k', 75)))).toContain('two of')
    expect(refused(checkKeys('quickCard', press('Ctrl+Shift', 'K', 75)))).toBe('')
    expect(refused(checkKeys('quickCard', press('', 'F9', 120)))).toBe('')
  })

  it('refuses keys already used, and says by what', () => {
    expect(refused(checkKeys('search', press('Ctrl+Alt', 'n', 78)))).toContain('Quick card')
    expect(refused(checkKeys('search', press('Ctrl', 'b', 66)))).toContain('Bold')
    expect(refused(checkKeys('search', press('Ctrl', ',', 188)))).toContain('Settings')
    // "/" with Shift, as on a French keyboard
    expect(refused(checkKeys('search', press('Ctrl+Shift', '/', 191)))).toContain('Keyboard shortcuts')
    // Its own keys again: fine
    expect(refused(checkKeys('search', press('Ctrl+Shift', 'F', 70)))).toBe('')
  })

  it('refuses what types a sign, what moves in text, and what Windows keeps', () => {
    expect(refused(checkKeys('quickCard', press('', '€', 69, true)))).toContain('€')
    expect(refused(checkKeys('quickCard', press('', 'Dead', 50, true)))).toContain('accent')
    expect(refused(checkKeys('search', press('Ctrl', 'ArrowLeft', 37)))).toContain('in text')
    expect(refused(checkKeys('search', press('Alt', 'F4', 115)))).toContain('Windows')
    expect(refused(checkKeys('search', press('Ctrl+Win', 'k', 75)))).toContain('Windows')
    expect(refused(checkKeys('search', press('Ctrl', 'Tab', 9)))).toContain('can’t be used')
  })
})

describe('changed keys', () => {
  it('run, and the old ones no longer do', () => {
    choose('search', press('Ctrl', 'k', 75))
    expect(shortcutText('search')).toBe('Ctrl+K')
    expect(pressed('search', press('Ctrl', 'k', 75))).toBe(true)
    expect(pressed('search', press('Ctrl+Shift', 'K', 75))).toBe(false)
    expect(pressed('search', press('Ctrl+Shift', 'F', 70))).toBe(false)
    expect(stored.get('syncr.shortcuts')).toContain('search')
  })

  it('turned off: nothing runs, its keys are free', () => {
    setShortcut('search', null)
    expect(shortcutKeys('search')).toBeNull()
    expect(pressed('search', press('Ctrl+Shift', 'F', 70))).toBe(false)
    choose('settings', press('Ctrl+Shift', 'F', 70))
    expect(resetShortcut('search')).toContain('Settings')
    expect(shortcutKeys('search')).toBeNull()
    expect(resetShortcut('settings')).toBe('')
    expect(resetShortcut('search')).toBe('')
    expect(keysText(shortcutKeys('search')!)).toBe('Ctrl+Shift+F')
  })

  it('its default keys chosen by hand: nothing to put back', () => {
    const kept = () => Object.keys(JSON.parse(stored.get('syncr.shortcuts')!))
    choose('quickCard', press('Ctrl+Alt', 'm', 77))
    choose('shortcuts', press('Ctrl', 'k', 75))
    expect(kept()).toEqual(['quickCard', 'shortcuts'])
    choose('quickCard', press('Ctrl+Alt', 'n', 78))
    choose('shortcuts', press('Ctrl+Shift', '/', 191)) // "/" with Shift, as on a French keyboard
    expect(kept()).toEqual([])
    expect(shortcutText('quickCard')).toBe('Ctrl+Alt+N')
  })

  it('nothing runs while a box waits for keys', () => {
    const resume = waitForKeys()
    expect(pressed('settings', press('Ctrl', ',', 188))).toBe(false)
    resume()
    expect(pressed('settings', press('Ctrl', ',', 188))).toBe(true)
  })
})

describe('anywhere in Windows', () => {
  it('sends the keys at start, at each change, and stops them while a box waits', async () => {
    startShortcuts()
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0].waiting).toBe(false)
    expect(sent[0].keys.quickCard.code).toBe(78)
    expect(sent[0].keys.search).toBeUndefined() // works in SyncR's window only

    const resume = waitForKeys()
    expect(sent.at(-1)!.waiting).toBe(true)
    choose('quickCard', press('Ctrl+Shift', 'K', 75))
    // Still held down: they'd run it at once
    resume(true)
    expect(sent.at(-1)!.waiting).toBe(true)
    window.dispatchEvent(new Event('keyup'))
    expect(sent.at(-1)!).toMatchObject({ waiting: false, keys: { quickCard: { code: 75 } } })
    const count = sent.length
    window.dispatchEvent(new Event('keyup')) // once only
    window.dispatchEvent(new Event('blur'))
    expect(sent).toHaveLength(count)

    setShortcut('quickCard', null)
    expect(sent.at(-1)!.keys.quickCard).toBeUndefined()
  })

  it('tries the taken ones again, and hears about keys another app has', async () => {
    const count = sent.length
    retryTakenShortcuts()
    await Promise.resolve()
    expect(sent).toHaveLength(count)
    events.get('shortcuts-taken')!({ payload: ['lock'] })
    retryTakenShortcuts() // one per row on the page, sent once
    retryTakenShortcuts()
    await Promise.resolve()
    expect(sent).toHaveLength(count + 1)
    events.get('shortcuts-taken')!({ payload: [] })
    const refused = vi.fn()
    const off = onKeysRefused(refused)
    events.get('shortcut-refused')!({ payload: null })
    off()
    events.get('shortcut-refused')!({ payload: null })
    expect(refused).toHaveBeenCalledTimes(1)
  })

  it('has no keys at first for the language: off again is back to default', () => {
    const kept = () => Object.keys(JSON.parse(stored.get('syncr.shortcuts')!))
    expect(shortcutKeys('switchLanguage')).toBeNull()
    expect(sent.at(-1)!.keys.switchLanguage).toBeUndefined()
    choose('switchLanguage', press('Ctrl+Alt', 'k', 75))
    expect(sent.at(-1)!.keys.switchLanguage.code).toBe(75)
    expect(refused(checkKeys('lock', press('Ctrl+Alt', 'k', 75)))).toContain('Switch the keyboard language')
    setShortcut('switchLanguage', null)
    expect(kept()).toEqual([])
    choose('switchLanguage', press('', 'F9', 120))
    expect(resetShortcut('switchLanguage')).toBe('')
    expect(shortcutKeys('switchLanguage')).toBeNull()
  })

  it('refuses keys that change place with the language, for that one only', () => {
    expect(refused(checkKeys('switchLanguage', press('Ctrl+Alt', 'a', 65)))).toContain('changes place')
    expect(refused(checkKeys('quickCard', press('Ctrl+Alt', 'a', 65)))).toBe('')
  })

  it('puts the four corners back together, also when two swapped keys', () => {
    setShortcut('topLeft', null)
    choose('topRight', press('Ctrl+Alt', 'Home', 36))
    choose('topLeft', press('Ctrl+Alt', 'PageUp', 33))
    expect(resetShortcut(...CORNERS)).toBe('')
    expect(shortcutText('topLeft')).toBe('Ctrl+Alt+Home')
    // Another shortcut has one of them: nothing changes
    setShortcut('topLeft', null)
    setShortcut('bottomRight', null)
    choose('lock', press('Ctrl+Alt', 'Home', 36))
    expect(resetShortcut(...CORNERS)).toContain('Lock SyncR')
    expect(shortcutKeys('bottomRight')).toBeNull()
  })
})
