import { decimal, t } from './i18n'

// 1234567 → "1.2 MB"
export function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} ${t('B')}`
  const units = [t('KB'), t('MB'), t('GB')]
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value < 10 ? decimal(value, 1) : Math.round(value)} ${units[unit]}`
}
