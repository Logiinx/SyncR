import { expect, test } from 'vitest'
import { realPicture } from '../src/videoPicture'

// Twitch's "?" while a stream is live counts as no picture (videoPicture.ts)
test.each([
  ['https://vod-secure.twitch.tv/_404/404_processing_320x180.png', null],
  ['https://static-cdn.jtvnw.net/cf_vods/abc/thumb/thumb0-320x180.jpg', 'https://static-cdn.jtvnw.net/cf_vods/abc/thumb/thumb0-320x180.jpg'],
  ['', null],
  [null, null],
  [undefined, null],
])('the picture to show for %s', (thumbnail, shown) => expect(realPicture(thumbnail)).toBe(shown))
