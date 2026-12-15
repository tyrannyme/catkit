# Runs `catkit.exe --smoke` and shows what it prints: a GUI program has no console of its own.
param([Parameter(Mandatory = $true)][string]$App)

$ErrorActionPreference = 'Stop'
$output = New-TemporaryFile
$errors = New-TemporaryFile
$process = Start-Process -Wait -PassThru -FilePath (Resolve-Path -LiteralPath $App) -ArgumentList '--smoke' `
    -RedirectStandardOutput $output -RedirectStandardError $errors
Get-Content $output, $errors
if ($process.ExitCode -ne 0) { throw "The smoke test exited with code $($process.ExitCode)." }
