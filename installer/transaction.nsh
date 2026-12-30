!macro OwnedFiles ACTION
 !insertmacro Payload ${ACTION}
 !insertmacro ${ACTION} "." "Uninstall.exe" "legacy"
 !insertmacro ${ACTION} "." "${MARKER}" "legacy"
!macroend

!macro MakeDirectories DIRECTORY
 CreateDirectory "$Stage\new\${DIRECTORY}"
 IfErrors failed
 CreateDirectory "$Stage\old\${DIRECTORY}"
 IfErrors failed
!macroend

!macro ExtractPayload DIRECTORY NAME GENERATION
 SetOutPath "$Stage\new\${DIRECTORY}"
 IfErrors failed
 File "..\${DIRECTORY}\${NAME}"
 IfErrors failed
!macroend

!macro MoveAside PREFIX DIRECTORY NAME GENERATION
 StrCpy $Path "$INSTDIR\${DIRECTORY}\${NAME}"
 Call ${PREFIX}InspectPath
 IfErrors rollback
 ${If} $9 != "missing"
  ; A file that appeared after preflight still needs to belong to this install.
  ${If} $State == "legacy"
   StrCmp "${GENERATION}" "legacy" +2
   Goto rollback
  ${ElseIf} $State == "retained"
   StrCmp "${NAME}" "${MARKER}" +2
   Goto rollback
  ${ElseIf} $State != "active"
   Goto rollback
  ${EndIf}
  StrCpy $Destination "$Stage\old\${DIRECTORY}\${NAME}"
  Call ${PREFIX}MoveChecked
  IfErrors rollback
 ${EndIf}
!macroend

!macro Backup DIRECTORY NAME GENERATION
 !insertmacro MoveAside "" "${DIRECTORY}" "${NAME}" "${GENERATION}"
!macroend

!macro un_Backup DIRECTORY NAME GENERATION
 ${If} $State == "active"
 ${OrIf} "${GENERATION}" == "legacy"
  !insertmacro MoveAside "un." "${DIRECTORY}" "${NAME}" "${GENERATION}"
 ${EndIf}
!macroend

!macro Publish DIRECTORY NAME GENERATION
 StrCpy $Path "$INSTDIR\${DIRECTORY}\${NAME}"
 Call GuardParents
 IfErrors rollback
 CreateDirectory "$INSTDIR\${DIRECTORY}"
 IfErrors rollback
 StrCpy $Destination "$Path"
 StrCpy $Path "$Stage\new\${DIRECTORY}\${NAME}"
 Call MoveChecked
 IfErrors rollback
 IntOp $Published $Published + 1
!macroend

!macro UndoPublish DIRECTORY NAME GENERATION
 ; Only undo files this transaction actually published.
 IntOp $ReplayIndex $ReplayIndex + 1
 ${If} $ReplayIndex <= $Published
  StrCpy $Path "$INSTDIR\${DIRECTORY}\${NAME}"
  StrCpy $Destination "$Stage\new\${DIRECTORY}\${NAME}"
  Call MoveChecked
  IfErrors 0 +2
  StrCpy $RollbackFailed "yes"
 ${EndIf}
!macroend

!macro RestoreFor PREFIX DIRECTORY NAME GENERATION
 StrCpy $Path "$Stage\old\${DIRECTORY}\${NAME}"
 Call ${PREFIX}InspectPath
 ${If} ${Errors}
  StrCpy $RollbackFailed "yes"
 ${ElseIf} $9 != "missing"
  StrCpy $Destination "$INSTDIR\${DIRECTORY}\${NAME}"
  Call ${PREFIX}MoveChecked
  IfErrors 0 +2
  StrCpy $RollbackFailed "yes"
 ${EndIf}
!macroend

!macro Restore DIRECTORY NAME GENERATION
 !insertmacro RestoreFor "" "${DIRECTORY}" "${NAME}" "${GENERATION}"
!macroend

!macro un_Restore DIRECTORY NAME GENERATION
 !insertmacro RestoreFor "un." "${DIRECTORY}" "${NAME}" "${GENERATION}"
!macroend

!macro PurgeStageFor PREFIX DIRECTORY NAME GENERATION
 StrCpy $Path "$Stage\old\${DIRECTORY}\${NAME}"
 Call ${PREFIX}DeleteChecked
 StrCpy $Path "$Stage\new\${DIRECTORY}\${NAME}"
 Call ${PREFIX}DeleteChecked
!macroend

!macro PurgeStageFile DIRECTORY NAME GENERATION
 !insertmacro PurgeStageFor "" "${DIRECTORY}" "${NAME}" "${GENERATION}"
