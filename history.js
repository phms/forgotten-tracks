// Histórico de escutas guardado no navegador (IndexedDB), por usuário do ListenBrainz.
// O cache guarda um trecho contínuo [fromTs, toTs) lido por completo. Numa nova visita o app lê só:
//  - as escutas novas, de toTs até agora;
//  - o que falta antes de fromTs, se o período começar mais cedo.
// Uma leitura interrompida guarda só até onde foi lida de verdade.
(function (root) {
  const DB_NAME = 'forgotten-tracks';
  const STORE = 'history';
  const SAVE_EVERY_PAGES = 5;
  const OPEN_TIMEOUT_MS = 4000; // alguns navegadores deixam o IndexedDB pendurado sem erro

  // Formato compacto guardado no cache (o mesmo que selection.js usa).
  function compact(listen) {
    return root.ForgottenSelection.fromListenBrainz(listen);
  }

  // Armazenamento em IndexedDB. Se o navegador não deixar, cai para memória (some ao fechar a aba).
  function indexedDbStore(idb = root.indexedDB) {
    let dbPromise = null;
    function open() {
      if (!idb) return Promise.reject(new Error('IndexedDB indisponível'));
      if (!dbPromise) {
        dbPromise = new Promise((resolve, reject) => {
          const req = idb.open(DB_NAME, 1);
          req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'user' });
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
          req.onblocked = () => reject(new Error('IndexedDB bloqueado'));
          setTimeout(() => reject(new Error('IndexedDB não respondeu')), OPEN_TIMEOUT_MS);
        });
        dbPromise.catch(() => { dbPromise = null; });
      }
      return dbPromise;
    }
    function run(mode, fn) {
      return open().then((db) => new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const req = fn(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(req && req.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Gravação cancelada'));
      }));
    }
    return {
      kind: 'indexeddb',
      load: (user) => run('readonly', (s) => s.get(user)).then((r) => r || null),
      save: (record) => run('readwrite', (s) => s.put(record)),
      clear: (user) => run('readwrite', (s) => s.delete(user)),
      clearAll: () => run('readwrite', (s) => s.clear()),
    };
  }

  function memoryStore() {
    const m = new Map();
    return {
      kind: 'memory',
      load: async (user) => (m.has(user) ? structuredCloneSafe(m.get(user)) : null),
      save: async (record) => { m.set(record.user, structuredCloneSafe(record)); },
      clear: async (user) => { m.delete(user); },
      clearAll: async () => { m.clear(); },
    };
  }
  function structuredCloneSafe(x) {
    return typeof structuredClone === 'function' ? structuredClone(x) : JSON.parse(JSON.stringify(x));
  }

  // Usa o armazenamento principal; se ele falhar uma vez, segue só com a memória e avisa.
  function resilientStore(primary, { onFallback } = {}) {
    const mem = memoryStore();
    let failed = false;
    const guard = (name) => async (...args) => {
      if (!failed) {
        try { return await primary[name](...args); } catch (e) { failed = true; onFallback?.(e); }
      }
      return mem[name](...args);
    };
    return {
      get kind() { return failed ? 'memory' : primary.kind; },
      load: guard('load'), save: guard('save'), clear: guard('clear'), clearAll: guard('clearAll'),
    };
  }

  /**
   * Garante no cache as escutas de fromTs até agora e devolve as que têm ts >= fromTs
   * (já no formato compacto). Só chama a API para os trechos que faltam.
   * totalCount (opcional): total de escutas da conta agora (GET /listen-count). Se mudou mais do que
   * as escutas novas explicam, o histórico antigo mudou (importação ou exclusão). O cache NÃO é refeito
   * sozinho (durante uma importação isso releria tudo a cada análise); devolve `countDiff` para a tela
   * avisar e oferecer reler tudo.
   */
  async function ensureHistory({ user, fromTs, nowTs, client, store, onProgress, signal, totalCount }) {
    let rec = await store.load(user);
    let countDiff = 0;
    if (rec && (typeof rec.fromTs !== 'number' || typeof rec.toTs !== 'number' || !Array.isArray(rec.listens))) rec = null;
    const calls = { newer: 0, older: 0 };

    if (rec) {
      // Escutas novas desde a última visita. Só entram no cache quando a leitura termina.
      const fresh = nowTs > rec.toTs ? await client.listensBetween(user, rec.toTs, nowTs, {
        signal,
        onPage: () => { calls.newer += 1; },
        onProgress: ({ count, oldestTs }) => onProgress?.({ phase: 'newer', count, oldestTs }),
      }) : [];
      const base = typeof rec.baseCount === 'number' ? rec.baseCount : rec.totalAtSave;
      rec.newCount = (rec.newCount || 0) + fresh.length;
      if (typeof totalCount === 'number' && typeof base === 'number') countDiff = totalCount - (base + rec.newCount);
      if (fresh.length || nowTs > rec.toTs) {
        rec.listens.push(...fresh.map(compact));
        rec.toTs = Math.max(rec.toTs, nowTs);
        rec.savedAt = nowTs;
        await store.save(rec);
      }
    }

    if (!rec) {
      // baseCount: total da conta quando a leitura começou; as escutas novas lidas depois somam a ele.
      rec = { user, fromTs: nowTs, toTs: nowTs, listens: [], savedAt: nowTs, newCount: 0 };
      if (typeof totalCount === 'number') rec.baseCount = totalCount;
    }
    if (fromTs < rec.fromTs) await readOlder(rec, fromTs);
    return { listens: rec.listens.filter((l) => l.ts >= fromTs), calls, record: rec, countDiff };

    // Lê de rec.fromTs para trás até targetFrom. Depois de cada página, o trecho [rec.fromTs, toTs)
    // está completo; grava a cada algumas páginas e no fim (também quando a leitura é cancelada).
    async function readOlder(rec, targetFrom) {
      let pages = 0;
      try {
        await client.listensBetween(user, targetFrom, rec.fromTs, {
          signal,
          onPage: (page, coveredFrom) => {
            calls.older += 1;
            rec.listens.push(...page.map(compact));
            rec.fromTs = coveredFrom;
            if (++pages % SAVE_EVERY_PAGES === 0) store.save(rec).catch(() => {});
          },
          onProgress: ({ count, oldestTs }) => onProgress?.({ phase: 'older', count, oldestTs }),
        });
      } finally {
        await store.save(rec);
      }
    }
  }

  const api = { indexedDbStore, memoryStore, resilientStore, ensureHistory };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ForgottenHistory = api;
})(typeof window !== 'undefined' ? window : globalThis);
