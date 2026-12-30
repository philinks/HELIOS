!macro Safety PREFIX REMOVE
Function ${PREFIX}InitPaths
 ${IfNot} ${RunningX64}
  Goto invalid
 ${EndIf}
 ${${PREFIX}GetParameters} $0
 ClearErrors
 ${${PREFIX}GetOptions} $0 "/TESTONLY" $1
 IfErrors normal
 StrCmp $1 "" 0 invalid
 IfSilent 0 invalid
 ReadEnvStr $0 "HELIOS_TEST_ROOT"
 StrCmp $0 "" invalid
 System::Call 'kernel32::GetFullPathNameW(w r0, i ${NSIS_MAX_STRLEN}, w .r1, p 0) i.r9'
 StrCmp $0 $1 0 invalid
 ReadEnvStr $2 "HELIOS_IO_TRACE"
 ${If} $2 == "1"
  StrCpy $TracePath "$0\helios-io.log"
 ${EndIf}
 StrCpy $0 "$0\"
 StrLen $1 $0
 StrCpy $2 "$INSTDIR" $1
 StrCmp $2 $0 0 invalid
 StrCmp "$INSTDIR" $0 invalid
 StrCpy $Mode "test"
 StrCpy $StartApp "$INSTDIR\HELIOS.lnk"
 StrCpy $StartGuide "$INSTDIR\${GUIDE_LINK}"
 Goto validate
 normal:
 StrCpy $Mode "real"
 !if "${REMOVE}" == "yes"
  StrCmp "$INSTDIR" "$LOCALAPPDATA\Programs\HELIOS" 0 invalid
 !else
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\HELIOS"
 !endif
 StrCpy $StartApp "$SMPROGRAMS\HELIOS.lnk"
 StrCpy $StartGuide "$SMPROGRAMS\${GUIDE_LINK}"
 StrCpy $DesktopApp "$DESKTOP\HELIOS.lnk"
 validate:
 System::Call 'kernel32::GetFullPathNameW(w "$INSTDIR", i ${NSIS_MAX_STRLEN}, w .r0, p 0) i.r9'
 StrCmp "$INSTDIR" $0 0 invalid
 StrLen $1 "$INSTDIR"
 IntCmp $1 ${TARGET_MAX} valid_length valid_length invalid
 valid_length:
 StrCpy $0 "$INSTDIR" 2 1
 StrCmp $0 ":\" 0 invalid
 StrCpy $Stage "$INSTDIR\${STAGE}"
 Return
 invalid:
 MessageBox MB_OK|MB_ICONSTOP "$(Refused)" /SD IDOK
 SetErrorLevel 2
 Abort
FunctionEnd

; Return path type in $9. Reject reparse points, and distinguish absence from denied access.
Function ${PREFIX}InspectPath
 System::Call 'kernel32::GetFileAttributesW(w "$Path") i.r8 ?e'
 Pop $9
 IntCmp $8 -1 absent
 IntOp $9 $8 & 0x400
 IntCmp $9 0 +2
 Goto bad
 IntOp $9 $8 & 0x10
 StrCmp $9 "0" 0 directory
 StrCpy $9 "file"
 ClearErrors
 Return
 directory:
 StrCpy $9 "dir"
 ClearErrors
 Return
 absent:
 StrCmp $9 2 missing
 StrCmp $9 3 missing
 Goto bad
 missing:
 StrCpy $9 "missing"
 ClearErrors
 Return
 bad:
 SetErrors
FunctionEnd

