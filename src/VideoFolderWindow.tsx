import { type FormEvent, useEffect, useRef, useState } from 'react'
import { t } from './i18n'
import Window from './Window'
import { COLORS } from './cardColors'
import { FOLDER_ICONS, FolderIcon, folderCircleStyle, GRAY } from './folderIcons'
import { FormCheck, FormGroupTitle } from './FormParts'
import type { FolderLook } from './videoFolders'

// A Video folder's window: + New folder, New folder inside and Edit…: name and look (icon, color, tinted
// circle: folderIcons.tsx), in groups like a Settings page (FormParts.tsx); what goes in it: VideoFolderSorting.tsx. A form, so Cancel and no ✕ (like every window that asks); nothing saved before
// Create or Save. Taller than the app's window: it scrolls inside (every .dialog does).
export default function VideoFolderWindow({ title, confirmLabel, name: startName, look: startLook, onSave, onClose }: {
  title: string
  confirmLabel: string
  name: string
  look: { icon: string; color?: string; tinted?: boolean }
  onSave: (name: string, look: FolderLook) => void
  onClose: () => void
}) {
  const [name, setName] = useState(startName)
  const [icon, setIcon] = useState(startLook.icon)
  const [color, setColor] = useState(startLook.color ?? GRAY)
  const [tinted, setTinted] = useState(!!startLook.tinted)
  const nameRef = useRef<HTMLInputElement>(null)
  useEffect(() => nameRef.current?.select(), [])

  function save(event?: FormEvent) {
    event?.preventDefault()
    if (!name.trim()) return
    // Gray and not tinted aren't written (as on new folders)
    onSave(name.trim(), { icon, color: color === GRAY ? undefined : color, tinted: tinted || undefined })
    onClose()
  }

  return (
    <Window className="dialog video-follow-dialog" label={title} onClose={onClose} onSubmit={save}>
      <h2>{title}</h2>
      <label className="video-field">
        {t('Name')}
        <span className="video-folder-name">
          {/* As its button will show it */}
          <span className="video-folder-picked" style={folderCircleStyle(color, tinted)} aria-hidden>
            <FolderIcon icon={icon} size={18} />
          </span>
          <input ref={nameRef} value={name} placeholder={t('Folder name')} onChange={(e) => setName(e.target.value)} />
        </span>
      </label>
      <FormGroupTitle>{t('Look')}</FormGroupTitle>
      <div className="video-field">
        {t('Color')}
        <div className="video-icon-grid" role="radiogroup" aria-label={t('Color')}>
          {COLORS.map(({ id, name: colorName }) => (
            <button
              key={id}
              type="button"
              role="radio"
              title={t(colorName)}
              aria-label={t(colorName)}
              aria-checked={id === color}
              className={id === color ? 'selected' : undefined}
              onClick={() => setColor(id)}
            >
              <span className="video-folder-color" style={{ background: id === GRAY ? 'var(--text-dim)' : `var(--text-${id})` }} />
            </button>
          ))}
        </div>
      </div>
      <div className="video-field">
        {t('Icon')}
        <div className="video-icon-grid" role="radiogroup" aria-label={t('Icon')}>
          {FOLDER_ICONS.map(([one]) => (
            <button
              key={one}
              type="button"
              role="radio"
              aria-checked={one === icon}
              className={one === icon ? 'selected' : undefined}
              onClick={() => setIcon(one)}
            >
              <FolderIcon icon={one} color={color} size={18} />
            </button>
          ))}
        </div>
      </div>
      <FormCheck label={t('Tinted circle')} desc={t('A soft shade of its color behind the icon.')} checked={tinted} onChange={setTinted} />
      <div className="dialog-buttons">
        <button type="button" onClick={onClose}>{t('Cancel')}</button>
        <button type="submit" className="primary" disabled={!name.trim()}>{confirmLabel}</button>
      </div>
    </Window>
  )
}
