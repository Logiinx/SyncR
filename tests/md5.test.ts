import { createHash } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import fc from 'fast-check'
import { md5 } from '../src/md5'

// VeSync's sign-in sends the password as MD5 (vesync.ts): ours must match the standard one

describe('md5', () => {
  test('known values', () => {
    expect(md5('')).toBe('d41d8cd98f00b204e9800998ecf8427e')
    expect(md5('abc')).toBe('900150983cd24fb0d6963f7d28e17f72')
    expect(md5('The quick brown fox jumps over the lazy dog')).toBe('9e107d9d372bb6826bd81d3542a419d6')
  })

  test('the same as Node’s, any text and length (accents, emoji, block edges)', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 200 }), (text) => {
        expect(md5(text)).toBe(createHash('md5').update(text, 'utf8').digest('hex'))
      }),
    )
    for (let n = 50; n < 70; n++) expect(md5('a'.repeat(n))).toBe(createHash('md5').update('a'.repeat(n)).digest('hex'))
  })
})
