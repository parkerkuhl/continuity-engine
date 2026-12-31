import { PGlite } from "@electric-sql/pglite";
import { createServer, type Socket } from "node:net";

/**
 * A stand-in for Supabase's shared pooler in transaction mode, for tests: any number of clients take turns on one
 * embedded Postgres, and a turn ends at the first ReadyForQuery outside a transaction. So the app's real driver
 * (`pg`) runs over the wire protocol with every transaction landing on a shared connection, with no server to set up.
 * The real pooler can hang or mix up rows when a client pipelines (sends more before its last batch was answered),
 * and it has no named prepared statements; this one counts both in `stats` instead.
 */
export async function startTransactionPooler() {
  const db = new PGlite();
  await db.waitReady;
  const stats = { clients: 0, maxClients: 0, pipelined: 0, namedStatements: 0, turns: 0 };
  type Client = { sock: Socket; batches: Buffer[][]; open: Buffer[]; busy: boolean };
  const sockets = new Set<Socket>();
  const waiting: Client[] = [];
  let holder: Client | null = null;
  let running = false;

  /** Runs batches (messages up to a Sync, or one simple query) one at a time. In a transaction the holder keeps its turn. */
  const pump = async () => {
    if (running) return;
    running = true;
    for (;;) {
      if (!holder) {
        holder = waiting.shift() ?? null;
        if (holder) stats.turns++;
      }
      const batch = holder?.batches.shift();
      if (!holder || !batch) break;
      const c: Client = holder;
      let status = "I";
      const replies: Buffer[] = [];
      for (const msg of batch) {
        const reply = Buffer.from(await db.execProtocolRaw(msg));
        for (let at = 0; at < reply.length; at += reply.readInt32BE(at + 1) + 1) if (reply[at] === 90 /* Z */) status = String.fromCharCode(reply[at + 5]!);
        replies.push(reply);
      }
      c.busy = false;
      c.sock.write(Buffer.concat(replies));
      if (status === "I") {
        holder = null;
        if (c.batches.length) waiting.push(c);
      }
    }
    running = false;
  };

  const server = createServer((sock) => {
    sockets.add(sock);
    stats.maxClients = Math.max(stats.maxClients, ++stats.clients);
    const c: Client = { sock, batches: [], open: [], busy: false };
    let buf = Buffer.alloc(0);
    let started = false;
    sock.on("error", () => {});
    sock.on("close", () => void stats.clients--);
    sock.on("data", (chunk) => {
      if (!started) {
        started = true;
        sock.write(Buffer.from([82, 0, 0, 0, 8, 0, 0, 0, 0, 90, 0, 0, 0, 5, 73])); // AuthenticationOk, ReadyForQuery (idle)
        return;
      }
      buf = Buffer.concat([buf, chunk]);
      // One type byte, then a length that counts itself.
      while (buf.length >= 5 && buf.length > buf.readInt32BE(1)) {
        const msg = buf.subarray(0, buf.readInt32BE(1) + 1);
        buf = buf.subarray(msg.length);
        const type = String.fromCharCode(msg[0]!);
        if (type === "X") return void sock.end();
        if (c.busy) stats.pipelined++;
        if (type === "P" && msg[5] !== 0) stats.namedStatements++;
        c.open.push(msg);
        if (type !== "S" && type !== "Q") continue;
        c.busy = true;
        c.batches.push(c.open.splice(0));
        if (holder !== c && !waiting.includes(c)) waiting.push(c);
        void pump();
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `postgres://app@127.0.0.1:${(server.address() as { port: number }).port}/postgres`,
    stats,
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise((r) => server.close(r));
      await db.close();
    },
  };
}
