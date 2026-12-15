@echo off
rem The installed app's catkit command: a program with a window prints nothing to the shell that runs it.
setlocal
set ELECTRON_RUN_AS_NODE=1
"%~dp0..\..\catkit.exe" "%~dp0..\cli\catkit.mjs" %*
