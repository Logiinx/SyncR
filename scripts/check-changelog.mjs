// Fails the build when CHANGELOG.fr.md doesn't follow CHANGELOG.md line by line: same versions,
// same areas, same number of lines, each starting with its tag (New: = Nouveau :). New-style lines
// must follow the tag order inside an area and stay short. Older versions keep the old verbs (Added = Ajout).
// Also fails when a module of Settings isn't an area, or an area has no icon.
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const lines = (name) => readFileSync(ROOT + name, 'utf8').split(/\r?\n/)
// A module has its name in Settings. A new one also gets its icon in AREA_ICONS (src/WhatsNew.tsx).
const AREAS = {
  Notes: 'Notes', Board: 'Board', Reminders: 'Rappels', Games: 'Jeux', Mail: 'Mail', Video: 'Vidéo', Sync: 'Synchronisation', App: 'Application',
  Phone: 'Téléphone', 'Air purifier': 'Purificateur d’air', 'Performance overlay': 'Overlay de performances', 'Hardware monitor': 'Moniteur matériel',
  'Mouse battery': 'Batterie de la souris', Spotify: 'Spotify', 'Window Layout': 'Disposition des fenêtres', 'Keyboard language': 'Langue du clavier',
  'Black screen': 'Écran noir', VirusTotal: 'VirusTotal',
}
const VERBS = { Added: 'Ajout', Improved: 'Amélioration', Changed: 'Changement', Removed: 'Suppression', Fixed: 'Correction' }
const TAGS = { New: 'Nouveau', Better: 'Amélioré', Changed: 'Changé', Removed: 'Supprimé', Fixed: 'Corrigé', 'Small fixes': 'Petites corrections' }
const ORDER = Object.keys(TAGS)
const MAX_LENGTH = 90 // visible characters of an English line (aim for ~70)
// A dim tag at the end of an area's name (Mail, Video) or a line: only on the PC
const PC_ONLY = { en: ' (PC only)', fr: ' (PC uniquement)' }

const english = lines('CHANGELOG.md')
const french = lines('CHANGELOG.fr.md')
const errors = []
const start = (all) => all.findIndex((line) => line.startsWith('## ')) // the titles above it differ

const en = english.slice(start(english))
const fr = french.slice(start(french))
if (en.length !== fr.length) errors.push(`CHANGELOG.md has ${en.length} lines from the first version on, CHANGELOG.fr.md ${fr.length}`)
let version = ''
let lastTag = -1 // the previous line's tag in this area, for the order
for (let i = 0; i < Math.min(en.length, fr.length) && errors.length < 10; i++) {
  const [a, b] = [en[i], fr[i]]
  if (a.startsWith('## ')) version = a
  if (!a.startsWith('- ')) lastTag = -1
  const where = `CHANGELOG.fr.md, ${version}: "${b.slice(0, 60)}" for "${a.slice(0, 60)}"`
  if (a.endsWith(PC_ONLY.en) !== b.endsWith(PC_ONLY.fr)) errors.push(`${where}: "${PC_ONLY.en.trim()}" = "${PC_ONLY.fr.trim()}" on both`)
  if (a.startsWith('## ') || !a.trim()) {
    if (a !== b) errors.push(where)
    continue
  }
  const tag = a.match(/^- \*\*([\w ]+):\*\* /)
  if (tag) {
    const at = ORDER.indexOf(tag[1])
    if (at < 0) errors.push(`CHANGELOG.md, ${version}: unknown tag "${tag[1]}"`)
    else if (!b.startsWith(`- **${TAGS[tag[1]]} :** `)) errors.push(where)
    if (at >= 0 && at < lastTag) errors.push(`CHANGELOG.md, ${version}: "${tag[1]}" after "${ORDER[lastTag]}" (order: ${ORDER.join(', ')})`)
    lastTag = Math.max(lastTag, at)
    const length = [...a.slice(2).replace(/\*\*/g, '').replace(PC_ONLY.en, '')].length
    if (length > MAX_LENGTH) errors.push(`CHANGELOG.md, ${version}: ${length} characters, max ${MAX_LENGTH}: "${a.slice(0, 60)}"`)
    continue
  }
  const verb = a.match(/^- \*\*(\w+)\*\* /)
  if (verb) {
    if (!b.startsWith(`- **${VERBS[verb[1]]}** `)) errors.push(where)
    const number = version.match(/\[(\d+)\.(\d+)\./)
    const old = number && +number[1] === 0 && +number[2] < 60 // Unreleased and 0.60.0 on use the tags
    if (!old)
      errors.push(`CHANGELOG.md, ${version}: old verb "${verb[1]}", use a tag (${ORDER.join(', ')})`)
    continue
  }
  const area = a.match(/^\*\*([\w ]+)\*\*( \(PC only\))?$/)
  if (!area || b !== `**${AREAS[area[1]]}**${area[2] ? PC_ONLY.fr : ''}`) errors.push(where)
}

// A new module: an area above, its icon in both languages, and a commit area (that file is only on the developer's PC)
const modules = [...lines('src/SettingsDialog.tsx').join('\n').matchAll(/name: t\('([^'|]+)[^']*'\).*\bmodule: true/g)].map((m) => m[1])
const icons = (lines('src/WhatsNew.tsx').join('\n').match(/const AREA_ICONS.*= \{([^}]*)\}/)?.[1] ?? '')
  .split(',').map((entry) => entry.split(':')[0].trim().replace(/^'|'$/g, ''))
const commitAreas = existsSync(ROOT + '.claude/commit-areas') ? lines('.claude/commit-areas') : null
if (!modules.length) errors.push('No module found in src/SettingsDialog.tsx: did its list change?')
for (const name of modules) if (!AREAS[name]) errors.push(`Module "${name}": add it to AREAS in scripts/check-changelog.mjs`)
for (const [name, inFrench] of Object.entries(AREAS)) {
  for (const one of new Set([name, inFrench])) if (!icons.includes(one)) errors.push(`Area "${one}": no icon in AREA_ICONS (src/WhatsNew.tsx)`)
  if (commitAreas && !commitAreas.includes(name)) errors.push(`Area "${name}": add it to .claude/commit-areas`)
}

if (errors.length) {
  console.error(errors.join('\n'))
  process.exit(1)
}
console.log('Changelog check passed')
