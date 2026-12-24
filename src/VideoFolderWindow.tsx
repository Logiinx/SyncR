import { type FormEvent, useEffect, useRef, useState } from 'react'
import type { VideoFolder } from './db'
import { t } from './i18n'
import type { FolderLearning } from './videoFolders'
import Window from './Window'
import { COLORS } from './cardColors'
import { FOLDER_ICONS, FolderIcon, folderCircleStyle, GRAY } from './folderIcons'
import { FormCheck, FormGroupTitle } from './FormParts'
import type { FolderLook } from './videoFolders'

// Its suggestions' two switches. folder: the one edited (none: a new one). Left out for folders in
// Rewatch or Music: never suggested. onRules: opens its rules (Settings → Video, VideoRulesPage.tsx).
export interface FolderSuggestions {
  folder?: VideoFolder
  onRules?: () => void
}

// A Video folder's window: + New folder, New folder inside and Edit…: name, look (icon, color, tinted
// circle: folderIcons.tsx) and whether it's suggested and files by itself, in groups like a Settings page (FormParts.tsx). A form, so Cancel and no ✕ (like every window that asks); nothing saved before
// Create or Save. Taller than the app's window: it scrolls inside (every .dialog does).
export default function VideoFolderWindow({ title, confirmLabel, name: startName, look: startLook, suggestions, onSave, onClose }: {
  title: string
  confirmLabel: string
  name: string
  look: { icon: string; color?: string; tinted?: boolean }
  suggestions?: FolderSuggestions
  onSave: (name: string, look: FolderLook, learning: FolderLearning) => void
  onClose: () => void
}) {
  const folder = suggestions?.folder
  const [name, setName] = useState(startName)
  const [icon, setIcon] = useState(startLook.icon)
  const [color, setColor] = useState(startLook.color ?? GRAY)
  const [tinted, setTinted] = useState(!!startLook.tinted)
  const [suggests, setSuggests] = useState(folder?.suggests !== false)
  const [files, setFiles] = useState(!!folder?.files)
  const nameRef = useRef<HTMLInputElement>(null)
  useEffect(() => nameRef.current?.select(), [])

  function save(event?: FormEvent) {
    event?.preventDefault()
    if (!name.trim()) return
    // Suggest on and File by itself off aren't written (as on folders from before)
    const learning: FolderLearning = suggestions
      ? {
          suggests: suggests ? undefined : false,
          files: files || undefined,
        }
      : {}
    // Gray and not tinted aren't written (as on new folders)
    onSave(name.trim(), { icon, color: color === GRAY ? undefined : color, tinted: tinted || undefined }, learning)
    onClose()
  }

  return (
    <Window className="dialog video-follow-dialog" label={title} onClose={onClose} onSubmit={save}>
      <h2>{title}</h2>
      <label className="video-field">
        {t('Name')}
        <span className="video-folder-name">
          {/* As the column will show it */}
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
      {suggestions && (
        <>
          <FormGroupTitle>{t('Suggestions')}</FormGroupTitle>
          <FormCheck
            label={t('Suggest this folder')}
            desc={t('For videos in To sort, from what you sort into it.')}
            about={t('It also learns from videos once watched. Off: a holding folder, never suggested, learning nothing.')}
            aboutLabel={t('About suggesting this folder')}
            checked={suggests}
            onChange={setSuggests}
          />
          {/* Never suggested, it files nothing: the switch keeps its choice for later */}
          <FormCheck
            label={t('File by itself')}
            desc={t('New videos that clearly belong here skip To sort.')}
            about={t('Clearly: you sorted 3 videos of that channel here and almost none elsewhere, or the title has one of your words. Once watched, they’re removed like those in no folder.')}
            aboutLabel={t('About filing by itself')}
            checked={files && suggests}
            disabled={!suggests}
            onChange={setFiles}
          />
          {/* Its rules are saved right away on their page, so this window's changes are too: none are lost */}
          {suggestions.onRules && (
            <div className="video-folder-rules">
              <button type="button" className="setting-button" disabled={!name.trim()} onClick={() => { save(); suggestions.onRules?.() }}>{t('Rules…')}</button>
              <span className="form-desc">{t('Saves, then shows what it learned and your words.')}</span>
            </div>
          )}
        </>
      )}
      <div className="dialog-buttons">
        <button type="button" onClick={onClose}>{t('Cancel')}</button>
        <button type="submit" className="primary" disabled={!name.trim()}>{confirmLabel}</button>
      </div>
    </Window>
  )
}
