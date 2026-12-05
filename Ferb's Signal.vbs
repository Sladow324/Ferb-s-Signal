Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

rootDir = fso.GetParentFolderName(WScript.ScriptFullName)
electronExe = fso.BuildPath(rootDir, "node_modules\electron\dist\electron.exe")
desktopDir = fso.BuildPath(rootDir, "apps\desktop")
mainJs = fso.BuildPath(desktopDir, "dist\main.js")

If Not fso.FileExists(electronExe) Or Not fso.FileExists(mainJs) Then
  MsgBox "Ferb's Signal non è ancora compilato. Esegui prima 'npm.cmd install' e 'npm.cmd run build' nella cartella principale del progetto.", vbExclamation, "Ferb's Signal"
  WScript.Quit 1
End If

shell.CurrentDirectory = rootDir
shell.Run Chr(34) & electronExe & Chr(34) & " " & Chr(34) & desktopDir & Chr(34), 1, False
