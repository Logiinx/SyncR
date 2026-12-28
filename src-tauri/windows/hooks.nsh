; Added to SyncR's installer (tauri.conf.json, installerHooks).
; Uninstalling SyncR also takes "Analyze with VirusTotal" out of Explorer's menu (virustotal.rs, menu_key),
; which would point at a program that's gone. Not during an update: $UpdateMode is 1 then.
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    DeleteRegKey HKCU "Software\Classes\*\shell\SyncR.VirusTotal"
  ${EndIf}
!macroend
