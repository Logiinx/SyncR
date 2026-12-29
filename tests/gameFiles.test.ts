import { beforeEach, expect, test, vi } from 'vitest'
import { currentOf, detailsOf, differs, FILES, readCurrent, stepTo, valuesOf } from '../src/gameFiles'
import { loadList, settingsOf, type GameSetting } from '../src/gameSettings'

vi.mock('../src/i18n', () => ({})) // needs a page
const pc = vi.hoisted(() => ({ app: true, text: null as string | null | Error, asked: [] as unknown[] }))
vi.mock('../src/platform', () => ({ isPcApp: () => pc.app }))
vi.mock('../src/invoke', () => ({
  invoke: async (command: string, args: unknown) => {
    pc.asked.push([command, args])
    if (pc.text instanceof Error) throw pc.text
    return pc.text
  },
}))

// What a game is set to now, from its own settings file

beforeEach(() => Object.assign(pc, { app: true, text: null, asked: [] }))

const list = await loadList()
const game = (id: string) => list.find((one) => one.id === id)!
const setting = (name: string, ...to: string[]): GameSetting => ({ name, from: '', to: to.map((text) => ({ text, tested: true })) })

const SEKIRO = `<?xml version="1.0" encoding="utf-16"?>\r\n<config>\r\n  <ScreenMode>FULLSCREEN</ScreenMode>\r\n  <QualitySetting>MAX</QualitySetting>\r\n  <TextureQuality>MAX</TextureQuality>\r\n  <Antialiasing>ON</Antialiasing>\r\n  <SSAO> HIGH </SSAO>\r\n  <MotionBlur>DISABLE</MotionBlur>\r\n  <ShadowQuality>NEW_WORD</ShadowQuality>\r\n</config>`
const RDR2 = `<rage__fwuiSystemSettingsCollection>
  <graphics>
    <tessellation>kSettingLevel_High</tessellation>
    <shadowQuality>kSettingLevel_Medium</shadowQuality>
    <anisotropicFiltering value="4" />
    <dlssIndex value="2"/>
  </graphics>
  <advancedGraphics>
    <API>kSettingAPI_Vulkan</API>
    <locked value="true" />
    <shadowLongShadows value="false" />
    <shadowSoftShadows>kSettingLevel_Low</shadowSoftShadows>
  </advancedGraphics>
</rage__fwuiSystemSettingsCollection>`
const option = (name: string, value: unknown, values?: unknown[]) => ({ name, type: 'string_list', value, index: 1, default_value: 'High', ...(values && { values }) })
const CYBERPUNK = JSON.stringify({
  version: '2.0',
  data: [
    { group_name: '/graphics/advanced', options: [option('ContactShadows', true), option('Anisotropy', 16), option('ScreenSpaceReflectionsQuality', 'Insane', ['Ultra', 'Insane']), option('MirrorQuality', 'Medium')] },
    { group_name: '/graphics/other', options: [option('MirrorQuality', 'High'), option('AmbientOcclusion', 'Low')] },
    { group_name: '/graphics/again', options: [option('AmbientOcclusion', 'Low'), option('LocalShadowsQuality', null)] },
  ],
})

test('each way a game writes its settings', () => {
  expect(currentOf('sekiro', SEKIRO)).toEqual({ 'Texture Quality': 'Max', 'Antialiasing Application': 'On', SSAO: 'High', 'Motion Blur': 'Off' }) // a word that isn't known: left out
  expect(currentOf('rdr2', RDR2)).toEqual({ 'Tessellation Quality': 'High', 'Shadow Quality': 'Medium', 'Anisotropic Filtering': '16x', 'NVIDIA DLSS': 'Quality', 'Graphics API': 'Vulkan', 'Long Shadows': 'Off' })
  expect(currentOf('cyberpunk', CYBERPUNK)).toEqual({ 'Contact Shadow': 'On', Anisotropy: '16', 'Screen Space Reflections': 'Psycho', 'Ambient Occlusion': 'Low' }) // there twice with two values: left out
})

test('a word of JavaScript’s own is no value', () => {
  expect(currentOf('sekiro', '<SSAO>constructor</SSAO><MotionBlur>toString</MotionBlur>')).toEqual({})
  expect([...valuesOf('<a>1</a><b value="2"/><c><d>3</d></c><e value=""/>')]).toEqual([['a', '1'], ['b', '2'], ['d', '3'], ['e', '']])
})

