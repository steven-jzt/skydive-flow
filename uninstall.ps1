#requires -Version 5.1
<#
  Skydive Flow 卸载脚本
  - 停止正在运行的 sidecar（SkydiveOverlay.exe）
  - 删除插件安装目录（默认 %LOCALAPPDATA%\SkydiveFlow）与运行数据（%USERPROFILE%\.dsh-skydive-flow）
  注意：DSH 里的插件注册需要在 DSH 插件管理里手动移除（本脚本不改 DSH profile）。
#>
[CmdletBinding()]
param(
    [string]$InstallDir = '',
    [switch]$Yes,
    [switch]$NoPause
)

$ErrorActionPreference = 'Continue'

if (-not $InstallDir) { $InstallDir = Join-Path $env:LOCALAPPDATA 'SkydiveFlow' }
$InstallDir = [System.IO.Path]::GetFullPath($InstallDir)
$dataDir = Join-Path $HOME '.dsh-skydive-flow'

Write-Host ''
Write-Host 'Skydive Flow 卸载' -ForegroundColor White
Write-Host '  将停止 SkydiveOverlay.exe，并删除：'
Write-Host ('    ' + $InstallDir)
Write-Host ('    ' + $dataDir)
Write-Host '  不会修改 DSH profile。请先在 DSH 的插件管理里禁用/移除 Skydive Flow，否则下次启动可能重新加载或报错。' -ForegroundColor Yellow

if (-not $Yes) {
    $ans = Read-Host '确认卸载？输入 y 回车'
    if ($ans -notmatch '^(y|yes)$') { Write-Host '已取消。'; exit 0 }
}

Get-Process -Name 'SkydiveOverlay' -ErrorAction SilentlyContinue | ForEach-Object {
    try { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue } catch { }
}

$failed = 0
foreach ($p in @($InstallDir, $dataDir)) {
    if (Test-Path -LiteralPath $p) {
        try {
            Remove-Item -LiteralPath $p -Recurse -Force -ErrorAction Stop
            Write-Host ('  [OK] 已删除 ' + $p) -ForegroundColor Green
        } catch {
            $failed++
            Write-Host ('  [失败] 无法删除 ' + $p + '：' + $_.Exception.Message) -ForegroundColor Red
            Write-Host '         （如果 DSH 还开着，请先退出 DSH 再运行一次本脚本）' -ForegroundColor DarkGray
        }
    } else {
        Write-Host ('  [跳过] 不存在 ' + $p) -ForegroundColor DarkGray
    }
}

if ($failed -eq 0) { Write-Host '文件夹清理完成。记得在 DSH 插件管理里移除 Skydive Flow。' -ForegroundColor Green }
else { Write-Host '部分文件未能删除，请退出 DSH 后重试。' -ForegroundColor Yellow }

if (-not $NoPause) {
    Write-Host ''
    Write-Host '  按回车退出。' -ForegroundColor DarkGray
    try { [void](Read-Host) } catch { }
}
