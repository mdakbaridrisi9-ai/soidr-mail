import type { Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { db } from './db.ts';
import { hashToken, SESSION_COOKIE_NAME } from './security.ts';

interface AuthedSocket extends WebSocket {
  userId?: number;
  isAlive?: boolean;
}

const clientsByUser = new Map<number, Set<AuthedSocket>>();
let wss: WebSocketServer | null = null;

function parseCookieHeader(header = ''): Record<string, string> {
  const map: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      map[k] = decodeURIComponent(v);
    }
  }
  return map;
}

async function resolveUserIdFromToken(rawToken?: string): Promise<number | null> {
  if (!rawToken) return null;
  const tokenHash = hashToken(rawToken);
  const res = await db.query<{ user_id: number; expires_at: string }>(
    `SELECT s.user_id, s.expires_at
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND u.status = 'active'`,
    [tokenHash]
  );
  const row = res.rows[0];
  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) return null;
  return Number(row.user_id);
}

function registerSocket(userId: number, ws: AuthedSocket): void {
  ws.userId = userId;
  let set = clientsByUser.get(userId);
  if (!set) {
    set = new Set();
    clientsByUser.set(userId, set);
  }
  set.add(ws);
}

function unregisterSocket(ws: AuthedSocket): void {
  if (!ws.userId) return;
  const set = clientsByUser.get(ws.userId);
  if (set) {
    set.delete(ws);
    if (set.size === 0) {
      clientsByUser.delete(ws.userId);
    }
  }
}

export function initWebSocketServer(server: HttpServer): WebSocketServer {
  if (wss) return wss;

  const wsServer = new WebSocketServer({ noServer: true });
  wss = wsServer;

  server.on('upgrade', (request, socket, head) => {
    try {
      const urlObj = new URL(request.url || '/', 'http://localhost');
      if (urlObj.pathname !== '/ws') {
        return;
      }
      wsServer.handleUpgrade(request, socket, head, (ws) => {
        wsServer.emit('connection', ws, request);
      });
    } catch {
      socket.destroy();
    }
  });

  wss.on('connection', async (ws: AuthedSocket, req) => {
    ws.isAlive = true;

    const cookies = parseCookieHeader(req.headers.cookie);
    const urlObj = new URL(req.url || '/ws', 'http://localhost');
    const token = cookies[SESSION_COOKIE_NAME] || urlObj.searchParams.get('token') || undefined;

    const userId = await resolveUserIdFromToken(token).catch(() => null);
    if (userId) {
      registerSocket(userId, ws);
      ws.send(JSON.stringify({ type: 'ws:connected', userId }));
    }

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', async (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as { type?: string; token?: string };
        if (msg.type === 'auth' && msg.token) {
          const authedId = await resolveUserIdFromToken(msg.token);
          if (authedId) {
            unregisterSocket(ws);
            registerSocket(authedId, ws);
            ws.send(JSON.stringify({ type: 'ws:connected', userId: authedId }));
          }
        } else if (msg.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
        }
      } catch {
        // Ignore malformed messages
      }
    });

    ws.on('close', () => {
      unregisterSocket(ws);
    });
  });

  const interval = setInterval(() => {
    if (!wss) return;
    for (const client of wss.clients) {
      const sock = client as AuthedSocket;
      if (sock.isAlive === false) {
        unregisterSocket(sock);
        sock.terminate();
        continue;
      }
      sock.isAlive = false;
      sock.ping();
    }
  }, 30000);

  wss.on('close', () => {
    clearInterval(interval);
  });

  return wss;
}

export function pushToUser(userId: number, event: string, payload: unknown): void {
  const set = clientsByUser.get(userId);
  if (!set || set.size === 0) return;
  const serialized = JSON.stringify({ type: event, payload, ts: Date.now() });
  for (const sock of set) {
    if (sock.readyState === WebSocket.OPEN) {
      sock.send(serialized);
    }
  }
}

export function getConnectedClientCount(): number {
  let count = 0;
  for (const set of clientsByUser.values()) {
    count += set.size;
  }
  return count;
}