Function ${PREFIX}InspectRoot
 StrCpy $CheckPrevious "no"
 StrCpy $Path "$INSTDIR"
 ancestors:
 Call ${PREFIX}InspectPath
 IfErrors bad
 StrCmp $9 "file" bad
 ${${PREFIX}GetParent} "$Path" $Path
 StrLen $0 "$Path"
 IntCmp $0 3 ancestors_done ancestors_done ancestors
 ancestors_done:

 StrCpy $Path "$Stage"
 Call ${PREFIX}InspectPath
 IfErrors bad
 StrCmp $9 "missing" 0 bad

 StrCpy $Path "$INSTDIR\${MARKER}"
 Call ${PREFIX}InspectPath
 IfErrors bad
 StrCmp $9 "missing" no_marker
 StrCmp $9 "file" 0 bad
 StrCpy $IOAccess 0x80000000
 StrCpy $IOShare 1
 Call ${PREFIX}OpenChecked
 IfErrors bad
 StrCpy $0 $IOHandle
 FileSeek $0 0 END $1
 FileSeek $0 0 SET
 FileRead $0 $2
 IfErrors marker_error
 FileClose $0
 StrCpy $3 "$Mode"
 StrCmpS $Mode "real" +2
 StrCpy $3 "yes"
 StrCpy $4 "${ACTIVE}/$3"
 StrCpy $5 "${RETAINED}/$3"
 StrLen $6 $4
 StrLen $7 $5
 StrCmpS $2 $4 0 +3
 StrCmp $1 $6 0 bad
 Goto active
 StrCmpS $2 $5 0 +3
 StrCmp $1 $7 0 bad
 Goto retained
 !if "${REMOVE}" == "no"
  ; Only the installer may upgrade the verified previous release.
  ; Match its exact marker, installation mode and file length first.
  StrCpy $4 "${PREVIOUS_ACTIVE}/$3"
  StrCpy $5 "${PREVIOUS_RETAINED}/$3"
  StrLen $6 $4
  StrLen $7 $5
  StrCmpS $2 $4 0 +4
  StrCmp $1 $6 0 bad
  StrCpy $CheckPrevious "yes"
  Goto active
  StrCmpS $2 $5 0 +3
  StrCmp $1 $7 0 bad
  Goto retained
  StrCpy $CheckPrevious "yes"
 !else
  ; An uninstaller from another version cannot remove an older tree.
  Goto bad
 !endif
 StrCmpS $Mode "test" legacy_test
 StrCmpS $2 "0.3.1-" 0 bad
 StrCmp $1 6 0 bad
 Goto legacy
 legacy_test:
 StrCmpS $2 "0.3.1-yes" 0 bad
 StrCmp $1 9 0 bad
 legacy:
 StrCpy $State "legacy"
 Goto check_app
 active:
 StrCpy $State "active"
 check_app:
 StrCpy $Path "$INSTDIR\HELIOS.exe"
 Call ${PREFIX}InspectPath
 IfErrors bad
 StrCmp $9 "file" hash_app
 StrCmp $State "active" 0 bad
 StrCmp $9 "missing" registry bad
 hash_app:
 Call ${PREFIX}MatchApplication
 IfErrors bad
 Goto registry
 marker_error:
 FileClose $0
 Goto bad

 retained:
 StrCpy $State "retained"
 Goto registry
 no_marker:
 StrCpy $Path "$INSTDIR"
 Call ${PREFIX}InspectPath
 IfErrors bad
 StrCpy $State "new"
 StrCmp $9 "missing" registry
 StrCpy $State "empty"
 Call ${PREFIX}OnlyMarkerLeft
 IfErrors bad

 registry:
 StrCmp $Mode "test" good
 StrCpy $Path "HKCU\${KEY}"
 ReadRegStr $0 HKCU "${KEY}" "InstallLocation"
 StrCmp $State "legacy" bound
 StrCmp $State "active" bound
 StrCmp $0 "" good
 bound:
 StrCmp $0 "$INSTDIR" good
 !if "${REMOVE}" == "no"
  ; A matching marked preview can repair a missing registration after an interrupted first install.
  StrCmp $State "active" 0 bad
  StrCmp $0 "" good
 !endif
 bad:
 SetErrors
 Return
 good:
 ClearErrors
FunctionEnd

Function ${PREFIX}OnlyMarkerLeft
 ClearErrors
 FindFirst $0 $1 "$INSTDIR\*"
 IfErrors occupied
 next:
 StrCmp $1 "." advance
 StrCmp $1 ".." advance
 StrCmp $1 "${MARKER}" advance
 FindClose $0
 Goto occupied
 advance:
 ClearErrors
 FindNext $0 $1
 IfErrors empty next
 empty:
 FindClose $0
 ClearErrors
 Return
 occupied:
 SetErrors
FunctionEnd

