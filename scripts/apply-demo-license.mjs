// apply-demo-license.mjs — Activa licencia demo de 15 días en SystemSettings
// Uso: node scripts/apply-demo-license.mjs [--force]
//   --force  Sobrescribe licencia existente aunque sea pagada (default: no degrada)

import { PrismaClient } from '@prisma/client';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');

const force = process.argv.includes('--force');

async function loadEnv() {
  const envPath = resolve(root, '.env');
  try {
    const src = await import('node:fs/promises').then(m => m.readFile(envPath, 'utf8'));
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
    console.warn('[apply-demo-license] No se pudo leer .env, usando process.env existente');
  }
}

async function main() {
  await loadEnv();
  
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) {
    console.error('[ERROR] DATABASE_URL no configurada en .env');
    process.exit(1);
  }

  const prisma = new PrismaClient({
    datasources: { db: { url: dbUrl } },
    log: ['error'],
  });

  try {
    const now = new Date();
    const expirationDate = new Date(now.getTime() + 15 * 24 * 60 * 60 * 1000); // 15 días
    
    // Buscar settings existente
    let settings = await prisma.systemSettings.findFirst();
    
    if (settings) {
      const currentStatus = settings.licenseStatus || 'unregistered';
      const isPaidLicense = currentStatus === 'registered' && settings.licenseExpirationDate && new Date(settings.licenseExpirationDate) > now;
      
      if (isPaidLicense && !force) {
        console.log('[INFO] Licencia pagada activa detectada. No se degrada a demo.');
        console.log(`       Estado actual: ${currentStatus}, Expira: ${settings.licenseExpirationDate}`);
        console.log('       Use --force para sobrescribir.');
        return;
      }
      
      if (currentStatus === 'demo' && settings.licenseExpirationDate && new Date(settings.licenseExpirationDate) > now) {
        console.log('[INFO] Licencia demo ya activa y vigente.');
        console.log(`       Expira: ${settings.licenseExpirationDate}`);
        return;
      }
      
      // Actualizar existente
      settings = await prisma.systemSettings.update({
        where: { id: settings.id },
        data: {
          isActivated: true,
          licenseStartDate: now,
          licenseExpirationDate: expirationDate,
          licenseStatus: 'demo',
          isPremium: false,
          updatedAt: now,
        },
      });
      console.log('[OK] Licencia demo ACTUALIZADA en SystemSettings existente.');
    } else {
      // Crear nueva fila con defaults
      settings = await prisma.systemSettings.create({
        data: {
          id: randomUUID(),
          updatedAt: now,
          isActivated: true,
          licenseStartDate: now,
          licenseExpirationDate: expirationDate,
          licenseStatus: 'demo',
          isPremium: false,
          pharmacyName: 'Omni Inventario +',
          currency: 'NIO',
          businessMode: 'PHARMACY',
          taxRate: 0.15,
          applyTax: true,
          workflow: 'dispatcher-cashier',
          exchangeRate: '36.5',
          allowCash: true,
          blockInsufficientCash: true,
          allowCard: true,
          troyOunceGrams: 31.1035,
          jewelryLocationMode: 'HOME',
          enableKitchenPrinter: true,
          enableMultiCurrency: true,
          enableAccountsPayable: true,
          enablePettyCashExpenses: true,
          enableDeliveryRoute: true,
        },
      });
      console.log('[OK] Licencia demo CREADA en nueva fila SystemSettings.');
    }
    
    console.log(`       Inicio: ${now.toISOString()}`);
    console.log(`       Expira: ${expirationDate.toISOString()} (15 días)`);
    console.log(`       Estado: demo`);
    console.log(`       pharmacyName: ${settings.pharmacyName}`);
    
  } catch (error) {
    console.error('[ERROR] Fallo al aplicar licencia demo:', error.message || error);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

main();
