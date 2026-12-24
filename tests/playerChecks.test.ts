import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// Parts of the Twitch player's scripts (plain scripts, nothing exported), cut out of their file
// and run with stand-ins for the rest of the page
function run(file: string, from: string, to: string, around: Record<string, unknown>, result: string, close = '') {
  const text = readFileSync(file.includes('/') ? file : `src-tauri/player/${file}`, 'utf8')
  const start = text.indexOf(from)
  const end = text.indexOf(to, start)
  if (start < 0 || end < 0) throw new Error(`${file}: "${from}" or "${to}" not found`)
  return new Function(...Object.keys(around), `${text.slice(start, end)}${close}\nreturn ${result}`)(...Object.values(around))
}
const settle = () => new Promise((done) => setTimeout(done))

describe('Twitch player: asking where the muted parts have their sound', () => {
  function page() {
    const asked: string[] = []
    const answers: (() => void)[] = []
    const pieceChecks = new Map<string, unknown>()
    const at = { folder: '/hd/' }
    const checkUncut = run('player.js', 'let checkQueue = []', '// The quality playing (or about to)', {
      CHECKS_AT_ONCE: 6,
      MUTED_PIECE: /-muted\.ts$/,
      pieceChecks,
      pieceOf: () => ({ kind: 'ts' }),
      mp4Mixed: false,
      checkMp4: () => {},
      video: { currentTime: 0 },
      playingFolder: () => at.folder,
      drawMuted: () => {},
      checkPiece: (url: string) => {
        asked.push(url)
        const check = new Promise<void>((done) => answers.push(done))
        pieceChecks.set(url, check)
        return check
      },
    }, 'checkUncut')
    const pieces = (folder: string, count = 40) => Array.from({ length: count }, (_, index) => ({ url: `${folder}${index}-muted.ts`, start: index * 10, duration: 10 }))
    return { asked, answers, at, checkUncut, pieces }
  }

  it('asks 6 at a time, however often the list comes back', async () => {
    const { asked, answers, checkUncut, pieces } = page()
    for (let i = 0; i < 4; i++) checkUncut(pieces('/hd/'))
    await settle()
    expect(asked.length).toBe(6)
    // Every answer lets one more go, to the last, each asked once
    while (answers.length) {
      answers.shift()!()
      await settle()
      expect(answers.length).toBeLessThanOrEqual(6)
    }
    expect(asked.length).toBe(40)
    expect(new Set(asked).size).toBe(40)
    // All done: a later call starts again
    checkUncut(pieces('/hd/', 45))
    await settle()
    expect(asked.length).toBe(45)
  })

  it('goes on with the quality playing when another one\'s list loads, and follows a switch', async () => {
    const { asked, answers, at, checkUncut, pieces } = page()
    checkUncut(pieces('/hd/'))
    checkUncut(pieces('/sd/'))
    answers.shift()!()
    await settle()
    expect(asked.every((url) => url.startsWith('/hd/'))).toBe(true)
    expect(asked.length).toBe(7)
    at.folder = '/sd/'
    checkUncut(pieces('/sd/'))
    while (answers.length) {
      answers.shift()!()
      await settle()
    }
    expect(asked.filter((url) => url.startsWith('/hd/')).length).toBe(7)
    expect(asked.filter((url) => url.startsWith('/sd/')).length).toBe(40)
  })
})

describe('Twitch player: Twitch\'s first answer', () => {
  const firstAnswer = async (status: number) => {
    const went: string[] = []
    const load = run('player.js', 'async function load() {', '  hls?.destroy()', {
      refused: false,
      everPlayed: false,
      list: '',
      twitchList: async () => new Response('', { status }),
      withOriginal: async (text: string) => text,
      passing: run('player.js', 'const passing =', 'const CHECKS_AT_ONCE', {}, 'passing'),
      playRebuilt: () => { went.push('rebuilt') },
      failed: () => { went.push('again') },
      console: { error: () => {} },
    }, 'load', '}')
    await load()
    return went
  }
  it('takes a no for subscribers only, and tries again when Twitch is busy', async () => {
    expect(await firstAnswer(403)).toEqual(['rebuilt'])
    expect(await firstAnswer(429)).toEqual(['again'])
    expect(await firstAnswer(408)).toEqual(['again'])
    expect(await firstAnswer(503)).toEqual(['again'])
  })
})

describe('Twitch player: the games of a live stream', () => {
  it('changes the button and the open list when Twitch corrects a game', () => {
    const drawn: string[] = []
    const opened: string[][] = []
    const element = () => ({ append: (child: { src?: string }) => { if (child.src) drawn.push(child.src) }, after: () => {} })
    const noteGames = run('timeline.js', 'let games = []', '// ---- Preview pictures', {
      stored: () => 1,
      labels: {},
      document: { createElement: element },
      $: element,
      video: { currentTime: 0, addEventListener: () => {} },
      setHeader: () => {},
      setMarked: () => {},
      setGaps: () => {},
      mutedParts: [], borrowedParts: [], savedParts: [],
      partsOpen: () => true,
      closeParts: () => {},
      drawPartsList: () => {},
      openParts: ({ parts }: { parts: { name: string }[] }) => opened.push(parts.map((one) => one.name)),
    }, 'noteGames')
    const moment = (at: number, name: string) => ({ node: { positionMilliseconds: at * 1000, details: { game: { displayName: name, boxArtURL: `${name}.jpg` } } } })
    noteGames([moment(0, 'Chatting')])
    noteGames([moment(0, 'Chatting')]) // the same again: nothing drawn, the list left where it was
    expect(opened).toEqual([['Chatting']])
    noteGames([moment(0, 'Hades'), moment(600, 'Celeste')])
    expect(opened.at(-1)).toEqual(['Hades', 'Celeste'])
    expect(drawn.at(-1)).toBe('Hades.jpg')
    expect(opened.length).toBe(2)
  })
})

describe('Video menu: another streamer\'s POV', () => {
  it('shows "not found" while waiting for it, not after Escape or closing', () => {
    const page: { setPov?: (state: unknown) => void } = {}
    const box = run('public/video-menu.html', 'let povNames = null', '  // The extensions with a popup', {
      window: page,
      povBox: { replaceChildren: () => {} },
      document: { createElement: () => ({ append: () => {}, style: {} }) },
      labels: {},
      EYE: '',
      send: () => {},
      sendSize: () => {},
      setTimeout: () => {},
    }, '{ look: (name) => { povInput = { value: "" }; drawPov = () => {}; lookPov(name) }, stopPov, problem: () => povProblem }')
    box.look('someone')
    page.setPov!({ problem: 'Not found' })
    expect(box.problem()).toBe('Not found')
    box.look('someone')
    box.stopPov()
    page.setPov!({ problem: 'Not found' })
    expect(box.problem()).toBe('')
  })
})
