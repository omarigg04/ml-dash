import axios from 'axios';

const ML_API = 'https://api.mercadolibre.com';
const CONCURRENCY = 20;
const RETRY_WAIT_MS = 300;

// Publicación que ML ya no tiene (404): se omite en silencio, como hacía el multiget; no cuenta como faltante
const GONE = Symbol('gone');

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
// 401: el token no sirve; reintentar no lo arregla
const fatal = (e: any) => e?.response?.status === 401;

async function fetchOne(id: string, token: string): Promise<any | typeof GONE | null> {
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const r = await axios.get(`${ML_API}/items/${id}`, { headers: { Authorization: `Bearer ${token}` } });
            return r.data;
        } catch (e: any) {
            if (fatal(e)) throw e;
            if (e?.response?.status === 404) return GONE;
            if (attempt === 0) await wait(RETRY_WAIT_MS);
        }
    }
    return null;
}

/**
 * Detalle de varias publicaciones, en el mismo orden que `ids`.
 * ML retiró el multiget /items?ids= (403 ResourceDeprecated en todos los lotes desde dic 2026), así que se pide
 * cada publicación con /items/{id}, 20 a la vez (≈700 publicaciones en ~6 s). Cada una se reintenta una vez;
 * las que aun así fallen se devuelven en `missing` y nunca tiran la lista.
 */
export async function fetchItems(ids: string[], token: string): Promise<{ items: any[]; missing: string[] }> {
    const found: (any | typeof GONE | null)[] = new Array(ids.length).fill(null);
    let next = 0;
    let fatalError: any = null;
    const worker = async () => {
        for (let i = next++; i < ids.length && !fatalError; i = next++) {
            try {
                found[i] = await fetchOne(ids[i], token);
            } catch (e) {
                fatalError = e;
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, ids.length) }, worker));
    if (fatalError) throw fatalError;
    const missing = ids.filter((_, i) => !found[i]);
    if (missing.length) console.warn(`⚠️ ${missing.length} publicaciones sin detalle: ${missing.slice(0, 20).join(',')}`);
    return { items: found.filter(x => x && x !== GONE), missing };
}
