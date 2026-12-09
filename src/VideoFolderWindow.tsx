import { type FormEvent, useEffect, useRef, useState } from 'react'
import { t } from './i18n'
import Window from './Window'

// The emojis a folder can have: a small grid (user, 2026-12-09), 8 per line
const EMOJIS = [
  '📁', '📺', '📦', '⭐', '❤️', '🔥', '🎮', '🎬',
  '🎵', '🥁', '🎧', '🎸', '📚', '🎓', '🔬', '🧠',
  '🏛️', '💻', '🛠️', '🪵', '🪑', '🍳', '🌲', '🥾',
  '🏕️', '✈️', '🌍', '🚗', '🚲', '⚽', '🏋️', '🧘',
  '🎨', '📷', '😂', '🐾', '🌱', '🏠', '💰', '🚀',
] // i18n-ok

// A Video folder's window: + New folder, New folder inside and Edit… (name and emoji; what it
// learns for suggestions comes later). A form, so Cancel and no ✕ (like every window that asks).
export default function VideoFolderWindow({ title, confirmLabel, name: startName, emoji: startEmoji, onSave, onClose }: {
  title: string
  confirmLabel: string
  name: string
  emoji: string
  onSave: (name: string, emoji: string) => void
  onClose: () => void
}) {
  const [name, setName] = useState(startName)
  const [emoji, setEmoji] = useState(startEmoji)
  const nameRef = useRef<HTMLInputElement>(null)
  useEffect(() => nameRef.current?.select(), [])
  // One saved before this grid (or on another device) keeps its place at the start
  const emojis = EMOJIS.includes(startEmoji) ? EMOJIS : [startEmoji, ...EMOJIS]

  function save(event: FormEvent) {
    event.preventDefault()
    if (!name.trim()) return
    onSave(name.trim(), emoji)
    onClose()
  }

  return (
    <Window className="dialog video-follow-dialog" label={title} onClose={onClose} onSubmit={save}>
      <h2>{title}</h2>
      <label className="video-field">
        {t('Name')}
        <span className="video-folder-name">
          <span className="video-folder-picked" aria-hidden>{emoji}</span>
          <input ref={nameRef} value={name} placeholder={t('Folder name')} onChange={(e) => setName(e.target.value)} />
        </span>
      </label>
      <div className="video-field">
        {t('Emoji')}
        <div className="video-emoji-grid" role="radiogroup" aria-label={t('Emoji')}>
          {emojis.map((one) => (
            <button
              key={one}
              type="button"
              role="radio"
              aria-checked={one === emoji}
              className={one === emoji ? 'selected' : undefined}
              onClick={() => setEmoji(one)}
            >
              {one}
            </button>
          ))}
        </div>
      </div>
      <div className="dialog-buttons">
        <button type="button" onClick={onClose}>{t('Cancel')}</button>
        <button type="submit" className="primary" disabled={!name.trim()}>{confirmLabel}</button>
      </div>
    </Window>
  )
}
