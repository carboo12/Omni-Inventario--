"use client";

import { useCallback, useRef, useState } from "react";
import * as XLSX from "xlsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { AlertCircle, CheckCircle2, Download, FileSpreadsheet, Loader2, Upload } from "lucide-react";
import {
  dryRunHistoricalSalesImport,
  commitHistoricalSalesImport,
} from "@/lib/actions-client/historical-sales-import";
import type {
  HistoricalSaleImportRow,
  HistoricalSaleImportRowResult,
  HistoricalSaleImportSummary,
} from "@/lib/actions-client/historical-sales-import";

interface ImportHistoricalSalesDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onImported?: () => void;
}

interface PreviewState {
  summary: HistoricalSaleImportSummary;
  rows: HistoricalSaleImportRowResult[];
  invoices: Array<{
    externalInvoiceNumber: string | null;
    date: string;
    paymentMethod: string;
    customerName: string | null;
    totalAmount: number;
    itemCount: number;
  }>;
  skippedDuplicateInvoices: number;
}

const HEADER_ALIASES: Record<string, keyof HistoricalSaleImportRow | "rowNumber"> = {
  fecha_venta: "saleDate",
  fecha: "saleDate",
  date: "saleDate",
  sale_date: "saleDate",
  codigo_barras: "barcode",
  codigo: "barcode",
  barcode: "barcode",
  nombre_producto: "productName",
  producto: "productName",
  product_name: "productName",
  cantidad: "quantity",
  quantity: "quantity",
  precio_unitario: "unitPrice",
  precio: "unitPrice",
  unit_price: "unitPrice",
  presentacion: "presentation",
  presentation: "presentation",
  factor_presentacion: "presentationFactor",
  factor: "presentationFactor",
  presentation_factor: "presentationFactor",
  costo_unitario: "unitCost",
  costo: "unitCost",
  unit_cost: "unitCost",
  metodo_pago: "paymentMethod",
  metodo_de_pago: "paymentMethod",
  pago: "paymentMethod",
  payment_method: "paymentMethod",
  cliente: "customerName",
  customer_name: "customerName",
  documento_cliente: "customerDocument",
  documento: "customerDocument",
  cliente_documento: "customerDocument",
  customer_document: "customerDocument",
  factura_externa: "externalInvoiceNumber",
  numero_factura: "externalInvoiceNumber",
  no_factura: "externalInvoiceNumber",
  factura: "externalInvoiceNumber",
  external_invoice_number: "externalInvoiceNumber",
};

const TEMPLATE_HEADERS = [
  "Fecha_Venta",
  "Codigo_Barras",
  "Nombre_Producto",
  "Cantidad",
  "Precio_Unitario",
  "Presentacion",
  "Factor_Presentacion",
  "Costo_Unitario",
  "Metodo_Pago",
  "Cliente",
  "Documento_Cliente",
  "Factura_Externa",
];

function normalizeHeader(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, "_");
}

function dateCell(value: unknown): string | number {
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    const y = value.getUTCFullYear();
    const m = String(value.getUTCMonth() + 1).padStart(2, "0");
    const d = String(value.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  return value as string | number;
}

function cleanString(value: unknown): string | undefined {
  const s = String(value ?? "").trim();
  return s || undefined;
}

function downloadTemplate() {
  const instructions = [
    ["Plantilla de importación de ventas históricas"],
    [""],
    ["Pestaña obligatoria: Ventas_Historicas"],
    ["Columnas obligatorias: Fecha_Venta, Cantidad, Precio_Unitario y Codigo_Barras o Nombre_Producto."],
    ["Fecha_Venta: use formato AAAA-MM-DD (ej. 2025-01-31) o DD/MM/AAAA."],
    ["Cantidad: número entero mayor a 0 (unidades vendidas de la presentación)."],
    ["Precio_Unitario: precio final por unidad vendida."],
    ["Metodo_Pago: opcional. Ejemplos: Efectivo, Tarjeta, Transferencia, Credito. Si se omite se usa Efectivo."],
    ["Cliente / Documento_Cliente: obligatorio para Metodo_Pago = Credito. El cliente debe existir."],
    ["Presentacion / Factor_Presentacion: opcionales. Si la venta fue por caja, ristra, etc. indique el nombre o factor."],
    ["Costo_Unitario: opcional. Si se omite se toma el costo actual del producto multiplicado por el factor."],
    ["Factura_Externa: opcional. Varias filas con el mismo valor se agrupan en una sola factura."],
    ["Las facturas importadas NO descuentan stock actual ni afectan cierres de caja en vivo."],
    ["Las ventas al crédito conservan saldo pendiente y se reflejan en cuentas por cobrar."],
  ];
  const wsInstructions = XLSX.utils.aoa_to_sheet(instructions);
  wsInstructions["!cols"] = [{ wch: 110 }];

  const wsData = XLSX.utils.aoa_to_sheet([TEMPLATE_HEADERS]);
  wsData["!cols"] = TEMPLATE_HEADERS.map(() => ({ wch: 20 }));

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, wsInstructions, "Instrucciones");
  XLSX.utils.book_append_sheet(wb, wsData, "Ventas_Historicas");
  XLSX.writeFile(wb, "plantilla_ventas_historicas.xlsx");
}

