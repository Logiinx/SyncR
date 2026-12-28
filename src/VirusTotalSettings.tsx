import { useEffect, useRef, useState } from 'react'
import { ErrorLine } from './ErrorBox'
import { t } from './i18n'
import { openLink } from './links'
import SecretField from './SecretField'
import { ModuleSwitch, SettingRow } from './SettingsCard'
import { isKey, saveKey, saveVirusTotal, useVirusTotal } from './virustotal'
import VirusTotalFiles from './VirusTotalFiles'

const KEY_PAGE = 'https://www.virustotal.com/gui/my-apikey'

// Settings → VirusTotal (virustotal.ts; mockup virustotal-module.html): on or off, the user's key,
// what happens with a file VirusTotal doesn't know, and the files being checked. "Open settings" in its window opens it.
export default function VirusTotalSection() {
  const settings = useVirusTotal()
  return (
    <>
      <ModuleSwitch
        name={t('VirusTotal')}
        desc={t('Right-click a file in Windows to check it.')}
        about={t('SyncR sends VirusTotal the file’s fingerprint, not the file: it’s only uploaded if you say yes. In Windows 11’s short menu, look under “Show more options”.')}
        on={settings.on}
        onChange={(on) => saveVirusTotal({ on })}
      />
      {settings.menuFailed && <p className="settings-error"><ErrorLine>{t('Windows’ right-click menu couldn’t be changed: try again')}</ErrorLine></p>}
      <fieldset className="settings-part" disabled={!settings.on}>
        <KeyRows hasKey={settings.hasKey} />
        <SettingRow label={t('Files it doesn’t know')} desc={t('Uploads are shared with its partners.')}>
          <select value={settings.upload ? 'ask' : 'never'} onChange={(e) => saveVirusTotal({ upload: e.target.value === 'ask' })}>
            <option value="ask">{t('Ask to upload')}</option>
            <option value="never">{t('Never upload')}</option>
          </select>
        </SettingRow>
        {settings.on && <VirusTotalFiles />}
      </fieldset>
    </>
  )
}

// The key: "Saved", or a box that takes it as soon as a whole one is in it. Never shown again.
function KeyRows({ hasKey }: { hasKey: boolean }) {
  const [changing, setChanging] = useState(false)
  const [text, setText] = useState('')
  const [visible, setVisible] = useState(false)
  const [notKept, setNotKept] = useState(false) // it didn't get to the disk
  const inputRef = useRef<HTMLInputElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const typing = changing || !hasKey

  // What was clicked or typed in is gone: the focus follows, so Escape still closes Settings
  const moved = useRef(false)
  useEffect(() => {
    if (moved.current) (typing ? inputRef : buttonRef).current?.focus({ preventScroll: true })
    moved.current = false
  }, [typing, hasKey])

  function show(field: boolean) {
    moved.current = true
    setChanging(field)
    setText('')
    setVisible(false)
  }
  function save(key: string | null) {
    show(false)
    setNotKept(false)
    void saveKey(key).then((kept) => setNotKept(!kept))
  }
  function type(value: string) {
    const key = value.trim()
    if (isKey(key)) save(key)
    else setText(key)
  }

  if (!typing)
    return (
      <SettingRow
        label={t('Your key')}
        desc={notKept && <ErrorLine>{t('Not saved: enter it again')}</ErrorLine>}
        status={notKept ? null : { ok: true, text: t('Saved, encrypted on this PC') }}
      >
        <button ref={buttonRef} className="setting-button" onClick={() => show(true)}>
          {t('Change…')}
        </button>
      </SettingRow>
    )
  return (
    <>
      <SettingRow
        label={t('Your key')}
        className="settings-row-field"
        desc={text ? <ErrorLine>{t('A key has 64 letters and digits')}</ErrorLine> : t('Encrypted on this PC.')}
      >
        <SecretField
          inputRef={inputRef}
          value={text}
          onChange={type}
          autoComplete="off"
          what={t('key|VirusTotal')}
          invalid={text !== ''}
          visible={visible}
          onToggle={() => setVisible(!visible)}
        />
      </SettingRow>
      <SettingRow label={t('Get your key')} desc={t('Copy it from your free account.')} sub>
        <button className="setting-button" onClick={() => openLink(KEY_PAGE)}>
          {t('Open the page')}
        </button>
      </SettingRow>
      {hasKey && (
        <SettingRow label={t('Saved key')} desc={t('Used until you enter another.')} sub>
          <button className="setting-button" onClick={() => show(false)}>
            {t('Keep')}
          </button>
          <button className="setting-button" onClick={() => save(null)}>
            {t('Remove')}
          </button>
        </SettingRow>
      )}
    </>
  )
}
