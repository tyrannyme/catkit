param(
    [Parameter(Mandatory = $true)][string]$ToolsDirectory,
    [Parameter(Mandatory = $true)][string]$EnvironmentFile
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
New-Item -ItemType Directory -Path $ToolsDirectory -Force | Out-Null
$ToolsDirectory = (Resolve-Path -LiteralPath $ToolsDirectory).Path

$downloads = @(
    @{
        Archive = 'blender.zip'
        Url = 'https://download.blender.org/release/Blender4.5/blender-4.5.13-windows-x64.zip'
        Sha256 = 'b5fdf800ce65fa2f209e8f68d02667e4d720fa1c42f247c72d1882ab04decba6'
        Destination = $ToolsDirectory
        Executable = 'blender-4.5.13-windows-x64/blender.exe'
    },
    @{
        Archive = 'godot.zip'
        Url = 'https://github.com/godotengine/godot-builds/releases/download/4.7.2-stable/Godot_v4.7.2-stable_win64.exe.zip'
        Sha256 = '731980f9608d61333e5baf54a2ef17210acc7a538446c0cb9969f002aca1e953'
        Destination = Join-Path $ToolsDirectory 'godot'
        Executable = 'godot/Godot_v4.7.2-stable_win64_console.exe'
    }
)

foreach ($download in $downloads) {
    $archive = Join-Path $ToolsDirectory $download.Archive
    if (-not (Test-Path -LiteralPath $archive)) {
        Invoke-WebRequest -Uri $download.Url -OutFile $archive -MaximumRetryCount 5 -RetryIntervalSec 15
    }
    if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $download.Sha256) {
        throw "Checksum mismatch for $($download.Archive)"
    }
    if (-not (Test-Path -LiteralPath (Join-Path $ToolsDirectory $download.Executable))) {
        Expand-Archive -LiteralPath $archive -DestinationPath $download.Destination -Force
    }
}

$blender = Join-Path $ToolsDirectory $downloads[0].Executable
$godot = Join-Path $ToolsDirectory $downloads[1].Executable
$blenderVersion = & $blender --version
if ($LASTEXITCODE -ne 0 -or $blenderVersion[0] -ne 'Blender 4.5.13 LTS' -or
    -not ($blenderVersion -match 'build hash: daeeeca98fb0')) {
    throw 'Expected Blender 4.5.13 LTS, build daeeeca98fb0'
}
$godotVersion = & $godot --version
if ($LASTEXITCODE -ne 0 -or $godotVersion.Trim() -ne '4.7.2.stable.official.ed1daf0bf') {
    throw 'Expected Godot 4.7.2.stable.official.ed1daf0bf'
}

$addons = Join-Path $ToolsDirectory 'blender-addons'
foreach ($attempt in 1..4) {
    python scripts/install_blender_extra_mesh.py --target $addons
    if ($LASTEXITCODE -eq 0) { break }
    if ($attempt -eq 4) { throw 'Extra Mesh Objects installation failed' }
    Start-Sleep -Seconds 20
}

@(
    "CATKIT_BLENDER=$blender"
    "CATKIT_TEST_BLENDER=$blender"
    "CATKIT_GODOT=$godot"
    "CATKIT_BLENDER_ADDONS_DIR=$addons"
) | Out-File -FilePath $EnvironmentFile -Encoding utf8 -Append
