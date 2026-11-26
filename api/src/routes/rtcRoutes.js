// ICE servers for the live wall / spotlight. Browser-to-browser video goes
// direct when the network allows; otherwise it is relayed by the TURN server
// on this host (coturn). TURN credentials are short-lived HMAC tokens minted
// here from TURN_SECRET (never the secret itself), so a leaked token expires.
// Without TURN_SECRET the platform keeps working with STUN only.
import { Router } from 'express';
import crypto from 'node:crypto';
import { requireAuth } from '../auth.js';

const router = Router();
const TTL_SEC = 3 * 60 * 60; // a sitting rarely exceeds 3 h; the wall refreshes anyway

export function iceServers(userId) {
  const servers = [{ urls: 'stun:stun.l.google.com:19302' }];
  const host = process.env.TURN_HOST;
  const secret = process.env.TURN_SECRET;
  if (host && secret) {
    const username = `${Math.floor(Date.now() / 1000) + TTL_SEC}:ep${userId}`;
    const credential = crypto.createHmac('sha1', secret).update(username).digest('base64');
    servers.push({
      urls: [`turn:${host}:3478?transport=udp`, `turn:${host}:3478?transport=tcp`, `turns:${host}:5349?transport=tcp`],
      username, credential,
    });
  }
  return servers;
}

router.get('/ice', requireAuth, (req, res) => {
  res.json({ iceServers: iceServers(req.user.id), relay: !!(process.env.TURN_HOST && process.env.TURN_SECRET), ttl_sec: TTL_SEC });
});

export default router;
