import { t } from './i18n'
import { isPcApp } from './platform'

// Which kind of device this is, shown with conflict copies and note history versions
export function deviceName() {
  if (isPcApp()) return 'PC'
  if (/Android|iPhone|iPad/i.test(navigator.userAgent)) return 'phone'
  return 'browser'
}

// Its name on screen ("pc": as written in a history version's file name)
export const deviceLabel = (device: string) =>
  device === 'pc' ? 'PC' : device === 'phone' ? t('Phone') : device === 'browser' ? t('Browser') : device
