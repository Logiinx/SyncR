import { describe, expect, it } from 'vitest'
import { inWords } from '../src/problemLog'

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
