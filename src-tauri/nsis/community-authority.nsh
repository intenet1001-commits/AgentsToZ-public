; Included only by a signed, community-configured, machine-wide release.
!macro ATZ_AUTHORITY_REGISTRATION ACTION
  Push $0
  nsExec::ExecToLog /TIMEOUT=30000 '"$INSTDIR\resources\agentstoz-community-authority.exe" ${ACTION}'
  Pop $0
  StrCmp $0 "0" +3
    SetErrorLevel 74
    Abort "AgentsToZ community authority service registration failed."
  Pop $0
!macroend

!macro NSIS_HOOK_PREINSTALL
  ; Older or unsigned app builds may have staged a helper without registering the service.
  Push $0
  ClearErrors
  ReadRegStr $0 HKLM "SYSTEM\CurrentControlSet\Services\AgentsToZCommunityAuthority" "ImagePath"
  IfErrors atz_authority_preinstall_done
    IfFileExists "$INSTDIR\resources\agentstoz-community-authority.exe" atz_authority_pause
      SetErrorLevel 74
      Abort "An existing AgentsToZ authority registration needs its installed service executable."
    atz_authority_pause:
      !insertmacro ATZ_AUTHORITY_REGISTRATION "--pause-registration"
  atz_authority_preinstall_done:
    Pop $0
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro ATZ_AUTHORITY_REGISTRATION "--install-registration"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro ATZ_AUTHORITY_REGISTRATION "--uninstall-registration"
!macroend
