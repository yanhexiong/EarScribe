param([Parameter(Mandatory)][string]$Archive)
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
$scratch=[IO.Directory]::CreateTempSubdirectory('earscribe-smoke-')
try {
  tar -xzf $Archive -C $scratch.FullName
  $root=(Get-ChildItem -Directory -LiteralPath $scratch.FullName).FullName
  Push-Location -LiteralPath $root
  try {
    corepack pnpm install --frozen-lockfile
    $env:LISTENING_DATA_DIR=Join-Path $scratch.FullName 'state'
    $env:LISTENING_HOST='127.0.0.1'
    $env:LISTENING_PORT='43219'
    $server=Start-Process node -ArgumentList 'dist/server.js' -PassThru
    try {
      $base='http://127.0.0.1:43219'
      $ready=$false
      for($i=0;$i -lt 80;$i++){
        if($server.HasExited){throw 'Packaged server exited'}
        try{$health=(Invoke-RestMethod "$base/api/v1/health").data;$ready=$true;break}catch{Start-Sleep -Milliseconds 250}
      }
      $version=(Get-Content package.json -Raw|ConvertFrom-Json).version
      if(!$ready -or $health.version -cne $version){throw 'Packaged version mismatch'}
      $state=(Invoke-RestMethod "$base/api/v1/updates").data
      if($state.mode -cne 'web' -or $state.version -cne $version){throw 'Incorrect packaged update capabilities'}
      corepack pnpm exec playwright install chromium
      $env:LISTENING_E2E_BASE_URL=$base
      corepack pnpm exec playwright test tests/e2e/app-updates.spec.ts --grep 'packaged Web'
    } finally {if(!$server.HasExited){$server.Kill();$server.WaitForExit()}}
  } finally {Pop-Location}
} finally {$scratch.Delete($true)}
