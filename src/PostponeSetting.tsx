import { useState, type KeyboardEvent } from 'react'
import { Plus, X } from 'lucide-react'
import { t } from './i18n'
import { ErrorLine } from './ErrorBox'
import { SettingRow } from './SettingsCard'
import { canBeChoice, MAX_CHOICES, postponeLabel, sameChoice, savePostponeChoices, usePostponeChoices } from './postponeChoices'
import { readPostpone } from './postponeTime'

// Settings → Alerts → Reminders → "Postpone choices" (synced): the quick buttons a reminder card's
// Postpone shows for timed events (postponeChoices.ts). Tags with ✕ (the shared `.pick-tag`
// look), then "+ Add", which turns into a box reading the same words as the card's box; the line
// under it says what it adds, or why it can't. Up to 5, new ones last. Enter adds, Escape cancels.
export default function PostponeSetting() {
  const choices = usePostponeChoices()
  const [adding, setAdding] = useState(false)
  const [text, setText] = useState('')
  const full = (choices?.length ?? 0) >= MAX_CHOICES
  const rule = text.trim() ? readPostpone(text) : undefined
  const problem = !text.trim() ? undefined
    : !rule ? t('Not understood. Try 45, 3h, 1h30, 18:30, tomorrow 9, mon 9')
    : rule.kind === 'date' ? t('A set date can’t be a quick choice: it would stop working after that day')
    : !canBeChoice(rule) ? t('Not possible: already past, no such date, or over a year away')
    : choices?.some((choice) => sameChoice(choice, rule)) ? t('Already in the list')
    : undefined
  const close = () => {
    setAdding(false)
    setText('')
  }
  const add = () => {
    if (!choices || !rule || problem) return
    void savePostponeChoices([...choices, rule])
    setText('')
    if (choices.length + 1 >= MAX_CHOICES) setAdding(false)
  }
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.stopPropagation() // closes only the box, not Settings
      close()
    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) add()
  }
  return (
    <SettingRow
      className="tags-row"
      label={t('Postpone choices')}
      synced
      desc={t('The buttons under Postpone on a reminder, up to 5.')}
      about={t('Type them like in the card’s box: 45, 2h, 18:30, tomorrow 9… All-day events keep Tomorrow, In 3 days and Next week.')}
    >
      {choices && (
        <span className="tags-setting">
          <span className="pick-tags">
            {choices.map((choice) => {
              const name = postponeLabel(choice)
              return (
                <span key={name} className="pick-tag" title={name}>
                  <span>{name}</span>
                  <button
                    type="button"
                    title={t('Remove')}
                    aria-label={t('Remove {name}', { name })}
                    onClick={() => void savePostponeChoices(choices.filter((other) => other !== choice))}
                  >
                    <X size={12} />
                  </button>
                </span>
              )
            })}
            {adding ? (
              <input
                className="pick-tag pick-tag-field"
                value={text}
                autoFocus
                placeholder={t('45, 2h, tomorrow 9…')}
                aria-label={t('Add a postpone choice')}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={onKey}
                onBlur={() => !text.trim() && close()}
              />
            ) : (
              <button
                type="button"
                className="pick-tag pick-tag-add"
                disabled={full}
                title={full ? t('Up to 5: remove one first') : undefined}
                onClick={() => setAdding(true)}
              >
                <Plus size={13} />
                {t('Add')}
              </button>
            )}
          </span>
          {text.trim() && (
            <span className="tags-setting-hint">
              {problem ? <ErrorLine>{problem}</ErrorLine> : t('Enter adds “{name}”', { name: postponeLabel(rule!) })}
            </span>
          )}
        </span>
      )}
    </SettingRow>
  )
}
