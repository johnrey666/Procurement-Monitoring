$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$projectRoot = Split-Path -Parent $PSScriptRoot
$electronRoot = Join-Path $projectRoot "node_modules\electron"
$electronPackage = Get-Content -Raw (Join-Path $electronRoot "package.json") | ConvertFrom-Json
$archiveName = "electron-v$($electronPackage.version)-win32-x64.zip"
$checksums = Get-Content -Raw (Join-Path $electronRoot "checksums.json") | ConvertFrom-Json
$expectedChecksum = $checksums.$archiveName

if (-not $expectedChecksum) {
  throw "No checksum is available for $archiveName."
}

$distPath = Join-Path $electronRoot "dist"
$binaryPath = Join-Path $distPath "electron.exe"
$versionPath = Join-Path $distPath "version"
$platformPath = Join-Path $electronRoot "path.txt"

if ((Test-Path -LiteralPath $binaryPath) -and
    (Test-Path -LiteralPath $versionPath) -and
    (Test-Path -LiteralPath $platformPath) -and
    (Get-Content -Raw $versionPath).Trim().TrimStart("v") -eq $electronPackage.version -and
    (Get-Content -Raw $platformPath).Trim() -eq "electron.exe") {
  exit 0
}

$archivePath = Join-Path $env:TEMP $archiveName
if (Test-Path -LiteralPath $archivePath) {
  $actualChecksum = (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash
  if ($actualChecksum -ne $expectedChecksum) {
    Remove-Item -LiteralPath $archivePath -Force
  }
}

if (-not (Test-Path -LiteralPath $archivePath)) {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $downloadUrl = "https://github.com/electron/electron/releases/download/v$($electronPackage.version)/$archiveName"
  Invoke-WebRequest -Uri $downloadUrl -OutFile $archivePath -UseBasicParsing
}

$actualChecksum = (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash
if ($actualChecksum -ne $expectedChecksum) {
  Remove-Item -LiteralPath $archivePath -Force
  throw "Electron archive checksum verification failed for $archiveName."
}

if (Test-Path -LiteralPath $distPath) {
  Remove-Item -LiteralPath $distPath -Recurse -Force
}
New-Item -ItemType Directory -Path $distPath | Out-Null
Expand-Archive -LiteralPath $archivePath -DestinationPath $distPath -Force

if (-not (Test-Path -LiteralPath $binaryPath)) {
  throw "Electron archive did not contain electron.exe."
}

$archiveTypes = Join-Path $distPath "electron.d.ts"
if (Test-Path -LiteralPath $archiveTypes) {
  Move-Item -LiteralPath $archiveTypes -Destination (Join-Path $electronRoot "electron.d.ts") -Force
}

Set-Content -LiteralPath $versionPath -Value $electronPackage.version -Encoding ascii -NoNewline
Set-Content -LiteralPath $platformPath -Value "electron.exe" -Encoding ascii -NoNewline
Remove-Item -LiteralPath $archivePath -Force
