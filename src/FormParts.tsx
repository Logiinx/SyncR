import InfoTip from './InfoTip'

// The pieces of a form that reads like a Settings page (a Video folder's window, a channel's
// options; user, 2026-12-11): blue group titles, a short dim line saying what each choice does, the
// ⓘ only for extra details. Under a field's box, the dim line is a plain `form-desc` span.

export function FormGroupTitle({ children }: { children: React.ReactNode }) {
  return <h3 className="form-group-title">{children}</h3>
}

// A tick box, its name, an optional ⓘ (`about`, labelled `aboutLabel`) and its dim line (`desc`)
export function FormCheck({ label, desc, about, aboutLabel, checked, disabled, onChange }: {
  label: string
  desc?: React.ReactNode
  about?: React.ReactNode
  aboutLabel?: string
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <label className={`dialog-check${desc ? ' has-desc' : ''}`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        {label}
        {about && <InfoTip label={aboutLabel ?? label}>{about}</InfoTip>}
        {desc && <span className="form-desc">{desc}</span>}
      </span>
    </label>
  )
}
