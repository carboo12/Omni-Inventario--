'use server';

import { createHash } from 'node:crypto';
import { generateUUID } from '@/lib/uuid';
import db from '../db';
import { revalidatePath } from 'next/cache';
import { verifySession } from '../session';
import { recordAudit } from './audit';
import { isCreditPayment } from '../payment-method';
import { getBulkPresentationOptions } from '../presentations';
import { getEffectiveCreditDays, computeCreditDueDate } from '../credit-days';

export interface HistoricalSaleImportRow {
    rowNumber?: number;
    saleDate: string | number;
    barcode?: string;
    productName?: string;
    quantity: number | string;
    unitPrice: number | string;
    presentation?: string;
    presentationFactor?: number | string;
    unitCost?: number | string;
    paymentMethod?: string;
    customerName?: string;
    customerDocument?: string;
    externalInvoiceNumber?: string;
}

export interface HistoricalSaleImportRowResult {
    rowNumber: number;
    status: 'ok' | 'error' | 'duplicate';
    productId?: string;
    productName?: string;
    externalInvoiceNumber?: string | null;
    errors?: string[];
    warnings?: string[];
}

export interface HistoricalSaleImportSummary {
    totalRows: number;
    validRows: number;
    invalidRows: number;
    duplicateRows: number;
    invoiceCount: number;
    totalUnits: number;
    totalAmount: number;
    totalCost: number;
    creditTotal: number;
    dateFrom: string | null;
    dateTo: string | null;
}

export interface HistoricalSaleImportInvoicePreview {
    externalInvoiceNumber: string | null;
    date: string;
    paymentMethod: string;
    customerName: string | null;
    totalAmount: number;
    itemCount: number;
}

export interface HistoricalSaleImportResultData {
    batchId?: string | null;
    summary: HistoricalSaleImportSummary;
    rows: HistoricalSaleImportRowResult[];
    invoices: HistoricalSaleImportInvoicePreview[];
    createdInvoices?: number;
    createdMovements?: number;
    skippedDuplicateInvoices?: number;
}

export interface HistoricalSaleImportResponse {
    success: boolean;
    dryRun?: boolean;
    error?: string;
    data?: HistoricalSaleImportResultData;
}

interface PreparedRow {
    rowNumber: number;
    saleDate: Date;
    dateKey: string;
    product: any;
    variant: any | null;
    productName: string;
    quantity: number;
    unitPrice: number;
    totalPrice: number;
    unitCost: number;
    presentationName: string | null;
    presentationFactor: number;
    baseUnit: string | null;
    bulkUnit: string | null;
    paymentMethod: string;
    credit: boolean;
    customer: any | null;
    externalInvoiceNumber: string | null;
    warnings: string[];
}

interface PreparedGroup {
    hash: string;
    externalInvoiceNumber: string | null;
    dateKey: string;
    saleDate: Date;
    paymentMethod: string;
    credit: boolean;
    customer: any | null;
    rows: PreparedRow[];
}

