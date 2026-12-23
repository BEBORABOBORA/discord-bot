' Starts the local admin panel without a console window.
' Pass --no-open to keep the browser closed (used by autostart).
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = fso.GetParentFolderName(WScript.ScriptFullName)

Dim flags, i
flags = ""
For i = 0 To WScript.Arguments.Count - 1
  flags = flags & " " & WScript.Arguments(i)
Next

sh.Run "node admin\admin-server.js" & flags, 0, False
