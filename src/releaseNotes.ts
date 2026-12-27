// The changelog's notes, read for "What's new" (WhatsNew.tsx). Here without any window code, so
// the tests can use it.

export interface Release {
  version: string
  date?: number // from the heading's "- 2026-11-12"; an update's notes have none
  body: string[] // the lines under the version heading
}

// "1.10.0" is newer than "1.9.2"
export function isNewer(version: string, than: string) {
  const parts = (text: string) => text.replace(/^v/, '').split('.').map((part) => parseInt(part, 10) || 0)
  const [a, b] = [parts(version), parts(than)]
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0)
  }
  return false
}

// "**Video**": an area's name, on a line of its own
export const AREA = /^\*\*([^*]+)\*\*$/
// " (PC only)" at the end of an area's name or a line: shown as a small dim tag (like Settings'
// "synced"), in the changelog's own language (i18n-ok: changelog text, not shown texts)
export const PC_ONLY = / \((PC only|PC uniquement)\)$/

// On a phone (user, 2026-12-16): the release without its PC-only changes (lines tagged " (PC only)",
// and every line of an area tagged so), and how many were left out. An area left empty goes too.
export function phoneRelease(release: Release): [Release, number] {
  const body: string[] = []
  let heading: string | null = null // the area's name, kept once one of its lines is
  let pcArea = false
  let hidden = 0
  for (const line of release.body) {
    const text = line.replace(PC_ONLY, '')
    if (/^###\s/.test(text) || AREA.test(text)) {
      heading = line
      pcArea = PC_ONLY.test(line)
    }
    else if (pcArea || (line.startsWith('- ') && PC_ONLY.test(line))) hidden += line.startsWith('- ') ? 1 : 0
    else {
      if (heading) body.push(heading)
      heading = null
      body.push(line)
    }
  }
  return [{ ...release, body }, hidden]
}

// An area's last line, shown dimmer so the real changes stand out
export const SMALL_FIXES = /^\*\*(Small fixes|Petites corrections)\b/

// The update's box: the first few changes (small fixes only when there's nothing else), without
// their " (PC only)", and how many there are in all
export function firstChanges(release: Release, count = 3): { lines: string[]; total: number } {
  const all = release.body.filter((line) => line.startsWith('- ')).map((line) => line.slice(2).replace(PC_ONLY, ''))
  const real = all.filter((line) => !SMALL_FIXES.test(line))
  return { lines: (real.length ? real : all).slice(0, count), total: all.length }
}

// Something in these releases for the phone (else the window doesn't open there)
export function hasPhoneChanges(releases: Release[]) {
  return releases.some((release) => phoneRelease(release)[0].body.length > 0)
}
