// Shim para 'next/cache' en el servidor Hono con soporte de emisión de eventos
// en tiempo real (SSE / polling de versión) para sincronizar catálogo e inventario
// de inmediato cuando cualquier módulo invoca revalidatePath().

export interface CatalogUpdateEvent {
  type: 'catalog-update';
  path: string;
  version: number;
  ts: number;
}

type CatalogUpdateListener = (event: CatalogUpdateEvent) => void;

let currentCatalogVersion = Date.now();
const listeners = new Set<CatalogUpdateListener>();

export function getCatalogVersion(): number {
  return currentCatalogVersion;
}

export function emitCatalogUpdate(path = '/pos'): CatalogUpdateEvent {
  currentCatalogVersion = Date.now();
  const event: CatalogUpdateEvent = {
    type: 'catalog-update',
    path,
    version: currentCatalogVersion,
    ts: currentCatalogVersion,
  };
  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      // Ignorar errores de listeners individuales
    }
  }
  return event;
}

export function subscribeCatalogUpdates(listener: CatalogUpdateListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function revalidatePath(path: string, _type?: 'layout' | 'page' | 'route'): void {
  emitCatalogUpdate(path || '/pos');
}