function parseWorkbookRows(data: ArrayBuffer): HistoricalSaleImportRow[] {
  const workbook = XLSX.read(data, { type: "array" });
  const sheetName = workbook.SheetNames.includes("Ventas_Historicas")
    ? "Ventas_Historicas"
    : workbook.SheetNames[0];
  const sheet = workbook.Sheets[sheetName];
  if (!sheet) return [];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
    defval: "",
    raw: true,
  });

  return rawRows.map((rawRow, index) => {
    const mapped: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(rawRow)) {
      const canonical = HEADER_ALIASES[normalizeHeader(key)];
      if (!canonical) continue;
      if (mapped[canonical] === undefined || mapped[canonical] === "") {
        mapped[canonical] = value;
      }
    }

    return {
      rowNumber: index + 2,
      saleDate: dateCell(mapped.saleDate) as string | number,
      barcode: cleanString(mapped.barcode),
      productName: cleanString(mapped.productName),
      quantity: mapped.quantity as number | string,
      unitPrice: mapped.unitPrice as number | string,
      presentation: cleanString(mapped.presentation),
      presentationFactor: mapped.presentationFactor as number | string | undefined,
      unitCost: mapped.unitCost as number | string | undefined,
      paymentMethod: cleanString(mapped.paymentMethod),
      customerName: cleanString(mapped.customerName),
      customerDocument: cleanString(mapped.customerDocument),
      externalInvoiceNumber: cleanString(mapped.externalInvoiceNumber),
    };
  });
}

