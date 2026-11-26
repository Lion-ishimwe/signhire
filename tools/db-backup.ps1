# Signhire database backup
# Dumps the production MySQL database, zips it, and copies the archive to
# every configured destination (local + OneDrive + Google Drive). Designed to
# run every 45 minutes from Windows Task Scheduler.

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent          # ...\signhire
$logFile = Join-Path $PSScriptRoot 'backup.log'

function Log($msg) {
    $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $msg"
    Add-Content -Path $logFile -Value $line -Encoding utf8
    Write-Output $line
}

try {
    # ---- read DB credentials from api/.env ----
    $envMap = @{}
    Get-Content (Join-Path $root 'api\.env') | ForEach-Object {
        if ($_ -match '^\s*([A-Z_]+)\s*=\s*(.*)\s*$') { $envMap[$Matches[1]] = $Matches[2] }
    }
    foreach ($k in @('DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME')) {
        if (-not $envMap[$k]) { throw "Missing $k in api/.env" }
    }

    # ---- destinations: local + every cloud-synced folder that exists ----
    $localDir = Join-Path $root 'backups'
    $destinations = @($localDir)
    $oneDrive = @(
        (Join-Path $env:USERPROFILE 'OneDrive - Signhire'),
        (Join-Path $env:USERPROFILE 'OneDrive')
    ) | Where-Object { Test-Path $_ } | Select-Object -First 1
    if ($oneDrive) { $destinations += (Join-Path $oneDrive 'Signhire Backups') }
    else { Log 'WARN: no OneDrive folder found - skipping OneDrive' }
    $googleDrive = @(
        (Join-Path $env:USERPROFILE 'My Drive'),
        (Join-Path $env:USERPROFILE 'Google Drive'),
        'G:\My Drive', 'H:\My Drive'
    ) | Where-Object { Test-Path $_ } | Select-Object -First 1
    if ($googleDrive) { $destinations += (Join-Path $googleDrive 'Signhire Backups') }
    else { Log 'WARN: Google Drive for desktop not found - skipping Google Drive (install it and backups will flow automatically)' }
    foreach ($d in $destinations) { if (-not (Test-Path $d)) { New-Item -ItemType Directory -Force $d | Out-Null } }

    # ---- dump ----
    $stamp = Get-Date -Format 'yyyyMMdd-HHmm'
    $sqlPath = Join-Path $env:TEMP "signhire-$stamp.sql"
    $zipName = "signhire-backup-$stamp.zip"
    $zipPath = Join-Path $env:TEMP $zipName

    $mysqldump = 'C:\Program Files\MySQL\MySQL Server 9.7\bin\mysqldump.exe'
    if (-not (Test-Path $mysqldump)) { $mysqldump = (Get-Command mysqldump).Source }
    $env:MYSQL_PWD = $envMap['DB_PASSWORD']
    & $mysqldump -h $envMap['DB_HOST'] -P $envMap['DB_PORT'] -u $envMap['DB_USER'] `
        --single-transaction --no-tablespaces --routines --triggers `
        --result-file=$sqlPath $envMap['DB_NAME']
    if ($LASTEXITCODE -ne 0) { throw "mysqldump failed with exit code $LASTEXITCODE" }
    $env:MYSQL_PWD = $null
    $sqlSize = (Get-Item $sqlPath).Length
    if ($sqlSize -lt 10KB) { throw "Dump suspiciously small ($sqlSize bytes) - aborting so a bad backup never replaces good ones" }

    Compress-Archive -Path $sqlPath -DestinationPath $zipPath -Force
    Remove-Item $sqlPath -Force

    # ---- distribute + retention (keep newest 64 per destination, ~2 days) ----
    foreach ($d in $destinations) {
        Copy-Item $zipPath (Join-Path $d $zipName) -Force
        Get-ChildItem $d -Filter 'signhire-backup-*.zip' |
            Sort-Object Name -Descending | Select-Object -Skip 64 |
            Remove-Item -Force -Confirm:$false
    }
    Remove-Item $zipPath -Force
    $kb = [math]::Round($sqlSize / 1024)
    Log "OK: $zipName ($kb KB SQL) -> $($destinations -join '; ')"

    # keep the log from growing forever
    $lines = Get-Content $logFile
    if ($lines.Count -gt 2000) { $lines | Select-Object -Last 1000 | Set-Content $logFile -Encoding utf8 }
} catch {
    Log "FAIL: $($_.Exception.Message)"
    exit 1
}
