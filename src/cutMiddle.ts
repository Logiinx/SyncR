// The last letters of a file's name, always shown when it's cut
export const ENDING = 12

// The longest version of a name that fits, its middle replaced by "…"
export function cutMiddle(name: string, fits: (text: string) => boolean) {
  if (fits(name)) return name
  const letters = [...name] // never half an emoji
  const end = letters.slice(-ENDING).join('')
  const cutTo = (length: number) => `${letters.slice(0, length).join('').trimEnd()}…${end}`
  let low = 0
  let high = Math.max(0, letters.length - ENDING - 1)
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (fits(cutTo(middle))) low = middle
    else high = middle - 1
  }
  return cutTo(low)
}