export function ImportHistoricalSalesDialog({
  open,
  onOpenChange,
  onImported,
}: ImportHistoricalSalesDialogProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [fileName, setFileName] = useState("");
  const [rows, setRows] = useState<HistoricalSaleImportRow[]>([]);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [validating, setValidating] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ invoices: number; rows: number; skipped: number; batchId: string } | null>(null);

  const resetState = useCallback(() => {
    setFileName("");
    setRows([]);
    setPreview(null);
    setValidating(false);
    setCommitting(false);
    setError(null);
    setResult(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }, []);

  const handleClose = (nextOpen: boolean) => {
    if (!nextOpen) resetState();
    onOpenChange(nextOpen);
  };

  const validateRows = useCallback(async (parsedRows: HistoricalSaleImportRow[], sourceName: string) => {
    if (parsedRows.length === 0) {
      setPreview(null);
      setError("El archivo no contiene filas en la pestaña Ventas_Historicas.");
      return;
    }
    setValidating(true);
    setError(null);
    setResult(null);
    try {
      const response = await dryRunHistoricalSalesImport(parsedRows, sourceName);
      if (!response?.success) {
        setPreview(null);
        setError(response?.error || "No se pudo validar el archivo.");
        return;
      }
      setPreview(response.data as PreviewState);
    } catch (err) {
      setPreview(null);
      setError(err instanceof Error ? err.message : "No se pudo validar el archivo.");
    } finally {
      setValidating(false);
    }
  }, []);

  const handleFile = useCallback(async (file: File | null) => {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".xlsx") && !file.name.toLowerCase().endsWith(".xls")) {
      setError("Seleccione un archivo Excel (.xlsx o .xls).");
      return;
    }
    setFileName(file.name);
    setPreview(null);
    setRows([]);
    setResult(null);
    setError(null);
    try {
      const buffer = await file.arrayBuffer();
      const parsedRows = parseWorkbookRows(buffer);
      setRows(parsedRows);
      await validateRows(parsedRows, file.name);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo leer el archivo.");
    }
  }, [validateRows]);

  const handleCommit = async () => {
    if (!preview || rows.length === 0) return;
    if (preview.summary.invalidRows > 0) return;
    setCommitting(true);
    setError(null);
    try {
      const response = await commitHistoricalSalesImport(rows, fileName);
      if (!response?.success) {
        setError(response?.error || "No se pudo completar la importación.");
        if (response?.data) setPreview(response.data as PreviewState);
        return;
      }
      const data = response.data;
      setResult({
        invoices: Number(data?.createdInvoices ?? 0),
        rows: Number(data?.summary?.validRows ?? 0),
        skipped: Number(data?.skippedDuplicateInvoices ?? 0),
        batchId: String(data?.batchId ?? ""),
      });
      onImported?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo completar la importación.");
    } finally {
      setCommitting(false);
    }
  };

  const canCommit =
    !!preview &&
    !validating &&
    !committing &&
    preview.summary.invalidRows === 0 &&
    preview.summary.validRows > 0 &&
    !result;

  const issueRows = preview?.rows.filter((r) => r.status !== "ok") || [];

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="max-w-5xl max-h-[90vh] flex flex-col gap-0 p-0 overflow-hidden">
        <DialogHeader className="px-6 pt-6 pb-4 border-b shrink-0">
          <DialogTitle className="flex items-center gap-2">
            <FileSpreadsheet className="h-5 w-5" />
            Importar ventas históricas
          </DialogTitle>
          <DialogDescription>
            Cargue facturas históricas desde Excel para consultarlas en Reportes y Kardex sin alterar el stock actual.
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          <div className="flex flex-col gap-3 rounded-lg border border-dashed border-slate-300 bg-slate-50/70 p-4 md:flex-row md:items-center md:justify-between">
            <div className="space-y-1">
              <p className="text-sm font-medium">1. Descargue la plantilla y complete la pestaña Ventas_Historicas</p>
              <p className="text-xs text-muted-foreground">
                Columnas obligatorias: Fecha_Venta, Cantidad, Precio_Unitario y Codigo_Barras o Nombre_Producto.
              </p>
            </div>
            <Button type="button" variant="outline" onClick={downloadTemplate} className="gap-2 shrink-0">
              <Download className="h-4 w-4" />
              Descargar plantilla
            </Button>
          </div>

          {!result && (
            <div className="space-y-2">
              <p className="text-sm font-medium">2. Seleccione el archivo Excel</p>
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xls"
                className="hidden"
                onChange={(e) => handleFile(e.target.files?.[0] || null)}
              />
              <Button
                type="button"
                variant="secondary"
                onClick={() => fileInputRef.current?.click()}
                disabled={validating || committing}
                className="gap-2"
              >
                {validating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                {fileName || "Elegir archivo"}
              </Button>
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
              <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {validating && (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              Validando archivo...
            </div>
          )}

          {preview && !result && (
            <>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Card>
                  <CardContent className="pt-4">
                    <p className="text-xs text-muted-foreground">Filas totales</p>
                    <p className="text-lg font-semibold">{preview.summary.totalRows}</p>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="pt-4">
                    <p className="text-xs text-muted-foreground">Filas válidas</p>
                    <p className="text-lg font-semibold text-emerald-600">{preview.summary.validRows}</p>
                    {preview.summary.duplicateRows > 0 && (
                      <p className="text-xs text-amber-600">{preview.summary.duplicateRows} duplicada(s)</p>
                    )}
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="pt-4">
                    <p className="text-xs text-muted-foreground">Filas con error</p>
                    <p className="text-lg font-semibold text-red-600">{preview.summary.invalidRows}</p>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="pt-4">
                    <p className="text-xs text-muted-foreground">Facturas a importar</p>
                    <p className="text-lg font-semibold">{preview.summary.invoiceCount}</p>
                    <p className="text-xs text-muted-foreground">C$ {preview.summary.totalAmount.toFixed(2)}</p>
                  </CardContent>
                </Card>
              </div>

              <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
                <Badge variant="outline">Costo total: C$ {preview.summary.totalCost.toFixed(2)}</Badge>
                <Badge variant="outline">Crédito: C$ {preview.summary.creditTotal.toFixed(2)}</Badge>
                {preview.summary.dateFrom && preview.summary.dateTo && (
                  <Badge variant="outline">
                    {preview.summary.dateFrom.slice(0, 10)} al {preview.summary.dateTo.slice(0, 10)}
                  </Badge>
                )}
                {preview.skippedDuplicateInvoices > 0 && (
                  <Badge variant="secondary">Duplicadas omitidas: {preview.skippedDuplicateInvoices}</Badge>
                )}
              </div>

              {preview.summary.invalidRows > 0 && (
                <div className="space-y-2">
                  <p className="text-sm font-medium text-red-700">Filas con errores</p>
                  <div className="max-h-64 overflow-y-auto rounded-md border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="w-20">Fila</TableHead>
                          <TableHead>Producto</TableHead>
                          <TableHead>Detalle</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {issueRows.map((r) => (
                          <TableRow key={`${r.rowNumber}-${r.status}`}>
                            <TableCell>{r.rowNumber}</TableCell>
                            <TableCell className="max-w-[240px] truncate">{r.productName || "—"}</TableCell>
                            <TableCell>
                              <div className="flex flex-wrap gap-1">
                                {r.status === "duplicate" ? (
                                  <Badge variant="secondary">Duplicada</Badge>
                                ) : (
                                  <Badge variant="destructive">Error</Badge>
                                )}
                                {(r.errors || []).map((msg, i) => (
                                  <span key={i} className="text-xs text-muted-foreground">{msg}</span>
                                ))}
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </div>
              )}

              {issueRows.length === 0 && preview.invoices.length > 0 && (
                <div className="space-y-2">
                  <p className="text-sm font-medium">Vista previa de facturas</p>
                  <div className="max-h-64 overflow-y-auto rounded-md border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Factura externa</TableHead>
                          <TableHead>Fecha</TableHead>
                          <TableHead>Método</TableHead>
                          <TableHead>Cliente</TableHead>
                          <TableHead className="text-right">Total</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {preview.invoices.slice(0, 100).map((inv, idx) => (
                          <TableRow key={`${inv.externalInvoiceNumber || "sin"}-${idx}`}>
                            <TableCell>{inv.externalInvoiceNumber || "—"}</TableCell>
                            <TableCell>{inv.date.slice(0, 10)}</TableCell>
                            <TableCell>{inv.paymentMethod}</TableCell>
                            <TableCell>{inv.customerName || "Cliente General"}</TableCell>
                            <TableCell className="text-right">C$ {inv.totalAmount.toFixed(2)}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </div>
              )}
            </>
          )}

          {result && (
            <div className="flex items-start gap-3 rounded-md border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">
              <CheckCircle2 className="h-5 w-5 mt-0.5 shrink-0" />
              <div className="space-y-1">
                <p className="font-semibold">Importación completada</p>
                <p>
                  {result.invoices} factura(s) y {result.rows} fila(s) importadas correctamente
                  {result.skipped > 0 ? ` (${result.skipped} duplicada(s) omitida(s))` : ""}.
                </p>
                <p className="text-xs text-emerald-700">
                  Ya puede consultar las ventas en Reportes y los movimientos en Kardex. El stock actual no fue modificado.
                </p>
              </div>
            </div>
          )}
        </div>

        <DialogFooter className="px-6 py-4 border-t bg-background shrink-0">
          <Button type="button" variant="outline" onClick={() => handleClose(false)} disabled={committing}>
            {result ? "Cerrar" : "Cancelar"}
          </Button>
          {!result && (
            <Button type="button" onClick={handleCommit} disabled={!canCommit} className="gap-2">
              {committing && <Loader2 className="h-4 w-4 animate-spin" />}
              Importar {preview?.summary.invoiceCount || 0} factura(s)
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
