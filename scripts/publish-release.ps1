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
  $payloadNames = @("EarScribe_$($version)_x64-setup.exe")
  $title = "EarScribe $version for Windows"
} elseif ($Platform -eq 'Web' -and $Tag.StartsWith('web-v')) {
  $version = $Tag.Substring(5)
  $payloadNames = @("earscribe-web-$version.tar.gz")
  $title = "EarScribe Web $version"
} else {
  throw 'The platform and release tag do not match.'
}
$assetNames = $payloadNames + 'SHA256SUMS.txt', 'latest.json'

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

$edition=$Platform.ToLowerInvariant()
$comparison=gh api "repos/$env:GH_REPO/compare/$Commit...$edition" | ConvertFrom-Json
if($comparison.status -notin 'ahead','identical'){throw "Tag is outside $edition ancestry"}
function Assert-Manifest([string]$directory){
  Assert-AssetChecksums $directory
  $m=Get-Content -LiteralPath (Join-Path $directory 'latest.json') -Raw | ConvertFrom-Json
  $file=Get-Item -LiteralPath (Join-Path $directory $payloadNames[0])
  $hash=(Get-FileHash -LiteralPath $file.FullName).Hash.ToLowerInvariant()
  $channel=if(([semver]$version).PreReleaseLabel){'preview'}else{'stable'}
  if($m.schemaVersion -ne 1 -or $m.tag -cne $Tag -or $m.publicCommit -cne $Commit -or $m.edition -cne $edition -or $m.version -cne $version -or $m.channel -cne $channel -or $m.assets.Count -ne 1 -or $m.assets[0].name -cne $file.Name -or $m.assets[0].sha256 -cne $hash -or $m.assets[0].sizeBytes -ne $file.Length){throw 'Invalid release manifest'}
  return $m
}
$manifest=Assert-Manifest $AssetsDirectory
$releases=@(gh api --paginate "repos/$env:GH_REPO/releases?per_page=100" --jq '.[]' | ForEach-Object {$_ | ConvertFrom-Json} | Where-Object tag_name -CEQ $Tag)
$release=$releases | Select-Object -First 1
if(!$release){
  $flags=@('--draft','--verify-tag','--target',$Commit,'--title',$title,'--notes',$manifest.notesMarkdown)
  if($manifest.channel -ceq 'preview'){$flags+='--prerelease'}
  gh release create $Tag @flags
}
if(!$release -or $release.draft){gh release upload $Tag @assetPaths --clobber}
$details=gh release view $Tag --json assets,isDraft,isPrerelease,publishedAt | ConvertFrom-Json
if($details.assets.Count -ne 3 -or @(Compare-Object ($assetNames|Sort-Object) ($details.assets.name|Sort-Object)).Count){throw 'Unexpected remote assets'}
if($details.isPrerelease -ne ($manifest.channel -ceq 'preview')){throw 'Release channel mismatch'}
$scratch=[IO.Directory]::CreateTempSubdirectory('earscribe-verify-')
try {
  gh release download $Tag --dir $scratch.FullName
  $published=Assert-Manifest $scratch.FullName
  if($details.isDraft){
    foreach($n in $assetNames){
      if((Get-FileHash -LiteralPath (Join-Path $AssetsDirectory $n)).Hash -cne (Get-FileHash -LiteralPath (Join-Path $scratch.FullName $n)).Hash){throw 'Draft differs from build'}
    }
    gh release edit $Tag --draft=false
  }
  $publishedAt=gh release view $Tag --json publishedAt --jq '.publishedAt'
  $pointer=[ordered]@{schemaVersion=1;edition=$edition;version=$version;tag=$Tag;channel=$published.channel;publishedAt=$publishedAt;manifestSha256=(Get-FileHash -LiteralPath (Join-Path $scratch.FullName 'latest.json')).Hash.ToLowerInvariant()}
  $path="updates/$($published.channel).json"
  $tip=gh api "$gitApi/ref/heads/$edition" --jq '.object.sha'
  $tree=gh api "repos/$env:GH_REPO/git/trees/${tip}?recursive=1" | ConvertFrom-Json
  if($tree.truncated){throw 'Cannot safely inspect pointer'}
  $old=$tree.tree | Where-Object path -CEQ $path
  if($old){
    $blob=gh api "repos/$env:GH_REPO/git/blobs/$($old.sha)" | ConvertFrom-Json
    $previous=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($blob.content)) | ConvertFrom-Json
    if($previous.edition -cne $edition -or $previous.channel -cne $pointer.channel){throw 'Pointer identity mismatch'}
    if(([semver]$previous.version) -gt ([semver]$version)){return}
    if(([semver]$previous.version) -eq ([semver]$version)){
      if($previous.tag -cne $Tag -or $previous.manifestSha256 -cne $pointer.manifestSha256){throw 'Conflicting published version'}
      return
    }
  }
  $content=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($pointer|ConvertTo-Json)+"`n"))
  $argsForPut=@('--method','PUT',"repos/$env:GH_REPO/contents/$path",'-f',"branch=$edition",'-f',"message=release: advance $edition $($published.channel) to $Tag",'-f',"content=$content")
  if($old){$argsForPut+=@('-f',"sha=$($old.sha)")}
  gh api @argsForPut --silent
} finally {$scratch.Delete($true)}
