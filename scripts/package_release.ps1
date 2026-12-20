$ErrorActionPreference = "Stop"
$root = Resolve-Path (Join-Path $PSScriptRoot "..")
$packageJson = Get-Content -Raw -LiteralPath (Join-Path $root "package.json") | ConvertFrom-Json
$version = $packageJson.version
$releaseRoot = Join-Path $root "releases"
$releaseDir = Join-Path $releaseRoot "YDGlassManager_V$version"
$releaseRootDeliverableNames = @(
  "YD-Glass-Manager-Setup-$version.exe",
  "YDGlassManager-Full-$version.apk",
  "YDGlassManager-Full-Android-debug-v$version.apk",
  "YDGlassManager-OrderStatus-$version.apk",
  "YDGlassManager-OrderStatus-Android-debug-v$version.apk",
  "YD-Glass-Supply-Setup-$version.exe",
  "YDGlassSupply-$version.apk",
  "YDGlassSupply-Android-debug-v$version.apk"
)
$releaseDeliverables = @()

New-Item -ItemType Directory -Force -Path $releaseRoot | Out-Null
New-Item -ItemType Directory -Force -Path $releaseDir | Out-Null

& npm run build:web
if ($LASTEXITCODE -ne 0) { throw "Web build failed." }

$webDir = Join-Path $releaseDir "web"
New-Item -ItemType Directory -Force -Path $webDir | Out-Null
Copy-Item -LiteralPath (Join-Path $root "dist") -Destination $webDir -Recurse -Force

$repoDir = Join-Path $root "Repo"
if (Test-Path $repoDir) {
  $repoDist = Join-Path $repoDir "dist"
  if (Test-Path $repoDist) {
    Remove-Item -LiteralPath $repoDist -Recurse -Force
  }
  Copy-Item -LiteralPath (Join-Path $root "dist") -Destination $repoDist -Recurse -Force
  Copy-Item -LiteralPath (Join-Path $root "index.html") -Destination (Join-Path $repoDir "index.html") -Force
  Write-Host "Repo web assets updated: $repoDist"
}

$releaseSql = Join-Path $releaseDir 'supabase'
New-Item -ItemType Directory -Path $releaseSql -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $root 'supabase\migrations') -Destination $releaseSql -Recurse -Force
Copy-Item -LiteralPath (Join-Path $root 'supabase\schema.sql') -Destination $releaseSql -Force
Copy-Item -LiteralPath (Join-Path $root "icons") -Destination $releaseDir -Recurse -Force

$installer = Get-ChildItem -Path (Join-Path $root "dist-installer") -Filter "YD-Glass-Manager-Setup-$version.exe" -Recurse -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if ($installer) {
  $installerDestination = Join-Path $releaseDir $installer.Name
  Copy-Item -LiteralPath $installer.FullName -Destination $installerDestination -Force
  $releaseDeliverables += Get-Item -LiteralPath $installerDestination
} else {
  Write-Host "No Windows installer found yet. Run npm run dist:win first to include it."
}

$supplyInstaller = Get-Item -LiteralPath (Join-Path $root "dist-installer-factory\YD-Glass-Supply-Setup-$version.exe") -ErrorAction SilentlyContinue
if (!$supplyInstaller) { throw "Expected Supply installer is missing. Run npm run dist:factory first." }
$supplyDestination = Join-Path $releaseDir $supplyInstaller.Name
Copy-Item -LiteralPath $supplyInstaller.FullName -Destination $supplyDestination -Force
$releaseDeliverables += Get-Item -LiteralPath $supplyDestination

$apkGroups = @(
  @{
    Label = "full"
    Names = @(
      "YDGlassManager-Full-$version.apk",
      "YDGlassManager-Full-Android-debug-v$version.apk"
    )
  },
  @{
    Label = "status"
    Names = @(
      "YDGlassManager-OrderStatus-$version.apk",
      "YDGlassManager-OrderStatus-Android-debug-v$version.apk"
    )
  },
  @{
    Label = "supply"
    Names = @("YDGlassSupply-$version.apk", "YDGlassSupply-Android-debug-v$version.apk")
  }
)
$apks = @()
$usingDebugAndroid = $false
foreach ($group in $apkGroups) {
  $apk = $null
  foreach ($name in $group.Names) {
    $candidate = Get-Item -LiteralPath (Join-Path $root "dist-android\$name") -ErrorAction SilentlyContinue
    if ($candidate) {
      $apk = $candidate
      break
    }
  }
  if (!$apk) {
    throw "Expected Android $($group.Label) APK is missing. Run npm run android:release first; it will use debug APKs when release signing is unavailable."
  }
  if ($apk.Name -match "debug") {
    $usingDebugAndroid = $true
  }
  $apks += $apk
}
foreach ($apk in $apks) {
  $apkDestination = Join-Path $releaseDir $apk.Name
  Copy-Item -LiteralPath $apk.FullName -Destination $apkDestination -Force
  $releaseDeliverables += Get-Item -LiteralPath $apkDestination
}
if ($usingDebugAndroid) {
  Write-Warning "Release folder includes debug-signed Android APKs because production Android signing is unavailable."
}

foreach ($file in $releaseDeliverables) {
  Copy-Item -LiteralPath $file.FullName -Destination (Join-Path $releaseRoot $file.Name) -Force
}

$zipPath = Join-Path $releaseRoot "YDGlassManager_V$version`_release.zip"
Compress-Archive -Path (Join-Path $releaseDir "*") -DestinationPath $zipPath -Force

Write-Host "Release folder: $releaseDir"
Write-Host "Release archive: $zipPath"
Write-Host "Release root installers:"
foreach ($file in $releaseDeliverables) {
  Write-Host (Join-Path $releaseRoot $file.Name)
}
