// A Twitch title for the lists, without the chat !commands at its end ("… | !holy !sub"): they took
// the room of the useful part (user, 2026-12-26). Display only: saved, searched and filed whole. Not
// YouTube's: there a last "!word" can be the title itself ("Stop using !important").
// The last command, or a last pair of brackets with only commands in it
const LAST_COMMAND = /(^|[\s|•·,;/&+])(?:!\p{L}[\p{L}\p{N}_-]*|[([](?:[\s|•·,;/&+]*!\p{L}[\p{L}\p{N}_-]*)+\s*[)\]])$/u
const LEFT_OVER = /[\s|•·,;][\s|•·,;:/&+~–—-]*$/u // the separator that was before it
export function shortTitle({ platform, title }: { platform: string; title: string }) {
  if (platform !== 'twitch') return title
  let short = title.trim()
  while (LAST_COMMAND.test(short)) short = short.replace(LAST_COMMAND, '$1').replace(LEFT_OVER, '')
  return short || title // only commands: kept
}
