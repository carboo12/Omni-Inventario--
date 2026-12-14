# BLUEPRINT — Omni Inventario + :: Flujo de Instalación y Despliegue

> Documentación técnica del instalador interactivo autónomo, scripts de soporte y estrategia de actualización segura.

---

## 1. Arquitectura General

```
┌─────────────────────────────────────────────────────────────────┐
│                    ORIGEN (USB / Carpeta Local)                 │
│  package.json · prisma/schema.prisma · ecosystem.config.cjs    │
└─────────────────────┬───────────────────────────────────────────┘
                      │ robocopy (excluye node_modules, dist, .git, logs, .env)
                      ▼
┌─────────────────────────────────────────────────────────────────┐
│              DESTINO: C:\Omni Inventario +                      │
│  .env (generado) · node_modules · dist · dist-server · logs    │
└─────────────────────┬───────────────────────────────────────────┘
                      │
        ┌─────────────┼─────────────┐
        ▼             ▼             ▼
   ┌────────┐   ┌──────────┐   ┌──────────┐
   │ MySQL  │   │  Prisma  │   │   PM2    │
   │(BD+Tablas)   │(Schema)  │   │(Servicio)│
   └────────┘   └──────────┘   └──────────┘
        │             │             │
        └─────────────┼─────────────┘
                      ▼
           ┌─────────────────────┐
           │  Hono API :9003     │
           │  + Vite SPA (dist)  │
           └─────────────────────┘
```

---

## 2. Scripts del Instalador

### 2.1 `instalar.bat` — Lanzador con Elevación
- Detecta si se ejecuta como Administrador (`net session`).
- Si no: re-lanza `instalar.ps1` con `Start-Process powershell -Verb RunAs -WorkingDirectory` **preservando el directorio origen** (`%~dp0`).
- Si sí: ejecuta `instalar.ps1` directamente.
- **Corrección (2026-12-12):** Se guardan las rutas absolutas ANTES de elevar (`SCRIPT_DIR`, `PS1_FILE`); se usa `-WorkingDirectory '%SCRIPT_DIR%'` en `Start-Process` para que el proceso elevado mantenga el directorio correcto; se valida existencia de `instalar.ps1`; se añade `pause` en rutas de error para no cerrar la consola.
- **Corrección crítica (2026-12-12b — cierre instantáneo):**
  - El `.bat` se guardaba con **saltos de línea LF** (0 CRLF); cmd.exe exige **CRLF** y fallaba al interpretar bloques `if`, cerrando la ventana. Ahora el archivo se normaliza a CRLF sin BOM, solo ASCII.
  - Se activa `EnableDelayedExpansion` y se usa `!errorlevel!` (con `%errorlevel%` dentro de bloques se evalúa al parsear y daba falsos positivos).
  - La elevación usa `-ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File','%PS1_FILE%')` (array), evitando el escapado frágil `\"...\"`.
  - `chcp 65001` para renderizado correcto de acentos.
- **Uso:** Doble clic desde el origen (USB o carpeta).

### 2.2 `instalar.ps1` — Orquestador Interactivo Principal

**Menú principal:**
```
[1] Instalación completa guiada (todos los pasos)
[2] Copiar / actualizar archivos a C:\Omni Inventario +
[3] Configurar MySQL, .env, crear BD y aplicar Prisma
[4] Instalar deps, build, PM2, autoarranque, health
[5] Activar / verificar licencia demo (15 días)
[0] Salir
```

**Funciones clave:**

| Función | Descripción |
|---------|-------------|
| `Detect-Source` | Valida marcadores (`package.json`, `prisma/schema.prisma`, `ecosystem.config.cjs`, `deploy.bat`). Detecta USB vs local via `Win32_LogicalDisk.DriveType=2`. |
| `Copy-ToDestination` | `robocopy /E /XD node_modules,dist,dist-server,.next,tmp,scratch,.git,.idx,.agent,logs /XF *.log,*.tsbuildinfo,.env`. **No sobrescribe `.env` existente**. |
| `Configure-MySQL` | Pide host/puerto/user/pass/db. Codifica password (URL encoding). Prueba TCP + credenciales con `mysql.exe` si existe. Genera `SESSION_SECRET` aleatorio (32 bytes base64). Escribe `.env` atómico con backup `.env.bak.<timestamp>`. |
| `Ensure-Database` | `CREATE DATABASE IF NOT EXISTS \`db\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;` vía `mysql.exe` o fallback `scripts/ensure-database.mjs` (usa `mysql2`). |
| `Install-DependenciesAndBuild` | `npm install` → `prisma generate` → `fix-credit-note-index.mjs` → `prisma-safe-deploy.mjs` → `verify-db-connection.mjs` → `npm run build` → `pm2 startOrRestart` → `pm2 save --force` → autoarranque (`setup-autostart.ps1`) → health check `http://127.0.0.1:9003/health`. |
| `Activate-DemoLicense` | Ejecuta `scripts/apply-demo-license.mjs [--force]`. Inserta/actualiza `SystemSettings` con `licenseStatus='demo'`, `licenseExpirationDate=now+15d`. No degrada licencia pagada salvo `--force`. |