interface PreparedImport {
    summary: HistoricalSaleImportSummary;
    rowResults: HistoricalSaleImportRowResult[];
    invoices: HistoricalSaleImportInvoicePreview[];
    groups: PreparedGroup[];
    skippedDuplicateInvoices: number;
    defaultCreditDays: number | null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function canImportHistoricalSales(role: string | undefined): boolean {
    return role === 'admin' || role === 'master-admin';
}

function normalizeText(value: unknown): string {
    return String(value ?? '')
        .trim()
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
}

function parseNumber(value: unknown): number {
    if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
    if (value === null || value === undefined) return NaN;
    const raw = String(value).trim();
    if (!raw) return NaN;
    const s = raw.replace(/[^\d.,-]/g, '');
    if (!s || s === '-' || s === '.' || s === ',') return NaN;
    const lastComma = s.lastIndexOf(',');
    const lastDot = s.lastIndexOf('.');
    if (lastComma > -1 && lastDot > -1) {
        if (lastComma > lastDot) return Number(s.replace(/\./g, '').replace(',', '.'));
        return Number(s.replace(/,/g, ''));
    }
    if (lastComma > -1) {
        const parts = s.split(',');
        if (parts.length === 2 && parts[1].length <= 2) return Number(s.replace(',', '.'));
        return Number(s.replace(/,/g, ''));
    }
    return Number(s);
}

function dateFromParts(year: number, month: number, day: number): Date | null {
    if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
    if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
    const date = new Date(year, month - 1, day, 12, 0, 0, 0);
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
    return date;
}

function parseSaleDate(value: unknown): Date | null {
    if (value instanceof Date && Number.isFinite(value.getTime())) {
        return dateFromParts(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate());
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
        const ms = Math.round((value - 25569) * 86400000);
        const d = new Date(ms);
        return dateFromParts(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
    }
    const raw = String(value ?? '').trim();
    if (!raw) return null;
    const iso = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s].*)?$/);
    if (iso) return dateFromParts(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    const dmy = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
    if (dmy) return dateFromParts(Number(dmy[3]), Number(dmy[2]), Number(dmy[1]));
    const parsed = new Date(raw);
    if (Number.isFinite(parsed.getTime())) {
        return dateFromParts(parsed.getUTCFullYear(), parsed.getUTCMonth() + 1, parsed.getUTCDate());
    }
    return null;
}

