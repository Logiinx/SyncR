import { readFileSync } from 'node:fs'
import { beforeEach, expect, test, vi } from 'vitest'
import { bestOf, canSet, changed, detailsOf, differs, FILES, levelsOf, readFile, setInFile, settingsIn, stepTo, valuesOf, withValues, type GameFile } from '../src/gameFiles'
import { loadList, settingsOf, type GameSetting } from '../src/gameSettings'

vi.mock('../src/i18n', () => ({})) // needs a page
const pc = vi.hoisted(() => ({ app: true, file: null as unknown, asked: [] as [string, Record<string, unknown>][], written: [] as unknown[] }))
vi.mock('../src/platform', () => ({ isPcApp: () => pc.app }))
vi.mock('../src/invoke', () => ({
  invoke: async (command: string, args: Record<string, unknown>) => {
    pc.asked.push([command, args])
    if (pc.file instanceof Error) throw pc.file
    return command === 'game_settings_write' ? pc.written.shift() : pc.file
  },
}))

// What a game is set to now, from its own settings file

beforeEach(() => Object.assign(pc, { app: true, file: null, asked: [], written: [] }))

const list = await loadList()
const game = (id: string) => list.find((one) => one.id === id)!
const file = (text: string, changes: GameFile['changes'] = {}): GameFile => ({ text, open: false, saved: null, changes })
const usedIn = (id: string, text: string) => settingsIn(id, file(text)).used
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
  expect(usedIn('sekiro', SEKIRO)).toEqual({ 'Texture Quality': 'Max', 'Antialiasing Application': 'On', SSAO: 'High', 'Motion Blur': 'Off' }) // a word that isn't known: left out
  expect(usedIn('rdr2', RDR2)).toEqual({ 'Tessellation Quality': 'High', 'Shadow Quality': 'Medium', 'Anisotropic Filtering': '16x', 'NVIDIA DLSS': 'Quality', 'Graphics API': 'Vulkan', 'Long Shadows': 'Off' })
  expect(usedIn('cyberpunk', CYBERPUNK)).toEqual({ 'Contact Shadow': 'On', Anisotropy: '16', 'Screen Space Reflections': 'Psycho', 'Ambient Occlusion': 'Low' }) // there twice with two values: left out
})

test('a word of JavaScript’s own is no value', () => {
  expect(usedIn('sekiro', '<SSAO>constructor</SSAO><MotionBlur>toString</MotionBlur>')).toEqual({})
  expect([...valuesOf('<a>1</a><b value="2"/><c><d>3</d></c><e value=""/>')]).toEqual([['a', '1'], ['b', '2'], ['d', '3'], ['e', '']])
})

test('nothing to show: another device, a game not known or not there, a file that can’t be read', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  pc.file = file(SEKIRO)
  expect(await readFile('sekiro')).toBe(pc.file)
  expect(pc.asked).toEqual([['game_settings_read', { id: 'sekiro' }]])
  expect(await readFile('witcher')).toBeNull()
  pc.app = false
  expect(await readFile('sekiro')).toBeNull()
  expect(pc.asked).toHaveLength(1) // not even asked
  pc.app = true
  for (const one of [null, file(''), file('something else'), file('<config></config>')]) {
    pc.file = one
    expect(await readFile('sekiro')).toBeNull()
  }
  expect(warn).not.toHaveBeenCalled()
  pc.file = new Error('locked')
  expect(await readFile('sekiro')).toBeNull()
  pc.file = file('{ half a file')
  expect(await readFile('cyberpunk')).toBeNull()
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
  expect(stepTo('sekiro', 'Shadow Quality', 'Low', 'High')).toBe(2)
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
  pc.file = file('<SSAO>MAX</SSAO><RaytracingQuality>LOW</RaytracingQuality>')
  const { settings, tips, file: read } = await detailsOf(game('nightreign'))
  expect(settings.name).toBe('Elden Ring Nightreign')
  expect(settingsIn('nightreign', read!).used.SSAO).toBe('Maximum')
  expect(settings.rows.map(([name]) => name)).toEqual(game('eldenring').rows.map(([name]) => name).filter((name) => name !== 'Ray Tracing Quality'))
  expect(settings.setups.every(({ fps }) => fps === null)).toBe(true) // not tested in it
  const names = settings.rows.map(([name]) => name)
  // Nothing about Elden Ring's own test or limits (its ray tracing's has no line to go under)
  expect(tips.length).toBeGreaterThan(0)
  for (const [about] of tips) expect([...names, 'Ray Tracing Quality']).toContain(about)
  expect((await detailsOf(game('eldenring'))).tips.length).toBeGreaterThan(tips.length)
})

