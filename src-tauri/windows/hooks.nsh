; Widgeto's installer hooks (bundle.windows.nsis.installerHooks).

; The music player offers itself to Windows from inside the app, under the
; user's own registry (see src/music/default_app.rs). Uninstalling takes that
; offer back, so no "Open with Widgeto" is left pointing at a missing exe.
!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegKey HKCU "Software\Classes\Widgeto.Audio"
  DeleteRegKey HKCU "Software\Classes\Applications\widgeto.exe"
  DeleteRegKey HKCU "Software\Widgeto"
  DeleteRegValue HKCU "Software\RegisteredApplications" "Widgeto"
  !insertmacro WidgetoForgetExt "mp3"
  !insertmacro WidgetoForgetExt "flac"
  !insertmacro WidgetoForgetExt "m4a"
  !insertmacro WidgetoForgetExt "aac"
  !insertmacro WidgetoForgetExt "ogg"
  !insertmacro WidgetoForgetExt "oga"
  !insertmacro WidgetoForgetExt "opus"
  !insertmacro WidgetoForgetExt "wav"
  !insertmacro WidgetoForgetExt "weba"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro WidgetoForgetExt EXT
  DeleteRegValue HKCU "Software\Classes\.${EXT}\OpenWithProgids" "Widgeto.Audio"
!macroend
