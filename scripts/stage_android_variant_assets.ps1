param([Parameter(Mandatory = $true)][ValidateSet("full", "status", "supply")][string]$Flavor)

$ErrorActionPreference = "Stop"
$root = Resolve-Path (Join-Path $PSScriptRoot "..")
$bundleName = @{ full = "dist"; status = "dist-status"; supply = "dist-factory" }[$Flavor]
$bundle = Join-Path $root $bundleName
$entry = if ($Flavor -eq "supply") { "factory.html" } else { "index.html" }
if (!(Test-Path -LiteralPath (Join-Path $bundle $entry) -PathType Leaf)) { throw "Build the $Flavor web bundle first." }

$assets = Join-Path $env:YD_ANDROID_BUILD_DIR ("web-$Flavor-" + [Guid]::NewGuid().ToString('N'))
$public = Join-Path $assets 'public'
New-Item -ItemType Directory -Path $public -Force | Out-Null
Copy-Item -Path (Join-Path $bundle '*') -Destination $public -Recurse
if ($Flavor -eq "supply") { Move-Item -LiteralPath (Join-Path $public 'factory.html') -Destination (Join-Path $public 'index.html') }

$generated = Join-Path $root 'android\app\src\main\assets'
foreach ($name in @('capacitor.config.json','capacitor.plugins.json')) {
  Copy-Item -LiteralPath (Join-Path $generated $name) -Destination $assets
}
if ($Flavor -eq 'supply') {
  $config = Join-Path $assets 'capacitor.config.json'
  $settings = Get-Content -Raw -LiteralPath $config | ConvertFrom-Json
  $settings.appId = 'com.hgad.glasssupply'
  $settings.appName = 'Y.D Glass Supply'
  [IO.File]::WriteAllText($config,($settings | ConvertTo-Json -Depth 20),[Text.UTF8Encoding]::new($false))
}
return $assets