// Several clicks one after the other, as the window does
function click(id: string, now: GameFile, ...clicks: Record<string, string | null>[]) {
  return clicks.reduce((last, wanted) => {
    const { text, changes } = changed(id, last, wanted)
    return { ...last, text, changes }
  }, now)
}

test('a click sets the game, a click on yours goes back, to the letter', () => {
  const start = file(SEKIRO.replace('>MAX</Quality', '>CUSTOM</Quality'))
  const one = click('sekiro', start, { SSAO: 'Medium' })
  expect(one.text).toBe(start.text.replace('<SSAO> HIGH </SSAO>', '<SSAO>MEDIUM</SSAO>'))
  expect(settingsIn('sekiro', one)).toMatchObject({ used: { SSAO: 'Medium', 'Texture Quality': 'Max' }, current: { SSAO: 'High', 'Texture Quality': 'Max' } })
  const two = click('sekiro', one, { SSAO: 'Low' }, { 'Texture Quality': 'High' })
  expect(settingsIn('sekiro', two)).toMatchObject({ used: { SSAO: 'Low', 'Texture Quality': 'High' }, current: { SSAO: 'High', 'Texture Quality': 'Max' } })
  const back = click('sekiro', two, { SSAO: null, 'Texture Quality': null })
  expect(back).toEqual({ ...start, text: start.text.replace(' HIGH ', 'HIGH') })
  // Yours picked as the recommended one: nothing of SyncR's is left either
  expect(click('sekiro', one, { SSAO: 'High' }).changes).toEqual({})
})

test('a backup only when nothing of SyncR’s is in the file', () => {
  const start = file(SEKIRO)
  expect(changed('sekiro', start, { SSAO: 'Low' }).fresh).toBe(true)
  const one = click('sekiro', start, { SSAO: 'Low' })
  expect(changed('sekiro', one, { 'Texture Quality': 'High' }).fresh).toBe(false)
  expect(changed('sekiro', click('sekiro', one, { SSAO: null }), { SSAO: 'Low' }).fresh).toBe(true)
  expect(changed('sekiro', { ...one, text: one.text.replace('LOW', 'MAX') }, { SSAO: 'Low' }).fresh).toBe(true)
})

test('changed in the game since: that one is yours now', () => {
  const one = click('sekiro', file(SEKIRO), { SSAO: 'Low', 'Texture Quality': 'High' })
  const played = { ...one, text: one.text.replace('<SSAO>LOW', '<SSAO>MAX') }
  expect(settingsIn('sekiro', played)).toMatchObject({ used: { SSAO: 'Max', 'Texture Quality': 'High' }, current: { SSAO: 'Max', 'Texture Quality': 'Max' } })
  // Set again: back is what the game had
  const again = click('sekiro', played, { SSAO: 'Low' })
  expect(settingsIn('sekiro', again).current.SSAO).toBe('Max')
  expect(settingsIn('sekiro', click('sekiro', again, { SSAO: null })).used.SSAO).toBe('Max')
  // One of the game's presets picked there: all are yours, also one that has the same value
  const preset = { ...one, text: one.text.replace('<QualitySetting>CUSTOM', '<QualitySetting>HIGH') }
  expect(settingsIn('sekiro', preset).current).toEqual(settingsIn('sekiro', preset).used)
  expect(changed('sekiro', preset, { SSAO: 'Medium' })).toMatchObject({ fresh: true, changes: { SSAO: { before: 'LOW', set: 'MEDIUM' } } })
})

