!macro ListeningInstallDirectoryGuard PREFIX
Function ${PREFIX}CheckListeningInstallDirectory
  Push $0
  Push $1
  Push $2
  Push $3

  ; Check a drive-absolute path. GetFullPathNameW also normalizes paths that do not exist yet.
  StrCpy $3 $INSTDIR 2 1
  StrCmp $3 ":\" 0 invalid_directory
  System::Call 'kernel32::GetFullPathNameW(w "$INSTDIR", i ${NSIS_MAX_STRLEN}, w .r0, p 0) i.r2'
  ${If} $2 <= 3
  ${OrIf} $2 >= ${NSIS_MAX_STRLEN}
    Goto invalid_directory
  ${EndIf}
  ; Use the US-ASCII code page with no best-fit substitutions.
  System::Call 'kernel32::WideCharToMultiByte(i 20127, i 0x400, w r0, i -1, m .r3, i ${NSIS_MAX_STRLEN}, p 0, *i .r2) i.r3'
  ${If} $3 == 0
  ${OrIf} $2 != 0
    Goto invalid_directory
  ${EndIf}

  StrCpy $3 $0 1 -1
  ${If} $3 != "\"
    StrCpy $0 "$0\"
  ${EndIf}
  StrCpy $1 "$LOCALAPPDATA\Listening\"
  StrLen $2 $1
  StrCpy $3 $0 $2
  StrCmp $3 $1 invalid_directory
  StrLen $2 $0
  StrCpy $3 $1 $2
  StrCmp $3 $0 invalid_directory

  ; Deny junctions/symlinks and existing custom learning data along the install path.
  StrCpy $2 $0 -1
  check_parent:
    StrLen $3 $2
    ${If} $3 <= 3
      Goto valid_directory
    ${EndIf}
    System::Call 'kernel32::GetFileAttributesW(w r2) i.r3'
    ${If} $3 != -1
      IntOp $3 $3 & 0x400 ; FILE_ATTRIBUTE_REPARSE_POINT
      StrCmp $3 0 0 invalid_directory
      !if "${PREFIX}" == ""
        IfFileExists "$2\listening.sqlite" invalid_directory
      !endif
    ${EndIf}
    ${GetParent} "$2" $3
    StrCpy $2 $3
    Goto check_parent

  valid_directory:
    ClearErrors
    Goto finish
  invalid_directory:
    SetErrors
  finish:
    Pop $3
    Pop $2
    Pop $1
    Pop $0
FunctionEnd
!macroend

!insertmacro ListeningInstallDirectoryGuard ""
!insertmacro ListeningInstallDirectoryGuard "un."

Function ListeningDirectoryPageLeave
  Call CheckListeningInstallDirectory
  ${If} ${Errors}
    ${IfNot} ${Silent}
      MessageBox MB_ICONSTOP "$(ListeningInvalidInstallDirectory)"
    ${EndIf}
    SetErrorLevel 2
    Abort
  ${EndIf}
FunctionEnd
