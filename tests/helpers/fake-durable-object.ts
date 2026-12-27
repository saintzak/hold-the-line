import { createRequire } from "node:module";
import type { DatabaseSync as Database } from "node:sqlite";

// Vite strips the "node:" prefix from this builtin, so load it through require.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (path: string) => Database;
};

export class FakeSocket {
  readonly sent: string[] = [];

  constructor(readonly tags: string[]) {}

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {}
}

/** Durable Object context backed by a real in-memory SQLite database. */
export function createFakeContext(sockets: FakeSocket[] = []) {
  const db = new DatabaseSync(":memory:");
  const pending: Promise<unknown>[] = [];
  const fake = {
    alarmAtMs: null as number | null,

    count(table: string): number {
      const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as {
        n: number;
      };
      return row.n;
    },

    async settle(): Promise<void> {
      while (pending.length > 0) {
        await pending.shift();
      }
    },

    ctx: {
      storage: {
        sql: {
          exec(sql: string, ...params: Array<string | number>) {
            if (params.length === 0 && !/^\s*SELECT/i.test(sql)) {
              db.exec(sql);
              return { toArray: () => [] };
            }
            const rows = db.prepare(sql).all(...params);
            return { toArray: () => rows };
          }
        },
        async setAlarm(atMs: number): Promise<void> {
          fake.alarmAtMs = atMs;
        },
        async deleteAlarm(): Promise<void> {
          fake.alarmAtMs = null;
        }
      },
      blockConcurrencyWhile: (fn: () => Promise<void>) => fn(),
      setWebSocketAutoResponse: () => {},
      getWebSockets: (tag: string) => sockets.filter((s) => s.tags.includes(tag)),
      getTags: (ws: FakeSocket) => ws.tags,
      waitUntil: (promise: Promise<unknown>) => {
        pending.push(promise);
      }
    }
  };
  return fake;
}
