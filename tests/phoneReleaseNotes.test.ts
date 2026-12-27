import { describe, expect, it } from 'vitest'
import { firstChanges, hasPhoneChanges, isNewer, phoneRelease } from '../src/releaseNotes'

const release = (...body: string[]) => ({ version: '1.0.0', body })

describe("phone What's new", () => {
  it('hides PC-only lines and areas, and counts them', () => {
    const [kept, hidden] = phoneRelease(
      release(
        '**App**',
        '- **New:** a thing on both',
        '- **New:** a PC thing (PC only)',
        '**Video** (PC only)',
        '- **New:** one',
        '- **Fixed:** two',
        '**Games**',
        '- **Fixed:** a PC fix (PC only)',
      ),
    )
    expect(kept.body).toEqual(['**App**', '- **New:** a thing on both'])
    expect(hidden).toBe(4)
  })

  it('keeps an area that comes after a PC-only one', () => {
    const [kept] = phoneRelease(release('**Mail** (PC uniquement)', '- **Nouveau :** x', '**Jeux**', '- **Corrigé :** y'))
    expect(kept.body).toEqual(['**Jeux**', '- **Corrigé :** y'])
  })

  it('a version with only PC changes has nothing for the phone', () => {
    const pcOnly = release('**Video** (PC only)', '- **New:** one', '**App**', '- **Fixed:** two (PC only)')
    expect(hasPhoneChanges([pcOnly])).toBe(false)
    expect(hasPhoneChanges([pcOnly, release('**Notes**', '- **Fixed:** three')])).toBe(true)
  })
})

it('compares versions number by number', () => {
  expect(isNewer('v1.10.0', '1.9.2')).toBe(true)
  expect(isNewer('1.9.2', '1.10.0')).toBe(false)
  expect(isNewer('3.1.0', 'v3.1.0')).toBe(false)
  expect(isNewer('3.1.1', '3.1')).toBe(true)
  expect(isNewer('0.90.0', '')).toBe(true)
})

it('the update box: the first changes, small fixes only alone', () => {
  const body = ['**Video** (PC only)', '- **New:** a', '- **Small fixes:** b', '**App**', '- **Fixed:** c (PC only)', '- **Better:** d', '- **Better:** e']
  expect(firstChanges({ version: '1.0.0', body })).toEqual({ lines: ['**New:** a', '**Fixed:** c', '**Better:** d'], total: 5 })
  expect(firstChanges({ version: '1.0.0', body: ['**App**', '- **Petites corrections :** b'] })).toEqual({ lines: ['**Petites corrections :** b'], total: 1 })
  expect(firstChanges({ version: '1.0.0', body: [] })).toEqual({ lines: [], total: 0 })
})
