import { readdirSync, readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { commandFailed, inWords, watchRequests } from '../src/problemLog'

describe('problem log', () => {
  it('says an error with where it happened', () => {
    const error = Object.assign(new TypeError('no answer'), { status: 503 })
    error.stack = 'TypeError: no answer\nmore of it\n' + Array.from({ length: 9 }, (_, n) => `    at f${n} (a.js:${n})`).join('\n')
    const said = inWords(['Gmail:', error])
    expect(said.startsWith('Gmail: TypeError: no answer (503)\n    at f0')).toBe(true)
    expect(said).toContain('f5')
    expect(said).not.toContain('f6')
  })
  it('follows the cause', () => {
    const error = new Error('not saved', { cause: 'disk full' })
    error.stack = undefined
    expect(inWords([error])).toBe('Error: not saved\nbecause of disk full')
  })
  it('never says what an object holds', () => {
    expect(inWords(['refused', { title: 'my note', on: true }, ['a', 'b'], null, undefined, 3])).toBe('refused {title, on} [2] null undefined 3')
    expect(inWords([{ message: 'closed', data: 'my note' }])).toBe('closed')
  })
  it('leaves out React’s pattern', () => {
    expect(inWords(['%o\n\n%s\n\n%s\n', 'boom', 'in App', 'handled'])).toBe('boom in App handled')
    expect(inWords(['100 % sure'])).toBe('100 % sure')
    expect(inWords([])).toBe('')
  })
})

describe('what failed', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  // A page whose requests end the way `answer` says, after `ms`
  function page(ms: number, answer: () => Response) {
    vi.useFakeTimers()
    const fetch = (_: unknown, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))
        setTimeout(() => {
          try {
            resolve(answer())
          } catch (error) {
            reject(error)
          }
        }, ms)
      })
    vi.stubGlobal('window', { fetch })
    vi.stubGlobal('location', { href: 'https://tauri.localhost/', host: 'tauri.localhost' })
    watchRequests()
    return window.fetch
  }
  async function failure(asked: Promise<unknown>) {
    const caught = asked.catch((error: unknown) => error) // or its answer
    await vi.runAllTimersAsync()
    return caught
  }
  const refuse = () => {
    throw new TypeError('Failed to fetch')
  }
  const firstLine = (...said: unknown[]) => inWords(said).split('\n')[0]

  it('says the site and how long a request lasted, never its address', async () => {
    const ask = page(19_200, refuse)
    const error = await failure(ask('https://pubsub.example.com/v1/my-project:pull?q=doctor', { method: 'POST' }))
    expect(firstLine('Mail:', error)).toBe('Mail: TypeError: Failed to fetch (POST pubsub.example.com, after 19 s)')
    expect(inWords([new Error('No connection', { cause: error })])).toContain('because of TypeError: Failed to fetch (POST pubsub.example.com, after 19 s)')
    expect(inWords([error])).not.toMatch(/doctor|my-project/)
  })
  it('one refused by the browser itself', async () => {
    expect(firstLine(await failure(page(1, refuse)('https://a.example.com/x')))).toBe('TypeError: Failed to fetch (GET a.example.com, at once)')
  })
  it('one ended by us keeps our reason', async () => {
    const ask = page(60_000, refuse)
    const controller = new AbortController()
    const reason = new DOMException('no answer', 'TimeoutError')
    setTimeout(() => controller.abort(reason), 15_000)
    const error = await failure(ask('https://a.example.com/x', { signal: controller.signal }))
    expect(error).toBe(reason)
    expect(firstLine(error)).toBe('TimeoutError: no answer (23) (GET a.example.com, after 15 s)')
  })
  it('one cut halfway', async () => {
    const cut = () => new Response(new ReadableStream({ start: (body) => body.error(new TypeError('network error')) }))
    const ask = page(300, cut)
    expect(firstLine(await failure(ask('https://a.example.com/x').then((answer) => answer.text())))).toBe('TypeError: network error (GET a.example.com, after 0.3 s)')
  })
  it('a good answer reads as before, SyncR’s own are left alone', async () => {
    const ask = page(1, () => new Response('{"a":1}'))
    expect(await failure(ask('https://a.example.com/x').then((answer) => answer.json()))).toEqual({ a: 1 })
    expect(await failure(ask('https://a.example.com/x').then((answer) => answer.clone().text()))).toBe('{"a":1}')
    const own = page(1, refuse)
    expect(firstLine(await failure(own('/icon.svg')))).toBe('TypeError: Failed to fetch')
    expect(firstLine(await failure(own('http://ipc.localhost/hardware_readings')))).toBe('TypeError: Failed to fetch')
    expect(firstLine(await failure(own('blob:https://tauri.localhost/1')))).toBe('TypeError: Failed to fetch')
  })

  it('names the command that refused', () => {
    commandFailed('hardware_readings', 'JSON error: expected value', performance.now())
    expect(inWords(['JSON error: expected value'])).toBe('JSON error: expected value (hardware_readings, at once)')
    expect(firstLine('Not read', new Error('JSON error: expected value'))).toBe('Not read Error: JSON error: expected value (hardware_readings, at once)')
    expect(inWords(['Something else'])).toBe('Something else')
  })
  it('a short reason only when it’s the whole of it', () => {
    commandFailed('phone_pair', 'port', performance.now())
    expect(inWords(['port'])).toBe('port (phone_pair, at once)')
    expect(inWords(['important'])).toBe('important')
  })
  it('a reason that is an object, and one from long ago', () => {
    const reason = { kind: 'gone', title: 'my note' }
    commandFailed('open_note', reason, performance.now())
    expect(inWords([reason])).toBe('{kind, title} (open_note, at once)')
    vi.useFakeTimers()
    commandFailed('save_file', 'disk is full now', performance.now())
    vi.advanceTimersByTime(11_000)
    expect(inWords(['disk is full now'])).toBe('disk is full now')
  })
  it('every command goes through invoke.ts', () => {
    const direct = readdirSync('src').filter((file) => /\.tsx?$/.test(file) && /import \{[^}]*\binvoke\b[^}]*\} from '@tauri-apps\/api\/core'/.test(readFileSync(`src/${file}`, 'utf8')))
    expect(direct.sort()).toEqual(['invoke.ts', 'problemLog.ts'])
  })
})
