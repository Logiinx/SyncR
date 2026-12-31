import { describe, expect, it } from 'vitest'
import { flowMoves, flowPlaces, shelfSpot } from '../src/videoFlow'

describe('flowPlaces', () => {
  it('fills a line, then starts another', () => {
    expect(flowPlaces([100, 100, 100], 210, 10)).toEqual([{ left: 0, row: 0 }, { left: 110, row: 0 }, { left: 0, row: 1 }])
  })
  it('keeps one wider than the room on a line of its own', () => {
    expect(flowPlaces([50, 300, 50], 200, 10).map((place) => place.row)).toEqual([0, 1, 2])
  })
})

describe('flowMoves', () => {
  it('moves nothing when it stays', () => {
    expect(flowMoves([40, 60, 80], 1, 1, 500, 10, 40)).toEqual([{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }])
  })
  it('closes up by the dragged one’s own width', () => {
    // 40 to the end: the others go left by 40 + 10
    expect(flowMoves([40, 60, 80], 0, 2, 500, 10, 40)).toEqual([{ x: 160, y: 0 }, { x: -50, y: 0 }, { x: -50, y: 0 }])
  })
  it('takes one to another line when it no longer fits', () => {
    // 100 + 100 on the first line, 50 on the second: the 50 first pushes the second 100 down
    expect(flowMoves([100, 100, 50], 2, 0, 210, 10, 40)).toEqual([{ x: 60, y: 0 }, { x: -110, y: 40 }, { x: 0, y: -40 }])
  })
})

describe('shelfSpot', () => {
  // Five folders, three a line: 100 x 80, 10 px between columns and lines
  const slots = [0, 1, 2, 3, 4].map((i) => ({ x: (i % 3) * 110, y: Math.floor(i / 3) * 90, width: 100, height: 80 }))
  const grid = (place: number, x: number, y: number, takes = () => true) => shelfSpot(slots, place, { x, y }, { inColumn: false, takes })
  it('goes into the one whose middle half it is on, the others where they are', () => {
    expect(grid(0, 160, 40)).toEqual({ place: 0, into: 0 }) // the second place shows the first of the others
    expect(grid(2, 160, 40)).toEqual({ place: 2, into: 1 }) // the third is free: the second place shows the second one
  })
  it('goes before or after it on its sides', () => {
    expect(grid(0, 115, 40)).toEqual({ place: 0, into: null }) // just before the next one: where it is
    expect(grid(0, 205, 40)).toEqual({ place: 1, into: null })
    expect(grid(4, 5, 40)).toEqual({ place: 0, into: null })
    expect(grid(4, 95, 40)).toEqual({ place: 1, into: null })
  })
  it('stays on the free place, its middle too', () => {
    expect(grid(1, 160, 40)).toEqual({ place: 1, into: null })
  })
  it('is before or after one that does not take it, never into it', () => {
    expect(grid(0, 150, 40, () => false)).toEqual({ place: 0, into: null })
    expect(grid(0, 170, 40, () => false)).toEqual({ place: 1, into: null })
  })
  it('past the last one: last, on another line too', () => {
    expect(grid(0, 320, 130)).toEqual({ place: 4, into: null })
  })
  it('between two lines: one of them, never none', () => {
    for (let y = 80; y <= 90; y++) expect(grid(0, 50, y)).not.toBeNull()
  })
  it('off them all: nowhere', () => {
    expect(grid(0, 50, 200)).toBeNull()
    expect(grid(0, 50, -20)).toBeNull()
    expect(shelfSpot([], 0, { x: 0, y: 0 }, { inColumn: false, takes: () => true })).toBeNull()
  })
  it('one under the other: by the height', () => {
    const rows = [0, 1, 2].map((i) => ({ x: 0, y: i * 60, width: 900, height: 60 }))
    const list = (place: number, y: number) => shelfSpot(rows, place, { x: 40, y }, { inColumn: true, takes: () => true })
    expect(list(0, 90)).toEqual({ place: 0, into: 0 })
    expect(list(0, 110)).toEqual({ place: 1, into: null })
    expect(list(2, 5)).toEqual({ place: 0, into: null })
  })
})