!macroend

!macro un_PurgeStageFile DIRECTORY NAME GENERATION
 !insertmacro PurgeStageFor "un." "${DIRECTORY}" "${NAME}" "${GENERATION}"
!macroend

!macro RemoveStageDirectory PREFIX DIRECTORY
 StrCpy $Path "${DIRECTORY}"
 Call ${PREFIX}RemoveEmptyChecked
!macroend

!macro PruneStage PREFIX ROOT
 !insertmacro RemoveStageDirectory "${PREFIX}" "${ROOT}\docs\guide"
 !insertmacro RemoveStageDirectory "${PREFIX}" "${ROOT}\docs\media"
 !insertmacro RemoveStageDirectory "${PREFIX}" "${ROOT}\docs\licenses"
 !insertmacro RemoveStageDirectory "${PREFIX}" "${ROOT}\docs"
 !insertmacro RemoveStageDirectory "${PREFIX}" "${ROOT}\web\brand"
 !insertmacro RemoveStageDirectory "${PREFIX}" "${ROOT}\web"
 !insertmacro RemoveStageDirectory "${PREFIX}" "${ROOT}"
!macroend

!macro PruneDirectories ROOT
 RMDir "${ROOT}\docs\guide"
 RMDir "${ROOT}\docs\media"
 RMDir "${ROOT}\docs\licenses"
 RMDir "${ROOT}\docs"
 RMDir "${ROOT}\web\brand"
 RMDir "${ROOT}\web"
!macroend

!macro Staging PREFIX CLEANUP
; Check existing ancestor segments before every retried write. A missing segment
; is allowed here so the caller can still create an otherwise safe directory.
Function ${PREFIX}GuardParents
 Push $Path
 System::Call 'kernel32::GetFullPathNameW(w "$Path", i ${NSIS_MAX_STRLEN}, w .r8, p 0) i.r9'
 StrCmp $9 0 bad
 IntCmp $9 ${NSIS_MAX_STRLEN} bad 0 bad
 ${${PREFIX}GetParent} "$8" $Path
 parent_loop:
 StrLen $8 "$Path"
 IntCmp $8 2 ok bad 0
 Call ${PREFIX}InspectPath
 IfErrors bad
 StrCmp $9 "file" bad
 ${${PREFIX}GetParent} "$Path" $Path
 Goto parent_loop
 ok:
 Pop $Path
 ClearErrors
 Return
 bad:
 Pop $Path
 SetErrors
FunctionEnd

Function ${PREFIX}MoveChecked
 StrCpy $IORetries 0
 StrCpy $IOOperation "Move"
 attempt:
 Call ${PREFIX}GuardParents
 IfErrors failed
 Call ${PREFIX}InspectPath
 IfErrors failed
 StrCmp $9 "file" 0 failed
 Push $Path
 StrCpy $Path "$Destination"
 Call ${PREFIX}GuardParents
 IfErrors restore_path
 Call ${PREFIX}InspectPath
 IfErrors restore_path
 Pop $Path
 StrCmp $9 "missing" 0 failed
 ; No REPLACE_EXISTING, COPY_ALLOWED or DELAY_UNTIL_REBOOT flags.
 System::Call 'kernel32::MoveFileExW(w "$Path", w "$Destination", i 0) i.r8 ?e'
 Pop $IOError
 StrCmp $8 0 retry
 ClearErrors
 Return
 retry:
 Call ${PREFIX}WaitForIO
 IfErrors failed attempt
 restore_path:
 Pop $Path
 failed:
 SetErrors
FunctionEnd

Function ${PREFIX}DeleteChecked
 StrCpy $IORetries 0
 StrCpy $IOOperation "Delete"
 attempt:
 Call ${PREFIX}GuardParents
 IfErrors failed
 Call ${PREFIX}InspectPath
 IfErrors failed
 StrCmp $9 "missing" done
 StrCmp $9 "file" 0 failed
 System::Call 'kernel32::DeleteFileW(w "$Path") i.r8 ?e'
 Pop $IOError
 StrCmp $8 0 retry
 done:
 ClearErrors
 Return
 retry:
 StrCmp $IOError 2 done
 Call ${PREFIX}WaitForIO
 IfErrors failed attempt
 failed:
 SetErrors
FunctionEnd

