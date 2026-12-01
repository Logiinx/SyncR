import Dialog from './Dialog'
import { t, useLanguage } from './i18n'
import { startFresh } from './localDb'
import { isPcApp } from './platform'

// Shown instead of the app when the notes on this device are sealed (sealing.ts) but the system
// (Windows, Android) didn't give back their key (localDb.ts), e.g. after Windows was reinstalled.
// "Try again" (or closing it) reloads.
function KeyMissing() {
  useLanguage()
  let starting = false
  return (
    <Dialog
      request={{
        title: isPcApp() ? t("Notes on this PC can't be opened") : t("Notes on this phone can't be opened"),
        message: isPcApp()
          ? t("Windows didn't give back the key that unlocks SyncR's notes on this PC (for example after Windows was reinstalled). Your synced notes are safe in Dropbox: \"Start fresh\" downloads them again, but changes that weren't synced yet are lost.")
          : t("Android didn't give back the key that unlocks SyncR's notes on this phone. Your synced notes are safe in Dropbox: \"Start fresh\" downloads them again, but changes that weren't synced yet are lost."),
        cancelLabel: t('Try again'),
        confirmLabel: t('Start fresh'),
        danger: true,
        onConfirm: () => {
          starting = true
          void startFresh().finally(() => location.reload())
        },
      }}
      onClose={() => !starting && location.reload()}
    />
  )
}

export default KeyMissing
