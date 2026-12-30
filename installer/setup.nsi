Unicode true
!include "MUI2.nsh"
!include "x64.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "payload.nsh"

!ifndef OUT
 !define OUT "..\HELIOS-0.3.2-setup.exe"
!endif
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\HELIOS-Wafer"
!define MARKER "HELIOS-0.3.install"
!define ACTIVE "HELIOS-Wafer/0.3.2/preview/active"
!define RETAINED "HELIOS-Wafer/0.3.2/preview/retained"
!define PREVIOUS_ACTIVE "HELIOS-Wafer/0.3.1/preview/active"
!define PREVIOUS_RETAINED "HELIOS-Wafer/0.3.1/preview/retained"
!define PREVIOUS_BYTES 30570496
!define PREVIOUS_HASH "1d2ff67c5dfa5c0b4be10eed4b771737ea166f6845d9d78470c7deefb791b469"
!define APP_BYTES 30596096
!define APP_HASH "e4576e65a894edb5902ec2ed894d5efdddf9f1b190b5889e19e43aa85883a543"
!define STAGE ".helios-setup"
!define TARGET_MAX 180
!define GUIDE "docs\guide\index.html"
!define GUIDE_LINK "HELIOS Offline Guide.lnk"

Name "HELIOS 0.3.2"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\HELIOS"
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 16
BrandingText "HELIOS    /    Wafer layout"
VIProductVersion "0.3.2.0"
VIAddVersionKey "ProductName" "HELIOS"
VIAddVersionKey "FileDescription" "HELIOS Setup"
VIAddVersionKey "LegalCopyright" "HELIOS contributors"
VIAddVersionKey "FileVersion" "0.3.2.0"
VIAddVersionKey "ProductVersion" "0.3.2"
!define MUI_ICON "..\desktop\icons\icon.ico"
!define MUI_UNICON "..\desktop\icons\icon.ico"
!define MUI_ABORTWARNING
!define MUI_WELCOMEFINISHPAGE_BITMAP "wafer.bmp"
!define MUI_WELCOMEPAGE_TEXT "$(WelcomeWithGuide)"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_LICENSE "..\LICENSE"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"

LangString WelcomeWithGuide ${LANG_ENGLISH} "Set up HELIOS for the current Windows user.$\r$\n$\r$\nHELIOS requires Microsoft Edge WebView2 Runtime.$\r$\n$\r$\nAfter setup, open HELIOS Offline Guide from the Start menu to view instructions and demo videos offline."
LangString WelcomeWithGuide ${LANG_SIMPCHINESE} "为当前 Windows 用户安装 HELIOS。$\r$\n$\r$\n运行环境$\r$\nMicrosoft Edge WebView2 Runtime$\r$\n$\r$\n安装后，从开始菜单打开$\r$\nHELIOS Offline Guide，$\r$\n即可离线查看操作说明和演示视频。"
LangString InvalidPayload ${LANG_ENGLISH} "The HELIOS.exe inside this installer could not be verified against the expected length and SHA-256. Use a verified installer."
LangString InvalidPayload ${LANG_SIMPCHINESE} "无法按预期文件大小和 SHA-256 核验此安装包中的 HELIOS.exe。请使用经过核验的安装包。"

LangString Refused ${LANG_ENGLISH} "HELIOS could not use this folder. Close HELIOS and applications using its files, then review the installation folder and details."
LangString Refused ${LANG_SIMPCHINESE} "无法使用此安装目录。请关闭 HELIOS 及正在使用其文件的程序，并检查安装目录与详细信息。"
LangString Failed ${LANG_ENGLISH} "HELIOS could not finish this operation. Review the details before trying again."
LangString Failed ${LANG_SIMPCHINESE} "HELIOS 未能完成操作。请查看详细信息后再重试。"

Var Mode
Var State
Var CheckPrevious
Var Path
Var Stage
Var StartApp
Var StartGuide
Var DesktopApp
Var RollbackFailed
Var Published
Var ReplayIndex
Var IOHandle
Var IOAccess
Var IOShare
Var IOError
Var IORetries
Var IOOperation
Var Destination
Var TracePath

LangString WaitingForFile ${LANG_ENGLISH} "Waiting for Windows to release $Path. Close any program using the file."
LangString WaitingForFile ${LANG_SIMPCHINESE} "正在等待 Windows 释放 $Path。请关闭正在使用此文件的程序。"

