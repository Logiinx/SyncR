import { expect, test } from 'vitest'
import { shortTitle } from '../src/videoShortTitle'

// Twitch titles in the lists, without the chat !commands at their end (videoShortTitle.ts)

const twitch = (title: string) => shortTitle({ platform: 'twitch', title })

test.each([
  ['[SUBATHON MIAMI 2.1] Day 3 | !holy !subathon !resub', '[SUBATHON MIAMI 2.1] Day 3'],
  ['Day 3 - !a | !b', 'Day 3'],
  ['Day 3 !a, !b & !c + !d', 'Day 3'],
  ['Day 3 (!drops)', 'Day 3'],
  ['Day 3 [!a !b]', 'Day 3'],
  ['Opening (!dv, !tiktok, !insta) | !sub', 'Opening'],
  ['Day 3 (tomorrow !quiz) | !sub', 'Day 3 (tomorrow !quiz)'],
  ['On code en C++ | !été', 'On code en C++'],
  ['Aux commandes ! !free', 'Aux commandes !'],
])('a Twitch title without its last commands: %s', (title, short) => expect(twitch(title)).toBe(short))

test.each(['!drops on, new season', 'On gagne enfin !', 'Wow!!', '1v1 !1000', 'Day 3 |', 'Hey!you', '!holy !free'])('a Twitch title left as it is: %s', (title) => expect(twitch(title)).toBe(title))

test("a YouTube title is never shortened: its last !word can be the title's", () => {
  expect(shortTitle({ platform: 'youtube', title: 'Stop using !important' })).toBe('Stop using !important')
})
