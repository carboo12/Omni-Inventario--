// ensure-database.mjs — Crea la base de datos MySQL si no existe (fallback sin mysql.exe)
// Uso: node scripts/ensure-database.mjs
// Requiere DATABASE_URL en .env o process.env

import { createConnection } from 'mysql2/promise';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');

async function loadEnv() {
  const fs = await import('node:fs/promises');
  const envPath = resolve(root, '.env');
  try {
    const src = await fs.readFile(envPath, 'utf8');
    const lines = src.split('\n');
    for (const line of lines) {
      const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.+)$/);
      if (m) {
        let val = m[2].trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }
        process.env[m[1]] = val;
      }
    }
  } catch {
    console.warn('[ensure-database] No se pudo leer .env, usando process.env existente');
  }
}

function parseDatabaseUrl(url) {
  // mysql://user:pass@host:port/dbname
  const match = url.match(/^mysql:\/\/([^:]+):([^@]+)@([^:]+):(\d+)\/(.+)$/);
  if (!match) throw new Error('DATABASE_URL formato inválido');
  return {
    user: match[1],
    password: decodeURIComponent(match[2]),
    host: match[3],
    port: parseInt(match[4], 10),
    database: match[5],
  };
}

async function main() {
  await loadEnv();
  
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) {
    console.error('[ERROR] DATABASE_URL no configurada');
    process.exit(1);
  }

  const cfg = parseDatabaseUrl(dbUrl);
  console.log(`[ensure-database] Conectando a ${cfg.host}:${cfg.port} como ${cfg.user}...`);

  let connection;
  try {
    // Conectar SIN base de datos para poder crearla
    connection = await createConnection({
      host: cfg.host,
      port: cfg.port,
      user: cfg.user,
      password: cfg.password,
      connectTimeout: 10000,
    });
    console.log('[ensure-database] Conexión a MySQL OK.');

    // Crear base de datos
    const sql = `CREATE DATABASE IF NOT EXISTS \`${cfg.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`;
    await connection.query(sql);
    console.log(`[ensure-database] Base de datos '${cfg.database}' creada/verificada.`);

    await connection.end();
    process.exit(0);
  } catch (error) {
    console.error('[ensure-database] ERROR:', error.message || error);
    if (connection) await connection.end().catch(() => {});
    process.exit(1);
  }
}

main();
