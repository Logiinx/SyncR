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

describe('the update box', () => {
  // "Video: New a, Fixed b" for each area shown
  const shown = (...body: string[]) => firstChanges(release(...body)).areas.map(({ name, lines }) => `${name}: ${lines.join(', ').replaceAll('**', '').replaceAll(':', '')}`)

  it('shows the first change of each area, up to three', () => {
    const body = ['**Video** (PC only)', '- **New:** a', '- **New:** b', '**Games**', '- **New:** c (PC only)', '**App**', '- **Fixed:** d', '**Notes**', '- **Fixed:** e']
    expect(shown(...body)).toEqual(['Video: New a', 'Games: New c', 'App: Fixed d'])
    expect(firstChanges(release(...body)).total).toBe(5)
  })

  it('takes the next ones when there are fewer areas, in the order of the changelog', () => {
    expect(shown('**Video**', '- **New:** a', '- **New:** b', '- **New:** c', '**App**', '- **Fixed:** d')).toEqual(['Video: New a, New b', 'App: Fixed d'])
    expect(shown('**Video**', '- **New:** a', '**App**', '- **Fixed:** b', '- **Fixed:** c', '- **Fixed:** d')).toEqual(['Video: New a', 'App: Fixed b, Fixed c'])
    expect(shown('**Video**', '- **New:** a', '- **New:** b', '- **New:** c', '- **New:** d')).toEqual(['Video: New a, New b, New c'])
  })

  it('leaves small fixes out, unless there is nothing else', () => {
    expect(shown('**Video**', '- **Small fixes:** a', '**App**', '- **Fixed:** b')).toEqual(['App: Fixed b'])
    expect(shown('**App**', '- **Petites corrections :** a')).toEqual(['App: Petites corrections  a'])
  })

  it('has no title for a change without an area, and nothing for an empty version', () => {
    expect(firstChanges(release('- **New:** a')).areas).toEqual([{ name: '', lines: ['**New:** a'] }])
    expect(firstChanges(release())).toEqual({ areas: [], total: 0 })
  })
})
