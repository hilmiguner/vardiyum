# Run only in a dedicated clean QA worktree. No EAS, no device changes.
param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[0-9a-fA-F]{40}$')]
    [string]$ExpectedSha
)

$ErrorActionPreference = "Stop"
function Assert-Exit([string]$Step) {
    if ($LASTEXITCODE -ne 0) { throw "${Step}_FAILED_EXIT_$LASTEXITCODE" }
}

$repo = (git rev-parse --show-toplevel).Trim()
Assert-Exit "GIT_ROOT"
Set-Location -LiteralPath $repo
$sha = (git rev-parse HEAD).Trim()
Assert-Exit "GIT_SHA"
if ($sha -ne $ExpectedSha) { throw "UNEXPECTED_SOURCE_SHA=$sha" }
$changes = @(git status --porcelain)
Assert-Exit "GIT_STATUS"
if ($changes.Count -ne 0) { throw "WORKTREE_NOT_CLEAN" }
if (Test-Path -LiteralPath "android") { throw "NATIVE_DIRECTORY_ALREADY_EXISTS_USE_FRESH_QA_WORKTREE" }
Write-Host "SOURCE_SHA=$sha"

$sdk = $env:ANDROID_HOME
if (-not $sdk) { $sdk = $env:ANDROID_SDK_ROOT }
if (-not $sdk) { $sdk = Join-Path $env:LOCALAPPDATA "Android\Sdk" }
if (-not (Test-Path -LiteralPath "$sdk\platform-tools\adb.exe")) { throw "ANDROID_SDK_NOT_FOUND" }
$env:ANDROID_HOME = $sdk
$env:ANDROID_SDK_ROOT = $sdk

& java -version
Assert-Exit "JAVA"
& node --version
Assert-Exit "NODE"
& npm.cmd ci
Assert-Exit "NPM_CI"
& npm.cmd run check
Assert-Exit "LOCAL_QUALITY"
Write-Host "LOCAL_QUALITY=PASS"

$env:CI = "1"
& npx.cmd --no-install expo prebuild --platform android --no-install
Assert-Exit "ANDROID_PREBUILD"
if (-not (Test-Path -LiteralPath "android\gradlew.bat")) { throw "GRADLE_WRAPPER_MISSING" }
$changes = @(git status --porcelain)
Assert-Exit "GIT_STATUS_AFTER_PREBUILD"
if ($changes.Count -ne 0) { $changes; throw "PREBUILD_CHANGED_TRACKED_SOURCE" }
Push-Location "android"
try {
    # x86_64 only: emulator QA, not a distributable ARM device artifact.
    & .\gradlew.bat :app:assembleRelease "-PreactNativeArchitectures=x86_64"
    Assert-Exit "GRADLE_RELEASE"
}
finally {
    Pop-Location
}

$apk = Join-Path $repo "android\app\build\outputs\apk\release\app-release.apk"
if (-not (Test-Path -LiteralPath $apk -PathType Leaf)) { throw "APK_NOT_FOUND" }
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [System.IO.Compression.ZipFile]::OpenRead($apk)
try {
    foreach ($entry in @("lib/x86_64/libreactnative.so", "lib/x86_64/libexpo-sqlite.so")) {
        if ($null -eq $archive.GetEntry($entry)) { throw "MISSING_NATIVE_LIBRARY=$entry" }
    }
    if ($null -eq $archive.GetEntry("assets/index.android.bundle")) { throw "JS_BUNDLE_MISSING" }
}
finally { $archive.Dispose() }
Write-Host "X86_64_NATIVE_AND_BUNDLE=PASS"

$tools = Get-ChildItem "$sdk\build-tools" -Directory |
    Where-Object {
        $_.Name -match '^\d+\.\d+\.\d+$' -and
        (Test-Path "$($_.FullName)\apksigner.bat") -and
        (Test-Path "$($_.FullName)\aapt.exe")
    } | Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
if (-not $tools) { throw "ANDROID_BUILD_TOOLS_NOT_FOUND" }
& "$($tools.FullName)\apksigner.bat" verify --verbose --print-certs $apk
Assert-Exit "APK_SIGNATURE"
$badging = & "$($tools.FullName)\aapt.exe" dump badging $apk
Assert-Exit "APK_BADGING"
$identity = $badging | Where-Object { $_ -match '^package:' } | Select-Object -First 1
Write-Host $identity
if ($identity -notmatch "name='com\.hilmiguner\.vardiyum'") { throw "APK_PACKAGE_MISMATCH" }
Write-Host "APK_PATH=$apk"
Write-Host "APK_SHA256=$((Get-FileHash -LiteralPath $apk -Algorithm SHA256).Hash)"
Write-Host "LOCAL_ANDROID_QA_BUILD=PASS"
Write-Host "INSTALLATION=NOT_PERFORMED"
