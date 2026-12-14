# ============================================================
# instalar.ps1 - Instalador Interactivo Autónomo
# Omni Inventario + :: Vite SPA + Hono API + Prisma + PM2 + MySQL
# ============================================================

$ErrorActionPreference = "Continue"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
$ScriptDir = $PSScriptRoot
$DestinoBase = "C:\Omni Inventario +"

# --- Auto-elevación a Administrador ---
# Necesario para escribir en C:\ y registrar la tarea programada.
function Test-IsAdministrator {
    try {
        $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
        $principal = New-Object Security.Principal.WindowsPrincipal($identity)
        return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    } catch { return $false }
}

if (-not (Test-IsAdministrator)) {
    Write-Host ""
    Write-Host "Se requieren permisos de Administrador. Solicitando elevacion UAC..." -ForegroundColor Yellow
    if ($PSCommandPath -and (Test-Path $PSCommandPath)) {
        $psExe = (Get-Process -Id $PID).Path
        if (-not $psExe) { $psExe = "powershell.exe" }
        $quotedScript = '"' + $PSCommandPath + '"'
        try {
            $proc = Start-Process -FilePath $psExe -Verb RunAs -WorkingDirectory $ScriptDir `
                -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $quotedScript) -PassThru -Wait
            exit $proc.ExitCode
        } catch {
            Write-Host "No se pudo elevar a Administrador (UAC cancelado?)." -ForegroundColor Red
            Read-Host "Presione ENTER para salir"
            exit 1
        }
    } else {
        Write-Host "No se pudo determinar la ruta del script para elevar. Ejecute instalar.bat como Administrador." -ForegroundColor Red
        Read-Host "Presione ENTER para salir"
        exit 1
    }
}

# --- Log de instalación (con fallback a TEMP si C:\ no es escribible) ---
$script:LogMessages = @()
try {
    $logDir = Join-Path $DestinoBase "logs"
    if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir -Force -ErrorAction Stop | Out-Null }
    $script:LogFile = Join-Path $logDir "install.log"
} catch {
    $script:LogFile = Join-Path $env:TEMP "omni-install.log"
}
function Log {
    param([string]$Message)
    $ts = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    $script:LogMessages += "[$ts] $Message"
}
function Flush-Log {
    if (-not $script:LogFile) { return }
    try { $script:LogMessages | Set-Content -Path $script:LogFile -Encoding UTF8 } catch { }
}

# Bandera: evita reinstalar dependencias dos veces en la misma sesión.
$script:DependenciesReady = $false

# Colores para output
$Cyan   = [System.ConsoleColor]::Cyan
$Green  = [System.ConsoleColor]::Green
$Yellow = [System.ConsoleColor]::Yellow
$Red    = [System.ConsoleColor]::Red
$Gray   = [System.ConsoleColor]::DarkGray
$White  = [System.ConsoleColor]::White

function Write-Header {
    param([string]$Text)
    Write-Host ""
    Write-Host "====================================================" -ForegroundColor $Cyan
    Write-Host "  $Text" -ForegroundColor $Cyan
    Write-Host "====================================================" -ForegroundColor $Cyan
    Write-Host ""
    Log "== $Text =="
}

function Write-Step {
    param([string]$Text)
    Write-Host "[PASO] $Text" -ForegroundColor $Yellow
    Log "[PASO] $Text"
}

function Write-OK {
    param([string]$Text)
    Write-Host "[OK] $Text" -ForegroundColor $Green
    Log "[OK] $Text"
}

function Write-Warn {
    param([string]$Text)
    Write-Host "[AVISO] $Text" -ForegroundColor $Yellow
    Log "[AVISO] $Text"
}

function Write-Err {
    param([string]$Text)
    Write-Host "[ERROR] $Text" -ForegroundColor $Red
    Log "[ERROR] $Text"
}

function Write-Info {
    param([string]$Text)
    Write-Host "[INFO] $Text" -ForegroundColor $Gray
    Log "[INFO] $Text"
}

function Confirm-Action {
    param([string]$Message, [string]$Default = "S")
    $prompt = if ($Default -eq "S") { "$Message [S/n]: " } else { "$Message [s/N]: " }
    $choice = Read-Host -Prompt $prompt
    if ([string]::IsNullOrWhiteSpace($choice)) { $choice = $Default }
    return $choice.ToUpper() -eq "S"
}

function Get-LocalIP {
    try {
        $ip = (Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq "Up" }).IPv4Address.IPAddress
        if ($ip) { return $ip[0] }
    } catch { }
    return "127.0.0.1"
}

function Test-PortOpen {
    param([string]$Host, [int]$Port, [int]$TimeoutMs = 3000)
    try {
        $tcp = New-Object System.Net.Sockets.TcpClient
        $result = $tcp.BeginConnect($Host, $Port, $null, $null)
        $success = $result.AsyncWaitHandle.WaitOne($TimeoutMs)
        $tcp.EndConnect($result)
        $tcp.Close()
        return $success
    } catch {
        return $false
    }
}

function Generate-SessionSecret {
    $bytes = New-Object byte[] 32
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    $rng.GetBytes($bytes)
    $rng.Dispose()
    return [System.Convert]::ToBase64String($bytes)
}

function UrlEncode-Password {
    param([string]$Password)
    return $Password -replace '\+', '%2B' -replace '@', '%40' -replace '#', '%23' -replace ':', '%3A' -replace '/', '%2F' -replace '\?', '%3F' -replace '&', '%26' -replace '=', '%3D'
}

function Detect-Source {
    Write-Header "DETECCIÓN DE ORIGEN"
    
    $markers = @("package.json", "prisma\schema.prisma", "ecosystem.config.cjs", "deploy.bat")
    $allFound = $true
    foreach ($m in $markers) {
        if (-not (Test-Path (Join-Path $ScriptDir $m))) {
            Write-Err "Falta marcador requerido: $m"
            $allFound = $false
        }
    }
    if (-not $allFound) { return $false }
    
    # Detectar si es USB
    $driveLetter = (Get-Item $ScriptDir).Root.Name.Substring(0,1)
    $isRemovable = $false
    try {
        $vol = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='${driveLetter}:'" -ErrorAction SilentlyContinue
        if ($vol -and $vol.DriveType -eq 2) { $isRemovable = $true }
    } catch { }
    
    $sourceType = if ($isRemovable) { "USB (unidad extraíble ${driveLetter}:)" } else { "Carpeta local" }
    Write-OK "Origen válido detectado: $sourceType"
    Write-Info "  Ruta: $ScriptDir"
    return $true
}

function Copy-ToDestination {
    param([string]$Destination)
    Write-Header "COPIA SEGURA A $Destination"
    
    if (-not (Test-Path $Destination)) {
        New-Item -ItemType Directory -Path $Destination -Force | Out-Null
        Write-Info "Creado directorio destino: $Destination"
    }
    
    $excludeDirs = @("node_modules", "dist", "dist-server", ".next", "tmp", "scratch", ".git", ".idx", ".agent", "logs")
    $excludeFiles = @("*.log", "*.tsbuildinfo", "build-vite*.log", "vite-dev.log", "tsc_errors*.txt", "*.tmp", "pm2-reanimador.log", "autostart.log", ".env")
    
    $argsXD = @()
    foreach ($d in $excludeDirs) { $argsXD += "/XD"; $argsXD += $d }
    $argsXF = @()
    foreach ($f in $excludeFiles) { $argsXF += "/XF"; $argsXF += $f }
    
    Write-Step "Copiando archivos con robocopy (excluyendo pesados/temporales)..."
    $cmd = @("robocopy", $ScriptDir, $Destination, "/E", "/R:2", "/W:2") + $argsXD + $argsXF + @("/NFL", "/NDL", "/NJH", "/NJS")
    & $cmd
    $code = $LASTEXITCODE
    if ($code -ge 8) {
        Write-Err "robocopy falló con código $code"
        return $false
    }
    
    # Copiar .env solo si NO existe en destino (no sobrescribir credenciales)
    $envDest = Join-Path $Destination ".env"
    $envSrc = Join-Path $ScriptDir ".env"
    if (-not (Test-Path $envDest) -and (Test-Path $envSrc)) {
        Copy-Item $envSrc $envDest -Force
        Write-Warn ".env copiado desde origen (credenciales de desarrollo). Se recomienda reconfigurar MySQL."
    } elseif (Test-Path $envDest) {
        Write-OK ".env existente preservado en destino."
    } else {
        Write-Warn "No hay .env en origen ni destino. Se creará en el paso de MySQL."
    }
    
    Write-OK "Copia completada a $Destination"
    return $true
}

function Read-EnvDatabaseConfig {
    param([string]$EnvPath)
    try {
        $content = Get-Content -Path $EnvPath -Raw
        $m = [regex]::Match($content, '(?m)^\s*DATABASE_URL\s*=\s*"?(?<url>[^"\r\n]+)"?')
        if (-not $m.Success) { return $null }
        $url = $m.Groups['url'].Value.Trim()
        $u = [regex]::Match($url, '^mysql://(?<user>[^:]+):(?<pass>[^@]+)@(?<host>[^:]+):(?<port>\d+)/(?<db>.+)$')
        if (-not $u.Success) { return $null }
        return @{
            Host     = $u.Groups['host'].Value
            Port     = $u.Groups['port'].Value
            User     = $u.Groups['user'].Value
            Password = [System.Uri]::UnescapeDataString($u.Groups['pass'].Value)
            Database = $u.Groups['db'].Value
            MysqlExe = $null
        }
    } catch {
        return $null
    }
}

function Configure-MySQL {
    param([string]$Destination)
    Write-Header "CONFIGURACIÓN MYSQL Y .ENV"
    
    $envPath = Join-Path $Destination ".env"
    $hasEnv = Test-Path $envPath
    
    if ($hasEnv) {
        Write-Info "Se detectó .env existente en destino."
        if (-not (Confirm-Action "¿Desea reconfigurar la conexión MySQL (sobrescribir .env)?" "N")) {
            $global:MySQLConfig = Read-EnvDatabaseConfig $envPath
            if ($global:MySQLConfig) {
                Write-OK "Manteniendo .env actual."
                Write-Info "Usando credenciales existentes: $($global:MySQLConfig.User)@$($global:MySQLConfig.Host):$($global:MySQLConfig.Port)/$($global:MySQLConfig.Database)"
                return $true
            }
            Write-Warn "No se pudo leer DATABASE_URL del .env actual. Se pedirán los datos de conexión."
        }
        # Backup
        $bak = "$envPath.bak.$(Get-Date -Format 'yyyyMMdd-HHmmss')"
        Copy-Item $envPath $bak -Force
        Write-Info "Backup creado: $bak"
    }
    
    # Pedir parámetros
    $host = Read-Host -Prompt "Host MySQL (default: localhost)"
    if ([string]::IsNullOrWhiteSpace($host)) { $host = "localhost" }
    
    $port = Read-Host -Prompt "Puerto MySQL (default: 3306)"
    if ([string]::IsNullOrWhiteSpace($port)) { $port = "3306" } else { $port = $port.Trim() }
    
    $user = Read-Host -Prompt "Usuario MySQL (default: root)"
    if ([string]::IsNullOrWhiteSpace($user)) { $user = "root" }
    
    $pwd = Read-Host -Prompt "Contraseña MySQL" -AsSecureString
    $pwdPlain = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto([System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($pwd))
    
    $dbname = Read-Host -Prompt "Nombre de la base de datos (default: farmacia)"
    if ([string]::IsNullOrWhiteSpace($dbname)) { $dbname = "farmacia" }
    
    # Probar conexión
    Write-Step "Probando conexión TCP a ${host}:${port}..."
    $tcpOk = Test-PortOpen $host $port
    if (-not $tcpOk) {
        Write-Err "No se puede conectar al puerto $port en $host. Verifique que MySQL esté corriendo y accesible."
        if (-not (Confirm-Action "¿Reintentar con otros parámetros?")) { return $false }
        return Configure-MySQL -Destination $Destination
    }
    Write-OK "Puerto $port accesible en $host."
    
    # Validar credenciales con mysql.exe si existe
    $mysqlExe = $null
    $mysqlPaths = @(
        "mysql",
        "C:\Program Files\MySQL\MySQL Server 8.0\bin\mysql.exe",
        "C:\Program Files\MariaDB 10.11\bin\mysql.exe",
        "C:\Program Files\MariaDB 10.6\bin\mysql.exe"
    )
    foreach ($p in $mysqlPaths) {
        try {
            $out = & $p --version 2>$null
            if ($LASTEXITCODE -eq 0) { $mysqlExe = $p; break }
        } catch { }
    }
    
    if ($mysqlExe) {
        Write-Step "Validando credenciales con $mysqlExe..."
        $mysqlTestArgs = @("-h", $host, "-P", "$port", "-u", $user, "-p$pwdPlain", "-e", "SELECT 1")
        $result = & $mysqlExe @mysqlTestArgs 2>&1
        if ($LASTEXITCODE -ne 0) {
            Write-Err "Credenciales MySQL inválidas: $result"
            if (-not (Confirm-Action "¿Reintentar con otras credenciales?")) { return $false }
            return Configure-MySQL -Destination $Destination
        }
        Write-OK "Credenciales MySQL válidas."
    } else {
        Write-Warn "mysql.exe no encontrado en PATH ni rutas estándar. Se saltará validación previa."
    }
    
    # Crear .env
    $sessionSecret = Generate-SessionSecret
    $pwdEncoded = UrlEncode-Password $pwdPlain
    $dbUrl = "mysql://${user}:$pwdEncoded@${host}:${port}/$dbname"
    
    $envContent = @"
DATABASE_URL="$dbUrl"
SESSION_SECRET=$sessionSecret
COMMODITY_API_KEY=
"@
    $envContent | Set-Content -Path $envPath -Encoding UTF8
    Write-OK ".env creado en $envPath"
    Write-Info "  DATABASE_URL: $dbUrl"
    Write-Info "  SESSION_SECRET: (generado nuevo)"
    
    # Guardar config para pasos posteriores
    $global:MySQLConfig = @{
        Host = $host
        Port = $port
        User = $user
        Password = $pwdPlain
        Database = $dbname
        MysqlExe = $mysqlExe
    }
    
    return $true
}

function Ensure-Database {
    param([string]$Destination)
    Write-Header "CREACIÓN DE BASE DE DATOS"
    
    $cfg = $global:MySQLConfig
    if (-not $cfg) {
        Write-Err "Configuración MySQL no disponible. Ejecute primero el paso de configuración MySQL."
        return $false
    }
    
    $db = $cfg.Database
    $host = $cfg.Host
    $port = $cfg.Port
    $user = $cfg.User
    $pwd = $cfg.Password
    $mysqlExe = $cfg.MysqlExe
    
    $sql = "CREATE DATABASE IF NOT EXISTS ``$db`` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
    
    if ($mysqlExe) {
        Write-Step "Creando base de datos con $mysqlExe..."
        $mysqlCreateArgs = @("-h", $host, "-P", "$port", "-u", $user, "-p$pwd", "-e", $sql)
        $result = & $mysqlExe @mysqlCreateArgs 2>&1
        if ($LASTEXITCODE -eq 0) {
            Write-OK "Base de datos '$db' creada/verificada."
            return $true
        } else {
            Write-Warn "mysql.exe falló: $result. Intentando con script Node..."
        }
    }
    
    # Fallback Node (requiere mysql2, por eso aseguramos dependencias primero)
    if (-not (Install-NodeDependencies -Destination $Destination)) { return $false }
    Write-Step "Creando base de datos con script Node (ensure-database.mjs)..."
    $scriptPath = Join-Path $Destination "scripts\ensure-database.mjs"
    if (Test-Path $scriptPath) {
        $pwdEnc = UrlEncode-Password $pwd
        $env:DATABASE_URL = "mysql://${user}:$pwdEnc@${host}:${port}/$db"
        $result = & node $scriptPath 2>&1
        if ($LASTEXITCODE -eq 0) {
            Write-OK "Base de datos '$db' creada/verificada via Node."
            return $true
        } else {
            Write-Err "Script Node falló: $result"
            return $false
        }
    } else {
        Write-Err "No se encontró scripts\ensure-database.mjs y mysql.exe no disponible."
        return $false
    }
}

function Install-NodeDependencies {
    param([string]$Destination)
    if ($script:DependenciesReady) { return $true }
    if (-not (Test-Path $Destination)) {
        Write-Err "El destino no existe: $Destination"
        return $false
    }

    Set-Location $Destination
    Write-Step "Instalando dependencias (npm install --prefer-offline)..."
    $result = npm install --prefer-offline --no-audit --no-fund 2>&1
    if ($LASTEXITCODE -ne 0) {
        Write-Warn "npm install falló, reintentando con npm ci..."
        $result = npm ci --prefer-offline --no-audit --no-fund 2>&1
        if ($LASTEXITCODE -ne 0) {
            Write-Err "Instalación de dependencias falló:"
            Write-Info (($result | Out-String).Trim())
            return $false
        }
    }
    $script:DependenciesReady = $true
    Write-OK "Dependencias instaladas."
    return $true
}

function Install-DependenciesAndBuild {
    param([string]$Destination)
    Write-Header "DEPENDENCIAS, PRISMA, BUILD Y PM2"
    
    Set-Location $Destination
    
    # 1. Detener PM2 si existe
    Write-Step "Deteniendo omni-pos en PM2 para liberar locks..."
    $pm2 = Get-Command pm2 -ErrorAction SilentlyContinue
    if (-not $pm2) {
        Write-Info "PM2 no encontrado. Instalando globalmente..."
        npm install -g pm2 2>&1 | Out-Null
        $pm2 = Get-Command pm2 -ErrorAction SilentlyContinue
    }
    if ($pm2) {
        & $pm2 stop omni-pos >$null 2>&1
        Write-OK "PM2 detenido (si estaba corriendo)."
    } else {
        Write-Warn "PM2 no está disponible. Se reintentará instalarlo y, si falla, el servicio no podrá arrancar automáticamente."
    }
    
    # 2. Dependencias (se evita repetir si ya se instalaron en esta sesión)
    if (-not (Install-NodeDependencies -Destination $Destination)) { return $false }
    
    # 3. Prisma generate
    Write-Step "Generando cliente Prisma..."
    $result = npx prisma generate 2>&1
    if ($LASTEXITCODE -ne 0) {
        Write-Err "prisma generate falló: $result"
        return $false
    }
    Write-OK "Cliente Prisma generado."
    
    # 4. Fix credit note index
    Write-Step "Ejecutando reparador de índices (fix-credit-note-index.mjs)..."
    $result = node scripts\fix-credit-note-index.mjs 2>&1
    if ($LASTEXITCODE -ne 0) {
        Write-Warn "Reparador reportó avisos (continuando): $result"
    } else {
        Write-OK "Reparador de índices completado."
    }
    
    # 5. Prisma safe deploy
    Write-Step "Sincronizando esquema con Prisma (prisma-safe-deploy.mjs)..."
    $result = node scripts\prisma-safe-deploy.mjs 2>&1
    if ($LASTEXITCODE -ne 0) {
        Write-Err "prisma-safe-deploy falló: $result"
        return $false
    }
    Write-OK "Esquema sincronizado."
    
    # 6. Verify DB connection
    Write-Step "Verificando conexión a base de datos..."
    $result = node scripts\verify-db-connection.mjs 2>&1
    if ($LASTEXITCODE -ne 0) {
        Write-Warn "Verificación reportó avisos: $result"
    } else {
        Write-OK "Conexión a base de datos verificada."
    }
    
    # 7. Build
    Write-Step "Compilando producción (npm run build)..."
    $env:NODE_ENV = "production"
    $result = npm run build 2>&1
    if ($LASTEXITCODE -ne 0) {
        Write-Err "Build falló: $result"
        return $false
    }
    if (-not (Test-Path "dist\index.html") -or -not (Test-Path "dist-server\index.mjs")) {
        Write-Err "Build no generó los artefactos esperados (dist/index.html, dist-server/index.mjs)"
        return $false
    }
    Write-OK "Build completado y verificado."
    
    # 8. PM2 start/restart
    Write-Step "Iniciando/reiniciando servicio en PM2..."
    $pm2 = Get-Command pm2 -ErrorAction SilentlyContinue
    if (-not $pm2) {
        Write-Err "PM2 no está instalado. Instálelo con: npm install -g pm2"
        return $false
    }
    $result = & $pm2 startOrRestart ecosystem.config.cjs --env production 2>&1
    if ($LASTEXITCODE -ne 0) {
        Write-Err "PM2 startOrRestart falló: $result"
        return $false
    }
    & $pm2 save --force >$null 2>&1
    Write-OK "Servicio PM2 activo y guardado."
    
    # 9. Autoarranque
    Write-Step "Configurando autoarranque de Windows..."
    $taskName = "omni-pos-Autostart"
    $existing = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    if (-not $existing) {
        $setupScript = Join-Path $Destination "setup-autostart.ps1"
        if (Test-Path $setupScript) {
            try {
                & $setupScript
                Write-OK "Tarea de autoarranque creada."
            } catch {
                Write-Warn "No se pudo ejecutar setup-autostart.ps1: $($_.Exception.Message). Ejecútelo manualmente como Administrador."
            }
        } else {
            Write-Warn "No se encontró setup-autostart.ps1. Ejecútelo manualmente como Administrador."
        }
    } else {
        Write-OK "Tarea de autoarranque ya existe."
    }
    
    # 10. Health check
    Write-Step "Verificando salud HTTP en puerto 9003..."
    $healthy = $false
    for ($i = 1; $i -le 15; $i++) {
        try {
            $resp = Invoke-WebRequest -Uri "http://127.0.0.1:9003/health" -TimeoutSec 5 -ErrorAction Stop
            $json = $resp.Content | ConvertFrom-Json
            if ($json.ok -eq $true) { $healthy = $true; break }
        } catch { }
        Start-Sleep -Seconds 2
    }
    if ($healthy) {
        Write-OK "Health check OK: http://localhost:9003/health"
    } else {
        Write-Err "Health check falló tras 30 segundos."
        & $pm2 logs omni-pos --lines 100 --nostream 2>$null
        return $false
    }
    
    return $true
}

function Activate-DemoLicense {
    param([string]$Destination, [switch]$Force)
    Write-Header "ACTIVACIÓN LICENCIA DEMO (15 DÍAS)"
    
    Set-Location $Destination
    
    Write-Step "Ejecutando apply-demo-license.mjs..."
    $demoArgs = @()
    if ($Force) { $demoArgs += "--force" }
    $result = node scripts\apply-demo-license.mjs @demoArgs 2>&1
    if ($LASTEXITCODE -ne 0) {
        Write-Err "Activación demo falló: $result"
        return $false
    }
    Write-OK "Licencia demo activada (15 días)."
    if ($result) { Write-Info (($result | Out-String).Trim()) }
    return $true
}

function Show-Menu {
    Write-Host ""
    Write-Host "====================================================" -ForegroundColor $Cyan
    Write-Host "  INSTALADOR INTERACTIVO - OMNI INVENTARIO +" -ForegroundColor $Cyan
    Write-Host "====================================================" -ForegroundColor $Cyan
    Write-Host ""
    Write-Host "  [1] Instalación completa guiada (todos los pasos)" -ForegroundColor $White
    Write-Host "  [2] Copiar / actualizar archivos a $DestinoBase" -ForegroundColor $White
    Write-Host "  [3] Configurar MySQL, .env, crear BD y aplicar Prisma" -ForegroundColor $White
    Write-Host "  [4] Instalar deps, build, PM2, autoarranque, health" -ForegroundColor $White
    Write-Host "  [5] Activar / verificar licencia demo (15 días)" -ForegroundColor $White
    Write-Host "  [0] Salir" -ForegroundColor $Gray
    Write-Host ""
    $choice = Read-Host -Prompt "Seleccione opción"
    return $choice.Trim()
}

function Run-FullInstall {
    Write-Header "INSTALACIÓN COMPLETA GUIADA"
    
    if (-not (Detect-Source)) { return }
    if (-not (Copy-ToDestination -Destination $DestinoBase)) { return }
    if (-not (Configure-MySQL -Destination $DestinoBase)) { return }
    # Las dependencias deben existir antes de usar el fallback Node (mysql2)
    # para crear la base de datos.
    if (-not (Install-NodeDependencies -Destination $DestinoBase)) { return }
    if (-not (Ensure-Database -Destination $DestinoBase)) { return }
    if (-not (Install-DependenciesAndBuild -Destination $DestinoBase)) { return }
    if (-not (Activate-DemoLicense -Destination $DestinoBase)) { return }
    
    # Resumen final
    $ip = Get-LocalIP
    $exp = (Get-Date).AddDays(15).ToString('dd/MM/yyyy')
    Write-Header "¡INSTALACIÓN COMPLETADA CON ÉXITO!"
    Write-Host ""
    Write-Host "  Aplicación disponible en:" -ForegroundColor $White
    Write-Host "    • Local : http://localhost:9003" -ForegroundColor $Green
    Write-Host "    • Red   : http://${ip}:9003" -ForegroundColor $Green
    Write-Host ""
    Write-Host "  Licencia demo activa hasta: $exp" -ForegroundColor $Yellow
    Write-Host ""
    Write-Host "  Comandos útiles:" -ForegroundColor $White
    Write-Host "    pm2 list                     — ver estado" -ForegroundColor $Gray
    Write-Host "    pm2 logs omni-pos            — ver logs" -ForegroundColor $Gray
    Write-Host "    pm2 monit                    — monitor interactivo" -ForegroundColor $Gray
    Write-Host ""
    Write-Host "  Log de instalación: $DestinoBase\logs\install.log" -ForegroundColor $Gray
    Write-Host ""
}

# ============================================================
# MAIN
# ============================================================

Write-Host ""
Write-Host "====================================================" -ForegroundColor $Cyan
Write-Host "  OMNI INVENTARIO +  —  Instalador Interactivo" -ForegroundColor $Cyan
Write-Host "====================================================" -ForegroundColor $Cyan
Write-Host ""

try {
    if (-not (Detect-Source)) {
        Write-Err "Origen inválido. Ejecute el instalador desde la carpeta del proyecto (con package.json, prisma, etc.)."
        Read-Host "Presione ENTER para salir"
        exit 1
    }

    while ($true) {
        $choice = Show-Menu
        try {
            switch ($choice) {
                "1" { Run-FullInstall }
                "2" {
                    if (Copy-ToDestination -Destination $DestinoBase) { Write-OK "Copia completada." }
                    else { Write-Err "Copia falló." }
                }
                "3" {
                    if (-not (Test-Path (Join-Path $DestinoBase "package.json"))) {
                        Write-Warn "No hay una instalación en $DestinoBase. Use la opción [2] para copiar primero."
                    } elseif (Configure-MySQL -Destination $DestinoBase) {
                        if (Ensure-Database -Destination $DestinoBase) { Write-OK "BD y Prisma OK." }
                    }
                }
                "4" {
                    if (-not (Test-Path (Join-Path $DestinoBase "package.json"))) {
                        Write-Warn "No hay una instalación en $DestinoBase. Use la opción [2] para copiar primero."
                    } elseif (Install-DependenciesAndBuild -Destination $DestinoBase) { Write-OK "Build y PM2 OK." }
                }
                "5" {
                    if (-not (Test-Path (Join-Path $DestinoBase "package.json"))) {
                        Write-Warn "No hay una instalación en $DestinoBase. Use la opción [2] para copiar primero."
                    } else {
                        $force = (Confirm-Action "¿Forzar activación demo aunque haya licencia pagada?" "N")
                        if (Activate-DemoLicense -Destination $DestinoBase -Force:$force) { Write-OK "Licencia demo activa." }
                    }
                }
                "0" { Write-Host "Saliendo..."; exit 0 }
                default { Write-Warn "Opción inválida." }
            }
        } catch {
            Write-Err "Error durante la operación: $($_.Exception.Message)"
            Write-Info "Detalle: $($_.ScriptStackTrace)"
        } finally {
            Flush-Log
        }

        Write-Host ""
        Read-Host "Presione ENTER para volver al menú" | Out-Null
    }
} catch {
    Write-Err "Error fatal: $($_.Exception.Message)"
    Write-Info "Detalle: $($_.ScriptStackTrace)"
    Flush-Log
    Read-Host "Presione ENTER para cerrar"
    exit 1
}
