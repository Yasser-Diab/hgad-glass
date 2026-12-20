$ErrorActionPreference = "Stop"

$root = Resolve-Path (Join-Path $PSScriptRoot "..")
$androidDir = Join-Path $root "android"
$outDir = Join-Path $root "dist-android"
$version = (Get-Content -Raw -LiteralPath (Join-Path $root "package.json") | ConvertFrom-Json).version

function Resolve-JavaHome {
  $candidates = @(
    $env:JAVA_HOME,
    "I:\\codingTools\\jdk-21",
    "E:\\codingTools\\jdk-21"
  )
  foreach ($parent in @("C:\\Program Files\\Microsoft", "C:\\Program Files\\Java")) {
    if (Test-Path -LiteralPath $parent) {
      $candidates += Get-ChildItem -LiteralPath $parent -Directory -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match "^(jdk|temurin|openjdk)" } |
        ForEach-Object FullName
    }
  }
  foreach ($candidate in $candidates | Where-Object { $_ } | Select-Object -Unique) {
    if (Test-Path -LiteralPath (Join-Path $candidate "bin\\java.exe") -PathType Leaf) {
      return $candidate
    }
  }
  throw "A valid JDK was not found. Set JAVA_HOME or install JDK 21 in I:\\codingTools\\jdk-21."
}

$env:JAVA_HOME = Resolve-JavaHome
Write-Host "Using JAVA_HOME: $env:JAVA_HOME"

function Resolve-AndroidSdk {
  $candidates = @(
    $env:ANDROID_HOME,
    $env:ANDROID_SDK_ROOT,
    "I:\\codingTools\\android-sdk",
    "E:\\codingTools\\android-sdk",
    (Join-Path $env:LOCALAPPDATA "Android\\Sdk")
  )
  foreach ($candidate in $candidates | Where-Object { $_ } | Select-Object -Unique) {
    if (Test-Path -LiteralPath (Join-Path $candidate "platforms\\android-35\\android.jar") -PathType Leaf) {
      return $candidate
    }
  }
  throw "A valid Android SDK was not found. Set ANDROID_HOME or install the Android SDK in I:\\codingTools\\android-sdk."
}

$env:ANDROID_HOME = Resolve-AndroidSdk
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
Write-Host "Using ANDROID_HOME: $env:ANDROID_HOME"

function Test-GradleUserHomeReady {
  param([string]$Candidate)
  if ([string]::IsNullOrWhiteSpace($Candidate) -or !(Test-Path -LiteralPath $Candidate -PathType Container)) {
    return $false
  }
  $distributionRoot = Join-Path $Candidate "wrapper\\dists"
  foreach ($distribution in @(Get-ChildItem -LiteralPath $distributionRoot -Directory -ErrorAction SilentlyContinue)) {
    foreach ($instance in @(Get-ChildItem -LiteralPath $distribution.FullName -Directory -ErrorAction SilentlyContinue)) {
      $gradleHome = Get-ChildItem -LiteralPath $instance.FullName -Directory -Filter "gradle-*" -ErrorAction SilentlyContinue |
        Where-Object {
          (Test-Path -LiteralPath (Join-Path $_.FullName "bin\\gradle.bat") -PathType Leaf) -and
          @(Get-ChildItem -LiteralPath (Join-Path $_.FullName "lib") -Filter "gradle-launcher-*.jar" -File -ErrorAction SilentlyContinue).Count -gt 0
        } |
        Select-Object -First 1
      if ($gradleHome -and @(Get-ChildItem -LiteralPath $instance.FullName -Filter "*.zip.ok" -File -ErrorAction SilentlyContinue).Count -gt 0) {
        return $true
      }
    }
  }
  return $false
}

function Resolve-GradleUserHome {
  $preferred = "I:\\codingTools\\gradle-home"
  $fallback = Join-Path $env:USERPROFILE ".gradle"
  $candidates = @($preferred, $fallback, $env:GRADLE_USER_HOME) | Where-Object { $_ } | Select-Object -Unique
  foreach ($candidate in $candidates) {
    if (Test-GradleUserHomeReady $candidate) {
      return $candidate
    }
  }
  return $preferred
}

$env:GRADLE_USER_HOME = Resolve-GradleUserHome
Write-Host "Using GRADLE_USER_HOME: $env:GRADLE_USER_HOME"

$env:YD_ANDROID_BUILD_DIR = Join-Path $env:LOCALAPPDATA "YDGlassManager\android-build"
New-Item -ItemType Directory -Force -Path $env:YD_ANDROID_BUILD_DIR | Out-Null
Write-Host "Using YD_ANDROID_BUILD_DIR: $env:YD_ANDROID_BUILD_DIR"

function Invoke-NpmScript {
  param([Parameter(Mandatory = $true)][string]$ScriptName)
  Push-Location $root
  try {
    & npm run $ScriptName
    if ($LASTEXITCODE -ne 0) {
      throw "npm run $ScriptName failed with exit code $LASTEXITCODE"
    }
  } finally {
    Pop-Location
  }
}

