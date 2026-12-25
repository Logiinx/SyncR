import { beforeEach, expect, test, vi } from 'vitest'

// Installing an update on the PC: Windows' installer closes SyncR at once, so what was typed during
// the download must be synced and saved before it starts (updater.ts).

const env = vi.hoisted(() => ({ log: [] as string[], fails: false }))
const step = (name: string) => async () => void env.log.push(name)

vi.stubGlobal('window', globalThis)
vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => null }))
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: async () => {} }))
vi.mock('@tauri-apps/plugin-updater', () => ({
  check: async () => {
    const download = async (tell: (event: object) => void) => {
      tell({ event: 'Started', data: { contentLength: 10 } })
      tell({ event: 'Progress', data: { chunkLength: 5 } })
      env.log.push('typed')
      tell({ event: 'Finished' })
    }
    const install = async () => {
      env.log.push('install')
      await new Promise((done) => setTimeout(done, 400)) // Windows' answer, then the app closes
      if (env.fails) throw new Error('refused')
      env.log.push('closed')
    }
    return {
      version: '9.0.0',
      download,
      install,
      downloadAndInstall: async (tell: (event: object) => void) => {
        await download(tell)
        await install()
      },
    }
  },
}))
vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('../src/platform', () => ({ isPcApp: () => true, isAndroidApp: () => false }))
vi.mock('../src/autoSync', () => ({ finalSync: step('sync') }))
vi.mock('../src/phoneFiles', () => ({ endTransfers: async () => {} }))
vi.mock('../src/db', () => ({ savePendingEdits: step('save') }))

const { checkAppUpdate, installUpdate } = await import('../src/updater')

beforeEach(() => {
  env.log.length = 0
  env.fails = false
})

test('what is typed during the download is synced, then saved until SyncR closes', async () => {
  const progress: (number | null)[] = []
  await installUpdate((await checkAppUpdate())!, (done) => progress.push(done))
  expect(progress).toEqual([0, 0.5, 1])
  const { log } = env
  expect(log.indexOf('sync')).toBeLessThan(log.indexOf('typed'))
  expect(log.slice(log.indexOf('typed') + 1, log.indexOf('install'))).toEqual(['sync'])
  expect(log.slice(log.indexOf('install'), log.indexOf('closed'))).toContain('save')
})

test('an install that fails says so, and the saving stops', async () => {
  env.fails = true
  await expect(installUpdate((await checkAppUpdate())!, () => {})).rejects.toThrow('refused')
  const saves = env.log.length
  await new Promise((done) => setTimeout(done, 350))
  expect(env.log.length).toBe(saves)
})
