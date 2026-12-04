import type http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import {
  store,
  canAccessOrder,
  getFullName,
  formatRupiah,
  formatDateTimeDMY,
  type OrderRecord,
  type OrderMessageRecord,
} from './store.js';

interface ClientMeta {
  ws: WebSocket;
  sessionId?: string;
  rooms: Set<string>;
}

const rooms = new Map<string, Set<ClientMeta>>();

function parseCookies(header?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = decodeURIComponent(part.slice(idx + 1).trim());
    if (key) out[key] = val;
  }
  return out;
}

export function serializeOrderForClient(order: OrderRecord) {
  return {
    reference: order.reference,
    name: order.name,
    email: order.email,
    phone: order.phone,
    items: order.items,
    total: order.total,
    totalFormatted: formatRupiah(order.total),
    paymentMethod: order.payment_method,
    paymentStatus: order.payment_status,
    status: order.status,
    notes: order.notes,
    completionNote: order.completion_note || '',
    deliverableUrl: order.deliverable_url || '',
    completedAt: order.completed_at ? formatDateTimeDMY(order.completed_at) : '',
    createdAt: formatDateTimeDMY(order.created_at),
  };
}

export function serializeMessageForClient(msg: OrderMessageRecord) {
  return {
    id: msg.id,
    orderReference: msg.order_reference,
    senderRole: msg.sender_role,
    senderName: msg.sender_name,
    message: msg.message,
    createdAt: formatDateTimeDMY(msg.created_at),
  };
}

function sendJson(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

export function broadcastOrderUpdate(order: OrderRecord): void {
  const key = order.reference.toUpperCase();
  const subscribers = rooms.get(key);
  if (!subscribers) return;
  const payload = {
    type: 'order:updated',
    order: serializeOrderForClient(order),
  };
  for (const client of subscribers) {
    sendJson(client.ws, payload);
  }
}

export function broadcastOrderMessage(reference: string, msg: OrderMessageRecord): void {
  const key = reference.toUpperCase();
  const subscribers = rooms.get(key);
  if (!subscribers) return;
  const payload = {
    type: 'chat:message',
    message: serializeMessageForClient(msg),
  };
  for (const client of subscribers) {
    sendJson(client.ws, payload);
  }
}

export function attachRealtimeServer(server: http.Server): WebSocketServer {
  const wss = new WebSocketServer({ server, path: '/ws/orders' });

  wss.on('connection', (ws, req) => {
    const cookies = parseCookies(req.headers.cookie);
    const meta: ClientMeta = {
      ws,
      sessionId: cookies.socialyze_sid,
      rooms: new Set(),
    };

    ws.on('message', (raw) => {
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(String(raw));
      } catch {
        sendJson(ws, { type: 'error', error: 'Format pesan tidak valid.' });
        return;
      }

      const session = store.getSession(meta.sessionId);
      const user = session ? store.getUserById(session.userId) : null;
      const sessionRefs = session ? session.orderRefs : [];

      if (data.type === 'room:join') {
        const reference = String(data.reference ?? '').trim().toUpperCase();
        const email = typeof data.email === 'string' ? data.email.trim() : undefined;
        const order = store.getOrderByReference(reference);
        if (!order) {
          sendJson(ws, { type: 'error', error: 'Kode pesanan tidak ditemukan.' });
          return;
        }
        if (!canAccessOrder(order, user, sessionRefs, email)) {
          sendJson(ws, {
            type: 'error',
            error: 'Email tidak cocok dengan pesanan ini. Masukkan email yang digunakan saat memesan.',
          });
          return;
        }

        if (session) {
          store.rememberOrderInSession(session, order.reference);
        }

        const key = order.reference.toUpperCase();
        let set = rooms.get(key);
        if (!set) {
          set = new Set();
          rooms.set(key, set);
        }
        set.add(meta);
        meta.rooms.add(key);

        const messages = store.listOrderMessages(order.reference).map(serializeMessageForClient);
        sendJson(ws, {
          type: 'room:state',
          order: serializeOrderForClient(order),
          messages,
        });
        return;
      }

      if (data.type === 'chat:send') {
        const reference = String(data.reference ?? '').trim().toUpperCase();
        const text = String(data.message ?? '').trim();
        const email = typeof data.email === 'string' ? data.email.trim() : undefined;
        const order = store.getOrderByReference(reference);
        if (!order) {
          sendJson(ws, { type: 'error', error: 'Pesanan tidak ditemukan.' });
          return;
        }
        if (!meta.rooms.has(order.reference.toUpperCase()) && !canAccessOrder(order, user, sessionRefs, email)) {
          sendJson(ws, { type: 'error', error: 'Tidak memiliki akses ke ruang chat pesanan ini.' });
          return;
        }

        const senderRole: 'admin' | 'client' = user?.is_staff ? 'admin' : 'client';
        const senderName =
          senderRole === 'admin'
            ? user
              ? `${getFullName(user)} (Tim Socialyze)`
              : 'Tim Socialyze'
            : order.name;

        const saved = store.addOrderMessage(order.reference, senderRole, senderName, text);
        if (!saved.ok) {
          sendJson(ws, { type: 'error', error: saved.error });
          return;
        }

        broadcastOrderMessage(order.reference, saved.message);
      }
    });

    ws.on('close', () => {
      for (const roomKey of meta.rooms) {
        const set = rooms.get(roomKey);
        if (set) {
          set.delete(meta);
          if (set.size === 0) rooms.delete(roomKey);
        }
      }
      meta.rooms.clear();
    });
  });

  return wss;
}