test('the preset goes on Custom, or the game may not use the change', () => {
  expect(valuesOf(click('sekiro', file(SEKIRO), { SSAO: 'Low' }).text).get('QualitySetting')).toBe('CUSTOM')
  expect(valuesOf(click('rdr2', file(RDR2), { 'Shadow Quality': 'High' }).text).get('locked')).toBe('false')
  const presets = CYBERPUNK.replace('"data":[', '"data":[{"options":[{"name":"QuickPresets","value":"Ultra","index":4}]},')
  expect(click('cyberpunk', file(presets), { 'Ambient Occlusion': 'Medium' }).text).toContain('{"name":"QuickPresets","value":"Custom","index":0}')
  // Nothing changed: left alone
  expect(click('sekiro', file(SEKIRO), { SSAO: 'High' }).text).toContain('<QualitySetting>MAX')
})

test('Red Dead 2: the water’s own settings only count when Water Quality is on Custom', () => {
  const start = file('<a><waterQuality>kSettingLevel_High</waterQuality><waterRefractionQuality>kSettingLevel_High</waterRefractionQuality></a>')
  const one = click('rdr2', start, { 'Water Refraction Quality': 'Medium' })
  expect(settingsIn('rdr2', one)).toEqual({ used: { 'Water Quality': 'Custom', 'Water Refraction Quality': 'Medium' }, current: { 'Water Quality': 'High', 'Water Refraction Quality': 'High' } })
  expect(settingsIn('rdr2', click('rdr2', one, { 'Water Refraction Quality': null })).used).toEqual({ 'Water Quality': 'Custom', 'Water Refraction Quality': 'High' })
  expect(click('rdr2', one, { 'Water Refraction Quality': null, 'Water Quality': null })).toEqual(start)
  // Water Quality back to yours, or on another one: the game ignores them again, so they go back too
  expect(click('rdr2', one, { 'Water Quality': null })).toEqual(start)
  expect(settingsIn('rdr2', click('rdr2', one, { 'Water Quality': 'Low' })).used).toEqual({ 'Water Quality': 'Low', 'Water Refraction Quality': 'High' })
  expect(settingsIn('rdr2', click('rdr2', one, { 'Water Quality': 'Custom' })).used).toEqual({ 'Water Quality': 'Custom', 'Water Refraction Quality': 'Medium' })
  // Yours was Custom already: nothing to put back
  const custom = file('<a><waterQuality>kSettingLevel_Custom</waterQuality><waterRefractionQuality>kSettingLevel_High</waterRefractionQuality></a>')
  const two = click('rdr2', custom, { 'Water Refraction Quality': 'Medium' })
  expect(settingsIn('rdr2', click('rdr2', two, { 'Water Quality': null })).used).toEqual({ 'Water Quality': 'Custom', 'Water Refraction Quality': 'Medium' })
})

// JavaScript puts whole numbers first in a list of names: "0", "1", then "0.25"
test('every setting’s values go from low to high, as written in gameFiles.json', () => {
  const written = [...readFileSync('src/gameFiles.json', 'utf8').matchAll(/"([^"\n]+)": \["[^"\n]+", \{([^{}]*)\}\]/g)].map(([, name, words]) => `${name}: ${[...words.matchAll(/: "([^"]*)"/g)].map(([, word]) => word).join(' < ')}`)
  const read = Object.keys(FILES).filter((id) => id !== 'nightreign').flatMap((id) => Object.entries(FILES[id].keys).flatMap(([name, key]) => (typeof key === 'string' ? [] : [`${name}: ${levelsOf(id, name).join(' < ')}`])))
  expect(written.length).toBeGreaterThan(20)
  expect(read).toEqual(written)
})

