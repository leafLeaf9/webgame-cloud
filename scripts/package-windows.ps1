param([switch]$WithoutRuntime)
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $taskRoot
if (-not (Test-Path -LiteralPath 'dist/index.html')) { throw '请先运行 npm run build' }
if (-not (Test-Path -LiteralPath 'data/icons/manifest.json')) { throw '部署包必须包含图标，请先运行图标导入工具' }
# 每次创建独立暂存目录，不覆盖用户配置、数据库或旧部署包。
$taskStamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$taskStage = Join-Path $taskRoot "work/release-$taskStamp/tianshu-cloud"
$taskRelease = Join-Path $taskRoot 'releases'
New-Item -ItemType Directory -Force -Path $taskStage, $taskRelease | Out-Null
foreach ($taskEntry in @('dist', 'package.json', 'README.md')) {
  Copy-Item -LiteralPath (Join-Path $taskRoot $taskEntry) -Destination $taskStage -Recurse
}
New-Item -ItemType Directory -Path (Join-Path $taskStage 'data'), (Join-Path $taskStage 'runtime') | Out-Null
Copy-Item -LiteralPath (Join-Path $taskRoot 'data/icons') -Destination (Join-Path $taskStage 'data') -Recurse
if (-not $WithoutRuntime) {
  $taskNode = (Get-Command node.exe).Source
  Copy-Item -LiteralPath $taskNode -Destination (Join-Path $taskStage 'runtime/node.exe')
}
# 将服务与所需依赖合并，运行包无需 node_modules 和额外安装步骤。
& node scripts/build-release.js $taskStage
if ($LASTEXITCODE -ne 0) { throw '生产服务合并失败' }
$taskLauncher = @'
@echo off
setlocal
cd /d "%~dp0"
echo Open http://127.0.0.1:3210 in your browser.
runtime\node.exe server\index.js
pause
'@
[IO.File]::WriteAllText((Join-Path $taskStage 'start.bat'), $taskLauncher.Replace("`n", "`r`n"), [Text.Encoding]::ASCII)
if ($WithoutRuntime) {
  $taskLauncher = $taskLauncher.Replace('runtime\node.exe', 'node')
  [IO.File]::WriteAllText((Join-Path $taskStage 'start.bat'), $taskLauncher.Replace("`n", "`r`n"), [Text.Encoding]::ASCII)
}
$taskVariant = if ($WithoutRuntime) { 'lite' } else { 'portable' }
$taskArchive = Join-Path $taskRelease "tianshu-cloud-win-x64-$taskVariant-$taskStamp.zip"
Compress-Archive -LiteralPath $taskStage -DestinationPath $taskArchive -CompressionLevel Optimal
Write-Output "已生成完整 Windows 部署包：$taskArchive"
