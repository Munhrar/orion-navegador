; Atalho único na área de trabalho (print do Daniel: dois "Orion Navegador").
; O NSIS por usuário cria/sobrescreve %USERPROFILE%\Desktop\Orion Navegador.lnk;
; uma instalação MSI anterior p/ todos os usuários deixava o mesmo atalho em
; C:\Users\Public\Desktop e o Windows mostrava os dois. Remove o público
; (melhor esforço: sem admin o Delete falha em silêncio e o app tenta ao abrir).
!macro customInstall
  SetShellVarContext all
  Delete "$DESKTOP\Orion Navegador.lnk"
  SetShellVarContext current
!macroend