const KCD = '<?xml version="1.0" encoding="us-ascii"?>\r\n<Attributes Version="31">\r\n\t<Attr name="fps" value="0" />\r\n\t<Attr name="keybinds_settings" value="&lt;keybinds /&gt;&#10;" />\r\n\t<Attr name="sys_spec_Shading" value="4" />\r\n\t<Attr name="sys_spec_Shadows" value="5" />\r\n\t<Attr name="sys_spec_Texture" value="9" />\r\n</Attributes>'

test('Kingdom Come: numbers, changed and put back to the letter', () => {
  expect(usedIn('kcd', KCD)).toEqual({ 'Shader Quality': 'Ultra', 'Shadow Quality': 'Experimental' }) // a number that isn't known: left out
  const one = click('kcd', file(KCD), { 'Shadow Quality': 'High', 'Shader Quality': 'Medium' })
  expect(one.text).toBe(KCD.replace('Shading" value="4', 'Shading" value="2').replace('Shadows" value="5', 'Shadows" value="3'))
  expect(settingsIn('kcd', one).current).toEqual({ 'Shader Quality': 'Ultra', 'Shadow Quality': 'Experimental' })
  expect(click('kcd', one, { 'Shadow Quality': null, 'Shader Quality': null })).toEqual(file(KCD))
})

const HOGWARTS = '[/Script/Phoenix.PhoenixGameSettings]\r\nRecShadowQuality=1\r\nbEnableRaytracingShadows=True\r\n\r\n[ScalabilityGroups]\r\nsg.ShadowQuality=3\r\nsg.VolumetricsQuality=0\r\n'

test('a game that puts its own back at its start: shown, named by the coach, never changed', () => {
  const start = file(HOGWARTS)
  expect(settingsIn('hogwarts', start).used).toEqual({ 'Shadow Quality': 'Ultra', 'Fog Quality': 'Low', 'Ray Tracing Shadows': 'On' })
  expect(usedIn('expedition33', HOGWARTS)).toEqual({ Shadows: 'Epic' })
  expect(canSet('hogwarts', 'Shadow Quality', 'High')).toBe(false)
  expect(bestOf('hogwarts', setting('Shadow Quality', 'High'))).toBe('High')
  expect(click('hogwarts', start, { 'Shadow Quality': 'High' })).toEqual(start)
})

test('name=value lines: only the asked one, to the letter', () => {
  expect([...valuesOf('[a]\r\nx=1\r\ny=(b=2,c=3)\r\nz=\r\n;x=4\r\n[b]\r\ny=5')]).toEqual([['x', '1'], ['y', null], ['z', '']])
  expect(withValues(HOGWARTS, { 'sg.ShadowQuality': '$1' })).toBe(HOGWARTS.replace('sg.ShadowQuality=3', () => 'sg.ShadowQuality=$1'))
  expect(withValues('sgxA=1\nsg.A=2\nBsg.A=3', { 'sg.A': '0' })).toBe('sgxA=1\nsg.A=0\nBsg.A=3')
  expect(() => withValues(HOGWARTS, { missing: '1' })).toThrow()
})

const HELLDIVERS = 'version = 15\nrender_settings = {\n\tshadows = 4\n\tview_distance = "ultra"\n\tterrain_quality = 2\n\tlast_slice_subdivisions = 1\n\tsun_shadow_map_filter_quality = "high"\n\tsun_shadow_map_size = [\n\t\t4096\n\t\t4096\n\t]\n\tmax_num_shadow_casters = 4\n\tgraphics_preset = 3\n\tshadows_x = 4\n}\nfov = 66\n'

