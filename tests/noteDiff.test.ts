import { expect, test } from 'vitest'
import { diffNotes } from '../src/noteDiff'

const doc = (...content: object[]) => ({ type: 'doc', content })
const line = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] })
const image = (id: string) => ({ type: 'image', attrs: { id, width: 5, height: 5 } })

test('another picture in the same place shows as a change', () => {
  const rows = diffNotes(doc(line('a'), image('1')), doc(line('a'), image('2')))
  expect(rows.map((row) => row.op)).toEqual(['same', 'changed'])
  const changed = rows[1]
  expect(changed.op === 'changed' && changed.segments.map((s) => s.type)).toEqual(['removed', 'added'])
})

test('the same picture is unchanged', () => {
  expect(diffNotes(doc(image('1')), doc(image('1'))).map((row) => row.op)).toEqual(['same'])
})

test('two huge texts with nothing alike: all removed, all added, without filling the memory', () => {
  const huge = (name: string) => doc(line('top'), ...Array.from({ length: 6000 }, (_, i) => line(name + i)), line('end'))
  const rows = diffNotes(huge('a'), huge('b'))
  expect(rows[0].op).toBe('same')
  expect(rows.at(-1)!.op).toBe('same')
  expect(rows.slice(1, -1).every((row) => row.op === 'changed')).toBe(true)
  expect(rows.length).toBe(6002)
})
