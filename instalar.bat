@echo off
chcp 65001 >nul
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"

title OMNI INVENTARIO + :: Instalador

set "SCRIPT_DIR=%~dp0"
set "PS1_FILE=%~dp0INSTALAR.ps1"

echo ========================================================
echo   INSTALADOR - OMNI INVENTARIO +
echo   Vite SPA + Hono API + Prisma + PM2 + MySQL
echo ========================================================
echo.

if not exist "%PS1_FILE%" (
    echo [ERROR] No se encuentra INSTALAR.ps1 en:
    echo         %PS1_FILE%
    echo.
    pause
    exit /b 1
)

REM --- Verificar si ya somos administrador ---
net session >nul 2>&1
if errorlevel 1 goto :elevate

goto :run

REM ============================================================
REM  ELEVACION A ADMINISTRADOR
REM  La ruta se pasa entre comillas a -File para que los espacios
REM  y el signo "+" no rompan el lanzamiento (causa del cierre).
REM ============================================================
:elevate
echo [INFO] Se requieren permisos de Administrador. Solicitando elevacion UAC...
echo.
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$p = '%PS1_FILE%'; $q = [char]34 + $p + [char]34; try { $proc = Start-Process -FilePath 'powershell.exe' -Verb RunAs -WorkingDirectory '%SCRIPT_DIR%' -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -File ' + $q) -PassThru -Wait; exit $proc.ExitCode } catch { Write-Host 'ERROR: elevacion cancelada o fallida (UAC)' -ForegroundColor Red; exit 1 }"
set "PSEXIT=!errorlevel!"

echo.
if not "!PSEXIT!"=="0" (
    echo [ERROR] La instalacion no finalizo correctamente. Codigo: !PSEXIT!
    echo         Revise los mensajes de la ventana elevada y vuelva a intentar.
    echo.
    pause
)
exit /b !PSEXIT!

REM ============================================================
REM  EJECUCION DIRECTA (ya con privilegios)
REM ============================================================
:run
echo [INFO] Ejecutando como Administrador desde: %SCRIPT_DIR%
echo.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%PS1_FILE%"
set "PSEXIT=!errorlevel!"

echo.
if not "!PSEXIT!"=="0" (
    echo [ERROR] INSTALAR.ps1 termino con codigo !PSEXIT!.
    echo         Revise los mensajes anteriores y el log de instalacion.
    echo.
    pause
)
exit /b !PSEXIT!