**Log de instalación:** `C:\Omni Inventario +\logs\install.log` (timestamp + mensaje por línea).

---

## 3. Scripts de Soporte (en `scripts/`)

### 3.1 `apply-demo-license.mjs`
```bash
node scripts/apply-demo-license.mjs [--force]
```
- Usa `DATABASE_URL` del `.env`.
- Si `SystemSettings` no existe → crea fila con defaults (`pharmacyName: "Omni Inventario +"`, `currency: "NIO"`, `businessMode: "PHARMACY"`).
- Si existe y tiene licencia **pagada vigente** (`licenseStatus='registered'` y `licenseExpirationDate > now`) → **no toca** a menos que `--force`.
- Si existe demo vigente → informa y sale.
- Actualiza: `isActivated=true`, `licenseStartDate=now`, `licenseExpirationDate=now+15d`, `licenseStatus='demo'`, `isPremium=false`.

### 3.2 `ensure-database.mjs`
```bash
node scripts/ensure-database.mjs
```
- Parsea `DATABASE_URL` → extrae host, port, user, password, database.
- Conecta a MySQL **sin base de datos** usando `mysql2/promise`.
- Ejecuta `CREATE DATABASE IF NOT EXISTS \`db\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`.
- Fallback usado por `instalar.ps1` si `mysql.exe` no está en PATH.

### 3.3 `prisma-safe-deploy.mjs` (Existente, mejorado)
- Sincronización **segura** para producción: `migrate deploy` con auto-reparación de migraciones fallidas (`P3009/P3018`), adopción de BD existente, fallback `db push --skip-generate` **sin** `--accept-data-loss`.
- Ejecuta `prisma generate` con reintentos EPERM.
- Usado por `instalar.ps1` y `deploy.bat` actualizado.

### 3.4 `fix-credit-note-index.mjs` (Existente)
- Repara colisión `UNIQUE/FK` en `CreditNote` inspeccionando `information_schema`.
- Idempotente, dinámico, sin hardcodear nombres de índices.

### 3.5 `verify-db-connection.mjs` (Existente)
- Diagnóstico P1000/P1001/P1003 con mensajes claros de resolución.

---

## 4. Actualización Segura — `deploy.bat` (Modificado)

**Cambios clave vs versión anterior:**

| Antes | Ahora |
|-------|-------|
| `git pull origin main` obligatorio (paso 1/8) | **Opcional**: solo si se pasa `--git-pull` |
| `prisma db push --accept-data-loss` | `node scripts/prisma-safe-deploy.mjs` (protege datos) |
| Sin mención a instalador | Header indica: *"Para instalación nueva use: instalar.bat"* |

**Flujo `deploy.bat` actualizado (7 pasos):**
1. Verificaciones base (node, npm, pm2)
2. **Opcional** Git pull (`deploy.bat --git-pull`)
3. Detener `omni-pos` (libera locks DLL)
4. `npm install` / `npm ci` fallback
5. `prisma generate` → `fix-credit-note-index.mjs` → **`prisma-safe-deploy.mjs`**
6. `db:sanitize-credit` → `npm run build` (verifica artefactos)
7. `pm2 restart/startOrRestart` → `pm2 save` → autoarranque → health check

**Mantenidos:** Diagnósticos P1000/P1001/P1003, reanimación con artefactos previos, logs de error.

---

## 5. Corrección de Cookie de Sesión en LAN — `src/lib/session.ts`

**Problema:** En producción (`NODE_ENV=production`), `secure: true` en la cookie de sesión. Al acceder por HTTP en LAN (`http://IP:9003`), el navegador **no envía la cookie Secure** → login roto.

**Solución implementada:**
```typescript
function isSecureContext(): boolean {
    if (process.env.NODE_ENV !== 'production') return false; // dev: nunca secure
    const forced = process.env.SESSION_COOKIE_SECURE;
    if (forced !== undefined) return forced === 'true'; // override explícito
    return false; // producción HTTP LAN: NO secure por defecto
}
```

