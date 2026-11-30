// Server-Sent Events: lets the server push "your access changed" to a signed-in
// user's open windows so the frontend refreshes permissions immediately.
import jwt from 'jsonwebtoken';

const JWT_SECRET = process.env.JWT_SECRET || 'alnour_secret_key_2026_secure_jwt_token_academic';
const clients = new Map(); // userId -> Set<res>

function send(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data || {})}\n\n`);
}

// GET /api/auth/events?token=...  (EventSource cannot send an Authorization header)
export function streamUserEvents(req, res) {
  const token = req.query.token || (req.headers.authorization || '').split(' ')[1];
  let user;
  try {
    user = jwt.verify(String(token || ''), JWT_SECRET);
  } catch {
    return res.status(401).json({ success: false, message: 'Invalid or expired session' });
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.write('retry: 5000\n\n');
  send(res, 'ready', { userId: user.id });

  const id = Number(user.id);
  if (!clients.has(id)) clients.set(id, new Set());
  clients.get(id).add(res);

  // Heartbeat keeps proxies/browsers from closing an idle connection
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);

  req.on('close', () => {
    clearInterval(ping);
    const set = clients.get(id);
    if (set) {
      set.delete(res);
      if (set.size === 0) clients.delete(id);
    }
  });
}

export function notifyUser(userId, event, data) {
  const set = clients.get(Number(userId));
  if (!set) return 0;
  for (const res of set) {
    try { send(res, event, data); } catch { /* connection already gone */ }
  }
  return set.size;
}
