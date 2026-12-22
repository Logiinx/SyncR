// Lower case without accents ("ete" finds "été"), plus for each folded character the index it came
// from in the original text (one character can fold into several, e.g. "İ"), to mark what was found.
// Used by the search across notes (noteSearch.ts) and in the open note (noteFind.ts).
export function fold(text: string) {
  let folded = ''
  const from: number[] = []
  for (let i = 0; i < text.length; i++) {
    const part = text[i].toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
    folded += part
    for (let j = 0; j < part.length; j++) from.push(i)
  }
  return { folded, from }
}
