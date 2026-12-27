import { Check, CircleAlert, Copy } from 'lucide-react'
import { t } from './i18n'
import { codeToCopy, codeToShow } from './mailCode'
import { useCopy } from './useCopy'

// An email's sign-in code (mailCode.ts), a line of its own above the card's or reader's buttons:
// the code, readable, and Copy (mockup mail-round3.html, A). The whole line is the button.
export function CodeLine({ code, onCopied }: { code: string; onCopied?: () => void }) {
  const { state, copy } = useCopy(() => codeToCopy(code), onCopied)
  return (
    <button className={`mail-code${state ? ` ${state}` : ''}`} onClick={copy}>
      <span className="mail-code-digits">{codeToShow(code)}</span>
      <span className="mail-code-copy">
        {state === 'copied' ? <Check size={15} /> : state === 'failed' ? <CircleAlert size={15} /> : <Copy size={15} />}
        {state === 'copied' ? t('Copied') : state === 'failed' ? t('Not copied, try again') : t('Copy')}
      </span>
    </button>
  )
}

// The same on an older email's one-line row: an icon before its others, the code as tooltip
export function CodeIcon({ code, onCopied }: { code: string; onCopied?: () => void }) {
  const { state, copy } = useCopy(() => codeToCopy(code), onCopied)
  const label = t('Copy {code}', { code: codeToShow(code) })
  return (
    <button className={`card-line-button primary${state ? ` ${state}` : ''}`} onClick={copy} title={label} aria-label={label}>
      {state === 'copied' ? <Check size={15} /> : <Copy size={15} />}
    </button>
  )
}
