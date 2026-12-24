import { beforeEach, describe, expect, test, vi } from 'vitest'

// An email's text, from the parts Gmail gives (mailAlerts.ts fetchMailBody)

type Part = { mimeType: string; filename?: string; headers?: { name: string; value: string }[]; body?: object; parts?: Part[] }
const env = vi.hoisted(() => ({ payload: null as unknown, downloads: {} as Record<string, string>, running: 0, most: 0 }))

vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('../src/platform', () => ({ isPcApp: () => true }))
vi.mock('../src/phoneNotices', () => ({}))
vi.mock('../src/modules', () => ({ moduleOn: () => true }))
vi.mock('../src/sealing', () => ({ currentSealKey: () => null }))
vi.mock('../src/gmail', () => ({
  loadAccounts: () => [],
  gmailApi: async () => ({ payload: env.payload }),
  gmailDownload: async (_: string, __: string, id: string) => {
    env.most = Math.max(env.most, ++env.running)
    await new Promise((resolve) => setTimeout(resolve, 1))
    env.running--
    return env.downloads[id]
  },
}))

const { fetchMailBody } = await import('../src/mailAlerts')
const base64 = (bytes: Uint8Array | string) => Buffer.from(bytes).toString('base64url')
const text = (type: string, content: Uint8Array | string, charset = 'utf-8'): Part =>
  ({ mimeType: type, filename: '', headers: [{ name: 'Content-Type', value: `${type}; charset="${charset}"` }], body: { data: base64(content) } })
const file = (name: string): Part => ({ mimeType: 'application/pdf', filename: name, body: { attachmentId: name, size: 1 } })
const multi = (type: string, ...parts: Part[]): Part => ({ mimeType: `multipart/${type}`, filename: '', body: {}, parts })
const latin1 = (words: string) => Uint8Array.from(words, (c) => c.charCodeAt(0))
const read = (payload: Part) => {
  env.payload = payload
  return fetchMailBody({ account: 'a@x', id: '1' } as Parameters<typeof fetchMailBody>[0])
}
beforeEach(() => Object.assign(env, { downloads: {}, running: 0, most: 0 }))

describe('character sets', () => {
  test('already turned into UTF-8 by Gmail, whatever the label says', async () => {
    expect((await read(text('text/html', 'Réunion à 14 h', 'iso-8859-1'))).html).toBe('Réunion à 14 h')
  })
  test('not turned: read as the label says', async () => {
    expect((await read(text('text/html', latin1('Réunion à 14 h'), 'iso-8859-1'))).html).toBe('Réunion à 14 h')
  })
  test('a long text, downloaded apart, comes as it was sent', async () => {
    env.downloads.long = base64(latin1('Réunion à 14 h'))
    const part = { ...text('text/html', '', 'iso-8859-1'), body: { attachmentId: 'long' } }
    expect((await read(part)).html).toBe('Réunion à 14 h')
  })
})

describe('a text in several parts', () => {
  test('Apple Mail: the text after an attached file shows too', async () => {
    const body = await read(multi('alternative', text('text/plain', 'Hello Bye'),
      multi('mixed', text('text/html', '<p>Hello</p>'), file('a.pdf'), text('text/html', '<p>Bye</p>'))))
    expect(body.html).toContain('<p>Hello</p>')
    expect(body.html).toContain('<p>Bye</p>')
    expect(body.plain).toBe(false)
    expect(body.files.map((f) => f.name)).toEqual(['a.pdf'])
  })
  test('plain text around a file', async () => {
    const body = await read(multi('mixed', text('text/plain', 'One <1>'), file('a.pdf'), text('text/plain', 'Two')))
    expect(body.plain).toBe(true)
    expect(body.html).toBe('<pre>One &lt;1&gt;</pre>\n<pre>Two</pre>')
  })
  test('a mailing list’s plain footer under an HTML text', async () => {
    const body = await read(multi('mixed', multi('alternative', text('text/plain', 'Hi'), text('text/html', '<p>Hi</p>')), text('text/plain', 'Unsubscribe')))
    expect(body.html).toBe('<p>Hi</p>\n<pre>Unsubscribe</pre>')
    expect(body.plain).toBe(false)
  })
})

describe('as before', () => {
  test('one text in two versions: only the HTML one', async () => {
    expect((await read(multi('alternative', text('text/plain', 'Hi'), text('text/html', '<p>Hi</p>')))).html).toBe('<p>Hi</p>')
    // Badly made mails put the two versions one after the other
    expect((await read(multi('mixed', text('text/plain', 'Hi'), text('text/html', '<p>Hi</p>')))).html).toBe('<p>Hi</p>')
  })
  test('a returned or forwarded email’s own text isn’t added to the message', async () => {
    const inner: Part = { mimeType: 'message/rfc822', filename: '', parts: [text('text/html', '<p>Inner</p>')] }
    expect((await read(multi('report', text('text/plain', 'Not delivered'), inner))).html).toBe('<pre>Not delivered</pre>')
    expect((await read(multi('mixed', inner))).html).toBe('<p>Inner</p>') // nothing else to show
  })
  test('no text at all', async () => {
    expect((await read(multi('mixed', file('a.pdf')))).html).toContain('This email has no text.')
  })
})

test('many pictures in the text: at most 10 downloads at a time', async () => {
  const ids = Array.from({ length: 30 }, (_, i) => `p${i}`)
  ids.forEach((id) => (env.downloads[id] = 'AAAA'))
  const pictures = ids.map((id): Part => ({ mimeType: 'image/png', headers: [{ name: 'Content-ID', value: `<${id}>` }], body: { attachmentId: id } }))
  const body = await read(multi('related', text('text/html', ids.map((id) => `<img src="cid:${id}">`).join('')), ...pictures))
  expect(body.html).not.toContain('cid:')
  expect(env.most).toBeLessThanOrEqual(10)
})

test.each([
  ['<img src="https://x/a.png">', true],
  ['<img src="//x/a.png">', true],
  ['<img srcset="https://x/a.png 2x">', true],
  ['<td style="background:url(//x/a.png)">', true],
  ['<p>Read https://x // and //y</p>', false],
  ['<img src="data:image/png;base64,AA//BB">', false],
])('pictures from the web in %s: %s', async (html, remote) => {
  expect((await read(text('text/html', html))).remoteImages).toBe(remote)
})
