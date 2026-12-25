import { describe, expect, it } from 'vitest'
import { flowMoves, flowPlaces } from '../src/videoFlow'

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
