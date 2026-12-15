; Added to the Windows installer. It keeps a copy of itself (about 100 MB) so that the next
; update downloads only what changed; uninstalling leaves that copy behind otherwise.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    RMDir /r "$LOCALAPPDATA\catkit-updater"
  ${endIf}
!macroend