!include "safety.nsh"
!include "transaction.nsh"

Function .onInit
 SetShellVarContext current
 Call InitPaths
FunctionEnd

Function un.onInit
 SetShellVarContext current
 Call un.InitPaths
FunctionEnd

Section
 Call InspectRoot
 IfErrors refused
 !insertmacro PayloadDirectories CheckParent
 !insertmacro OwnedFiles CheckOwned
 Call CheckLinks
 IfErrors refused
 Call MakeStage
 IfErrors refused
 Call PrepareInstall
 IfErrors stage_failed

 StrCpy $Published 0
 !insertmacro OwnedFiles Backup
 !insertmacro OwnedFiles Publish
 SetOutPath "$TEMP"
 Call RemoveStage
 IfErrors recovery
 Call RegisterInstall
 IfErrors finished_with_error
 SetErrorLevel 0
 Goto done

 rollback:
 SetOutPath "$TEMP"
 StrCpy $RollbackFailed "no"
 StrCpy $ReplayIndex 0
 !insertmacro OwnedFiles UndoPublish
 !insertmacro OwnedFiles Restore
 StrCmp $RollbackFailed "yes" recovery
 stage_failed:
 SetOutPath "$TEMP"
 Call RemoveStage
 IfErrors recovery
 ; A fresh target had none of the payload subdirectories before this attempt.
 ${If} $State == "new"
 ${OrIf} $State == "empty"
  !insertmacro PruneDirectories "$INSTDIR"
 ${EndIf}
 StrCmp $State "new" 0 finished_with_error
 RMDir "$INSTDIR"
 finished_with_error:
 DetailPrint "HELIOS operation did not complete."
 MessageBox MB_OK|MB_ICONSTOP "$(Failed)" /SD IDOK
 SetErrorLevel 3
 Abort
 recovery:
 DetailPrint "Setup files remain at $Stage. Preserve the installation folder and staging files for recovery."
 Goto finished_with_error
 refused:
 DetailPrint "Installation refused at $Path"
 MessageBox MB_OK|MB_ICONSTOP "$(Refused)" /SD IDOK
 SetErrorLevel 2
 Abort
 done:
SectionEnd

Section "Uninstall"
 Call un.InspectRoot
 IfErrors refused
 StrCmp $State "active" +2
 StrCmp $State "legacy" 0 refused
 !insertmacro PayloadDirectories un_CheckParent
 !insertmacro OwnedFiles un_CheckOwned
 Call un.CheckLinks
 IfErrors refused
 Call un.MakeStage
 IfErrors refused
 Call un.PrepareRemoval
 IfErrors stage_failed

 !insertmacro OwnedFiles un_Backup
 StrCpy $Path "$Stage\new\${MARKER}"
 StrCpy $Destination "$INSTDIR\${MARKER}"
 Call un.MoveChecked
 IfErrors rollback
 SetOutPath "$TEMP"
 Call un.RemoveStage
 IfErrors recovery
 Call un.RemoveRegistration
 IfErrors finished_with_error
 ; Keep a recognised reinstall state when the uninstall preserves any files.
 Call un.OnlyMarkerLeft
 IfErrors done
 StrCpy $Path "$INSTDIR\${MARKER}"
 Call un.DeleteChecked
 IfErrors finished_with_error
 RMDir "$INSTDIR"
 done:
 SetErrorLevel 0
 Goto end

 rollback:
 SetOutPath "$TEMP"
 StrCpy $RollbackFailed "no"
 !insertmacro OwnedFiles un_Restore
 StrCmp $RollbackFailed "yes" recovery
 stage_failed:
 SetOutPath "$TEMP"
 Call un.RemoveStage
 IfErrors recovery
 finished_with_error:
 DetailPrint "HELIOS removal did not complete."
 MessageBox MB_OK|MB_ICONSTOP "$(Failed)" /SD IDOK
 SetErrorLevel 3
 Abort
 recovery:
 DetailPrint "Setup files remain at $Stage. Preserve the installation folder and staging files for recovery."
 Goto finished_with_error
 refused:
 DetailPrint "Removal refused at $Path"
 MessageBox MB_OK|MB_ICONSTOP "$(Refused)" /SD IDOK
 SetErrorLevel 2
 Abort
 end:
SectionEnd