function dateKey(date: Date): string {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function buildProductMaps(products: any[]) {
    const productById = new Map<string, any>();
    const productByName = new Map<string, any>();
    const productByBarcode = new Map<string, any>();
    const variantByBarcode = new Map<string, { product: any; variant: any }>();
    const variantByName = new Map<string, { product: any; variant: any }>();

    for (const product of products) {
        productById.set(product.id, product);
        productByName.set(normalizeText(product.name), product);
        if (product.barcode) productByBarcode.set(String(product.barcode).trim(), product);
        for (const variant of product.productVariant || []) {
            const sizeName = variant.size?.name || 'N/A';
            const colorName = variant.color?.name || 'N/A';
            const entry = { product, variant };
            if (variant.barcode) variantByBarcode.set(String(variant.barcode).trim(), entry);
            variantByName.set(normalizeText(`${product.name} - ${sizeName} - ${colorName}`), entry);
        }
    }

    return { productById, productByName, productByBarcode, variantByBarcode, variantByName };
}

function resolveProduct(row: HistoricalSaleImportRow, maps: ReturnType<typeof buildProductMaps>) {
    const barcode = String(row.barcode ?? '').trim();
    if (barcode) {
        const variantEntry = maps.variantByBarcode.get(barcode);
        if (variantEntry) return { product: variantEntry.product, variant: variantEntry.variant };
        const product = maps.productByBarcode.get(barcode);
        if (product) return { product, variant: null };
    }

    const name = normalizeText(row.productName);
    if (name) {
        const variantEntry = maps.variantByName.get(name);
        if (variantEntry) return { product: variantEntry.product, variant: variantEntry.variant };
        const product = maps.productByName.get(name);
        if (product) {
            if (product.hasVariants) {
                return { error: 'El producto tiene variantes; indique Codigo_Barras.' };
            }
            return { product, variant: null };
        }
    }

    return { error: 'Producto no encontrado.' };
}

function resolvePresentation(row: HistoricalSaleImportRow, product: any) {
    const explicitFactor = parseNumber(row.presentationFactor);
    const presentation = String(row.presentation ?? '').trim();
    if (Number.isFinite(explicitFactor) && explicitFactor > 0) {
        return { factor: explicitFactor, name: presentation || null };
    }
    if (!presentation) return { factor: 1, name: null };

    const key = normalizeText(presentation);
    if (['unidad', 'unit', 'base', 'u'].includes(key)) {
        return { factor: 1, name: null };
    }
    const options = getBulkPresentationOptions(product);
    const match = options.find((o) => normalizeText(o.key) === key || normalizeText(o.name) === key);
    if (match) return { factor: match.factor, name: match.name };

    return { error: `Presentación "${presentation}" no encontrada para el producto.` };
}

function resolveCustomer(row: HistoricalSaleImportRow, customers: any[]) {
    const document = String(row.customerDocument ?? '').trim().toLowerCase();
    const name = normalizeText(row.customerName);
    if (document) {
        const byDoc = customers.find((c) => String(c.documentId ?? '').trim().toLowerCase() === document);
        if (byDoc) return byDoc;
    }
    if (name) {
        const byId = customers.find((c) => normalizeText(c.id) === name);
        if (byId) return byId;
        const byName = customers.find((c) => normalizeText(c.fullName) === name);
        if (byName) return byName;
    }
    return null;
}

function computeInvoiceHash(group: Omit<PreparedGroup, 'hash'>): string {
    const items = group.rows
        .map((r) => [
            r.product.id,
            r.variant?.id || '',
            r.quantity,
            round2(r.unitPrice),
            r.presentationFactor,
            round2(r.unitCost),
        ].join(':'))
        .sort();
    const canonical = JSON.stringify({
        ext: group.externalInvoiceNumber || null,
        row: group.externalInvoiceNumber ? null : group.rows[0]?.rowNumber ?? null,
        date: group.dateKey,
        paymentMethod: normalizeText(group.paymentMethod),
        customerId: group.customer?.id || null,
        items,
    });
    return createHash('sha256').update(canonical).digest('hex');
}

async function prepareImport(rows: HistoricalSaleImportRow[]): Promise<PreparedImport> {
    const [products, customers, settings] = await Promise.all([
        db.product.findMany({
            include: {
                productVariant: {
                    include: { size: true, color: true },
                },
            },
        }),
        db.customer.findMany({
            select: { id: true, fullName: true, documentId: true, creditDays: true, hasCredit: true },
        }),
        db.systemSettings.findFirst({ select: { defaultCreditDays: true } }),
    ]);

    const maps = buildProductMaps(products);
    const rowResults = new Map<number, HistoricalSaleImportRowResult>();
    const preparedRows: PreparedRow[] = [];
    const todayLimit = Date.now() + 86400000;

    rows.forEach((row, index) => {
        const rowNumber = Number.isFinite(Number(row.rowNumber)) && Number(row.rowNumber) > 0 ? Number(row.rowNumber) : index + 1;
        const errors: string[] = [];
        const warnings: string[] = [];

        const saleDate = parseSaleDate(row.saleDate);
        if (!saleDate) {
            errors.push('Fecha_Venta inválida.');
        } else if (saleDate.getTime() > todayLimit) {
            errors.push('Fecha_Venta no puede ser futura.');
        }

        const quantityNum = parseNumber(row.quantity);
        if (!Number.isFinite(quantityNum) || quantityNum <= 0) {
            errors.push('Cantidad debe ser mayor a 0.');
        } else if (!Number.isInteger(quantityNum)) {
            errors.push('Cantidad debe ser un número entero.');
        }

        const unitPrice = parseNumber(row.unitPrice);
        if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
            errors.push('Precio_Unitario debe ser mayor a 0.');
        }

        const productResult = resolveProduct(row, maps);
        let product: any = null;
        let variant: any = null;
        if ('error' in productResult) {
            errors.push(productResult.error || 'Producto no encontrado.');
        } else {
            product = productResult.product;
            variant = productResult.variant;
        }

        let presentationFactor = 1;
        let presentationName: string | null = null;
        if (product) {
            const presentationResult = resolvePresentation(row, product);
            if ('error' in presentationResult) {
                errors.push(presentationResult.error || 'Presentación inválida.');
            } else {
                presentationFactor = presentationResult.factor;
                presentationName = presentationResult.name;
            }
        }

        const explicitCost = parseNumber(row.unitCost);
        const hasExplicitCost = row.unitCost !== undefined && row.unitCost !== null && String(row.unitCost).trim() !== '';
        if (hasExplicitCost && (!Number.isFinite(explicitCost) || explicitCost < 0)) {
            errors.push('Costo_Unitario debe ser un número mayor o igual a 0.');
        }

        const paymentMethod = String(row.paymentMethod ?? '').trim() || 'Efectivo';
        const credit = isCreditPayment(paymentMethod);
        const customer = resolveCustomer(row, customers);
        if (credit && !customer) {
            errors.push('Las ventas al crédito requieren un cliente existente (Cliente o Documento_Cliente).');
        } else if (credit && customer && !customer.hasCredit) {
            errors.push('El cliente no tiene habilitado el crédito.');
        } else if (!credit && (row.customerName || row.customerDocument) && !customer) {
            warnings.push('Cliente no encontrado; la factura se importará como Cliente General.');
        }

        const externalInvoiceNumber = String(row.externalInvoiceNumber ?? '').trim() || null;

        if (errors.length > 0 || !product || !saleDate) {
            rowResults.set(rowNumber, {
                rowNumber,
                status: 'error',
                productId: product?.id,
                productName: variant
                    ? `${product.name} - ${variant.size?.name || 'N/A'} - ${variant.color?.name || 'N/A'}`
                    : product?.name,
                externalInvoiceNumber,
                errors,
                warnings: warnings.length ? warnings : undefined,
            });
            return;
        }

        const baseCost = Number(variant?.cost ?? product.costPriceNIO ?? 0) || 0;
        const unitCost = hasExplicitCost ? Math.max(0, explicitCost) : baseCost * presentationFactor;
        const productName = variant
            ? `${product.name} - ${variant.size?.name || 'N/A'} - ${variant.color?.name || 'N/A'}`
            : product.name;
        const totalPrice = round2(quantityNum * unitPrice);

        preparedRows.push({
            rowNumber,
            saleDate,
            dateKey: dateKey(saleDate),
            product,
            variant,
            productName,
            quantity: quantityNum,
            unitPrice: round2(unitPrice),
            totalPrice,
            unitCost: round2(unitCost),
            presentationName,
            presentationFactor,
            baseUnit: product.baseUnit || null,
            bulkUnit: product.bulkUnit || null,
            paymentMethod,
            credit,
            customer: customer || null,
            externalInvoiceNumber,
            warnings,
        });

        rowResults.set(rowNumber, {
            rowNumber,
            status: 'ok',
            productId: product.id,
            productName,
            externalInvoiceNumber,
            warnings: warnings.length ? warnings : undefined,
        });
    });

    const grouped = new Map<string, PreparedRow[]>();
    for (const row of preparedRows) {
        const key = row.externalInvoiceNumber
            ? `EXT:${row.externalInvoiceNumber}`
            : `ROW:${row.rowNumber}`;
        const list = grouped.get(key) || [];
        list.push(row);
        grouped.set(key, list);
    }

    const candidateGroups: PreparedGroup[] = [];
    for (const list of grouped.values()) {
        const first = list[0];
        const expectedPayment = normalizeText(first.paymentMethod);
        const expectedCustomer = first.customer?.id || null;
        const conflicts: string[] = [];

        if (list.some((r) => r.dateKey !== first.dateKey)) conflicts.push('Todas las filas de una misma factura deben tener la misma Fecha_Venta.');
        if (list.some((r) => normalizeText(r.paymentMethod) !== expectedPayment)) conflicts.push('Todas las filas de una misma factura deben tener el mismo Metodo_Pago.');
        if (list.some((r) => (r.customer?.id || null) !== expectedCustomer)) conflicts.push('Todas las filas de una misma factura deben tener el mismo Cliente.');

        if (conflicts.length > 0) {
            for (const r of list) {
                const current = rowResults.get(r.rowNumber);
                if (current) {
                    current.status = 'error';
                    current.errors = [...(current.errors || []), ...conflicts];
                }
            }
            continue;
        }

        const groupBase = {
            externalInvoiceNumber: first.externalInvoiceNumber,
            dateKey: first.dateKey,
            saleDate: first.saleDate,
            paymentMethod: first.paymentMethod,
            credit: first.credit,
            customer: first.customer,
            rows: [...list].sort((a, b) => a.rowNumber - b.rowNumber),
        };
        candidateGroups.push({ ...groupBase, hash: computeInvoiceHash(groupBase) });
    }

    const existingHashes = new Set<string>();
    if (candidateGroups.length > 0) {
        const existing = await db.salesInvoice.findMany({
            where: { historicalRowHash: { in: candidateGroups.map((g) => g.hash) } },
            select: { historicalRowHash: true },
        });
        for (const row of existing) {
            if (row.historicalRowHash) existingHashes.add(row.historicalRowHash);
        }
    }

    const seenHashes = new Set<string>();
    const validGroups: PreparedGroup[] = [];
    let skippedDuplicateInvoices = 0;

    for (const group of candidateGroups) {
        if (existingHashes.has(group.hash) || seenHashes.has(group.hash)) {
            skippedDuplicateInvoices += 1;
            for (const r of group.rows) {
                const current = rowResults.get(r.rowNumber);
                if (current) {
                    current.status = 'duplicate';
                    current.errors = ['Esta factura ya fue importada previamente.'];
                }
            }
            continue;
        }
        seenHashes.add(group.hash);
        validGroups.push(group);
    }

    const validRowNumbers = new Set<number>();
    for (const group of validGroups) {
        for (const r of group.rows) validRowNumbers.add(r.rowNumber);
    }

    const results = Array.from(rowResults.values()).sort((a, b) => a.rowNumber - b.rowNumber);
    const validRows = results.filter((r) => r.status === 'ok').length;
    const invalidRows = results.filter((r) => r.status === 'error').length;
    const duplicateRows = results.filter((r) => r.status === 'duplicate').length;

    const allValidRows = validGroups.flatMap((g) => g.rows);
    const totalAmount = round2(allValidRows.reduce((s, r) => s + r.totalPrice, 0));
    const totalCost = round2(allValidRows.reduce((s, r) => s + r.unitCost * r.quantity, 0));
    const creditTotal = round2(allValidRows.filter((r) => r.credit).reduce((s, r) => s + r.totalPrice, 0));
    const totalUnits = round2(allValidRows.reduce((s, r) => s + r.quantity, 0));
    const dates = allValidRows.map((r) => r.saleDate.getTime());

    const summary: HistoricalSaleImportSummary = {
        totalRows: rows.length,
        validRows,
        invalidRows,
        duplicateRows,
        invoiceCount: validGroups.length,
        totalUnits,
        totalAmount,
        totalCost,
        creditTotal,
        dateFrom: dates.length ? new Date(Math.min(...dates)).toISOString() : null,
        dateTo: dates.length ? new Date(Math.max(...dates)).toISOString() : null,
    };

    const invoices: HistoricalSaleImportInvoicePreview[] = validGroups.map((g) => ({
        externalInvoiceNumber: g.externalInvoiceNumber,
        date: g.saleDate.toISOString(),
        paymentMethod: g.paymentMethod,
        customerName: g.customer?.fullName || null,
        totalAmount: round2(g.rows.reduce((s, r) => s + r.totalPrice, 0)),
        itemCount: g.rows.length,
    }));

    return {
        summary,
        rowResults: results,
        invoices,
        groups: validGroups,
        skippedDuplicateInvoices,
        defaultCreditDays: settings?.defaultCreditDays ?? null,
    };
}

