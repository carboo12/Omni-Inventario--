# ============================================================
#  setup-autostart.ps1 — Configurar Auto-arranque con PM2
# ============================================================
$ErrorActionPreference = "Stop"

$TaskName = "omni-pos-Autostart"
$User = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$AppDir = $PSScriptRoot

Write-Host "Configurando Tarea Programada de Windows: $TaskName..." -ForegroundColor Yellow

# Buscar el ejecutable real de PM2 (preferir .cmd sobre el .ps1)
$pm2Cmd = Get-Command pm2.cmd -ErrorAction SilentlyContinue
if (-not $pm2Cmd) { $pm2Cmd = Get-Command pm2 -ErrorAction SilentlyContinue }
if (-not $pm2Cmd) {
    Write-Host "No se encontró PM2 instalado globalmente. Instale con: npm install -g pm2" -ForegroundColor Red
    throw "PM2 no está instalado globalmente."
}
$pm2Path = $pm2Cmd.Source

# Construir la acción según el tipo de archivo
if ($pm2Path -like '*.ps1') {
    $Action = New-ScheduledTaskAction -Execute "powershell.exe" `
        -Argument ('-NoProfile -ExecutionPolicy Bypass -File "' + $pm2Path + '" resurrect') `
        -WorkingDirectory $AppDir
} else {
    $Action = New-ScheduledTaskAction -Execute "cmd.exe" `
        -Argument ('/c ""' + $pm2Path + '" resurrect"') `
        -WorkingDirectory $AppDir
}

$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable

$trigger = New-ScheduledTaskTrigger -AtStartup
$registered = $false
try {
    Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $trigger -Settings $Settings `
        -User $User -RunLevel Highest -Force | Out-Null
    $registered = $true
} catch {
    Write-Host "No se pudo crear con disparo 'Al iniciar sesión del sistema'. Reintentando al iniciar sesión del usuario..." -ForegroundColor Yellow
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $User
    Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $trigger -Settings $Settings `
        -User $User -RunLevel Highest -Force | Out-Null
    $registered = $true
}

if ($registered) {
    Write-Host "Tarea Programada '$TaskName' registrada exitosamente para el usuario $User." -ForegroundColor Green
    Write-Host "La aplicación se iniciará automáticamente y PM2 restaurará los procesos guardados." -ForegroundColor Green
}
