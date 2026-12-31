; Instalação limpa (print do Daniel: instalações antigas e atalho duplicado
; sobreviviam). NSIS por usuário sobrescreve a instalação NSIS anterior;
; aqui removemos também a instalação MSI antiga registrada no Windows
; (HKLM/HKCU Uninstall, DisplayName "Orion Navegador") e os atalhos dos
; dois escopos — o instalador recria um único atalho do usuário.
; Melhor esforço: sem admin, msiexec/Delete falham em silêncio e o app
; tenta de novo ao abrir.
!macro customInstall
  ; Atalhos antigos dos dois escopos
  SetShellVarContext all
  Delete "$DESKTOP\Orion Navegador.lnk"
  Delete "$SMPROGRAMS\Orion Navegador.lnk"
  SetShellVarContext current
  Delete "$DESKTOP\Orion Navegador.lnk"
  ; Desinstala registro antigo (MSI) com o mesmo nome, se houver
  StrCpy $0 0
  loop_hklm:
    EnumRegKey $1 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall" $0
    StrCmp $1 "" done_hklm
    ReadRegStr $2 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\$1" "DisplayName"
    StrCmp $2 "Orion Navegador" 0 next_hklm
    ReadRegStr $3 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\$1" "UninstallString"
    StrCmp $3 "" next_hklm
    ExecWait 'msiexec /x $1 /qn /norestart'
    next_hklm:
    IntOp $0 $0 + 1
    Goto loop_hklm
  done_hklm:
  StrCpy $0 0
  loop_hkcu:
    EnumRegKey $1 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall" $0
    StrCmp $1 "" done_hkcu
    ReadRegStr $2 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\$1" "DisplayName"
    StrCmp $2 "Orion Navegador" 0 next_hkcu
    ; registro NSIS da instalação atual/anterior é tratado pelo próprio NSIS
    next_hkcu:
    IntOp $0 $0 + 1
    Goto loop_hkcu
  done_hkcu:
!macroend
