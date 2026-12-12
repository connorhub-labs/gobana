' Opens Gobana in its own app window (starting it first if it isn't running), with no console window.
' With a file (a .sgf opened with Gobana): that game record, in Study.
Set sh = CreateObject("WScript.Shell")
dir = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
file = ""
If WScript.Arguments.Count > 0 Then file = " """ & WScript.Arguments(0) & """"
sh.Run """" & dir & "\app\node.exe"" """ & dir & "\app\gobana.js"" open" & file, 0, False