test('Helldivers 2: a setting takes along the lines the game changes with it, there and back', () => {
  const start = file(HELLDIVERS.replace('graphics_preset = 3', 'graphics_preset = 4'))
  expect(settingsIn('helldivers2', start).used).toEqual({ 'Shadow Quality': 'Ultra', 'Render Distance': 'Ultra', 'Terrain Quality': 'High' })
  const one = click('helldivers2', start, { 'Shadow Quality': 'Medium' })
  // Not the ones this file doesn't have
  expect(one.text).toBe(start.text.replace('shadows = 4', 'shadows = 2').replace('subdivisions = 1', 'subdivisions = 2').replace('filter_quality = "high"', 'filter_quality = "medium"').replaceAll('4096', '1024').replace('casters = 4', 'casters = 2'))
  expect(settingsIn('helldivers2', one).current['Shadow Quality']).toBe('Ultra')
  const two = click('helldivers2', one, { 'Shadow Quality': 'High' })
  expect(valuesOf(two.text).get('sun_shadow_map_size')).toBe('[\n\t\t2048\n\t\t2048\n\t]')
  for (const back of [null, 'Ultra']) expect(click('helldivers2', two, { 'Shadow Quality': back })).toEqual(start)
  // Its preset goes on Custom
  expect(valuesOf(click('helldivers2', file(HELLDIVERS), { 'Render Distance': 'High' }).text).get('graphics_preset')).toBe('4')
})

test('Helldivers 2: a setting changed in the game since takes its lines along too', () => {
  const start = file(HELLDIVERS.replace('graphics_preset = 3', 'graphics_preset = 4'))
  const one = click('helldivers2', start, { 'Shadow Quality': 'Medium' })
  // Set to Low there: the lines that stay as SyncR set them are yours now
  const played = { ...one, text: one.text.replace('shadows = 2', 'shadows = 1').replace('casters = 2', 'casters = 0') }
  const back = click('helldivers2', played, { 'Shadow Quality': 'High' }, { 'Shadow Quality': null })
  expect(back.text).toBe(played.text)
  expect(back.changes).toEqual({})
})

test('Path of Exile 2 and Phantom Blade Zero: words and numbers', () => {
  const poe2 = '\uFEFF[DISPLAY]\r\nrenderer_type=DirectX12\r\nshadow_type=Low\r\ntexture_quality=Medium\r\nlight_quality=1\r\nscreenspace_effects_resolution=2\r\nuse_dynamic_resolution=false\r\n'
  expect(usedIn('poe2', poe2)).toEqual({ Renderer: 'DirectX 12', 'Shadow Quality': 'Low', 'Texture Quality': 'Medium', 'Number of Lights': 'Medium', 'Sun Shadow Quality': 'High', 'Dynamic Resolution': 'Off' })
  expect(usedIn('poe2', 'screenspace_effects_resolution=1')).toEqual({}) // its menu only has Low and High
  expect(click('poe2', file(poe2), { 'Texture Quality': 'High' }).text).toBe(poe2.replace('Medium', 'TextureQualityHigh'))
  expect(stepTo('poe2', 'Renderer', 'DirectX 12', 'Vulkan')).toBe(0)
  const phantom = '[GraphicsQualitySettings]\r\nr.GraphicsQuality=2\r\ngq.ShadowQualityLevel=4\r\ngq.HairQualityLevel=1\r\n[/Script/ProjectPBZ.PBZSettingsLocal]\r\nGraphicsQualityLevel=2\r\n'
  expect(usedIn('phantom', phantom)).toEqual({ 'Shadow Quality': 'Ultra', 'High-Quality Hair': 'On' })
  expect(click('phantom', file(phantom), { 'Shadow Quality': 'High' }).text).toBe(phantom.replaceAll('=2', '=-1').replace('Level=4', 'Level=2'))
})

