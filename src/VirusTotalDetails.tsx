import { t } from './i18n'
import { fillIn } from './richText'
import { type Known, checkedWhen, isOld, verdictDetail } from './virustotalAnswer'

// More about a VirusTotal result, the same in its window (virustotalWindow.tsx) and in Settings' list
// (VirusTotalFiles.tsx)

// "Checked by 71 antivirus programs, 2 days ago": the date in orange when it's old
export function More({ answer }: { answer: Known }) {
  const detail = verdictDetail(answer)
  const when = checkedWhen(answer)
  return isOld(answer) && detail && when ? fillIn(detail, when, <span className="virustotal-old">{when}</span>) : detail
}

// Which antivirus found what
export function FoundBy({ answer: { names } }: { answer: Known }) {
  if (names.length === 0) return null
  return (
    <ul className="virustotal-found">
      {names.map(({ by, what }) => (
        <li key={by}>
          <span>{by}</span>
          <span>{what || t('Suspicious|file')}</span>
        </li>
      ))}
    </ul>
  )
}

export const OldResult = ({ answer }: { answer: Known }) =>
  isOld(answer) && <p className="virustotal-old">{t('This result is old: antivirus programs may know more now.')}</p>

// A file it doesn't know. allowed: Settings → Files it doesn't know
export function UploadQuestion({ tooBig, allowed }: { tooBig: boolean; allowed: boolean }) {
  if (tooBig) return <p>{t('It’s too big to upload to VirusTotal.')}</p>
  if (!allowed) return <p>{t('Uploading files is off in Settings.')}</p>
  return <p>{t('Upload it? VirusTotal shares uploaded files and their names with its partners, so don’t send anything private.')}</p>
}
