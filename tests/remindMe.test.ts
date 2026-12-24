import { expect, test, vi } from 'vitest'

// "Remind me…" (remindMe.ts): the event's title, and reading back what it leads to.

vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('../src/db', () => ({ noteTitle: (note: { title?: string; text: string }) => note.title || note.text.split('\n').find((line) => line.trim()) || 'Untitled' }))
vi.mock('../src/noteLinks', () => ({ followNoteLink: () => {}, noteLinkHref: () => '' }))

const { cardReminderTitle, noteReminderTitle, readSource } = await import('../src/remindMe')
const note = (title: string | null, text: string) => noteReminderTitle({ title, text } as never)

test('the title is the name, else the first line', () => {
  expect(note('Taxes', 'x\ny')).toBe('Taxes')
  expect(note(null, '\n  \nBuy milk\nand bread')).toBe('Buy milk')
  expect(note(null, ' \n')).toBe('') // not "Untitled"
  expect(cardReminderTitle({ title: 'Trip', text: 'pack' })).toBe('Trip')
  expect(cardReminderTitle({ text: '\npack\nleave' })).toBe('pack')
  expect(cardReminderTitle({ text: '' })).toBe('') // only a picture
})

test('a long first line is cut', () => {
  const title = cardReminderTitle({ text: 'word '.repeat(100) })
  expect(title.length).toBeLessThanOrEqual(121)
  expect(title.endsWith('word…')).toBe(true)
  expect(cardReminderTitle({ text: 'a' + '🎮'.repeat(200) })).toBe('a' + '🎮'.repeat(119) + '…') // never half an emoji
})

test('only SyncR’s own ids are read', () => {
  expect(readSource('note:a-1')).toEqual({ kind: 'note', id: 'a-1' })
  expect(readSource('mail:18c')).toEqual({ kind: 'mail', id: '18c' })
  for (const other of [undefined, '', 'note:', 'game:1', 'x note:1']) expect(readSource(other)).toBeNull()
})
