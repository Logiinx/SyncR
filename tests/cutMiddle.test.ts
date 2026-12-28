import { expect, it } from 'vitest'
import { cutMiddle } from '../src/cutMiddle'

const upTo = (length: number) => (text: string) => [...text].length <= length

it('a name that fits stays whole', () => {
  expect(cutMiddle('vlc-setup.exe', upTo(13))).toBe('vlc-setup.exe')
  expect(cutMiddle('a', upTo(13))).toBe('a')
})

it('a long one keeps its end and as much of its start as fits', () => {
  const name = 'Setup_BigGame_v1.24.3_with_all_updates_portable.exe'
  const cut = cutMiddle(name, upTo(30))
  expect(cut).toBe('Setup_BigGame_v1.…portable.exe')
  expect(cut).toHaveLength(30)
})

it('never cuts an emoji in two, nor leaves a space before the dots', () => {
  expect(cutMiddle('😀😀😀😀 and more words.exe', upTo(15))).toBe('😀😀…re words.exe')
  expect(cutMiddle('one two three four five.exe', upTo(17))).toBe('one…our five.exe')
})
