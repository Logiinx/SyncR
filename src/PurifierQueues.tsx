import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, Play, Plus, Trash2 } from 'lucide-react'
import { durationText, problemText } from './airPurifier'
import { useBack } from './backStack'
import { clockTime } from './dates'
import { decimal, t } from './i18n'
import { MAX_MINUTES, MAX_NAME, MAX_STEPS, WHATS, endsOff, stepName, stepNow, stepShortName, stepStart, useQueues, type Queue, type QueueAction, type QueueRun, type QueueStep } from './purifierQueue'
import { FillSwitch } from './tabLines'

// The air purifier's queues in its remote (PC, and the phone's page while its PC is there; mockup purifier-queue-layout.html, 1A and 2B): "Queue ›" under the timer opens the list (▶ starts one, a click
// on the rest opens it), or a new one when there's none. A queue opened is a list, a line per step; the
// chosen one is changed below, with the remote's switches. Every change is kept at once: under its
// name, or as the last one without a name. The one running takes the timer's place.

const TIMES = [10, 20, 30, 60, 120, 240] // minutes
const HOUR = 60
const BAR_WORDS = 6 // a bar with more steps shows them without their words: no room

const total = (steps: QueueStep[]) => stepStart(steps, steps.length - 1, 0) / 1000 // seconds
const newQueue = (): Queue => ({
  id: crypto.randomUUID(),
  name: '',
  steps: [
    { what: 2, minutes: 30 },
    { what: 'off', minutes: 30 },
  ],
})

interface ViewsProps {
  act: (action: QueueAction) => void
  blocked: string // the phone: why the PC can't take one now; nothing to press then
  onBack: () => void
}

export function QueueViews({ act, blocked, onBack }: ViewsProps) {
  const { queues } = useQueues()
  const [open, setOpen] = useState<Queue | null>(() => (queues.length || blocked ? null : newQueue()))
  useBack(onBack, !open)
  const [deleting, setDeleting] = useState<string | null>(null) // asked first, in its line's place
  const start = (queue: Queue) => {
    act({ do: 'start', queue })
    onBack()
  }
  if (open)
    return (
      <Editor
        key={open.id}
        first={open}
        saved={queues.some((queue) => queue.id === open.id)}
        blocked={blocked}
        act={act}
        onStart={start}
        onBack={() => (queues.length ? setOpen(null) : onBack())}
      />
    )
  return (
    <>
      <div className="strip-popup-head purifier-queue-head">
        <button className="icon-button" title={t('Back to the remote')} onClick={onBack}>
          <ChevronLeft size={18} />
        </button>
        <span>{t('Queues|purifier')}</span>
        <button className="icon-button" title={t('New queue')} disabled={!!blocked} onClick={() => setOpen(newQueue())}>
          <Plus size={16} />
        </button>
      </div>
      {blocked && <p className="purifier-remote-problem">{blocked}</p>}
      {!blocked && !queues.length && <p className="purifier-queues-none">{t('No queue yet')}</p>}
      <div className="purifier-queues">
        {/* The name whole on hover, wherever it may be cut */}
        {queues.map((queue) => queue.id === deleting ? (
          <div key={queue.id} className="purifier-queue-confirm" title={queue.name.trim() || undefined}>
            <span>{queue.name.trim() ? t('Delete “{name}”?|queue', { name: queue.name.trim() }) : t('Delete this queue?')}</span>
            <button className="text-link" onClick={() => act({ do: 'delete', id: queue.id })}>
              {t('Delete')}
            </button>
            <button className="text-link" onClick={() => setDeleting(null)}>
              {t('Cancel')}
            </button>
          </div>
        ) : (
          <div key={queue.id}>
            <button className="purifier-queue-open" title={queue.name.trim() || undefined} disabled={!!blocked} onClick={() => setOpen(queue)}>
              <span className={queue.name.trim() ? undefined : 'unnamed'}>
                <b>{queue.name.trim() || t('Last one|queue')}</b>
                {queue.steps.length > 1 && <small>{durationText(total(queue.steps))}</small>}
              </span>
              <QueueBar steps={queue.steps} />
            </button>
            {/* Under the mouse, in the place of its length */}
            <button className="icon-button purifier-queue-delete" title={t('Delete this queue')} disabled={!!blocked} onClick={() => setDeleting(queue.id)}>
              <Trash2 size={14} />
            </button>
            <button className="icon-button" title={t('Start')} disabled={!!blocked} onClick={() => start(queue)}>
              <Play size={15} />
            </button>
          </div>
        ))}
      </div>
    </>
  )
}

