import type { AppMinute, AppsAnswer } from './hardwareApps'
import { SPAN, type Jump } from './hardwareCauses'
import { capitalize, t } from './i18n'

// What the hardware graph says about a moment (HardwareGraph.tsx): the jump there and what caused it,
// or the busiest app, then the 3 busiest for the CPU and for the GPU. Mockup:
// .claude/mockups/hardware-causes.html, A and D.

// Windows' own programs, in plain words: many can't be asked their name, and it says little ("Host
// Process for Windows Services"). By file, in lower case like all of them (hardware_apps.rs).
const windowsUpdate = () => t('Windows Update')
const antivirus = () => t('Windows antivirus')
const search = () => t('Windows search')
const services = () => t('Windows services')
const itself = () => t('Windows itself')
const PLAIN: Record<string, () => string> = {
  'tiworker.exe': windowsUpdate,
  'trustedinstaller.exe': windowsUpdate,
  'mousocoreworker.exe': windowsUpdate,
  'wuauclt.exe': windowsUpdate,
  'msmpeng.exe': antivirus,
  'mpdefendercoreservice.exe': antivirus,
  'nissrv.exe': antivirus,
  'searchindexer.exe': search,
  'searchprotocolhost.exe': search,
  'searchfilterhost.exe': search,
  'svchost.exe': services,
  'services.exe': services,
  'system': itself,
  'registry': itself,
  'memory compression': itself,
  'csrss.exe': itself,
  'dwm.exe': () => t('Windows display'),
  'audiodg.exe': () => t('Windows sound'),
  'compattelrunner.exe': () => t('Windows diagnostics'),
  'explorer.exe': () => t('File Explorer'),
}

type Names = Record<string, string>
const appName = (file: string, names: Names) => PLAIN[file]?.() ?? names[file] ?? capitalize(file.replace(/\.exe$/, ''))
// For the tooltip: "Windows Modules Installer Worker (tiworker.exe)"
const realName = (file: string, names: Names) => (names[file] ? `${names[file]} (${file})` : file)

// The apps' minutes the graph has: all of them first, then the last one again and the new ones
export interface Seen {
  minutes: AppMinute[] // oldest first
  names: Names
}
export function withAnswer(before: Seen | null, answer: Extract<AppsAnswer, { locked: false }>): Seen {
  const kept = before?.minutes.filter(({ minute }) => minute < answer.since) ?? []
  return { minutes: [...kept, ...answer.minutes], names: { ...before?.names, ...answer.names } }
}

export interface BusyApp {
  name: string
  real: string
  percent: number
}

const SHOWN = 3
const LEAST = 0.5 // %: under it, it would show as 0 %

// The busiest apps from one minute to another (both included), for the CPU or the GPU. Files with the
// same plain name count as one.
export function busiest({ minutes, names }: Seen, from: number, to: number, which: 'cpu' | 'gpu'): BusyApp[] {
  const list = minutes.filter(({ minute }) => minute >= from && minute <= to)
  const reads = list.reduce((sum, one) => sum + one.reads, 0)
  const sums = new Map<string, { sum: number; files: Set<string> }>()
  for (const one of list) {
    for (const [file, values] of Object.entries(one.apps)) {
      const n = values[which === 'cpu' ? 0 : 1]
      if (n === 0) continue
      const name = appName(file, names)
      const app = sums.get(name) ?? { sum: 0, files: new Set() }
      app.sum += n
      app.files.add(file)
      sums.set(name, app)
    }
  }
  return [...sums]
    .map(([name, { sum, files }]) => ({ name, real: [...files].map((file) => realName(file, names)).join(', '), percent: Math.min(100, sum / reads) }))
    .filter(({ percent }) => percent >= LEAST)
    .sort((a, b) => b.percent - a.percent)
    .slice(0, SHOWN)
}

export interface Story {
  title: string
  real?: string // the app's real name, for the tooltip
  note: string
  jump: Jump | null
  cpu: BusyApp[]
  gpu: BusyApp[]
}

const MOSTLY = 15 // %: the busiest app does less than this, nothing much is going on

// The minutes from one to another, both included. jump: the one there, if any; recorded: the graph has
// readings then; now: nothing is pointed at.
export function storyOf(seen: Seen, from: number, to: number, { jump, recorded, now }: { jump: Jump | null; recorded: boolean; now: boolean }): Story {
  if (jump) {
    // The apps just after a rise, just before a drop: that's when the one to blame was working
    const start = jump.up ? jump.minute : jump.minute - SPAN
    const apps = { cpu: busiest(seen, start, start + SPAN - 1, 'cpu'), gpu: busiest(seen, start, start + SPAN - 1, 'gpu') }
    const { cause } = jump
    if (cause.kind === 'none') {
      const heatNote = jump.up ? t('Maybe the fans or a warmer room') : t('Maybe the fans or a cooler room')
      return { title: t('No app stands out'), note: cause.heat ? heatNote : t('Maybe several apps at once'), jump, ...apps }
    }
    const app = appName(cause.file, seen.names)
    const title = {
      opened: () => t('{app} opened', { app }),
      closed: () => t('{app} closed', { app }),
      busy: () => t('{app} got busy', { app }),
      calm: () => t('{app} calmed down', { app }),
    }[cause.kind]()
    return { title, real: realName(cause.file, seen.names), note: t('Likely cause'), jump, ...apps }
  }
  if (!seen.minutes.some(({ minute }) => minute >= from && minute <= to)) {
    const none = { jump: null, cpu: [], gpu: [] }
    if (now) return { title: t('No app recorded yet'), note: '', ...none }
    if (recorded) return { title: t('No app recorded then'), note: '', ...none }
    return { title: t('Nothing recorded then'), note: t('PC asleep or off, or SyncR closed'), ...none }
  }
  const [cpu, gpu] = [busiest(seen, from, to, 'cpu'), busiest(seen, from, to, 'gpu')]
  const most = [...cpu, ...gpu].sort((a, b) => b.percent - a.percent)[0]
  const mostly = most?.percent >= MOSTLY
  return { title: mostly ? t('Mostly {app}', { app: most.name }) : t('Nothing much going on'), real: mostly ? most.real : undefined, note: now ? '' : t('No big change here'), jump: null, cpu, gpu }
}

// The arrows under the graph: two closer than this can't both show, the bigger jump does
const APART = 11
export interface Mark {
  x: number
  up: boolean
  jumps: Jump[] // the ones it stands for
}
export function marksOf(placed: { jump: Jump; x: number }[]): Mark[] {
  const marks: Mark[] = []
  for (const { jump, x } of [...placed].sort((a, b) => b.jump.size - a.jump.size)) {
    const near = marks.filter((mark) => Math.abs(mark.x - x) < APART).sort((a, b) => Math.abs(a.x - x) - Math.abs(b.x - x))[0]
    if (near) near.jumps.push(jump)
    else marks.push({ x, up: jump.up, jumps: [jump] })
  }
  return marks
}
