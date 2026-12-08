$ErrorActionPreference = "Stop"

$root = Resolve-Path (Join-Path $PSScriptRoot "..")
$webDist = Join-Path $root "dist"
$androidRoot = Resolve-Path (Join-Path $root "android")
$androidAssetsParent = Resolve-Path (Join-Path $root "android\app\src\main\assets")
$androidAssets = Join-Path $androidAssetsParent "public"
$cordovaPlugins = Join-Path $androidRoot "capacitor-cordova-android-plugins"
$cordovaVariables = Join-Path $cordovaPlugins "cordova.variables.gradle"
$fallbackCordovaPlugins = Join-Path $androidRoot "capacitor-cordova-android-plugins-local"
$fallbackCordovaVariables = Join-Path $fallbackCordovaPlugins "cordova.variables.gradle"
$fallbackCordovaBuild = Join-Path $fallbackCordovaPlugins "build.gradle"
$cordovaTemplate = Join-Path $root "node_modules\@capacitor\cli\assets\capacitor-cordova-android-plugins.tar.gz"

if (!(Test-Path $webDist)) {
  throw "Web bundle is missing. Run: npm run build:web"
}

$resolvedTarget = [System.IO.Path]::GetFullPath($androidAssets)
$resolvedParent = [System.IO.Path]::GetFullPath($androidAssetsParent)
if (!$resolvedTarget.StartsWith($resolvedParent, [System.StringComparison]::OrdinalIgnoreCase)) {
  throw "Refusing to use unexpected Android asset path: $resolvedTarget"
}

function Ensure-LocalCordovaPluginFallback {
  if (!(Test-Path -LiteralPath $fallbackCordovaBuild -PathType Leaf)) {
    if (!(Test-Path -LiteralPath $cordovaTemplate -PathType Leaf)) {
      throw "Capacitor Cordova plugin template was not found: $cordovaTemplate"
    }
    New-Item -ItemType Directory -Force -Path $fallbackCordovaPlugins | Out-Null
    & tar -xzf $cordovaTemplate -C $fallbackCordovaPlugins
    if ($LASTEXITCODE -ne 0) {
      throw "Unable to extract the Capacitor Cordova plugin template."
    }
  }
  $buildScript = Get-Content -LiteralPath $fallbackCordovaBuild -Raw
  if ($buildScript -notmatch 'apply from: "cordova\.variables\.gradle"') {
    $buildScript = $buildScript -replace '(?m)^// PLUGIN GRADLE EXTENSIONS START\r?$', "// PLUGIN GRADLE EXTENSIONS START`r`napply from: `"cordova.variables.gradle`""
    [System.IO.File]::WriteAllText($fallbackCordovaBuild, $buildScript, [System.Text.UTF8Encoding]::new($false))
  }
  $variables = @'
// Generated locally when the standard Capacitor folder cannot be accessed.
ext {
  cdvMinSdkVersion = project.hasProperty('minSdkVersion') ? rootProject.ext.minSdkVersion : 23
  cdvPluginPostBuildExtras = []
  cordovaConfig = [:]
}
'@
  [System.IO.File]::WriteAllText($fallbackCordovaVariables, $variables, [System.Text.UTF8Encoding]::new($false))
  Write-Host "Using local Capacitor Cordova plugin fallback: $fallbackCordovaPlugins"
}

if (!(Test-Path -LiteralPath $cordovaVariables -PathType Leaf)) {
  # This copied workspace can retain an inaccessible generated folder. Build
  # the same empty Cordova module from Capacitor's bundled template instead.
  Ensure-LocalCordovaPluginFallback
}

if (!(Test-Path -LiteralPath $androidAssets -PathType Container)) {
  New-Item -ItemType Directory -Force -Path $androidAssets | Out-Null
}

# This workspace is hosted on a volume where Capacitor cannot reliably remove
# an existing generated directory. Overlaying the hashed web bundle is enough:
# index.html selects the active flavor and stale hashed assets are unreachable.
Copy-Item -Path (Join-Path $webDist "*") -Destination $androidAssets -Recurse -Force
Write-Host "Android full assets synced: $androidAssets"
