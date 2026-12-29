export type Scope = {
  room: string;
  peer: string;
  joinId: string;
  purpose?: "attempt";
};
export type Item = Scope & {
  id: string;
  kind: string;
  at: number;
  origin: "client";
  platform: string;
  version: string;
  source?: string;
  reason?: string;
  duration?: number;
};
export interface QueueStore {
  read(prefix: string): Promise<Item[]>;
  update(prefix: string, put: Item[], remove: string[]): Promise<void>;
}
export type DeliveryOptions = {
  endpoint: string;
  /** An optional trusted ingress for pre-SID evidence when the target SFU is down. */
  attemptEndpoint?: string;
  token: (scope: Scope) => Promise<string>;
  offline?: { namespace: string; store?: QueueStore; capacity?: number };
  onError?: (error: unknown) => void;
};

// Keep every record separate. Acknowledging one batch must never overwrite
// another tab's append, including during a simultaneous cold start.
let database: Promise<IDBDatabase> | undefined;
function openDB() {
  return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("lk-media-observer", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("pending");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        database = undefined;
      };
      db.onclose = () => {
        database = undefined;
      };
      resolve(db);
    };
  }).catch((error) => {
    database = undefined;
    throw error;
  }));
}
const web: QueueStore = {
  async read(prefix) {
    const db = await openDB();
    return new Promise<Item[]>((resolve, reject) => {
      const req = db
        .transaction("pending")
        .objectStore("pending")
        .getAll(IDBKeyRange.bound(prefix, prefix + "\uffff"));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  },
  async update(prefix, put, remove) {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("pending", "readwrite");
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      const store = tx.objectStore("pending");
      for (const item of put) store.put(item, prefix + item.id);
      for (const id of remove) store.delete(prefix + id);
    });
  },
};

// Pass an app-owned AsyncStorage instance. No dependency on a native module in Web builds.
export function asyncStorageQueue(storage: {
  getAllKeys(): Promise<readonly string[]>;
  multiGet(
    keys: string[],
  ): Promise<readonly (readonly [string, string | null])[]>;
  multiSet(values: [string, string][]): Promise<void>;
  multiRemove(keys: string[]): Promise<void>;
}): QueueStore {
  return {
    async read(prefix) {
      const keys = (await storage.getAllKeys()).filter((k) =>
        k.startsWith(prefix),
      );
      const rows: Item[] = [];
      for (let i = 0; i < keys.length; i += 200)
        for (const [, value] of await storage.multiGet(keys.slice(i, i + 200)))
          if (value) rows.push(JSON.parse(value));
      return rows;
    },
    async update(prefix, put, remove) {
      if (put.length)
        await storage.multiSet(
          put.map((x) => [prefix + x.id, JSON.stringify(x)]),
        );
      if (remove.length)
        await storage.multiRemove(remove.map((id) => prefix + id));
    },
  };
}

const ttl = 7 * 86400000;
const scopeKey = ({ room, peer, joinId }: Scope) =>
  JSON.stringify([room, peer, joinId]);