export async function dryRunHistoricalSalesImport(
    rows: HistoricalSaleImportRow[],
    fileName?: string
): Promise<HistoricalSaleImportResponse> {
    const session = await verifySession();
    if (!session || !canImportHistoricalSales(session.role)) return { success: false, error: 'No autorizado.' };
    if (!Array.isArray(rows) || rows.length === 0) {
        return { success: false, error: 'El archivo no contiene filas para importar.' };
    }

    try {
        const prepared = await prepareImport(rows);
        return {
            success: true,
            dryRun: true,
            data: {
                summary: prepared.summary,
                rows: prepared.rowResults,
                invoices: prepared.invoices,
                skippedDuplicateInvoices: prepared.skippedDuplicateInvoices,
            },
        };
    } catch (error) {
        console.error('Error validating historical sales import:', error);
        return {
            success: false,
            error: error instanceof Error ? error.message : 'No se pudo validar la importación.',
        };
    }
}

export async function commitHistoricalSalesImport(
    rows: HistoricalSaleImportRow[],
    fileName?: string
): Promise<HistoricalSaleImportResponse> {
    const session = await verifySession();
    if (!session || !canImportHistoricalSales(session.role)) return { success: false, error: 'No autorizado.' };
    if (!Array.isArray(rows) || rows.length === 0) {
        return { success: false, error: 'El archivo no contiene filas para importar.' };
    }

    try {
        const prepared = await prepareImport(rows);
        const baseData = {
            summary: prepared.summary,
            rows: prepared.rowResults,
            invoices: prepared.invoices,
            skippedDuplicateInvoices: prepared.skippedDuplicateInvoices,
        };

        if (prepared.summary.invalidRows > 0) {
            return {
                success: false,
                error: `La importación tiene ${prepared.summary.invalidRows} fila(s) con errores. Corrija el archivo y vuelva a intentarlo.`,
                data: baseData,
            };
        }

        if (prepared.groups.length === 0) {
            return {
                success: true,
                dryRun: false,
                data: {
                    ...baseData,
                    batchId: null,
                    createdInvoices: 0,
                    createdMovements: 0,
                },
            };
        }

        const actor = await db.user.findUnique({ where: { id: session.userId }, select: { name: true } });
        const actorName = actor?.name || 'Usuario';

        const inventoryItems = await db.inventoryItem.findMany({
            select: { productId: true, inventoryType: true, quantity: true },
        });
        const stockByProduct = new Map<string, number>();
        for (const item of inventoryItems) {
            const key = `${item.productId}::${item.inventoryType}`;
            stockByProduct.set(key, (stockByProduct.get(key) || 0) + Number(item.quantity || 0));
        }

        const batchId = generateUUID();
        const syntheticSessionId = generateUUID();
        const nowIso = new Date().toISOString();

        let createdMovements = 0;
        let createdRows = 0;

        await db.$transaction(async (tx) => {
            await tx.cashRegisterSession.create({
                data: {
                    id: syntheticSessionId,
                    cashierId: session.userId,
                    cashierName: `Importación histórica - ${actorName}`,
                    openingTime: nowIso,
                    closingTime: nowIso,
                    initialAmount: 0,
                    finalAmount: 0,
                    totalSales: 0,
                    salesCash: 0,
                    salesCard: 0,
                    salesUSD: 0,
                    actualCash: 0,
                    actualUSD: 0,
                    difference: 0,
                    differenceUSD: 0,
                    status: 'closed',
                    isHistoricalImport: true,
                    totalReturns: 0,
                    salesServices: 0,
                    salesAbonos: 0,
                    salesAbonosCard: 0,
                    salesCredit: 0,
                    initialAmountUSD: 0,
                } as any,
            });

            for (const group of prepared.groups) {
                const invoiceId = generateUUID();
                const totalAmount = round2(group.rows.reduce((s, r) => s + r.totalPrice, 0));
                const effectiveDays = getEffectiveCreditDays(group.customer, {
                    defaultCreditDays: prepared.defaultCreditDays,
                });
                const dueDate = group.credit ? computeCreditDueDate(group.saleDate, effectiveDays) : null;

                await tx.salesInvoice.create({
                    data: {
                        id: invoiceId,
                        date: group.saleDate,
                        totalAmount,
                        subtotal: totalAmount,
                        tax: 0,
                        pendingBalance: group.credit ? totalAmount : 0,
                        paymentMethod: group.paymentMethod,
                        status: 'COMPLETED',
                        sessionId: syntheticSessionId,
                        userId: session.userId,
                        customerId: group.customer?.id || null,
                        isHistoricalImport: true,
                        importBatchId: batchId,
                        externalInvoiceNumber: group.externalInvoiceNumber,
                        historicalRowHash: group.hash,
                        deliveryType: 'COUNTER',
                        deliveryStatus: 'DELIVERED',
                        isPaid: !group.credit,
                        dueDate,
                        inventoryType: group.rows[0].product.inventoryType,
                        routeStatus: null,
                        salesInvoiceItem: {
                            create: group.rows.map((r) => ({
                                id: generateUUID(),
                                productId: r.product.id,
                                productName: r.productName,
                                quantity: r.quantity,
                                unitPrice: r.unitPrice,
                                totalPrice: r.totalPrice,
                                unitCost: r.unitCost,
                                variantId: r.variant?.id || null,
                                priceLevel: 1,
                                presentationName: r.presentationName,
                                presentationFactor: r.presentationFactor,
                                baseUnit: r.baseUnit,
                                bulkUnit: r.bulkUnit,
                                isEncargo: false,
                            })),
                        },
                    } as any,
                });

                if (group.credit && group.customer) {
                    await tx.customer.update({
                        where: { id: group.customer.id },
                        data: { currentBalance: { increment: totalAmount } },
                    });
                }

                for (const r of group.rows) {
                    const stockKey = `${r.product.id}::${r.product.inventoryType}`;
                    const currentStock = r.variant
                        ? Number(r.variant.stock || 0)
                        : Number(stockByProduct.get(stockKey) || 0);
                    const baseUnits = round2(r.quantity * r.presentationFactor);

                    await tx.inventoryMovement.create({
                        data: {
                            id: generateUUID(),
                            timestamp: group.saleDate.toISOString(),
                            productName: r.productName,
                            movementType: 'Salida',
                            movementId: `HIST-${group.externalInvoiceNumber || invoiceId.slice(0, 8)}`,
                            quantityChange: -baseUnits,
                            previousQuantity: currentStock,
                            newQuantity: currentStock,
                            userId: session.userId,
                            inventoryType: r.product.inventoryType,
                            productId: r.product.id,
                            isHistoricalImport: true,
                            affectsStock: false,
                            importBatchId: batchId,
                        } as any,
                    });
                    createdMovements += 1;
                }

                createdRows += group.rows.length;
            }

            await tx.importHistory.create({
                data: {
                    id: batchId,
                    fileName: fileName || 'ventas_historicas.xlsx',
                    importedBy: session.userId,
                    mode: 'historical',
                    kind: 'HISTORICAL_SALES',
                    totalRows: rows.length,
                    successfulRows: createdRows,
                    failedRows: 0,
                    productsCreated: 0,
                    productsUpdated: 0,
                    inventoryItemsCreated: 0,
                    errors: null,
                    summary: JSON.stringify({
                        ...prepared.summary,
                        batchId,
                        createdInvoices: prepared.groups.length,
                        createdMovements,
                        skippedDuplicateInvoices: prepared.skippedDuplicateInvoices,
                        fileName: fileName || 'ventas_historicas.xlsx',
                        importedAt: nowIso,
                    }),
                } as any,
            });
        });

        try {
            await recordAudit({
                userId: session.userId,
                userName: actorName,
                action: 'CREATE',
                entity: 'HistoricalSalesImport',
                entityId: batchId,
                description: `Importó ${prepared.groups.length} factura(s) histórica(s) por C$${prepared.summary.totalAmount.toFixed(2)}`,
                metadata: {
                    batchId,
                    fileName: fileName || 'ventas_historicas.xlsx',
                    invoices: prepared.groups.length,
                    rows: createdRows,
                    totalAmount: prepared.summary.totalAmount,
                    movements: createdMovements,
                },
            });
        } catch (auditError) {
            console.error('Error recording historical sales import audit:', auditError);
        }

        revalidatePath('/reports');
        revalidatePath('/kardex');
        revalidatePath('/inventory/import-history');
        revalidatePath('/dashboard');

        return {
            success: true,
            dryRun: false,
            data: {
                ...baseData,
                batchId,
                createdInvoices: prepared.groups.length,
                createdMovements,
            },
        };
    } catch (error) {
        console.error('Error committing historical sales import:', error);
        return {
            success: false,
            error: error instanceof Error ? error.message : 'No se pudo completar la importación.',
        };
    }
}