function Invoke-Gradle {
  param([Parameter(Mandatory = $true)][string]$TaskName, [Parameter(Mandatory = $true)][string]$Flavor)
  $assets = & (Join-Path $PSScriptRoot 'stage_android_variant_assets.ps1') -Flavor $Flavor
  Push-Location $androidDir
  try {
    if (!(Test-Path ".\gradlew.bat")) {
      throw "gradlew.bat was not found in android directory."
    }
    & .\gradlew.bat "--no-daemon" "-Dorg.gradle.vfs.watch=false" "-PydVariantAssets=$assets" $TaskName
    if ($LASTEXITCODE -ne 0) {
      throw "Gradle task $TaskName failed with exit code $LASTEXITCODE"
    }
  } finally {
    Pop-Location
  }
}

function Copy-Apk {
  param(
    [Parameter(Mandatory = $true)][string]$Flavor,
    [Parameter(Mandatory = $true)][string]$Name
  )
  $appBuildDir = if ([string]::IsNullOrWhiteSpace($env:YD_ANDROID_BUILD_DIR)) {
    Join-Path $androidDir "app\build"
  } else {
    Join-Path $env:YD_ANDROID_BUILD_DIR "app"
  }
  $apkDir = Join-Path $appBuildDir "outputs\apk\$Flavor\release"
  $apk = Get-ChildItem -Path $apkDir -Filter "*.apk" -Recurse |
    Where-Object { $_.Name -notmatch "unsigned" } |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1
  if (!$apk) {
    throw "No signed $Flavor release APK was produced in $apkDir."
  }
  New-Item -ItemType Directory -Force -Path $outDir | Out-Null
  $destination = Join-Path $outDir $Name
  Copy-Item -LiteralPath $apk.FullName -Destination $destination -Force
  Write-Host "APK: $destination"
}

function Invoke-DebugBuildFallback {
  param([Parameter(Mandatory = $true)][string]$Reason)
  Write-Warning "$Reason"
  Write-Warning "Falling back to Android debug APK packaging. Production-signed Android release APKs will not be produced."
  Push-Location $root
  try {
    & npm run android:debug
    if ($LASTEXITCODE -ne 0) {
      throw "Android debug fallback failed with exit code $LASTEXITCODE"
    }
  } finally {
    Pop-Location
  }
  exit 0
}

if (!(Test-Path $androidDir)) {
  throw "Android project is missing. Run: npm run android:add"
}

$signingVariables = @(
  "YD_RELEASE_STORE_FILE",
  "YD_RELEASE_STORE_PASSWORD",
  "YD_RELEASE_KEY_ALIAS",
  "YD_RELEASE_KEY_PASSWORD"
)
$missingSigningVariables = $signingVariables | Where-Object { [string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($_)) }
if ($missingSigningVariables.Count -gt 0) {
  Invoke-DebugBuildFallback "Android release signing is not configured. Set these environment variables outside Git: $($missingSigningVariables -join ', ')"
}
$releaseStorePath = [Environment]::GetEnvironmentVariable("YD_RELEASE_STORE_FILE")
if (!(Test-Path -LiteralPath $releaseStorePath -PathType Leaf)) {
  Invoke-DebugBuildFallback "Android release keystore was not found at the path in YD_RELEASE_STORE_FILE."
}

Invoke-NpmScript "build:web"
Push-Location $root
try {
  & powershell -ExecutionPolicy Bypass -File "scripts/sync_android_full_assets.ps1"
  if ($LASTEXITCODE -ne 0) {
    throw "Full Android asset sync failed with exit code $LASTEXITCODE"
  }
} finally {
  Pop-Location
}
Invoke-Gradle "assembleFullRelease" "full"
Copy-Apk "full" "YDGlassManager-Full-$version.apk"

Invoke-NpmScript "build:status"
Push-Location $root
try {
  & powershell -ExecutionPolicy Bypass -File "scripts/sync_android_status_assets.ps1"
  if ($LASTEXITCODE -ne 0) {
    throw "Status asset sync failed with exit code $LASTEXITCODE"
  }
} finally {
  Pop-Location
}
Invoke-Gradle "assembleStatusRelease" "status"
Copy-Apk "status" "YDGlassManager-OrderStatus-$version.apk"

Invoke-NpmScript "build:factory"
Invoke-Gradle "assembleSupplyRelease" "supply"
Copy-Apk "supply" "YDGlassSupply-$version.apk"

# Leave the checked-out Android project with the full application assets after
# producing the status APK. The status flavor is built sequentially from its
# copied bundle above; normal development should reopen on the full app.
Invoke-NpmScript "build:web"
Push-Location $root
try {
  & powershell -ExecutionPolicy Bypass -File "scripts/sync_android_full_assets.ps1"
  if ($LASTEXITCODE -ne 0) {
    throw "Full Android asset sync failed while restoring full assets with exit code $LASTEXITCODE"
  }
} finally {
  Pop-Location
}
