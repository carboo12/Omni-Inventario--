"use client";

import { useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Product, InventoryItem } from '@/lib/types';
import { getProducts } from '@/lib/actions/products';
import { getInventory } from '@/lib/actions/inventory';
import { API_BASE, CATALOG_SYNC_CHANNEL, CATALOG_SYNC_EVENT } from '@/lib/api-client';

// Hook de datos del POS / Despacho: productos e inventario con React Query
// y sincronización en tiempo real mediante Server-Sent Events (SSE),
// BroadcastChannel entre pestañas y revalidación periódica automática.
export function usePOSData(initialProducts?: Product[], initialInventory?: InventoryItem[]) {
    const queryClient = useQueryClient();
    const lastVersionRef = useRef<number>(0);

    const productsQuery = useQuery({
        queryKey: ['products'],
        queryFn: async () => {
            const res = await getProducts();
            return res.success ? (res.data as any[]) : [];
        },
        initialData: initialProducts && initialProducts.length > 0 ? initialProducts : undefined,
        initialDataUpdatedAt: 0,
        retry: 2,
        staleTime: 1_000,
        refetchInterval: 4_000,
        refetchIntervalInBackground: true,
        refetchOnWindowFocus: true,
        refetchOnReconnect: true,
    });

    const inventoryQuery = useQuery({
        queryKey: ['inventory'],
        queryFn: async () => {
            const res = await getInventory();
            return res.success ? (res.data as any[]) : [];
        },
        initialData: initialInventory && initialInventory.length > 0 ? initialInventory : undefined,
        initialDataUpdatedAt: 0,
        retry: 2,
        staleTime: 1_000,
        refetchInterval: 4_000,
        refetchIntervalInBackground: true,
        refetchOnWindowFocus: true,
        refetchOnReconnect: true,
    });

    useEffect(() => {
        if (typeof window === 'undefined') return;

        let debounceTimer: ReturnType<typeof setTimeout> | null = null;
        const triggerSync = () => {
            if (debounceTimer) clearTimeout(debounceTimer);
            debounceTimer = setTimeout(() => {
                queryClient.invalidateQueries({ queryKey: ['products'] });
                queryClient.invalidateQueries({ queryKey: ['inventory'] });
                queryClient.invalidateQueries({ queryKey: ['_pos'] });
            }, 80);
        };

        // 1. Eventos locales en la misma ventana (disparados por callAction en mutaciones)
        const handleWindowSync = () => triggerSync();
        window.addEventListener(CATALOG_SYNC_EVENT, handleWindowSync);

        // 2. Sincronización instantánea entre pestañas del mismo navegador
        let bc: BroadcastChannel | null = null;
        try {
            if (typeof BroadcastChannel !== 'undefined') {
                bc = new BroadcastChannel(CATALOG_SYNC_CHANNEL);
                bc.onmessage = () => triggerSync();
            }
        } catch {
            bc = null;
        }

        // 3. Stream Server-Sent Events (SSE) desde el servidor Hono para sincronización
        // multi-terminal en tiempo real (ej. cuando administración registra compras o productos)
        let eventSource: EventSource | null = null;
        let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
        let unmounted = false;

        const connectSSE = () => {
            if (unmounted || typeof EventSource === 'undefined') return;
            try {
                const sseUrl = `${API_BASE}/actions/events`;
                const es = new EventSource(sseUrl, { withCredentials: true });
                eventSource = es;

                es.addEventListener('connected', (ev: MessageEvent) => {
                    try {
                        const data = JSON.parse(ev.data || '{}');
                        if (data.version && lastVersionRef.current && data.version !== lastVersionRef.current) {
                            triggerSync();
                        }
                        if (data.version) lastVersionRef.current = data.version;
                    } catch {
                        /* ignore */
                    }
                });

                es.addEventListener('catalog-update', (ev: MessageEvent) => {
                    try {
                        const data = JSON.parse(ev.data || '{}');
                        if (data.version) lastVersionRef.current = data.version;
                    } catch {
                        /* ignore */
                    }
                    triggerSync();
                });

                es.addEventListener('ping', (ev: MessageEvent) => {
                    try {
                        const data = JSON.parse(ev.data || '{}');
                        if (data.version && lastVersionRef.current && data.version !== lastVersionRef.current) {
                            lastVersionRef.current = data.version;
                            triggerSync();
                        } else if (data.version && !lastVersionRef.current) {
                            lastVersionRef.current = data.version;
                        }
                    } catch {
                        /* ignore */
                    }
                });

                es.onerror = () => {
                    try {
                        es.close();
                    } catch {
                        /* ignore */
                    }
                    eventSource = null;
                    if (!unmounted) {
                        reconnectTimer = setTimeout(connectSSE, 3_000);
                    }
                };
            } catch {
                if (!unmounted) {
                    reconnectTimer = setTimeout(connectSSE, 5_000);
                }
            }
        };

        connectSSE();

        return () => {
            unmounted = true;
            if (debounceTimer) clearTimeout(debounceTimer);
            if (reconnectTimer) clearTimeout(reconnectTimer);
            window.removeEventListener(CATALOG_SYNC_EVENT, handleWindowSync);
            try {
                bc?.close();
            } catch {
                /* ignore */
            }
            try {
                eventSource?.close();
            } catch {
                /* ignore */
            }
        };
    }, [queryClient]);

    return { productsQuery, inventoryQuery };
}
