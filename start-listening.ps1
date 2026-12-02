$ErrorActionPreference = 'Stop'
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  Write-Error '未找到 Node.js 24。请安装 Node.js 24 后重新启动。'
  exit 1
}
$major = [int](& $node.Source -p "process.versions.node.split('.')[0]")
if ($major -ne 24) {
  Write-Error "当前 Node.js 主版本为 $major。此便携版需要 Node.js 24。"
  exit 1
}
$env:LISTENING_HOST = '127.0.0.1'
$env:LISTENING_PORT = '0'
& $node.Source --experimental-strip-types (Join-Path $PSScriptRoot 'scripts\portable-launcher.mjs')
exit $LASTEXITCODE
