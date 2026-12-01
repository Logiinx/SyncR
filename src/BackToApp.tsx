import { useEffect } from 'react'
import Dialog from './Dialog'
import { t, useLanguage } from './i18n'

// Shown instead of the app on the web page that a sign-in started by the Android app comes back
// to (in the browser sheet over the app): hands the answer to the app through its syncr://signin
// link (signIn.ts). The browser may refuse to open an app by itself: then the button does it.
function BackToApp({ link }: { link: string }) {
  useLanguage()
  useEffect(() => {
    location.href = link
  }, [link])
  return (
    <Dialog
      request={{
        title: t('Back to SyncR'),
        message: t("SyncR finishes the sign-in. If it doesn't open by itself, tap Open SyncR."),
        confirmLabel: t('Open SyncR'),
        noCancel: true,
        onConfirm: () => (location.href = link),
      }}
      onClose={() => {}}
    />
  )
}

export default BackToApp
