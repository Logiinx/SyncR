import type { ReactNode } from 'react'
import { TriangleAlert } from 'lucide-react'
import type { Crash } from './CrashBoundary'
import { t } from './i18n'
import { useCopy } from './useCopy'

// What a crash says, the same everywhere: in SyncR's own windows (CrashMessage.tsx) and in VirusTotal's
// (virustotalWindow.tsx). A file of its own, so that small window doesn't load the app's database.
function CrashText(props: { crash: Crash; title: string; text: string; small?: boolean; children: ReactNode }) {
  const { state, copy } = useCopy(props.crash.details)
  return (
    <div className={props.small ? 'crash-message small' : 'crash-message'} role="alert">
      <TriangleAlert className="crash-icon" size={props.small ? 20 : 24} strokeWidth={1.6} />
      <h2>{props.title}</h2>
      <p>{props.text}</p>
      <div className="crash-buttons">
        {props.children}
        {/* Both texts in one place, so the button keeps its width when it says "Copied" */}
        <button className="setting-button crash-copy" onClick={copy}>
          <span className={state ? 'away' : undefined}>{t('Copy details')}</span>
          {state && <span>{state === 'copied' ? t('Copied') : t('Not copied')}</span>}
        </button>
      </div>
    </div>
  )
}

export default CrashText
