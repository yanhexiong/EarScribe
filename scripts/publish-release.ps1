param(
  [Parameter(Mandatory)]
  [ValidatePattern('^(?:web-)?v[0-9A-Za-z.+-]+$')]
  [string] $Tag,
  [Parameter(Mandatory)]
  [ValidatePattern('^[0-9a-f]{40}$')]
  [string] $Commit,
  [Parameter(Mandatory)]
  [ValidateSet('Windows', 'Web')]
  [string] $Platform,
  [Parameter(Mandatory)]
  [string] $AssetsDirectory,
  [switch] $AllowNewTag
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if (!$env:GH_REPO -or !$env:GH_TOKEN) {
  throw 'Release publishing requires GH_REPO and GH_TOKEN.'
}

if ($Platform -eq 'Windows' -and $Tag.StartsWith('v')) {
  $version = $Tag.Substring(1)
  $payloadNames = @("EarScribe_$($version)_x64-setup.exe", 'earscribe-windows-x64.zip')
  $title = "EarScribe $version for Windows"
  $notes = 'Use the setup executable to install EarScribe, or extract the portable ZIP and run EarScribe.exe. Verify the downloads with SHA256SUMS.txt.'
} elseif ($Platform -eq 'Web' -and $Tag.StartsWith('web-v')) {
  $version = $Tag.Substring(5)
  $payloadNames = @("earscribe-web-$version.tar.gz")
  $title = "EarScribe Web $version"
  $notes = 'Extract the archive, install dependencies with Node.js 24 and corepack pnpm install --frozen-lockfile, then run corepack pnpm start. Verify the download with SHA256SUMS.txt.'
} else {
  throw 'The platform and release tag do not match.'
}
$assetNames = $payloadNames + 'SHA256SUMS.txt'

function Assert-AssetChecksums([string] $Directory) {
  $manifest = @(Get-Content -LiteralPath (Join-Path $Directory 'SHA256SUMS.txt'))
  if ($manifest.Count -ne $payloadNames.Count) { throw 'Unexpected number of release checksums.' }
  foreach ($name in $payloadNames) {
    $file = Get-Item -LiteralPath (Join-Path $Directory $name)
    if ($file.Length -eq 0) { throw "Empty release asset $name" }
    $hash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    if ("$hash  $name" -cnotin $manifest) { throw "SHA-256 mismatch for $name" }
  }
}

Assert-AssetChecksums $AssetsDirectory
$assetPaths = @($assetNames | ForEach-Object { Join-Path $AssetsDirectory $_ })

$gitApi = "repos/$env:GH_REPO/git"
$encodedTag = [Uri]::EscapeDataString($Tag)
$reference = "refs/tags/$Tag"
$tagRef = gh api "$gitApi/matching-refs/tags/$encodedTag" |
  ConvertFrom-Json | Where-Object ref -CEQ $reference
if (!$tagRef) {
  if (!$AllowNewTag) { throw "Expected existing release tag $Tag" }
  $tagRef = gh api --method POST "$gitApi/refs" -f "ref=$reference" -f "sha=$Commit" | ConvertFrom-Json
}
$object = $tagRef.object
while ($object.type -eq 'tag') {
  $object = (gh api "$gitApi/tags/$($object.sha)" | ConvertFrom-Json).object
}
if ($object.type -ne 'commit' -or $object.sha -cne $Commit) {
  throw "Release tag $Tag does not point to the verified build revision $Commit."
}

# The authenticated list includes drafts, which a rerun can finish publishing.
$releases = @(gh api --paginate "repos/$env:GH_REPO/releases?per_page=100" --jq '.[]' |
  ForEach-Object { $_ | ConvertFrom-Json } | Where-Object tag_name -CEQ $Tag)
if ($releases.Count -gt 1) { throw "Multiple releases have tag $Tag" }
$release = $releases | Select-Object -First 1
if ($release -and !$release.draft) {
  # Keep a previously published and verified asset set intact across reruns.
  $scratch = [IO.Directory]::CreateTempSubdirectory('earscribe-published-')
  try {
    $downloadFlags = foreach ($name in $assetNames) { '--pattern', $name }
    gh release download $Tag --dir $scratch.FullName @downloadFlags
    Assert-AssetChecksums $scratch.FullName
  } finally {
    $scratch.Delete($true)
  }
  Write-Output "Release $Tag already has a verified asset set."
  return
}

if (!$release) {
  gh release create $Tag @assetPaths --verify-tag --target $Commit --title $title --notes $notes
  return
}
gh release upload $Tag @assetPaths --clobber
gh release edit $Tag --draft=false
