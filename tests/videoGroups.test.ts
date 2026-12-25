import { describe, expect, test, vi } from 'vitest'
import fc from 'fast-check'

// To watch's groups (videoGroups.ts): which one a video goes in, and their order

vi.mock('../src/i18n', () => ({ t: (text: string) => text, locale: () => 'en' }))

const { groupVideos, lengthKey } = await import('../src/videoGroups')

const min = 60

describe('lengthKey', () => {
  test('20 min is an episode, 1 h a long one', () => {
    expect(lengthKey({ duration: 20 * min - 1 })).toBe('quick')
    expect(lengthKey({ duration: 20 * min })).toBe('episode')
    expect(lengthKey({ duration: 60 * min - 1 })).toBe('episode')
    expect(lengthKey({ duration: 60 * min })).toBe('long')
  })
  test('a stream still live is a long one, however short so far', () => {
    expect(lengthKey({ duration: 0, live: true })).toBe('long')
  })
})

describe('groupVideos', () => {
  const video = fc.record({ addedAt: fc.nat(1000), duration: fc.nat(3 * 60 * min), live: fc.boolean(), channel: fc.constantFrom('a', 'b', 'c', 'd') })
  const by = fc.constantFrom('newest' as const, 'length' as const, 'channel' as const, 'months' as const)

  test('nothing lost or twice, no empty group, newest first in each', () => {
    fc.assert(
      fc.property(fc.array(video, { maxLength: 40 }), by, (videos, how) => {
        const groups = groupVideos(videos, how, (one) => one.channel)
        const shown = groups.flatMap((group) => group.videos)
        expect(shown.length).toBe(videos.length)
        expect(new Set(shown)).toEqual(new Set(videos))
        expect(new Set(groups.map((group) => group.key)).size).toBe(groups.length)
        for (const group of groups) {
          expect(group.videos.length).toBeGreaterThan(0)
          const added = group.videos.map((one) => one.addedAt)
          expect(added).toEqual([...added].sort((a, b) => b - a))
        }
      }),
    )
  })

  test('Length goes from quick to long, Channel by its latest added video', () => {
    fc.assert(
      fc.property(fc.array(video, { maxLength: 40 }), (videos) => {
        const lengths = groupVideos(videos, 'length', (one) => one.channel).map((group) => group.key)
        expect(lengths).toEqual(['quick', 'episode', 'long'].filter((key) => lengths.includes(key)))
        const latest = groupVideos(videos, 'channel', (one) => one.channel).map((group) => group.videos[0].addedAt)
        expect(latest).toEqual([...latest].sort((a, b) => b - a))
      }),
    )
  })
})
