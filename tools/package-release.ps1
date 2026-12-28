#requires -Version 5.1
<#
  生成“分享试用包”：dist\SkydiveFlow-<version>.zip
  内容：plugin\（插件源码 + 预编译 sidecar + 测试）、install.cmd / install.ps1、uninstall.cmd / uninstall.ps1、
        INSTALL.md（试用说明）、README.md、docs\。
  用法：powershell -NoProfile -ExecutionPolicy Bypass -File tools\package-release.ps1
#>
[CmdletBinding()]
param(
    [string]$Version = ''
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$pkgPath = Join-Path $root 'plugin\package.json'
if (-not (Test-Path -LiteralPath $pkgPath)) { throw "找不到 $pkgPath" }
$pkg = Get-Content -LiteralPath $pkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $Version) { $Version = [string]$pkg.version }
$name = 'SkydiveFlow-' + $Version
$dist = Join-Path $root 'dist'
$stage = Join-Path $dist $name

if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
New-Item -ItemType Directory -Force -Path $stage | Out-Null

function Copy-ItemChecked([string]$relative, [string]$destRelative = '') {
    $from = Join-Path $root $relative
    if (-not (Test-Path -LiteralPath $from)) { throw "缺少文件：$relative" }
    if ($destRelative) {
        $to = Join-Path $stage $destRelative
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $to) | Out-Null
        Copy-Item -LiteralPath $from -Destination $to -Recurse -Force
    } else {
        Copy-Item -LiteralPath $from -Destination $stage -Recurse -Force
    }
}

Copy-ItemChecked 'plugin'
Copy-ItemChecked 'docs'
Copy-ItemChecked 'README.md'
Copy-ItemChecked 'docs\INSTALL.md' 'INSTALL.md'
foreach ($f in @('install.cmd', 'install.ps1', 'uninstall.cmd', 'uninstall.ps1')) { Copy-ItemChecked $f }

# 分享包里不需要开发期的测试脚本/构建脚本（plugin 自带 test 与 native 源码保留，方便审阅与二次开发）
$zip = Join-Path $dist ($name + '.zip')
if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($stage, $zip, [System.IO.Compression.CompressionLevel]::Optimal, $true)

$hash = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash
$size = (Get-Item -LiteralPath $zip).Length
Write-Output ("built: {0}" -f $zip)
Write-Output ("size : {0} bytes" -f $size)
Write-Output ("sha256: {0}" -f $hash)
Write-Output ("stage: {0}" -f $stage)