**Comportamiento:**
| Entorno | `SESSION_COOKIE_SECURE` | Cookie `Secure` |
|---------|------------------------|-----------------|
| Desarrollo | (cualquiera) | `false` |
| Producción HTTP LAN | no definida | `false` ✓ |
| Producción HTTPS real | `true` | `true` |
| Producción HTTPS real | `false` | `false` |

**Nota:** `localhost`/`127.0.0.1` son contextos seguros en navegadores modernos; la cookie `Secure` **sí funciona** en `http://localhost:9003`. El problema es solo IPs de LAN.

---

## 6. Licencia Demo — Detalles Técnicos

**Claves válidas (genericas):** `DEMO-15D-001` … `DEMO-15D-005` o cualquier clave que empiece por `DEMO` (regex `^DEMO-[0-9A-Z]{2,4}(?:-[0-9A-Z]{2,4})?$`).

**Persistencia en `SystemSettings`:**
- `isActivated: true`
- `licenseStatus: "demo"`
- `licenseStartDate: now`
- `licenseExpirationDate: now + 15 días`
- `isPremium: false`

**Guards que la consumen:**
- `ActivationGuard` → bloquea si `!isActivated`
- `LicenseGuard` → bloquea si `isExpired` (lee `checkLicenseStatus`)
- Header muestra días restantes: `Math.ceil((exp - now) / 86400000)`

**Activación automática al final de `instalar.ps1`:**
- Ejecuta `apply-demo-license.mjs` → verifica con `checkLicenseStatus` (vía API si se desea).
- Resumen final muestra fecha de expiración.

---

## 7. Variables de Entorno (.env)

```env
DATABASE_URL="mysql://user:pass@host:port/dbname"
SESSION_SECRET="base64-32-bytes-aleatorio"
COMMODITY_API_KEY=""
# Opcional para forzar cookie secure en producción HTTPS real:
# SESSION_COOKIE_SECURE="true"
```

**Reglas de codificación password (URL encoding):**
| Char | Encoded |
|------|---------|
| `+`  | `%2B`   |
| `@`  | `%40`   |
| `#`  | `%23`   |
| `:`  | `%3A`   |
| `/`  | `%2F`   |
| `?`  | `%3F`   |
| `&`  | `%26`   |
| `=`  | `%3D`   |

---

## 8. Rutas y Convenciones de Rutas

- **Destino estándar:** `C:\Omni Inventario +` (con espacio y `+`).
- **Todas las rutas en .bat/.ps1/PM2 DEBEN ir entre comillas:** `"C:\Omni Inventario +"`, `"%~dp0"`, `$DestinoBase`.
- **Log PM2:** `C:\Omni Inventario +\logs\out.log`, `error.log`.
- **Log instalación:** `C:\Omni Inventario +\logs\install.log`.

---

## 9. Autoarranque Windows

- Tarea: `omni-pos-Autostart` (creada por `setup-autostart.ps1`).
- Trigger: `AtStartup` (system boot), run level `Highest`, user = usuario que instala.
- Acción: `pm2 resurrect`.
- `instalar.ps1` verifica y crea si no existe.

---

## 10. Comandos de Verificación Post-Instalación

```bat
pm2 list
pm2 logs omni-pos --lines 100
pm2 monit
verify-db.bat
node scripts/verify-db-connection.mjs
curl http://localhost:9003/health
```

**URLs finales:**
- Local: `http://localhost:9003`
- Red: `http://<IP_LOCAL>:9003` (ej. `http://192.168.1.50:9003`)

---

## 11. Dependencias Nuevas Añadidas

| Paquete | Versión | Uso |
|---------|---------|-----|
| `mysql2` | ^3.11.0 | `scripts/ensure-database.mjs` (crear BD sin mysql.exe) |

---

## 12. Checklist de Instalación Limpia

- [ ] Ejecutar `instalar.bat` como Administrador desde origen (USB/carpeta).
- [ ] Opción [1] Instalación completa guiada.
- [ ] Confirmar destino `C:\Omni Inventario +`.
- [ ] Ingresar credenciales MySQL válidas (test TCP + auth).
- [ ] Verificar creación de BD `farmacia` (o nombre elegido).
- [ ] Verificar `prisma-safe-deploy.mjs` OK (33 migraciones aplicadas/adoptadas).
- [ ] Verificar build OK (`dist/index.html`, `dist-server/index.mjs`).
- [ ] Verificar PM2 `omni-pos` online.
- [ ] Verificar health check `http://localhost:9003/health` → `{"ok":true}`.
- [ ] Verificar licencia demo activa (15 días) en resumen final.
- [ ] Probar login local y desde otra PC en LAN.
- [ ] Verificar autoarranque tras reinicio (opcional).

---

## 13. Referencias de Código Clave

