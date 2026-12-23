import { beforeEach, describe, expect, it, vi } from 'vitest'

// Changing a shortcut's keys (shortcuts.ts): what's refused, what runs, back to default

const fill = (text: string, values?: Record<string, string>) => text.replace(/\{(\w+)\}/g, (_, name) => values?.[name] ?? '')
vi.mock('../src/i18n', () => ({ t: (text: string, values?: Record<string, string>) => fill(text.split('|')[0], values) }))
vi.mock('../src/appLock', () => ({ isLocked: () => false }))
const stored = new Map<string, string>()
vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) })

const { checkKeys, keysText, pressed, resetShortcut, resetShortcuts, setShortcut, shortcutKeys, shortcutText, waitForKeys } = await import('../src/shortcuts')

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

  it('nothing runs while a box waits for keys', () => {
    const resume = waitForKeys()
    expect(pressed('settings', press('Ctrl', ',', 188))).toBe(false)
    resume()
    expect(pressed('settings', press('Ctrl', ',', 188))).toBe(true)
  })
})