Function ${PREFIX}RemoveEmptyChecked
 StrCpy $IORetries 0
 StrCpy $IOOperation "Remove empty directory"
 attempt:
 Call ${PREFIX}GuardParents
 IfErrors failed
 Call ${PREFIX}InspectPath
 IfErrors failed
 StrCmp $9 "missing" done
 StrCmp $9 "dir" 0 failed
 System::Call 'kernel32::RemoveDirectoryW(w "$Path") i.r8 ?e'
 Pop $IOError
 StrCmp $8 0 retry
 done:
 ClearErrors
 Return
 retry:
 StrCmp $IOError 2 done
 StrCmp $IOError 3 done
 Call ${PREFIX}WaitForIO
 IfErrors failed attempt
 failed:
 SetErrors
FunctionEnd
Function ${PREFIX}MakeStage
 ClearErrors
 CreateDirectory "$INSTDIR"
 IfErrors bad
 System::Call 'kernel32::CreateDirectoryW(w "$Stage", p 0) i.r0'
 StrCmp $0 0 bad
 ClearErrors
 Return
 bad:
 StrCpy $Path "$Stage"
 SetErrors
FunctionEnd

Function ${PREFIX}RemoveStage
 !insertmacro OwnedFiles ${CLEANUP}
 !insertmacro PruneStage "${PREFIX}" "$Stage\old"
 !insertmacro PruneStage "${PREFIX}" "$Stage\new"
 !insertmacro RemoveStageDirectory "${PREFIX}" "$Stage"
FunctionEnd

Function ${PREFIX}PrepareDirectories
 ClearErrors
 !insertmacro MakeDirectories "."
 !insertmacro PayloadDirectories MakeDirectories
 ClearErrors
 Return
 failed:
 SetErrors
FunctionEnd

Function ${PREFIX}WriteMarker
 ClearErrors
 FileOpen $0 "$Stage\new\${MARKER}" w
 IfErrors failed
 ${If} $Mode == "test"
  FileWrite $0 "$R0/yes"
 ${Else}
  FileWrite $0 "$R0/real"
 ${EndIf}
 IfErrors failed_open
 FileClose $0
 Return
 failed_open:
 FileClose $0
 failed:
 SetErrors
FunctionEnd
!macroend
!insertmacro Staging "" "PurgeStageFile"
!insertmacro Staging "un." "un_PurgeStageFile"

Function PrepareInstall
 Call PrepareDirectories
 IfErrors failed
 SetOverwrite on
 !insertmacro Payload ExtractPayload
 ; Validate the extracted executable before backing up or publishing any live file.
 StrCpy $Path "$Stage\new\HELIOS.exe"
 StrCpy $CheckPrevious "no"
 Call MatchApplication
 IfErrors invalid_payload
 SetOutPath "$Stage\new"
 IfErrors failed
 WriteUninstaller "$Stage\new\Uninstall.exe"
 IfErrors failed
 StrCpy $R0 "${ACTIVE}"
 Call WriteMarker
 IfErrors failed
 Return
 invalid_payload:
 DetailPrint "$(InvalidPayload)"
 failed:
 SetErrors
FunctionEnd

Function un.PrepareRemoval
 Call un.PrepareDirectories
 IfErrors failed
 StrCpy $R0 "${RETAINED}"
 Call un.WriteMarker
 IfErrors failed
 Return
 failed:
 SetErrors
FunctionEnd

Function RegisterInstall
 ClearErrors
 ${If} $Mode == "real"
  WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${KEY}" "DisplayName" "HELIOS"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "0.3.2"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\HELIOS.exe"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
  IfErrors failed
 ${EndIf}
 SetOutPath "$INSTDIR"
 CreateShortcut "$StartApp" "$INSTDIR\HELIOS.exe" "" "$INSTDIR\HELIOS.exe"
 IfErrors failed
 CreateShortcut "$StartGuide" "$INSTDIR\${GUIDE}" "" "$INSTDIR\HELIOS.exe"
 IfErrors failed
 ${If} $Mode == "real"
  CreateShortcut "$DesktopApp" "$INSTDIR\HELIOS.exe" "" "$INSTDIR\HELIOS.exe"
  IfErrors failed
 ${EndIf}
 SetOutPath "$TEMP"
 ClearErrors
 Return
 failed:
 SetOutPath "$TEMP"
 SetErrors
FunctionEnd

Function un.RemoveRegistration
 ClearErrors
 IfFileExists "$StartApp" 0 +2
 Delete "$StartApp"
 IfFileExists "$StartGuide" 0 +2
 Delete "$StartGuide"
 ${If} $Mode == "real"
  IfFileExists "$DesktopApp" 0 +2
  Delete "$DesktopApp"
  DeleteRegKey HKCU "${KEY}"
 ${EndIf}
 IfErrors failed
 !insertmacro PruneDirectories "$INSTDIR"
 ClearErrors
 Return
 failed:
 SetErrors
FunctionEnd