| Archivo | Línea | Descripción |
|---------|-------|-------------|
| `instalar.ps1` | 1-600 | Orquestador principal con menú interactivo |
| `instalar.bat` | 1-20 | Lanzador con elevación admin |
| `scripts/apply-demo-license.mjs` | 1-80 | Inserción/actualización licencia demo |
| `scripts/ensure-database.mjs` | 1-70 | Creación BD fallback con mysql2 |
| `scripts/prisma-safe-deploy.mjs` | 540-608 | Sincronización segura producción |
| `deploy.bat` | 1-220 | Actualizador seguro (sin git pull, sin accept-data-loss) |
| `src/lib/session.ts` | 40-60 | `isSecureContext()` para cookie LAN |
| `src/actions/activation.ts` | 66-156 | `activateSystem` (endpoint público demo) |
| `src/lib/license-keys.ts` | 19-96 | Definición claves demo y expiración |
| `prisma/schema.prisma` | 880-943 | Modelo `SystemSettings` con campos licencia |

---

## 14. Changelog

### 2026-12-12 — Corrección `instalar.bat` (Elevación Admin)
**Problema:** Al ejecutar `instalar.bat` como Administrador, la consola se abría y cerraba inmediatamente sin mostrar el menú.
**Causa:** `Start-Process -Verb RunAs` cambiaba el directorio de trabajo a `C:\Windows\System32`; la ruta `%~dp0instalar.ps1` no se resolvía en el proceso elevado.
**Solución:**
1. Guardar rutas absolutas **antes** de elevar: `SCRIPT_DIR=%~dp0`, `PS1_FILE=%SCRIPT_DIR%instalar.ps1`.
2. Validar existencia de `instalar.ps1` antes de elevar.
3. Usar `-WorkingDirectory '%SCRIPT_DIR%'` en `Start-Process` para mantener el directorio correcto.
4. Añadir `pause` en rutas de error (elevación fallida, PS1 no encontrado, error de ejecución).
5. Mostrar directorio origen en logs para diagnóstico.

### 2026-12-12b — CAUSA RAÍZ: cierre instantáneo (LF + errores de parseo PS1)
**Problema:** Aun elevando como Administrador, `instalar.bat` seguía abriéndose y cerrándose al instante sin mostrar el menú.
**Causa raíz (dos problemas reales, verificados con parser):**
1. **`instalar.bat` guardado con saltos de línea LF** (0 CRLF / 56 LF). `cmd.exe` requiere **CRLF**; con LF los bloques `if (...)` y las etiquetas se interpretan mal y la ventana se cierra. Además, `%errorlevel%` dentro de bloques `( )` se expandía al parsear (siempre el valor previo), produciendo ramas incorrectas.
2. **`instalar.ps1` tenía 7 errores de parseo** (PowerShell lo rechazaba y salía de inmediato): variables con `:` interpretadas como *scope* (`$host:$port`, `$user:`, `$driveLetter:`) y cadenas con comillas anidadas frágiles + here-strings mal formadas. Resultado: `powershell -File instalar.ps1` abortaba antes de dibujar el menú.
**Solucióny verificación:**
1. `instalar.bat` reescrito en **ASCII puro + CRLF, sin BOM** (`0 CRLF` → **49 CRLF, 0 LF sueltas**), con `EnableDelayedExpansion` y `!errorlevel!`.
2. Elevación con `-ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File','%PS1_FILE%')` (array, sin `\"` frágiles); `-WorkingDirectory '%SCRIPT_DIR%'`. Comando de elevación validado con `[ScriptBlock]::Create(...)` → **PARSE OK**.
3. `instalar.ps1` corregido: `${host}:${port}`, `${user}:`, `${driveLetter}:`, `${ip}:`, `` ``$db`` `` (backticks SQL), comandos MySQL reconstruidos con **arrays de argumentos** (`& $mysqlExe @args`) en vez de `Invoke-Expression`, `$args`→`$demoArgs`, y `function Write-Error` renombrada a `Write-Err` (evita sombrear el cmdlet). `$ErrorActionPreference="Stop"`→`"Continue"` (se controla por `$LASTEXITCODE`, evita abortos por stderr de comandos nativos). Guardado en **UTF-8 con BOM** para acentos.
4. Verificación con el parser de PowerShell: **PARSE OK (0 errores)**.
5. Prueba de humo real (`echo 0 | powershell -File instalar.ps1`): imprime cabecera, detecta origen, muestra el **menú** y sale con **código 0** sin cerrarse.
6. `[Console]::OutputEncoding = UTF8` + `chcp 65001` para acentos correctos.

---

*Generado automáticamente como parte de la implementación del instalador interactivo autónomo.*
*Fecha: 2026-12-12*