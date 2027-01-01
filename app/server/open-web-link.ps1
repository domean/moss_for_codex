$ErrorActionPreference = 'Stop'
$url = $env:MOSS_BROWSER_URL
Remove-Item Env:MOSS_BROWSER_URL
$appKey = 'SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe'
$candidates = @(
    foreach ($hive in 'HKCU:', 'HKLM:') {
        $key = Get-Item -LiteralPath "$hive\$appKey" -ErrorAction SilentlyContinue
        if ($key) {
            $registered = $key.GetValue('')
            if ($registered) { $registered.Trim('"') }
        }
    }
    foreach ($base in $env:LOCALAPPDATA, $env:ProgramW6432, $env:ProgramFiles, ${env:ProgramFiles(x86)}) {
        if ($base) { Join-Path $base 'Google\Chrome\Application\chrome.exe' }
    }
)
foreach ($chrome in ($candidates | Select-Object -Unique)) {
    if (Test-Path -LiteralPath $chrome -PathType Leaf) {
        try {
            Start-Process -FilePath $chrome -ArgumentList $url
            return
        } catch {
            # Try the next installation, then the registered HTTP(S) handler.
        }
    }
}
Start-Process -FilePath $url
