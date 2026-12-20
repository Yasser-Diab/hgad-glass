param([switch]$Supply)

$ErrorActionPreference = "Stop"

$root = Resolve-Path (Join-Path $PSScriptRoot "..")
$version = (Get-Content -Raw -LiteralPath (Join-Path $root "package.json") | ConvertFrom-Json).version
$product = if ($Supply) { "Supply" } else { "Manager" }
$installerName = "YD-Glass-$product-Setup-$version.exe"
$projectOutput = if ($Supply) { Join-Path $root "dist-installer-factory" } else { Join-Path $root "dist-installer\v$version" }
$stagingRoot = Join-Path $env:LOCALAPPDATA "YDGlass$product\windows-package\v$version-$(Get-Date -Format 'yyyyMMdd-HHmmssfff')"

function Assert-WorkspaceChild {
  param(
    [Parameter(Mandatory = $true)][string]$Target,
    [Parameter(Mandatory = $true)][string]$Parent
  )
  $targetPath = [System.IO.Path]::GetFullPath($Target)
  $parentPath = [System.IO.Path]::GetFullPath($Parent)
  $prefix = "$parentPath$([System.IO.Path]::DirectorySeparatorChar)"
  if (!$targetPath.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "Refusing to write outside the workspace output directory: $targetPath"
  }
}

Assert-WorkspaceChild -Target $projectOutput -Parent $root
New-Item -ItemType Directory -Force -Path $stagingRoot | Out-Null

Push-Location $root
try {
  if ($Supply) {
    # Keep Supply's standalone manifest separate from Manager's package.json build settings.
    $env:YD_SUPPLY_PACKAGE_DIR = $stagingRoot
    & npx electron-builder --config electron/factory-builder.yml --win nsis
  } else {
    & npx electron-builder --win nsis "--config.directories.output=$stagingRoot"
  }
  if ($LASTEXITCODE -ne 0) {
    throw "electron-builder failed with exit code $LASTEXITCODE"
  }
} finally {
  Pop-Location
}

$installer = Get-Item -LiteralPath (Join-Path $stagingRoot $installerName) -ErrorAction SilentlyContinue
if (!$installer) {
  throw "Windows installer was not produced: $installerName"
}
New-Item -ItemType Directory -Force -Path $projectOutput | Out-Null
Copy-Item -LiteralPath $installer.FullName -Destination (Join-Path $projectOutput $installer.Name) -Force

$blockmap = Get-Item -LiteralPath "$($installer.FullName).blockmap" -ErrorAction SilentlyContinue
if ($blockmap) {
  Copy-Item -LiteralPath $blockmap.FullName -Destination (Join-Path $projectOutput $blockmap.Name) -Force
}

Write-Host "Windows installer: $(Join-Path $projectOutput $installer.Name)"
