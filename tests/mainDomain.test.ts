import { describe, expect, it } from 'vitest'
import { mainDomain } from '../src/mainDomain'

describe('mainDomain', () => {
  it('keeps the last two parts', () => {
    expect(mainDomain('m.youtube.com')).toBe('youtube.com')
    expect(mainDomain('old.reddit.com')).toBe('reddit.com')
    expect(mainDomain('a.b.news.amazon.com')).toBe('amazon.com')
    expect(mainDomain('x.com')).toBe('x.com')
    expect(mainDomain('Store.SteamPowered.com.')).toBe('steampowered.com')
  })

  it('keeps two-part endings whole', () => {
    expect(mainDomain('shop.example.co.uk')).toBe('example.co.uk')
    expect(mainDomain('www.abc.net.au')).toBe('abc.net.au')
  })

  it('leaves addresses and one-part names alone', () => {
    expect(mainDomain('192.168.1.10')).toBe('192.168.1.10')
    expect(mainDomain('localhost')).toBe('localhost')
    expect(mainDomain('[::1]')).toBe('[::1]')
  })
})
