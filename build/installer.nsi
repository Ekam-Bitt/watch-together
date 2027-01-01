; The Windows installer. Installs for the current user only, so it needs no administrator password.
; build/windows.sh runs it with VERSION, NUMBERS (the same, digits only), SOURCE (the finished app folder) and OUTPUT set.
Unicode true
SetCompressor /SOLID lzma
!include MUI2.nsh
!define NAME "Watch Together 2"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\WatchTogether2"

Name "${NAME}"
OutFile "${OUTPUT}"
RequestExecutionLevel user
BrandingText "${NAME} ${VERSION}"
VIProductVersion "${NUMBERS}"
VIAddVersionKey ProductName "${NAME}"
VIAddVersionKey FileDescription "${NAME} Setup"
VIAddVersionKey FileVersion "${VERSION}"
VIAddVersionKey ProductVersion "${VERSION}"
VIAddVersionKey LegalCopyright "Open source, MIT License"

!define MUI_ICON "icon.ico"
!define MUI_UNICON "icon.ico"
!define MUI_FINISHPAGE_RUN "$INSTDIR\${NAME}.exe"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE English

; Always this folder, which belongs to the app alone, because updating and removing empty it.
!macro PREPARE
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\${NAME}"
  ${If} ${FileExists} "$INSTDIR\${NAME}.exe"
    ${Do}
      ClearErrors
      FileOpen $0 "$INSTDIR\${NAME}.exe" a       ; fails while the app is running
      ${IfNot} ${Errors}
        FileClose $0
        ${ExitDo}
      ${EndIf}
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Close ${NAME}, then try again." /SD IDCANCEL IDRETRY +2
      Abort
    ${Loop}
  ${EndIf}
!macroend
Function .onInit
  !insertmacro PREPARE
FunctionEnd
Function un.onInit
  !insertmacro PREPARE
FunctionEnd

Section
  RMDir /r "$INSTDIR"
  SetOutPath "$INSTDIR"
  File /r "${SOURCE}/*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\${NAME}.lnk" "$INSTDIR\${NAME}.exe"
  WriteRegStr HKCU "${KEY}" DisplayName "${NAME}"
  WriteRegStr HKCU "${KEY}" DisplayVersion "${VERSION}"
  WriteRegStr HKCU "${KEY}" DisplayIcon "$INSTDIR\${NAME}.exe"
  WriteRegStr HKCU "${KEY}" Publisher "${NAME} contributors"
  WriteRegStr HKCU "${KEY}" UninstallString '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${KEY}" QuietUninstallString '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${KEY}" NoModify 1
  WriteRegDWORD HKCU "${KEY}" NoRepair 1
  SectionGetSize 0 $0
  WriteRegDWORD HKCU "${KEY}" EstimatedSize $0
SectionEnd

Section Uninstall
  SetOutPath "$TEMP"
  RMDir /r "$INSTDIR"
  Delete "$SMPROGRAMS\${NAME}.lnk"
  DeleteRegKey HKCU "${KEY}"
SectionEnd
