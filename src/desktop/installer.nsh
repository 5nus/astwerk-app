; Astwerk fetches its updates itself (src/server/updates.mjs). electron-builder still puts a copy of every installer aside
; for its own way of updating: more than 100 MB that nobody uses and that would stay after Astwerk is removed.
!macro customInstall
  Delete "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
  RMDir "$LOCALAPPDATA\astwerk-updater"
!macroend