// A queue's steps in a row, a longer one wider: in the list, and while it runs (`filled`: how much of
// each is done, 0 to 1)
function QueueBar({ steps, filled }: { steps: QueueStep[]; filled?: number[] }) {
  return (
    <span className={`purifier-queue-bar${filled ? ' running' : ''}`}>
      {steps.map((step, i) => (
        <i key={i} className={filled?.[i] ? 'begun' : undefined} style={{ flexGrow: i === steps.length - 1 ? 0 : step.minutes + 20 }}>
          {!!filled?.[i] && <b style={{ width: `${filled[i] * 100}%` }} />}
          {steps.length <= BAR_WORDS && <span>{stepShortName(step.what)}</span>}
        </i>
      ))}
    </span>
  )
}

interface EditorProps {
  first: Queue // as it was when opened
  saved: boolean
  blocked: string
  act: (action: QueueAction) => void
  onStart: (queue: Queue) => void
  onBack: () => void
}

function Editor({ first, saved, blocked, act, onStart, onBack }: EditorProps) {
  const [queue, setQueue] = useState(first)
  const [picked, setPicked] = useState(0)
  const [custom, setCustom] = useState(false)
  const { steps } = queue
  const last = steps.length - 1
  const step = steps[picked]
  const now = Date.now()

  // A step added under the last line in view: scrolled to
  const lines = useRef<HTMLDivElement>(null)
  useEffect(() => {
    lines.current?.children[picked]?.scrollIntoView({ block: 'nearest' })
  }, [picked, steps.length])

  const save = (next: Queue) => {
    setQueue(next)
    act({ do: 'save', queue: next })
  }
  const pick = (index: number) => {
    setPicked(index)
    setCustom(false)
  }
  const setStep = (change: Partial<QueueStep>) => save({ ...queue, steps: steps.map((other, i) => (i === picked ? { ...other, ...change } : other)) })
  const remove = (index: number) => {
    save({ ...queue, steps: steps.filter((_, i) => i !== index) })
    pick(Math.min(index < picked ? picked - 1 : picked, last - 1))
  }
  // Emptied while typing another name: not saved yet, it would take the last one's place
  const rename = (name: string) => (name.trim() ? save({ ...queue, name }) : setQueue({ ...queue, name }))
  const keepName = () => saved && !queue.name.trim() && act({ do: 'save', queue })
  const back = () => {
    keepName()
    onBack()
  }
  useBack(back)

  return (
    <>
      <div className="strip-popup-head purifier-queue-head">
        <button className="icon-button" title={t('Your queues')} onClick={back}>
          <ChevronLeft size={18} />
        </button>
        <input
          type="text"
          value={queue.name}
          maxLength={MAX_NAME}
          placeholder={t('Name it to keep it')}
          aria-label={t('Name it to keep it')}
          spellCheck={false}
          onChange={(e) => rename(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          onBlur={keepName}
        />
      </div>
      <div className="purifier-queue-lines" ref={lines}>
        {steps.map((line, i) => (
          <div key={i} className={i === picked ? 'active' : undefined}>
            <button className="purifier-queue-line" aria-pressed={i === picked} onClick={() => pick(i)}>
              <time>{clockTime(stepStart(steps, i, now))}</time>
              <span>{stepName(line.what)}</span>
              <small>{i === last ? t('stays|step') : durationText(line.minutes * 60)}</small>
            </button>
            {steps.length > 1 && (
              <button className="icon-button" title={t('Remove this step')} onClick={() => remove(i)}>
                <Trash2 size={14} />
              </button>
            )}
          </div>
        ))}
      </div>
      <button
        className="purifier-queue-add"
        disabled={steps.length >= MAX_STEPS}
        onClick={() => {
          save({ ...queue, steps: [...steps, { what: steps[last].what === 'off' ? 1 : 'off', minutes: 30 }] })
          pick(steps.length)
        }}
      >
        <Plus size={14} />
        {t('Add a step')}
      </button>
      <div className="purifier-queue-controls">
        <FillSwitch
          className="purifier-queue-switch"
          label={t('Step {n}', { n: decimal(picked + 1, 0) })}
          value={step.what}
          onChange={(what) => what !== step.what && setStep({ what })}
          options={WHATS.map((what) => ({ value: what, label: stepShortName(what), title: what === 'wait' ? t('Leaves the purifier as it is') : stepName(what) }))}
        />
        {picked === last ? (
          <p>{t('The last step: it stays like this.')}</p>
        ) : (
          <>
            <div className="purifier-remote-label">{t('For|how long')}</div>
            {custom ? (
              <CustomTime minutes={step.minutes} onChange={(minutes) => setStep({ minutes })} onDone={() => setCustom(false)} />
            ) : (
              <Time minutes={step.minutes} onChange={(minutes) => setStep({ minutes })} onCustom={() => setCustom(true)} />
            )}
          </>
        )}
      </div>
      {blocked && <p className="purifier-remote-problem">{blocked}</p>}
      <div className="purifier-remote-foot purifier-queue-foot">
        <span>{t(endsOff(steps) ? 'Off at {time}' : 'Done at {time}', { time: clockTime(stepStart(steps, last, now)) })}</span>
        <button className="setting-button primary" disabled={!!blocked} onClick={() => onStart(queue)}>
          {t('Start')}
        </button>
      </div>
    </>
  )
}

// 10 20 30 | 1 2 4 | …: like the remote's timer, "min" and "h" under each group; another time shows
// in the place of the "…"
function Time({ minutes, onChange, onCustom }: { minutes: number; onChange: (minutes: number) => void; onCustom: () => void }) {
  const other = !TIMES.includes(minutes)
  return (
    <div className={`purifier-queue-time${other ? ' other' : ''}`}>
      <FillSwitch
        className="purifier-queue-switch"
        label={t('For|how long')}
        value={other ? 0 : minutes}
        onChange={(next) => (next ? onChange(next) : onCustom())}
        options={[
          ...TIMES.map((time) => ({ value: time, label: decimal(time < HOUR ? time : time / HOUR, 0), title: durationText(time * 60) })),
          { value: 0, label: other ? durationText(minutes * 60) : '…', title: t('Another time') },
        ]}
      />
      <div className="purifier-timer-units" aria-hidden>
        <span>{t('min|timer unit')}</span>
        <span>{t('h|timer unit')}</span>
      </div>
    </div>
  )
}

function CustomTime({ minutes, onChange, onDone }: { minutes: number; onChange: (minutes: number) => void; onDone: () => void }) {
  const [hours, setHours] = useState(String(Math.floor(minutes / HOUR)))
  const [rest, setRest] = useState(String(minutes % HOUR))
  const type = (h: string, m: string) => {
    setHours(h)
    setRest(m)
    const sum = Number(h) * HOUR + Number(m)
    if (sum > 0) onChange(Math.min(sum, MAX_MINUTES)) // empty or 0: the time from before stays
  }
  const digits = (text: string) => text.replace(/[^0-9]/g, '').slice(0, 3)
  const field = { type: 'text', inputMode: 'numeric', onFocus: (e: React.FocusEvent<HTMLInputElement>) => e.target.select() } as const
  return (
    <form
      className="purifier-queue-custom"
      onSubmit={(e) => {
        e.preventDefault()
        onDone()
      }}
    >
      <input {...field} autoFocus value={hours} aria-label={t('h|timer unit')} onChange={(e) => type(digits(e.target.value), rest)} />
      <span>{t('h|timer unit')}</span>
      <input {...field} value={rest} aria-label={t('min|timer unit')} onChange={(e) => type(hours, digits(e.target.value))} />
      <span>{t('min|timer unit')}</span>
      <button className="setting-button">OK</button>
    </form>
  )
}

// In the timer's place: the steps as a bar filling up, the step now with its time left, the next
// one with its time. `said`: the remote already says why VeSync doesn't answer.
export function QueueRunning({ run, now, said, blocked, onCancel }: { run: QueueRun; now: number; said: boolean; blocked: string; onCancel: () => void }) {
  const at = Math.max(now, run.startedAt) // started since the last tick
  const last = run.steps.length - 1
  const index = stepNow(run, at)
  const starts = run.steps.map((_, i) => stepStart(run.steps, i, run.startedAt))
  const all = run.steps.map((step, i) => t('{step} at {time}', { step: stepName(step.what), time: clockTime(starts[i]) })).join('\n')
  return (
    <>
      <div className="purifier-remote-label purifier-remote-line">
        <span title={run.name || undefined}>{run.name ? t('Queue · {name}', { name: run.name }) : t('Queue|purifier')}</span>
        <button className="text-link" disabled={!!blocked} title={blocked || undefined} onClick={onCancel}>
          {t('Cancel')}
        </button>
      </div>
      <div title={all}>
        <QueueBar steps={run.steps} filled={run.steps.map((_, i) => (i === last ? Number(index === last) : Math.max(0, Math.min(1, (at - starts[i]) / (starts[i + 1] - starts[i])))))} />
      </div>
      <div className="purifier-queue-now" title={all}>
        <b>{index < last ? t('{step} · {time} left', { step: stepName(run.steps[index].what), time: durationText((starts[index + 1] - at) / 1000) }) : stepName(run.steps[last].what)}</b>
        {index < last && <span>{t('then {step} at {time}', { step: stepName(run.steps[index + 1].what), time: clockTime(starts[index + 1]) })}</span>}
      </div>
      {run.problem && !said && <p className="purifier-remote-problem">{t('Step not made yet · {reason}', { reason: problemText(run.problem) })}</p>}
    </>
  )
}
