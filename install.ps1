#requires -Version 5.1
<#
  Skydive Flow 安装脚本（分享试用版）
  - 把插件复制到本地固定目录（默认 %LOCALAPPDATA%\SkydiveFlow\plugin）
  - 检查 DeepSeek Harness（DSH）环境，并给出最后一步“在 DSH 里添加插件”的指引
  说明：本脚本不修改 DSH profile 的 package.json / cordis.patch.yml；插件注册交给 DSH 自己的插件管理器，
        这样换版本更稳、也容易在 DSH 里移除。
#>
[CmdletBinding()]
param(
    [string]$Profile = 'desktop',
    [string]$InstallDir = '',
    [switch]$NoOpen,
    [switch]$NoPause
)

$ErrorActionPreference = 'Stop'

function Write-Step([int]$n, [string]$msg) { Write-Host ("`n[{0}/4] {1}" -f $n, $msg) -ForegroundColor Cyan }
function Write-Ok([string]$msg) { Write-Host ("  [OK] " + $msg) -ForegroundColor Green }
function Write-Warn([string]$msg) { Write-Host ("  [!]  " + $msg) -ForegroundColor Yellow }
function Fail([string]$msg) { Write-Host ("`n  [失败] " + $msg) -ForegroundColor Red; exit 1 }

try { $Host.UI.RawUI.WindowTitle = 'Skydive Flow 安装程序' } catch { }

Write-Host ''
Write-Host '  Skydive Flow 安装程序  (Windows / DSH 预览版)' -ForegroundColor White
Write-Host '  ------------------------------------------------------' -ForegroundColor DarkGray
Write-Host '  语音/文字指挥 Windows 桌面的 DSH 插件（分享试用包）' -ForegroundColor DarkGray

# ---------------- 1. 环境 ----------------
Write-Step 1 '检查系统与安装包'
if ($env:OS -ne 'Windows_NT') { Fail '仅支持 Windows 10/11。' }
if (-not [Environment]::Is64BitOperatingSystem) { Fail '需要 64 位 Windows 10/11。' }
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$srcPlugin = Join-Path $scriptDir 'plugin'
if (-not (Test-Path -LiteralPath (Join-Path $srcPlugin 'package.json'))) {
    Fail '安装包不完整：找不到 plugin\package.json。请先把 zip 完整解压到一个文件夹（不要在压缩包里直接运行）。'
}
Write-Ok ('Windows x64 · 安装包位于 ' + $scriptDir)

# ---------------- 2. 复制插件 ----------------
Write-Step 2 '复制插件文件'
if (-not $InstallDir) { $InstallDir = Join-Path $env:LOCALAPPDATA 'SkydiveFlow' }
$InstallDir = [System.IO.Path]::GetFullPath($InstallDir)
$destPlugin = Join-Path $InstallDir 'plugin'
$srcFull = [System.IO.Path]::GetFullPath($srcPlugin)

if ($srcFull -ne $destPlugin) {
    if (Test-Path -LiteralPath $destPlugin) {
        $backup = $destPlugin + '.old-' + (Get-Date -Format 'yyyyMMddHHmmss')
        Move-Item -LiteralPath $destPlugin -Destination $backup
        Write-Warn ('已有旧版本，已备份为 ' + $backup)
    }
    New-Item -ItemType Directory -Force -Path $destPlugin | Out-Null
    Copy-Item -Path (Join-Path $srcFull '*') -Destination $destPlugin -Recurse -Force
} else {
    Write-Ok '已经在该目录运行，跳过复制'
}

$exe = Join-Path $destPlugin 'native\SkydiveOverlay.exe'
if (Test-Path -LiteralPath $exe) {
    Write-Ok ('插件已复制到：' + $destPlugin + '（含预编译的 SkydiveOverlay.exe）')
} else {
    Write-Warn ('插件已复制到：' + $destPlugin + '，但缺少 native\SkydiveOverlay.exe。请从完整仓库或 Release 重新获取。')
}

# ---------------- 3. 检查 DSH ----------------
Write-Step 3 '检查 DeepSeek Harness (DSH)'
$dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $HOME '.dsh' }
$profileDir = Join-Path (Join-Path $dshHome 'profiles') $Profile
if (Test-Path -LiteralPath (Join-Path $profileDir 'package.json')) {
    Write-Ok ('找到 DSH profile：' + $profileDir)
    try {
        $pj = Get-Content -LiteralPath (Join-Path $profileDir 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
        $bundles = @($pj.dsh.profile.bundles)
        if ($bundles -contains '@local/dsh-skydive-flow') {
            Write-Warn '这个 profile 里以前启用过 Skydive Flow。若它是从别的目录安装的，请先在 DSH 插件管理里移除旧的，再添加本目录。'
        }
    } catch { }
} else {
    Write-Warn ('没找到 DSH profile：' + $profileDir)
    Write-Warn '请先安装并打开一次 DeepSeek Harness 桌面端（让它初始化 profile），然后再运行一次本安装脚本。'
}
Write-Warn '需要 DSH 的默认模型支持图片输入（能看截图）；语音需要 DSH 的 voice-input / speechToText 服务可用。只有文字、没有语音也可以玩。'

# ---------------- 4. 最后一步 ----------------
Write-Step 4 '最后一步：在 DSH 里添加并启用插件（只需一次）'
Write-Host ''
Write-Host '  插件文件已经准备好了。请在 DeepSeek Harness 桌面端里任选一种方式启用：' -ForegroundColor White
Write-Host ''
Write-Host '  方式 A（界面）：' -ForegroundColor White
Write-Host '    1) 打开 DSH 桌面端 → 插件（Plugins）→ 添加插件（Add plugin）'
Write-Host '    2) 选择“本地目录 / local directory”，粘贴下面这个文件夹路径：'
Write-Host ('       ' + $destPlugin) -ForegroundColor Yellow
Write-Host '    3) 启用（Enable）Skydive Flow'
Write-Host ''
Write-Host '  方式 B（对 DSH 助手说一句话）：新开一个 DSH 会话，发送下面这行'
Write-Host ('       请用 plugin_manager 安装这个本地 bundle 并启用：' + $destPlugin) -ForegroundColor Yellow
Write-Host ''
Write-Host '  装好后：DSH 右上角出现 “Skydive Flow” 胶囊（看不到就按 Ctrl+R 刷新页面），' -ForegroundColor White
Write-Host '          屏幕左上角出现黑色浮窗（拖动可移动）。' -ForegroundColor White
Write-Host ''
Write-Host '  第一次用之前请读安装包里的 INSTALL.md（尤其是“安全与隐私”）。' -ForegroundColor DarkGray

if (-not $NoOpen) {
    try { Start-Process -FilePath 'explorer.exe' -ArgumentList ('"' + $destPlugin + '"') } catch { }
}

if (-not $NoPause) {
    Write-Host ''
    Write-Host '  按回车退出。' -ForegroundColor DarkGray
    try { [void](Read-Host) } catch { }
}
exit 0
