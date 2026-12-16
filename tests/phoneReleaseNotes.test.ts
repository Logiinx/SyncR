import { describe, expect, it } from 'vitest'
import { hasPhoneChanges, phoneRelease } from '../src/releaseNotes'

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
