import { t } from './i18n'

// Why a video points to a folder, short: "same channel + “hike”, “island”" (a suggestion, a rule tried)
export function clueReason({ sameChannel, words }: { sameChannel: boolean; words: string[][] }) {
  const quoted = words.map((group) => group.map((word) => t('“{word}”', { word })).join(', '))
  return [sameChannel ? t('same channel') : '', ...quoted].filter(Boolean).join(' + ')
}
