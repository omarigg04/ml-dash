import { A, ml, freshApp, resetAll, seedBoth, withServer, get } from './support';
import axios, { AxiosError } from 'axios';
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

beforeEach(resetAll);

// ---- ML falso: 45 publicaciones; el multiget responde siempre el 403 real (ML lo retiró) ----
const baseAdapter = axios.defaults.adapter as any;
const ITEMS = Array.from({ length: 45 }, (_, i) => ({
    id: `MLM9${String(i).padStart(4, '0')}`, title: `Pausada ${i}`, price: 100 + i, available_quantity: 1, sold_quantity: i,
    status: 'paused', listing_type_id: 'gold_special', condition: 'new', permalink: 'x', date_created: '2024-01-01T00:00:00Z', last_updated: '2024-01-02T00:00:00Z',
}));
const err = (config: any, status: number, data: any) => new AxiosError(`status ${status}`, 'ERR_BAD_REQUEST', config, null, {
    data, status, statusText: String(status), headers: {}, config,
} as any);

let singleFails: (id: string, attempt: number) => number | null = () => null; // status de error, o null si responde bien
const attempts = new Map<string, number>();
let multigetCalls = 0;

const fakeMl = () => {
    attempts.clear(); multigetCalls = 0;
    axios.defaults.adapter = async (config: any) => {
        const u = new URL(config.url, 'https://api.mercadolibre.com');
        if (config.params) for (const [k, v] of Object.entries(config.params)) if (v !== undefined) u.searchParams.set(k, String(v));
        const res = (data: any) => ({ data, status: 200, statusText: 'OK', headers: {}, config });
        const authH = config.headers?.get ? config.headers.get('Authorization') : config.headers?.Authorization;
        const uid = ml.access.get(String(authH || '').replace(/^Bearer /, '')) ?? null;
        if (uid !== null) {
            if (/^\/users\/\d+\/items\/search$/.test(u.pathname)) {
                const off = Number(u.searchParams.get('offset') || 0), lim = Number(u.searchParams.get('limit') || 50);
                return res({ results: ITEMS.slice(off, off + lim).map(i => i.id), paging: { total: ITEMS.length, offset: off, limit: lim } });
            }
            if (u.pathname === '/items' && u.searchParams.get('ids')) {
                multigetCalls++;
                throw err(config, 403, { message: 'Resource deprecated - client no longer allowed to consume this resource', error: 'ResourceDeprecated', status: 403 });
            }
            let m: RegExpExecArray | null;
            if ((m = /^\/items\/(MLM\d+)$/.exec(u.pathname))) {
                const n = (attempts.get(m[1]) || 0) + 1;
                attempts.set(m[1], n);
                const st = singleFails(m[1], n);
                if (st) throw err(config, st, { message: 'x' });
                return res(ITEMS.find(i => i.id === m![1]));
            }
        }
        return baseAdapter(config);
    };
};
const restore = () => { axios.defaults.adapter = baseAdapter; singleFails = () => null; };
const LIST = '/api/items?status=paused&sort=sales_desc&limit=50';

test('lista de publicaciones: sin multiget (retirado por ML) carga todas pidiéndolas una por una', async () => {
    seedBoth();
    fakeMl();
    const { app } = freshApp();
    try {
        await withServer(app, async base => {
            const r = await get(base, LIST, A);
            assert.equal(r.status, 200, JSON.stringify(r.body));
            assert.equal(r.body.items.length, 45);
            assert.equal(r.body.missing, 0);
            assert.equal(r.body.items[0].id, 'MLM90044'); // orden por ventas intacto
            assert.equal(multigetCalls, 0);              // ya no se usa
        });
    } finally { restore(); }
});

test('lista de publicaciones: un fallo pasajero de una publicación se reintenta', async () => {
    seedBoth();
    fakeMl();
    singleFails = (id, n) => (id === 'MLM90007' && n === 1 ? 500 : null);
    const { app } = freshApp();
    try {
        await withServer(app, async base => {
            const r = await get(base, LIST, A);
            assert.equal(r.body.items.length, 45);
            assert.equal(r.body.missing, 0);
            assert.equal(attempts.get('MLM90007'), 2);
        });
    } finally { restore(); }
});

test('lista de publicaciones: la que ML no entrega se omite y se informa; una borrada (404) se omite en silencio', async () => {
    seedBoth();
    fakeMl();
    singleFails = id => (id === 'MLM90021' ? 403 : id === 'MLM90022' ? 404 : null);
    const { app } = freshApp();
    try {
        await withServer(app, async base => {
            const r = await get(base, LIST, A);
            assert.equal(r.status, 200);
            assert.equal(r.body.items.length, 43);
            assert.equal(r.body.missing, 1);
            assert.ok(!r.body.items.some((i: any) => i.id === 'MLM90021' || i.id === 'MLM90022'));
            // Incompleta: no se guarda en caché; la siguiente petición vuelve a intentar con ML
            singleFails = id => (id === 'MLM90022' ? 404 : null);
            const again = await get(base, LIST, A);
            assert.equal(again.body.items.length, 44);
            assert.equal(again.body.missing, 0);
        });
    } finally { restore(); }
});

test('lista de publicaciones: token rechazado (401) no se disfraza de lista incompleta', async () => {
    seedBoth();
    fakeMl();
    singleFails = () => 401;
    const { app } = freshApp();
    try {
        await withServer(app, async base => {
            const r = await get(base, LIST, A);
            assert.notEqual(r.status, 200);
        });
    } finally { restore(); }
});
