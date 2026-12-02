$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

$repo = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $repo
$scratch = [IO.Directory]::CreateTempSubdirectory('earscribe-web-')
try {
  $version = (Get-Content package.json -Raw | ConvertFrom-Json).version
  if ($version -cnotmatch '^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$') {
    throw 'package.json must provide a semantic version.'
  }
  $tag = "web-v$version"
  $commit = git rev-parse HEAD
  if ($env:GITHUB_REF_TYPE -eq 'tag' -and $env:GITHUB_REF_NAME -cne $tag) {
    throw "The pushed tag must match $tag."
  }

  $name = "earscribe-web-$version"
  $sourceTar = Join-Path $scratch.FullName 'source.tar'
  $standardPaths = @(
    'README.md', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml',
    'tsconfig.json', 'tsup.config.ts', 'vitest.config.ts', 'playwright.config.ts',
    'docs/API_INTEGRATION_GUIDE.en.md', 'docs/API_INTEGRATION_GUIDE.md',
    'apps/server', 'apps/worker', 'apps/web', 'packages', 'patches', 'scripts', 'tests'
  )
  $optionalPaths = @('LICENSE', 'LICENSE.md', 'LICENSE.txt', 'docs/WEB_DEPLOYMENT.md')
  $sourcePaths = $standardPaths + @(git ls-tree --full-tree --name-only $commit -- $optionalPaths)
  git archive --format=tar "--prefix=$name/" "--output=$sourceTar" $commit -- $sourcePaths
  Push-Location -LiteralPath $scratch.FullName
  try {
    tar -xf source.tar
  } finally {
    Pop-Location
  }
  $staging = Join-Path $scratch.FullName $name
  foreach ($buildOutput in @('dist', 'apps/web/dist')) {
    $destination = Join-Path $staging $buildOutput
    if (Test-Path -LiteralPath $destination) { throw "The source archive includes $buildOutput." }
    Copy-Item -LiteralPath $buildOutput -Destination $destination -Recurse
  }
  foreach ($required in @('dist/server.js', 'dist/worker.js', 'apps/web/dist/index.html')) {
    if ((Get-Item -LiteralPath (Join-Path $staging $required)).Length -eq 0) {
      throw "The build output is empty at $required."
    }
  }

  foreach ($item in Get-ChildItem -LiteralPath $staging -Recurse -Force) {
    $relative = [IO.Path]::GetRelativePath($staging, $item.FullName).Replace('\', '/')
    if ($item.LinkType -or $relative -match '(?:^|/)(?:node_modules|artifacts|books|secrets\.json|network\.json|\.env(?:\..*)?)(?:/|$)' -or
        $relative -match '\.(?:sqlite(?:3)?|db)(?:-\w+)?$' -or
        ($relative -match '(?:^|/)data(?:/|$)' -and $relative -cnotmatch '^packages/materials/src/data(?:/|$)')) {
      throw "Unexpected release archive entry: $relative"
    }
  }

  $artifacts = Join-Path $repo 'artifacts/web'
  New-Item -ItemType Directory -Path $artifacts -Force | Out-Null
  $archiveName = "$name.tar.gz"
  $archive = Join-Path $artifacts $archiveName
  $timestamp = git show -s --format=%ct $commit
  tar --force-local --sort=name "--mtime=@$timestamp" --owner=0 --group=0 --numeric-owner -czf $archive -C $scratch.FullName $name
  gzip -t -- $archive
  # Read the compressed archive and check that the required build output was packaged.
  $entries = tar --force-local -tzf $archive
  if ((Get-Item -LiteralPath $archive).Length -eq 0 -or "$name/apps/web/dist/index.html" -cnotin $entries) {
    throw 'The Web archive is missing its built frontend.'
  }
  $hash = Get-FileHash -Algorithm SHA256 -LiteralPath $archive
  Set-Content -LiteralPath (Join-Path $artifacts 'SHA256SUMS.txt') -Value "$($hash.Hash.ToLowerInvariant())  $archiveName" -Encoding ascii
  if ($env:GITHUB_OUTPUT) {
    "commit=$commit" >> $env:GITHUB_OUTPUT
    "tag=$tag" >> $env:GITHUB_OUTPUT
    "archive=$archiveName" >> $env:GITHUB_OUTPUT
  }
} finally {
  $scratch.Delete($true)
  Pop-Location
}
