<#
.SYNOPSIS
  Packages the compiled Tauri Windows executable into a Microsoft Store-ready `.msix` bundle.
.DESCRIPTION
  Generates required MSIX visual assets from `desktop/src-tauri/icons/icon.png`,
  renders `desktop/msix/AppxManifest.xml.tmpl`, and invokes Windows SDK `MakeAppx.exe`.
#>
param(
  [Parameter(Mandatory = $true)][string]$Version,
  [string]$IdentityName = $(if ($env:MSIX_IDENTITY_NAME) { $env:MSIX_IDENTITY_NAME } else { "CheeseNabe.paipu-review" }),
  [string]$Publisher = $(if ($env:MSIX_PUBLISHER) { $env:MSIX_PUBLISHER } else { "CN=00000000-0000-0000-0000-000000000000" }),
  [string]$ExePath = "desktop/src-tauri/target/x86_64-pc-windows-msvc/release/paipu-review-desktop.exe",
  [string]$OutMsix = ""
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $ExePath)) {
  $releaseDir = "desktop/src-tauri/target/x86_64-pc-windows-msvc/release"
  $fallback = Get-ChildItem -Path $releaseDir -Filter "*.exe" -File -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -notmatch '^(build-script|uninstall)' } |
    Sort-Object Length -Descending |
    Select-Object -First 1
  if ($fallback) {
    $ExePath = $fallback.FullName
    Write-Host "Resolved executable via fallback: $ExePath"
  } else {
    throw "Executable not found at $ExePath (and no .exe found in $releaseDir). Run Tauri build first."
  }
}

$msixVer = if ($Version -match '^\d+\.\d+\.\d+$') { "$Version.0" } else { $Version }
if (-not $OutMsix) {
  $OutMsix = "paipu-review-store-v$Version.msix"
}

$stageDir = Join-Path $PSScriptRoot "..\.msix-stage"
if (Test-Path $stageDir) { Remove-Item -Recurse -Force $stageDir }
New-Item -ItemType Directory -Force -Path (Join-Path $stageDir "Assets") | Out-Null

Copy-Item $ExePath (Join-Path $stageDir "paipu-review.exe")

# Generate Store visual assets using System.Drawing
Add-Type -AssemblyName System.Drawing
$srcIconPath = Resolve-Path (Join-Path $PSScriptRoot "..\desktop\src-tauri\icons\icon.png")
$srcImg = [System.Drawing.Image]::FromFile($srcIconPath)

function Save-Asset([string]$fileName, [int]$w, [int]$h) {
  $bmp = New-Object System.Drawing.Bitmap($w, $h)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.Clear([System.Drawing.Color]::FromArgb(0, 15, 23, 42))
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $side = [Math]::Min($w, $h)
  $pad = [int]($side * 0.08)
  $drawSize = $side - ($pad * 2)
  $x = [int](($w - $drawSize) / 2)
  $y = [int](($h - $drawSize) / 2)
  $g.DrawImage($srcImg, $x, $y, $drawSize, $drawSize)
  $g.Dispose()
  $bmp.Save((Join-Path $stageDir "Assets\$fileName"), [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}

Save-Asset "StoreLogo.png" 50 50
Save-Asset "Square44x44Logo.png" 44 44
Save-Asset "Square150x150Logo.png" 150 150
Save-Asset "Wide310x150Logo.png" 310 150
$srcImg.Dispose()

$tmplPath = Join-Path $PSScriptRoot "..\desktop\msix\AppxManifest.xml.tmpl"
$manifest = (Get-Content -Raw -Encoding UTF8 $tmplPath) `
  -replace '__MSIX_IDENTITY_NAME__', $IdentityName `
  -replace '__MSIX_PUBLISHER__', $Publisher `
  -replace '__MSIX_VERSION__', $msixVer
[System.IO.File]::WriteAllText((Join-Path $stageDir "AppxManifest.xml"), $manifest, (New-Object System.Text.UTF8Encoding($false)))

$makeAppx = Get-ChildItem -Path "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\MakeAppx.exe" -ErrorAction SilentlyContinue |
  Sort-Object FullName -Descending | Select-Object -First 1
if (-not $makeAppx) {
  throw "MakeAppx.exe not found in Windows 10/11 SDK."
}

Write-Host "Packaging MSIX via $($makeAppx.FullName)..."
& $makeAppx.FullName pack /d $stageDir /p $OutMsix /o
if ($LASTEXITCODE -ne 0) {
  throw "MakeAppx failed with exit code $LASTEXITCODE"
}
Write-Host "Created MSIX: $OutMsix"