; Match the one public app binary this upgrade supports. Hash the raw file without executing it.
Function ${PREFIX}MatchApplication
 StrCpy $7 ""
 StrCpy $IOAccess 0x80000000
 StrCpy $IOShare 1
 Call ${PREFIX}OpenChecked
 IfErrors bad
 StrCpy $0 $IOHandle
 System::Call 'kernel32::GetFileSizeEx(p r0, *l .r1) i.r2'
 StrCmp $2 0 close_file
 StrCpy $8 ${APP_BYTES}
 StrCmp $CheckPrevious "yes" 0 +2
 StrCpy $8 ${PREVIOUS_BYTES}
 StrCmp $1 $8 0 close_file
 System::Call 'kernel32::CreateFileMappingW(p r0, p 0, i 2, i 0, i 0, p 0) p.r1'
 StrCmp $1 0 close_file
 System::Call 'kernel32::MapViewOfFile(p r1, i 4, i 0, i 0, p 0) p.r2'
 StrCmp $2 0 close_map
 System::Call 'bcrypt::BCryptOpenAlgorithmProvider(*p .r3, w "SHA256", p 0, i 0) i.r4'
 StrCmp $4 0 0 unmap
 System::Call 'bcrypt::BCryptCreateHash(p r3, *p .r4, p 0, i 0, p 0, i 0, i 0) i.r5'
 StrCmp $5 0 0 close_provider
 System::Call 'bcrypt::BCryptHashData(p r4, p r2, i r8, i 0) i.r5'
 StrCmp $5 0 0 close_hash
 System::Alloc 32
 Pop $5
 StrCmp $5 0 close_hash
 StrCpy $7 ""
 System::Call 'bcrypt::BCryptFinishHash(p r4, p r5, i 32, i 0) i.r6'
 StrCmp $6 0 0 free_buffer
 System::Call 'crypt32::CryptBinaryToStringW(p r5, i 32, i 0x4000000c, w .r7, *i ${NSIS_MAX_STRLEN}) i.r6'
 free_buffer:
 System::Free $5
 Goto compare
 close_file:
 System::Call 'kernel32::CloseHandle(p r0)'
 Goto bad
 compare:
 StrCpy $8 "${APP_HASH}"
 StrCmp $CheckPrevious "yes" 0 +2
 StrCpy $8 "${PREVIOUS_HASH}"
 StrCmp $7 $8 0 close_hash
 StrCpy $7 "match"
 close_hash:
 System::Call 'bcrypt::BCryptDestroyHash(p r4)'
 close_provider:
 System::Call 'bcrypt::BCryptCloseAlgorithmProvider(p r3, i 0)'
 unmap:
 System::Call 'kernel32::UnmapViewOfFile(p r2)'
 close_map:
 System::Call 'kernel32::CloseHandle(p r1)'
 System::Call 'kernel32::CloseHandle(p r0)'
 StrCmp $7 "match" 0 bad
 ClearErrors
 Return
 bad:
 SetErrors
FunctionEnd

; Preserve operation context and emit an opt-in trace only inside the isolated test root.
Function ${PREFIX}TraceIO
 DetailPrint "$IOOperation: Windows error $IOError at $Path (retries $IORetries)"
 StrCmp $TracePath "" done
 Push $0
 Push $1
 System::Call 'kernel32::GetFileAttributesW(w "$TracePath") i.r1 ?e'
 Pop $0
 StrCmp $1 -1 missing_trace
 IntOp $1 $1 & 0x410
 StrCmp $1 0 append_trace close
 missing_trace:
 StrCmp $0 2 append_trace close
 append_trace:
 ClearErrors
 FileOpen $0 "$TracePath" a
 IfErrors close
 FileSeek $0 0 END
 FileWriteUTF16LE $0 "$IOOperation $IOError $IORetries $Path$\r$\n"
 FileClose $0
 close:
 Pop $1
 Pop $0
 done:
FunctionEnd

; Only sharing, byte-range lock and mapped-file failures merit a retry.
Function ${PREFIX}WaitForIO
 Call ${PREFIX}TraceIO
 StrCmp $IOError 32 temporary
 StrCmp $IOError 33 temporary
 StrCmp $IOError 1224 temporary
 Goto failed
 temporary:
 IntCmp $IORetries 24 failed wait failed
 wait:
 ; Keep the existing cap of 24 retries. Short conflicts clear promptly, while
 ; installs and upgrades get up to 7 seconds per busy file operation.
 IntOp $IORetries $IORetries + 1
 IntCmp $IORetries 8 fast fast at_least_one_second
 at_least_one_second:
 IntCmp $IORetries 9 notify medium_or_slow medium_or_slow
 notify:
 DetailPrint "$(WaitingForFile)"
 medium_or_slow:
 IntCmp $IORetries 16 medium medium slow
 fast:
 Sleep 125
 Goto ready
 medium:
 Sleep 250
 Goto ready
 slow:
 Sleep 500
 ready:
 ClearErrors
 Return
 failed:
 SetErrors
FunctionEnd

; Revalidate the path and require a real file for each attempt. Shared reads and the
; exclusive preflight probe have separate, unchanged access and sharing policies.
Function ${PREFIX}OpenChecked
 StrCpy $IORetries 0
 StrCpy $IOOperation "Open"
 attempt:
 Call ${PREFIX}InspectPath
 IfErrors failed
 StrCmp $9 "file" 0 failed
 System::Call 'kernel32::CreateFileW(w "$Path", i $IOAccess, i $IOShare, p 0, i 3, i 0, p 0) p.r8 ?e'
 Pop $IOError
 StrCmp $8 "-1" retry
 StrCpy $IOHandle $8
 ClearErrors
 Return
 retry:
 Call ${PREFIX}WaitForIO
 IfErrors failed attempt
 failed:
 SetErrors
FunctionEnd