export function outbox(
  opts: DeliveryOptions,
  onClock?: (server: number, start: number, end: number) => void,
) {
  const url = opts.endpoint.replace(/\/$/, "") + "/api/ingest";
  const attemptURL =
    (opts.attemptEndpoint || opts.endpoint).replace(/\/$/, "") + "/api/ingest";
  const offline = opts.offline;
  if (offline && !offline.namespace.trim())
    throw Error("Observer offline namespace required");
  const prefix = "lko:v1:" + JSON.stringify([url, offline?.namespace]) + ":";
  const store = offline && (offline.store ?? web);
  const capacity = offline
    ? Math.max(1, Math.min(50000, Math.floor(offline.capacity || 8192)))
    : 1024;
  let queue: Item[] = [];
  let dropped = 0,
    storageErrors = 0,
    failures = 0,
    retryAt = 0;
  const puts = new Map<string, Item>(),
    deletes = new Set<string>();
  function forget(items: Item[], lost = false) {
    const ids = new Set(items.map((x) => x.id));
    if (lost) dropped += items.length;
    queue = queue.filter((x) => !ids.has(x.id));
    if (store)
      for (const id of ids) {
        puts.delete(id);
        deletes.add(id);
      }
  }
  function trim() {
    const expired = Date.now() - ttl;
    if (queue.length && queue[0].at < expired)
      forget(
        queue.filter((x) => x.at < expired),
        true,
      );
    if (queue.length <= capacity) return;
    const excess = queue.length - capacity;
    const samples = queue.filter(
      (x) => x.kind === "sample" || x.kind === "networkTrace",
    );
    const victims = samples.slice(0, excess);
    if (victims.length < excess)
      victims.push(
        ...queue
          .filter((x) => x.kind !== "sample" && x.kind !== "networkTrace")
          .slice(0, excess - victims.length),
      );
    forget(victims, true);
  }
  const storageError = (e: unknown) => {
    storageErrors++;
    opts.onError?.(e);
  };
  let writing = store
    ? store
        .read(prefix)
        .then((rows) => {
          queue = [...rows, ...queue].sort(
            (a, b) => a.at - b.at || a.id.localeCompare(b.id),
          );
          trim();
        })
        .catch(storageError)
    : Promise.resolve();
  // Coalesce synchronous bursts. A failed disk write leaves the memory copy available.
  let scheduled = false;
  function persist() {
    if (store && !scheduled) {
      scheduled = true;
      writing = writing.then(async () => {
        scheduled = false;
        if (!puts.size && !deletes.size) return;
        const added = [...puts.values()],
          removed = [...deletes];
        puts.clear();
        deletes.clear();
        try {
          await store.update(prefix, added, removed);
        } catch (e) {
          for (const x of added) if (!deletes.has(x.id)) puts.set(x.id, x);
          for (const id of removed)
            if (deletes.size < capacity) deletes.add(id);
          storageError(e);
        }
      });
    }
    return writing;
  }
  function add(x: Item) {
    queue.push(x);
    if (store) puts.set(x.id, x);
    trim();
    void persist();
  }
  let cached: { key: string; value: string; until: number } | undefined;
  async function post(batch: Item[], refresh = true): Promise<void> {
    const { room, peer, joinId } = batch[0],
      key = scopeKey(batch[0]);
    const admission = !room && !peer && batch[0].kind === "joinAttempt";
    if (!cached || cached.key !== key || cached.until <= Date.now()) {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        const value = await Promise.race([
          opts.token(
            admission
              ? { room, peer, joinId, purpose: "attempt" }
              : { room, peer, joinId },
          ),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(
              () => reject(Error("Observer token timeout")),
              8000,
            );
          }),
        ]);
        cached = { key, value, until: Date.now() + 3600000 };
      } finally {
        clearTimeout(timeout);
      }
    }
    const ac = new AbortController(),
      timer = setTimeout(() => ac.abort(), 8000);
    let res: Response;
    const started = Date.now();
    try {
      res = await fetch(admission ? attemptURL : url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + cached.value,
        },
        body: JSON.stringify(batch),
        signal: ac.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 401 || res.status === 403) {
      cached = undefined;
      if (refresh) return post(batch, false);
    }
    if (res.status === 400) {
      const match = /^invalid record at index (\d+)$/.exec(
        (await res.text()).trim(),
      );
      if (match && batch[Number(match[1])]) {
        const bad = batch[Number(match[1])];
        forget([bad], true);
        opts.onError?.(Error("Observer rejected invalid record"));
        if (batch.length > 1) await post(batch.filter((x) => x !== bad));
        return;
      }
    }
    if (res.status === 413) {
      if (batch.length === 1) {
        forget(batch, true);
        opts.onError?.(Error("Observer rejected record HTTP " + res.status));
      } else {
        const mid = Math.floor(batch.length / 2);
        await post(batch.slice(0, mid));
        await post(batch.slice(mid));
      }
      return;
    }
    if (res.status !== 204)
      throw Error("Observer expected ingest ACK, HTTP " + res.status);
    const end = Date.now();
    forget(batch);
    // A separate admission endpoint might use a different clock. Exclude
    // collector processing from the RTT before estimating the midpoint.
    if (!admission && onClock) {
      const sent = Number(res.headers.get("X-Observer-Time"));
      const header = res.headers.get("X-Observer-Received");
      const received = header === null ? sent : Number(header);
      const processing = sent - received;
      if (
        Number.isSafeInteger(sent) && Number.isSafeInteger(received) &&
        received > 0 && processing >= 0 && end >= started &&
        processing <= end - started + 1
      ) {
        onClock(sent, Math.min(end, started + processing), end);
      }
    }
  }
  let sending: Promise<void> | undefined;
  async function send() {
    await writing;
    trim();
    const groups = new Map<string, Item[]>();
    for (const x of queue) {
      const key = scopeKey(x);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(x);
    }
    await persist();
    let failed = false;
    for (const rows of groups.values()) {
      try {
        for (let i = 0; i < rows.length; i += 200) {
          await post(rows.slice(i, i + 200));
          await persist();
        }
      } catch (e) {
        failed = true;
        opts.onError?.(e);
      }
    }
    failures = failed ? failures + 1 : 0;
    retryAt = failed
      ? Date.now() +
        Math.round(
          Math.min(60000, 1000 * 2 ** Math.min(6, failures - 1)) *
            (0.75 + Math.random() * 0.25),
        )
      : 0;
    await persist();
  }
  function flush() {
    return (sending ??= send().finally(() => {
      sending = undefined;
    }));
  }
  return {
    add,
    flush,
    persist,
    tick: () => {
      if (Date.now() >= retryAt) void flush();
    },
    oldestMs: () => (queue.length ? Math.max(0, Date.now() - queue[0].at) : 0),
    status: () => ({
      pending: queue.length,
      dropped,
      storageErrors,
      failures,
      retryAt,
    }),
  };
}

// May be called immediately after login without joining another meeting.
export async function replayPending(
  opts: DeliveryOptions & { offline: NonNullable<DeliveryOptions["offline"]> },
) {
  const box = outbox(opts);
  await box.flush();
  return box.status();
}
