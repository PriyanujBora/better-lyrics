# Builds dist\download\Lyrics.exe with the compiler that comes with Windows. Nothing to install.
# -Test builds apps\windows\build\test\Lyrics.exe instead, which asks for updates where LYRICS_UPDATE_URL says (see Updater).
param([switch]$Test, [string]$Version)
$ErrorActionPreference = 'Stop'
$root = Resolve-Path "$PSScriptRoot\..\.."
$out = if ($Test) { "$PSScriptRoot\build\test" } else { "$root\dist\download" }
$kit = "$PSScriptRoot\.webview2"
$webview = '1.0.4402.50'
$sha256 = 'CE932A5FC2E49A050839434EEC3D31F8FF0B7CB8E2FFCC79CB541B256F4B1F2B'
if (-not $Version) { $Version = (Get-Content "$root\package.json" -Raw | ConvertFrom-Json).version }

if (-not (Test-Path "$kit\$webview")) {
    New-Item -ItemType Directory -Force $kit | Out-Null
    $zip = "$kit\$webview.zip"
    $ProgressPreference = 'SilentlyContinue'
    Invoke-WebRequest "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$webview/microsoft.web.webview2.$webview.nupkg" -OutFile $zip
    if ((Get-FileHash $zip -Algorithm SHA256).Hash -ne $sha256) { throw 'The WebView2 package is not the one we expected' }
    Expand-Archive $zip "$kit\$webview"
}

# The version, from package.json.
$made = "$PSScriptRoot\build"
New-Item -ItemType Directory -Force $made | Out-Null
Set-Content "$made\Build.cs" -Encoding UTF8 -Value @"
using System.Reflection;
[assembly: AssemblyVersion("$Version.0")]
[assembly: AssemblyFileVersion("$Version.0")]
[assembly: AssemblyInformationalVersion("$Version")]
static class Build { public const string Version = "$Version"; }
"@

$net = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319"
$windows = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\UnionMetadata\*\Windows.winmd" | Where-Object { $_.FullName -notmatch 'Facade' } | Select-Object -Last 1
if (-not $windows) { throw 'The Windows 10 or 11 SDK is needed to build this' }
$lib = "$kit\$webview\lib\net462"
$options = @(
    '/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/warnaserror+', "/out:$out\Lyrics.exe",
    "/win32icon:$PSScriptRoot\app.ico", "/win32manifest:$PSScriptRoot\app.manifest",
    "/r:$net\System.Runtime.dll", "/r:$net\System.Runtime.WindowsRuntime.dll", "/r:$net\System.Runtime.InteropServices.WindowsRuntime.dll",
    "/r:$net\System.Web.Extensions.dll", "/r:$windows",
    "/r:$lib\Microsoft.Web.WebView2.Core.dll", "/r:$lib\Microsoft.Web.WebView2.WinForms.dll",
    "/res:$lib\Microsoft.Web.WebView2.Core.dll,Microsoft.Web.WebView2.Core.dll",
    "/res:$lib\Microsoft.Web.WebView2.WinForms.dll,Microsoft.Web.WebView2.WinForms.dll",
    "/res:$kit\$webview\runtimes\win-x64\native\WebView2Loader.dll,WebView2Loader.dll"
)
if ($Test) { $options += '/define:TEST' }
foreach ($name in 'index.html', 'engine.js', 'lib.js', 'letters.js', 'youtube.js', 'glass.js', 'ground.js', 'hold.js', 'front.js', 'held.woff2', 'icon.svg') { $options += "/res:$root\$name,$name" }

New-Item -ItemType Directory -Force $out | Out-Null
& "$net\csc.exe" $options "$PSScriptRoot\Lyrics.cs" "$made\Build.cs"
if ($LASTEXITCODE) { throw 'The build failed' }
Get-Item "$out\Lyrics.exe" | Select-Object Name, Length, @{ Name = 'Version'; Expression = { $_.VersionInfo.ProductVersion } }
