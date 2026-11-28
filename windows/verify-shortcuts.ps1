param(
    [string] $Executable = 'D:\GaoSeries\GaoJiaYao\GaoJiaYao.exe',
    [string] $Python = 'python'
)

$ErrorActionPreference = 'Stop'
$exe = (Resolve-Path -LiteralPath $Executable).Path
$artwork = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $PSScriptRoot '..\branding\GaoJiaYao.ico')).Hash
$locations = [ordered]@{
    StartMenu = [Environment]::GetFolderPath([Environment+SpecialFolder]::Programs)
    Desktop = [Environment]::GetFolderPath([Environment+SpecialFolder]::DesktopDirectory)
}
$wsh = New-Object -ComObject WScript.Shell
$shell = New-Object -ComObject Shell.Application
$result = foreach ($entry in $locations.GetEnumerator()) {
    $link = Get-Item -LiteralPath (Join-Path $entry.Value '搞佳肴.lnk')
    $properties = $wsh.CreateShortcut($link.FullName)
    $item = $shell.Namespace($entry.Value).ParseName($link.Name)
    $identity = $item.ExtendedProperty('System.AppUserModel.ID')
    $source, $index = $properties.IconLocation -split ',(?=[^,]*$)', 2
    $source = [Environment]::ExpandEnvironmentVariables($source).Trim('"')
    if ($properties.TargetPath -ne $exe) { throw "Incorrect shortcut target at $($link.FullName)" }
    if ($identity -ne 'com.gaoseries.GaoJiaYao') { throw "Incorrect shortcut shell identity at $($link.FullName)" }
    if ([int]$index -ne 0) { throw "Incorrect shortcut icon index at $($link.FullName)" }
    if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash -ne $artwork) {
        throw "Shortcut icon differs from the original multi-resolution icon at $($link.FullName)"
    }
    $nativeSizes = & $Python -B (Join-Path $PSScriptRoot 'smoke-shell.py') $source 'icon-source' | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or !$nativeSizes) { throw "Native icon extraction failed at $($link.FullName)" }
    [pscustomobject]@{
        Entrance = $entry.Key; Path = $link.FullName; Target = $properties.TargetPath
        AppUserModelID = $identity; IconPath = $source; IconIndex = [int]$index
        IconSHA256 = $artwork.ToLowerInvariant(); NativeSizes = $nativeSizes
    }
}
$result | ConvertTo-Json -Depth 6
