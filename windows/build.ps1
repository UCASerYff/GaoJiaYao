param(
    [string] $Python = 'python',
    [string] $OutputDirectory = (Join-Path $PSScriptRoot 'dist'),
    [string] $DependencyDirectory,
    [string] $WixArchive = (Join-Path $PSScriptRoot 'build\wix314-binaries.zip'),
    [switch] $ExecutableOnly
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$workRoot = Join-Path $PSScriptRoot 'build'
$build = Join-Path $workRoot ([Guid]::NewGuid().ToString('N'))
$version = (Get-Content -LiteralPath (Join-Path $root 'VERSION') -Raw).Trim()
$revision = (Get-Content -LiteralPath (Join-Path $root 'BUILD') -Raw).Trim()
if ($version -notmatch '^([0-9]{1,3})\.([0-9]{2})$' -or $revision -notmatch '^[1-9][0-9]{0,4}$') {
    throw 'Invalid VERSION or BUILD.'
}
$components = $version.Split('.')
$major = [int]$components[0]
$minor = [int]$components[1]
$file = "$major.$minor.$revision.0"
$product = "$major.$minor.$revision"
$output = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory)
$staged = Join-Path $build 'app'
$icon = Join-Path $root 'branding\GaoJiaYao.ico'
$versionFile = Join-Path $build 'product-version.txt'
$payload = Join-Path $build 'payload'
$pythonPathBefore = $env:PYTHONPATH
$cacheBefore = $env:PYINSTALLER_CONFIG_DIR

function Invoke-Checked([string] $Program, [string[]] $Arguments) {
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Program failed with exit code $LASTEXITCODE" }
}

New-Item -ItemType Directory -Force -Path $workRoot, $payload | Out-Null
Invoke-Checked $Python @('-B', (Join-Path $PSScriptRoot 'stage_resources.py'), $root, $staged)
@"
# UTF-8
VSVersionInfo(
  ffi=FixedFileInfo(filevers=($major, $minor, $revision, 0), prodvers=($major, $minor, $revision, 0),
                    mask=0x3f, flags=0, OS=0x40004, fileType=1, subtype=0, date=(0, 0)),
  kids=[StringFileInfo([StringTable('080404b0', [
    StringStruct('CompanyName', '搞系列'), StringStruct('FileDescription', '搞佳肴'),
    StringStruct('FileVersion', '$file'), StringStruct('InternalName', 'GaoJiaYao'),
    StringStruct('OriginalFilename', 'GaoJiaYao.exe'), StringStruct('ProductName', '搞佳肴'),
    StringStruct('ProductVersion', '$version+$revision')])]), VarFileInfo([VarStruct('Translation', [2052, 1200])])]
)
"@ | Set-Content -LiteralPath $versionFile -Encoding utf8

try {
    if ($DependencyDirectory) {
        $env:PYTHONPATH = (Resolve-Path -LiteralPath $DependencyDirectory).Path
    }
    $env:PYINSTALLER_CONFIG_DIR = Join-Path $build 'pyinstaller-cache'
    Invoke-Checked $Python @('-c', 'import struct,sys; sys.exit(struct.calcsize("P") != 8)')
    $webviewStage = Join-Path $build 'webview-stage'
    Invoke-Checked $Python @('-B', (Join-Path $PSScriptRoot 'stage_webview.py'), $webviewStage)
    $env:PYTHONPATH = (@($webviewStage, $env:PYTHONPATH) | Where-Object { $_ }) -join [IO.Path]::PathSeparator
    Invoke-Checked $Python @('-m', 'PyInstaller', '--noconfirm', '--onefile', '--windowed', '--name', 'GaoJiaYao',
        '--icon', $icon, '--version-file', $versionFile, '--manifest', (Join-Path $PSScriptRoot 'GaoJiaYao.exe.manifest'),
        '--additional-hooks-dir', (Join-Path $PSScriptRoot 'hooks'),
        '--exclude-module', 'webview.platforms.android', '--exclude-module', 'webview.platforms.cef',
        '--exclude-module', 'webview.platforms.cocoa', '--exclude-module', 'webview.platforms.gtk',
        '--exclude-module', 'webview.platforms.mshtml', '--exclude-module', 'webview.platforms.qt',
        '--add-data', "$staged;app", '--add-data', "$icon;.", '--add-data', "$(Join-Path $root 'VERSION');.", '--distpath', $payload,
        '--workpath', (Join-Path $build 'freeze'), '--specpath', $build, (Join-Path $PSScriptRoot 'launch.py'))
    Invoke-Checked $Python @('-B', (Join-Path $PSScriptRoot 'verify_frozen.py'), (Join-Path $payload 'GaoJiaYao.exe'), $staged)
} finally {
    $env:PYTHONPATH = $pythonPathBefore
    $env:PYINSTALLER_CONFIG_DIR = $cacheBefore
}

if ($ExecutableOnly) {
    Write-Output (Join-Path $payload 'GaoJiaYao.exe')
    return
}

$wix = Join-Path $build 'wix3141'
New-Item -ItemType Directory -Force -Path $output | Out-Null
$expectedHash = '6AC824E1642D6F7277D0ED7EA09411A508F6116BA6FAE0AA5F2C7DAA2FF43D31'
if (!(Test-Path -LiteralPath $WixArchive -PathType Leaf)) {
    Invoke-WebRequest -Uri 'https://github.com/wixtoolset/wix3/releases/download/wix3141rtm/wix314-binaries.zip' -OutFile $WixArchive
}
if ((Get-FileHash -LiteralPath $WixArchive -Algorithm SHA256).Hash -ne $expectedHash) {
    throw 'The WiX 3.14.1 public binary archive failed its SHA-256 check.'
}
if (!(Test-Path -LiteralPath (Join-Path $wix 'candle.exe') -PathType Leaf)) {
    Expand-Archive -LiteralPath $WixArchive -DestinationPath $wix -Force
}
$object = Join-Path $build 'GaoJiaYao.wixobj'
$fileName = "GaoJiaYao-Windows-$version-build$revision-x64.msi"
$setup = Join-Path $output $fileName
$identity = [Text.Encoding]::ASCII.GetBytes("com.gaoseries.GaoJiaYao/windows-x64/$product")
$productId = [Guid]::new([byte[]][Security.Cryptography.SHA256]::HashData($identity)[0..15])
Invoke-Checked (Join-Path $wix 'candle.exe') @('-nologo', '-arch', 'x64', '-out', $object,
    "-dBinary=$(Join-Path $payload 'GaoJiaYao.exe')", "-dIcon=$icon", "-dProductVersion=$product", "-dDisplayVersion=$version+$revision", "-dProductCode=$productId",
    (Join-Path $PSScriptRoot 'GaoJiaYao.wxs'))
Invoke-Checked (Join-Path $wix 'light.exe') @('-nologo', '-cultures:zh-cn', '-ext', (Join-Path $wix 'WixUIExtension.dll'), '-spdb', '-out', $setup, $object)
$sha = (Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash.ToLowerInvariant()
"$sha  $fileName" | Set-Content -LiteralPath "$setup.sha256" -Encoding ascii
Write-Output $setup
Write-Output "$setup.sha256"
Write-Output (Join-Path $payload 'GaoJiaYao.exe')
