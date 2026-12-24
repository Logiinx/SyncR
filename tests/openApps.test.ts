import { expect, test, vi } from 'vitest'

// The icons kept with a list of apps in Settings (openApps.ts): new ones only when they add a size
// that was missing, as each change is saved and synced

vi.mock('../src/i18n', () => ({ locale: () => 'en' }))
vi.mock('../src/appearance', () => ({ currentZoom: () => 1 }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => null }))

const { withNewIcons } = await import('../src/openApps')

const app = (icons: Record<string, string>) => ({ exe: 'a.exe', name: 'A', title: '', icons })

test('a missing size is filled in, the ones no longer needed go', () => {
  expect(withNewIcons([app({ 16: 'old', 20: 'old' })], { apps: [app({ 20: 'new', 30: 'new' })], wanted: [20, 30] })).toEqual([app({ 20: 'new', 30: 'new' })])
})

test('nothing to change: all there, not open, or a size Windows cannot give', () => {
  const has20 = [app({ 20: 'old' })]
  expect(withNewIcons(has20, { apps: [app({ 20: 'new' })], wanted: [20] })).toBeNull()
  expect(withNewIcons(has20, { apps: [], wanted: [20, 30] })).toBeNull()
  expect(withNewIcons(has20, { apps: [app({ 20: 'new' })], wanted: [20, 30] })).toBeNull()
})
