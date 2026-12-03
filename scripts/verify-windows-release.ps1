param(
  [Parameter(Mandatory)]
  [ValidatePattern('^EarScribe_[0-9A-Za-z.+-]+_x64-setup\.exe$')]
  [string] $InstallerName
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

function Assert-PE([string] $File, [uint16] $Machine) {
  $reader = [IO.BinaryReader]::new([IO.File]::OpenRead($File))
  try {
    if ($reader.BaseStream.Length -lt 64 -or $reader.ReadUInt16() -ne 0x5a4d) {
      throw "Missing MZ header in $File"
    }
    $reader.BaseStream.Position = 0x3c
    $offset = $reader.ReadUInt32()
    if ($offset -lt 64 -or $offset + 26 -gt $reader.BaseStream.Length) {
      throw "Invalid PE header position in $File"
    }
    $reader.BaseStream.Position = $offset
    if ($reader.ReadUInt32() -ne 0x4550 -or $reader.ReadUInt16() -ne $Machine) {
      throw "Invalid PE signature or machine type in $File"
    }
    $reader.BaseStream.Position = $offset + 24
    $expectedMagic = if ($Machine -eq 0x8664) { 0x20b } else { 0x10b }
    if ($reader.ReadUInt16() -ne $expectedMagic) {
      throw "Invalid optional PE header in $File"
    }
  } finally {
    $reader.Dispose()
  }
}

$repo = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $repo
try {
  $target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { 'apps/desktop/src-tauri/target' }
  $script = (Resolve-Path -LiteralPath (Join-Path $target 'x86_64-pc-windows-msvc/release/nsis/x64/installer.nsi')).Path
  $compiler = (Resolve-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'tauri/NSIS/makensis.exe')).Path
  # Use Tauri's managed compiler and the freshly rendered template, with warnings treated as errors.
  Remove-Item Env:NSISDIR, Env:NSISCONFDIR -ErrorAction SilentlyContinue
  Push-Location -LiteralPath (Split-Path -Parent $script)
  try {
    & $compiler -V3 -WX -INPUTCHARSET UTF8 -OUTPUTCHARSET UTF8 $script
  } finally {
    Pop-Location
  }

  $artifacts = Join-Path $repo 'artifacts/windows-tauri'
  $installer = Join-Path $artifacts $InstallerName
  Assert-PE $installer 0x014c
  $backend = Join-Path $repo 'apps/desktop/src-tauri/resources/listening-backend'
  Assert-PE (Join-Path $backend 'node.exe') 0x8664
  node scripts/verify-desktop-backend.mjs $backend
  node scripts/release-manifest.mjs windows $artifacts (git rev-parse HEAD)
} finally {
  Pop-Location
}