test('nothing to show: another device, a game not known or not there, a file that can’t be read', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  pc.text = SEKIRO
  expect((await readCurrent('sekiro'))?.SSAO).toBe('High')
  expect(pc.asked).toEqual([['game_settings_text', { id: 'sekiro' }]])
  expect(await readCurrent('witcher')).toBeNull()
  pc.app = false
  expect(await readCurrent('sekiro')).toBeNull()
  expect(pc.asked).toHaveLength(1) // not even asked
  pc.app = true
  for (const text of [null, '', 'something else', '<config></config>']) {
    pc.text = text
    expect(await readCurrent('sekiro')).toBeNull()
  }
  expect(warn).not.toHaveBeenCalled()
  pc.text = new Error('locked')
  expect(await readCurrent('sekiro')).toBeNull()
  pc.text = '{ half a file'
  expect(await readCurrent('cyberpunk')).toBeNull()
  expect(warn).toHaveBeenCalledTimes(2)
  warn.mockRestore()
})

test('what differs from the recommended one', () => {
  const sekiro = (now: string | undefined, ...to: string[]) => differs('sekiro', setting('Shadow Quality', ...to), now)
  expect(sekiro('Max', 'High')).toBe(true)
  expect(sekiro('High', 'High')).toBe(false)
  expect(sekiro('Medium', 'High', 'Medium')).toBe(false) // one of the two is enough
  expect(sekiro('Low', 'High', 'Medium')).toBe(true)
  expect(sekiro(undefined, 'High')).toBe(false) // not known
  expect(sekiro('Max')).toBe(false) // your choice
  expect(['Off', 'Low', 'Medium', 'High', 'Max'].filter((now) => sekiro(now, 'Medium or above'))).toEqual(['Off', 'Low'])
  expect(['Off', 'Low', 'Medium', 'High', 'Max'].filter((now) => sekiro(now, 'Medium or lower'))).toEqual(['High', 'Max'])
})

test('lower or higher than now', () => {
  expect(stepTo('sekiro', 'Shadow Quality', 'Max', 'High')).toBe(-1)
  expect(stepTo('sekiro', 'Shadow Quality', 'Low', 'High')).toBe(1)
  expect(stepTo('sekiro', 'Shadow Quality', 'Low', 'Medium or above')).toBe(1)
  expect(stepTo('sekiro', 'Shadow Quality', 'High', 'High')).toBe(0)
  expect(stepTo('cyberpunk', 'Anisotropy', '16', '8')).toBe(-1)
  expect(stepTo('cyberpunk', 'Screen Space Reflections', 'Ultra', 'Psycho')).toBe(1)
  // No order, or not known
  expect(stepTo('rdr2', 'NVIDIA DLSS', 'Performance', 'Quality')).toBe(0)
  expect(stepTo('rdr2', 'Graphics API', 'Vulkan', 'DirectX 12')).toBe(0)
  expect(stepTo('rdr2', 'Soft Shadows', 'High', 'Off')).toBe(0)
  expect(stepTo('sekiro', 'Shadow Quality', 'Max', 'Ultra')).toBe(0)
})

test('the games read: every setting is one of the list’s, once, with the list’s own words', () => {
  for (const [id, { words, keys }] of Object.entries(FILES)) {
    expect(game(id), id).toBeTruthy()
    const names = game(id).rows.map(([name]) => name)
    const lines = Object.values(keys).map((key) => (typeof key === 'string' ? key : key[0]))
    expect(new Set(lines).size, id).toBe(lines.length)
    for (const [name, key] of Object.entries(keys)) {
      if (id === 'nightreign' && name === 'Ray Tracing Quality') continue // Elden Ring's lines, but for that one
      expect(names.filter((one) => one === name), `${id}, ${name}`).toHaveLength(1)
      const known = Object.values(typeof key === 'string' ? words : key[1])
      const values = game(id).setups.flatMap((_, setup) => settingsOf(game(id), setup).filter((one) => one.name === name)).flatMap(({ from, to }) => [from, ...to.map(({ text }) => text)])
      for (const value of values) if (value && !(name === 'Soft Shadows' && value === 'Off')) expect(known, `${id}, ${name}`).toContain(value.replace(/ or (above|lower)$/i, ''))
    }
  }
})

test('all a window needs, Nightreign’s being Elden Ring’s', async () => {
  pc.text = '<SSAO>MAX</SSAO><RaytracingQuality>LOW</RaytracingQuality>'
  const { settings, tips, now } = await detailsOf(game('nightreign'))
  expect(settings.name).toBe('Elden Ring Nightreign')
  expect(now?.SSAO).toBe('Maximum')
  expect(settings.rows.map(([name]) => name)).toEqual(game('eldenring').rows.map(([name]) => name).filter((name) => name !== 'Ray Tracing Quality'))
  expect(settings.setups.every(({ fps }) => fps === null)).toBe(true) // not tested in it
  const names = settings.rows.map(([name]) => name)
  // Nothing about Elden Ring's own test or limits (its ray tracing's has no line to go under)
  expect(tips.length).toBeGreaterThan(0)
  for (const [about] of tips) expect([...names, 'Ray Tracing Quality']).toContain(about)
  expect((await detailsOf(game('eldenring'))).tips.length).toBeGreaterThan(tips.length)
})
