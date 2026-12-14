@echo off
REM Lanzador simple: delega toda la logica (incluida la elevacion UAC)
REM al instalador robusto instalar.bat, que maneja rutas con espacios y "+".
call "%~dp0instalar.bat"
exit /b %errorlevel%
