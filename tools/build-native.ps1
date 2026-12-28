# Build SkydiveFlow native sidecar with the system .NET Framework csc.exe (no SDK needed).
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$src = Join-Path $root 'plugin\native\SkydiveOverlay.cs'
$out = Join-Path $root 'plugin\native\SkydiveOverlay.exe'
$fx = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$csc = Join-Path $fx 'csc.exe'
if (-not (Test-Path $csc)) { throw "csc.exe not found: $csc" }
if (-not (Test-Path $src)) { throw "source not found: $src" }
$refs = @(
  (Join-Path $fx 'System.dll'),
  (Join-Path $fx 'System.Core.dll'),
  (Join-Path $fx 'System.Drawing.dll'),
  (Join-Path $fx 'System.Windows.Forms.dll'),
  (Join-Path $fx 'System.Web.Extensions.dll'),
  (Join-Path $fx 'WPF\System.Speech.dll'),
  (Join-Path $fx 'WPF\UIAutomationClient.dll'),
  (Join-Path $fx 'WPF\UIAutomationTypes.dll'),
  (Join-Path $fx 'WPF\WindowsBase.dll')
)
$argsList = @('/nologo', '/optimize+', '/target:winexe', "/out:$out") + ($refs | ForEach-Object { "/reference:$_" }) + @($src)
& $csc @argsList
if ($LASTEXITCODE -ne 0) { throw "csc failed with exit code $LASTEXITCODE" }
$info = Get-Item $out
Write-Output ("built: {0} ({1} bytes)" -f $info.FullName, $info.Length)

# 部署副本：直接从 DSH 工作区路径运行时，SetCursorPos 会返回 ERROR_INVALID_HANDLE（环境限制），
# 从用户主目录下的固定运行目录运行则正常。插件会优先启动这份部署副本并在首次加载时自动复制。
$userHome = $HOME
if (-not $userHome) { $userHome = $env:USERPROFILE }
if (-not $userHome) { $userHome = 'C:\Users\' + $env:USERNAME }
$deployDir = Join-Path $userHome '.dsh-skydive-flow\bin'
try {
  New-Item -ItemType Directory -Force -Path $deployDir | Out-Null
  $deployOut = Join-Path $deployDir 'SkydiveOverlay.exe'
  try {
    Copy-Item -LiteralPath $out -Destination $deployOut -Force
    Write-Output ("deployed: {0}" -f $deployOut)
  } catch {
    Write-Output ("deploy copy skipped (possibly running): {0}" -f $_.Exception.Message)
  }
} catch {
  Write-Output ("deploy failed: {0}" -f $_.Exception.Message)
}
