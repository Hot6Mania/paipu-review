; Register `paipureview://` deep-link protocol in HKCU so Discord/GitHub OAuth
; redirects back into the running desktop app without requiring administrator rights.

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKCU "Software\Classes\paipureview" "" "URL:paipu-review Protocol"
  WriteRegStr HKCU "Software\Classes\paipureview" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\paipureview\DefaultIcon" "" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr HKCU "Software\Classes\paipureview\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegKey HKCU "Software\Classes\paipureview"
!macroend