test('only what the list says is changed, never by a guess', () => {
  const start = file(RDR2)
  expect(canSet('rdr2', 'NVIDIA DLSS', 'Balanced')).toBe(false)
  expect(canSet('rdr2', 'Soft Shadows', 'Off')).toBe(false) // its word isn't known
  expect(canSet('witcher', 'Shadow Quality', 'High')).toBe(false)
  expect(canSet('sekiro', 'Shadow Quality', 'Medium or above')).toBe(true)
  expect(valuesOf(click('sekiro', file(SEKIRO), { SSAO: 'Medium or above' }).text).get('SSAO')).toBe('MEDIUM')
  for (const wanted of [{ Unknown: 'High' }, { 'Shadow Quality': 'Extreme' }, { 'Shadow Quality': null }, { 'Reflection MSAA': 'Off' }, {}]) expect(click('rdr2', start, wanted as Record<string, string | null>)).toEqual(start)
  // Not in the game's own list of values, or a file with another shape: refused, nothing written
  expect(() => withValues('{"data":[{"name":"SSR","value":"Low","index":0,"values":["Low","High"]}]}', { SSR: 'Ultra' })).toThrow()
  expect(() => withValues('{"data":[{"value":"Low","name":"SSR"}]}', { SSR: 'High' })).toThrow()
  expect(() => withValues('<a>1</a>', { b: '2' })).toThrow()
  expect(withValues('{"data":[{"name":"SSR","value":"Low","default":1.50,"index":0,"values":["Low","High"]}]}', { SSR: 'High' })).toBe('{"data":[{"name":"SSR","value":"High","default":1.50,"index":1,"values":["Low","High"]}]}')
  expect(withValues('<ab>1</ab><a>1</a><a value="1" />', { a: '$2' })).toBe('<ab>1</ab><a>$2</a><a value="$2" />')
})

test('the one set by “All recommended”: the tested one it can write', () => {
  const one = (name: string, ...to: [string, boolean][]) => bestOf('rdr2', { name, from: '', to: to.map(([text, tested]) => ({ text, tested })) })
  expect(one('Shadow Quality', ['High', false], ['Ultra', true])).toBe('Ultra')
  expect(one('Soft Shadows', ['Off', true], ['Ultra', false])).toBe('Ultra')
  expect(one('NVIDIA DLSS', ['Quality', true])).toBeUndefined()
  expect(one('Shadow Quality')).toBeUndefined()
})

test('written by Rust: the file changed meanwhile is tried once more, on what is there now', async () => {
  const [start, newer] = [file('<SSAO>MAX</SSAO><ShadowQuality>MAX</ShadowQuality>'), file('<SSAO>MAX</SSAO><ShadowQuality>LOW</ShadowQuality>')]
  const done = file('<SSAO>LOW</SSAO><ShadowQuality>LOW</ShadowQuality>', { SSAO: { before: 'MAX', set: 'LOW' } })
  pc.written = [{ file: newer, refused: 'changed' }, { file: done, refused: null }]
  expect(await setInFile('sekiro', start, { SSAO: 'Low' })).toEqual({ file: done, refused: null })
  expect(pc.asked).toEqual([
    ['game_settings_write', { id: 'sekiro', was: start.text, text: '<SSAO>LOW</SSAO><ShadowQuality>MAX</ShadowQuality>', changes: done.changes, fresh: true }],
    ['game_settings_write', { id: 'sekiro', was: newer.text, text: done.text, changes: done.changes, fresh: true }],
  ])
  pc.written = [{ file: { ...start, open: true }, refused: 'open' }]
  expect(await setInFile('sekiro', start, { SSAO: 'Low' })).toMatchObject({ refused: 'open', file: { open: true } })
  pc.written = [{ file: null, refused: 'changed' }]
  expect(await setInFile('sekiro', start, { SSAO: 'Low' })).toEqual({ refused: 'changed', file: null })
  expect(pc.asked).toHaveLength(4)
  // The one in use: nothing to write
  expect(await setInFile('sekiro', start, { SSAO: 'Max' })).toEqual({ refused: null, file: start })
  expect(await setInFile('sekiro', start, { SSAO: null })).toEqual({ refused: null, file: start })
  expect(pc.asked).toHaveLength(4)
})
