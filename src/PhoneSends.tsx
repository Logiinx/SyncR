import { Upload, X } from 'lucide-react'
import { t } from './i18n'
import { ErrorLine } from './ErrorBox'
import { closeSend, sendLine, sendTitle, tryAgain, type SendRow } from './phoneFiles'

// The sends at the top of the 📱 list (phoneFiles.ts; mockup phone-send.html 2A): name, how far
// it is and the speed, a bar, ✕ to cancel; "Sent" in green, then gone; failed = red line, Try
// again and ✕; sent but for files that couldn't be read = red line and ✕.
export function PhoneSends({ rows }: { rows: SendRow[] }) {
  return (
    <>
      {rows.map((row) => {
        const line = sendLine(row)
        const ended = row.state === 'failed' || row.state === 'sent'
        const red = row.state === 'failed' || row.missed > 0
        const share = row.total > 0 ? Math.min(1, row.done / row.total) : 0
        return (
          <div key={row.id} className="phone-send">
            <span className="phone-send-icon">
              <Upload size={15} />
            </span>
            <div className="phone-send-mid">
              <div className="phone-send-name" title={row.paths.join('\n')}>
                {sendTitle(row)}
              </div>
              <div className={`phone-send-line${row.state === 'sent' && !red ? ' ok' : ''}`} title={line}>
                {red ? <ErrorLine>{line}</ErrorLine> : line}
              </div>
              {(row.state === 'waiting' || row.state === 'sending') && (
                <div className="phone-send-bar">
                  <i style={{ width: `${share * 100}%` }} />
                </div>
              )}
            </div>
            {row.state === 'failed' && row.paths.length > 0 && (
              <button className="phone-send-again" onClick={() => tryAgain(row)}>
                {t('Try again')}
              </button>
            )}
            {(row.state !== 'sent' || row.missed > 0) && (
              <button
                className="phone-send-close"
                onClick={() => closeSend(row)}
                title={ended ? t('Close') : t('Cancel')}
                aria-label={ended ? t('Close') : t('Cancel')}
              >
                <X size={15} />
              </button>
            )}
          </div>
        )
      })}
    </>
  )
}
