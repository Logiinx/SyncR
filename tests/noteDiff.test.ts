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