Function ${PREFIX}CheckReplaceable
 StrCpy $IOAccess 0x40010000
 StrCpy $IOShare 0
 Call ${PREFIX}OpenChecked
 IfErrors busy
 System::Call 'kernel32::CloseHandle(p $IOHandle)'
 ClearErrors
 Return
 busy:
 SetErrors
FunctionEnd

; Existing shortcuts must resolve to the exact product or guide in this installation.
Function ${PREFIX}CheckShortcut
 Call ${PREFIX}InspectPath
 IfErrors bad
 StrCmp $9 "missing" ok
 StrCmp $9 "file" 0 bad
 StrCmp $State "active" check
 StrCmp $State "legacy" check bad
 check:
 Call ${PREFIX}CheckReplaceable
 IfErrors bad
 System::Call 'ole32::CoInitialize(p 0) i.r6'
 System::Call 'ole32::CoCreateInstance(g "{00021401-0000-0000-C000-000000000046}", p 0, i 1, g "{000214F9-0000-0000-C000-000000000046}", *p .r0) i.r2'
 StrCpy $3 ""
 StrCmp $2 0 0 uninit
 System::Call '$0->0(g "{0000010b-0000-0000-C000-000000000046}", *p .r1) i.r2'
 StrCmp $2 0 0 release_link
 StrCpy $IORetries 0
 StrCpy $IOOperation "Read shortcut"
 load_link:
 System::Call '$1->5(w "$Path", i 0) i.r2'
 StrCmp $2 0 read_target
 IntOp $IOError $2 & 0xFFFF
 IntOp $8 $2 & 0xFFFF0000
 IntCmpU $8 0x80070000 0 release_persist release_persist
 Call ${PREFIX}WaitForIO
 IfErrors release_persist load_link
 read_target:
 System::Call '$0->3(w .r3, i ${NSIS_MAX_STRLEN}, p 0, i 0) i.r2'
 StrCmp $2 0 +2
 StrCpy $3 ""
 release_persist:
 System::Call '$1->2()'
 release_link:
 System::Call '$0->2()'
 uninit:
 IntCmpU $6 1 +1 +1 compare
 System::Call 'ole32::CoUninitialize()'
 compare:
 StrCmp $3 $R0 ok bad
 ok:
 ClearErrors
 Return
 bad:
 SetErrors
FunctionEnd

Function ${PREFIX}CheckLinks
 StrCpy $R0 "$INSTDIR\HELIOS.exe"
 StrCpy $Path "$StartApp"
 Call ${PREFIX}CheckShortcut
 IfErrors bad
 StrCmp $Mode "test" guide
 StrCpy $Path "$DesktopApp"
 Call ${PREFIX}CheckShortcut
 IfErrors bad
 guide:
 StrCpy $Path "$StartGuide"
 StrCpy $R0 "$INSTDIR\${GUIDE}"
 StrCmp $State "legacy" legacy_guide
 Call ${PREFIX}CheckShortcut
 IfErrors bad ok
 legacy_guide:
 Call ${PREFIX}InspectPath
 IfErrors bad
 StrCmp $9 "missing" ok bad
 bad:
 SetErrors
 Return
 ok:
 ClearErrors
FunctionEnd
!macroend

!insertmacro Safety "" "no"
!insertmacro Safety "un." "yes"

!macro Parent PREFIX DIRECTORY
 StrCpy $Path "$INSTDIR\${DIRECTORY}"
 Call ${PREFIX}InspectPath
 IfErrors refused
 StrCmp $9 "file" refused
!macroend

!macro CheckParent DIRECTORY
 !insertmacro Parent "" "${DIRECTORY}"
!macroend

!macro un_CheckParent DIRECTORY
 !insertmacro Parent "un." "${DIRECTORY}"
!macroend

!macro CheckFile PREFIX DIRECTORY NAME GENERATION
 StrCpy $Path "$INSTDIR\${DIRECTORY}\${NAME}"
 Call ${PREFIX}InspectPath
 IfErrors refused
 ${If} $9 != "missing"
  StrCmp $9 "file" 0 refused
  ${If} $State == "legacy"
   StrCmp "${GENERATION}" "legacy" +2
   Goto refused
  ${ElseIf} $State == "retained"
   StrCmp "${NAME}" "${MARKER}" +2
   Goto refused
  ${ElseIf} $State != "active"
   Goto refused
  ${EndIf}
  Call ${PREFIX}CheckReplaceable
  IfErrors refused
 ${EndIf}
!macroend

!macro CheckOwned DIRECTORY NAME GENERATION
 !insertmacro CheckFile "" "${DIRECTORY}" "${NAME}" "${GENERATION}"
!macroend

!macro un_CheckOwned DIRECTORY NAME GENERATION
 !insertmacro CheckFile "un." "${DIRECTORY}" "${NAME}" "${GENERATION}"
!macroend