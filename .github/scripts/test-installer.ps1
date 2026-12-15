# Takes the installer through what a person does with it: install, start, update and uninstall.
# It must do all of it silently, for this user only, and never touch their packs.
# It refuses to start beside an install or packs of yours, so what it removes is what it made.
param([Parameter(Mandatory = $true)][string]$Setup)

$ErrorActionPreference = 'Stop'
$Setup = (Resolve-Path -LiteralPath $Setup).Path
$installed = Join-Path $env:LOCALAPPDATA 'Programs\catkit'
$data = Join-Path $env:APPDATA 'CatKit'
$packs = Join-Path $data 'packs-data'
$uninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\*'

function Assert([bool]$Passed, [string]$What) {
    if (-not $Passed) { throw "Installer check failed: $What" }
    Write-Output "ok: $What"
}

function Invoke-Installer([string]$File, [string[]]$Arguments) {
    $process = Start-Process -Wait -PassThru -FilePath $File -ArgumentList $Arguments
    Assert ($process.ExitCode -eq 0) "$(Split-Path -Leaf $File) $Arguments exits with 0"
}

function Get-Entry([string]$Hive) {
    Get-ItemProperty "${Hive}:\$uninstallKey" -ErrorAction SilentlyContinue |
        Where-Object { $_.PSObject.Properties['DisplayName'] -and $_.DisplayName -like 'CatKit*' }
}

function Get-Shortcut {
    foreach ($folder in 'Desktop', 'Programs') {
        Get-ChildItem ([Environment]::GetFolderPath($folder)) -Recurse -Filter 'CatKit*.lnk'
    }
}

foreach ($mine in $installed, $data) {
    if (Test-Path -LiteralPath $mine) {
        throw "CatKit is or was used here: $mine exists. This test installs, uninstalls and deletes CatKit's data, so run it on another machine or user account. Nothing was changed."
    }
}
if (Get-Entry HKCU) { throw 'CatKit is already installed here, so this test would remove it. Nothing was changed.' }

$manifest = [Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($Setup))
Assert ($manifest -match 'requestedExecutionLevel level="asInvoker"') 'it asks for no administrator rights'
$manifest = $null

Invoke-Installer $Setup '/S'
Assert (Test-Path "$installed\catkit.exe") 'it installs in the user''s own folder'
Assert (Test-Path "$installed\resources\app-update.yml") 'it knows where updates come from'
Assert (@(Get-Entry HKCU).Count -eq 1 -and @(Get-Entry HKLM).Count -eq 0) 'it is listed for this user only'
Assert (@(Get-Shortcut).Count -eq 2) 'it has a desktop and a Start menu shortcut'
& "$PSScriptRoot\smoke-windows.ps1" "$installed\catkit.exe"

node "$PSScriptRoot/test-app-command.mjs" "$installed\resources\bin\catkit.cmd"
Assert ($LASTEXITCODE -eq 0) 'it is the catkit command, also for MCP clients'

New-Item -ItemType Directory -Path $packs -Force | Out-Null
Set-Content -LiteralPath "$packs\mine.txt" -Value 'mine'

node "$PSScriptRoot/test-update.mjs" "$installed\catkit.exe" (Split-Path $Setup)
Assert ($LASTEXITCODE -eq 0) 'an update downloads, installs and reopens CatKit'
Stop-Process -Name catkit -Force
Wait-Process -Name catkit -Timeout 30 -ErrorAction SilentlyContinue
Assert (@(Get-Entry HKCU).Count -eq 1) 'an update doesn''t list CatKit twice'
Assert ((Get-Content -LiteralPath "$packs\mine.txt") -eq 'mine') 'an update keeps the user''s data'

Invoke-Installer "$installed\Uninstall CatKit.exe" '/S'
# The uninstaller finishes from a copy of itself.
$deadline = (Get-Date).AddSeconds(60)
while ((Test-Path $installed) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 500 }
Assert (-not (Test-Path $installed)) 'uninstalling removes the folder'
Assert (-not (Test-Path "$env:LOCALAPPDATA\catkit-updater")) 'uninstalling removes the updater''s files'
Assert (@(Get-Entry HKCU).Count -eq 0) 'uninstalling removes the list entry'
Assert (@(Get-Shortcut).Count -eq 0) 'uninstalling removes the shortcuts'
Assert ((Get-Content -LiteralPath "$packs\mine.txt") -eq 'mine') 'uninstalling keeps the user''s data'
# It wasn't there at the start, so all of it is this test's.
Remove-Item -LiteralPath $data -Recurse
