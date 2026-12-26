// GENERADO AUTOMÁTICAMENTE. No editar.
// Wrappers de transporte para el módulo 'historical-sales-import' (llaman a la API).
import { callAction } from '../api-client';

// Tipos copiados del action original (para no arrastrar código server al bundle).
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

export async function dryRunHistoricalSalesImport(...args: any[]): Promise<any> {
  return callAction('historical-sales-import', 'dryRunHistoricalSalesImport', args);
}

export async function commitHistoricalSalesImport(...args: any[]): Promise<any> {
  return callAction('historical-sales-import', 'commitHistoricalSalesImport', args);
}
