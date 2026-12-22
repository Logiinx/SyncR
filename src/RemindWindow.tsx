import { useEffect, useState } from 'react'
import { t } from './i18n'
import Dialog, { type DialogRequest } from './Dialog'
import EventDialog from './EventDialog'
import { isConnected } from './google'
import { REMIND_EVENT, type RemindRequest } from './remindMe'

// New events go to Google Calendar, so it must be connected on this device
export const connectFirst = (): DialogRequest => ({
  title: t('Connect Google Calendar'),
  message: t('New events go to your Google Calendar. Connect it first in Settings → Alerts.'),
  confirmLabel: 'OK',
  noCancel: true,
  onConfirm: () => {},
})

// New event, opened by "Remind me…" over whatever is shown (remindMe.ts)
function RemindWindow() {
  const [request, setRequest] = useState<RemindRequest | null>(null)
  const [dialog, setDialog] = useState<DialogRequest | null>(null)

  useEffect(() => {
    const onAsk = (e: Event) => {
      if (isConnected()) setRequest((e as CustomEvent<RemindRequest>).detail)
      else setDialog(connectFirst())
    }
    window.addEventListener(REMIND_EVENT, onAsk)
    return () => window.removeEventListener(REMIND_EVENT, onAsk)
  }, [])

  return (
    <>
      {request && <EventDialog event={null} title={request.title} source={request.source} onClose={() => setRequest(null)} />}
      {dialog && <Dialog request={dialog} onClose={() => setDialog(null)} />}
    </>
  )
}

export default RemindWindow
