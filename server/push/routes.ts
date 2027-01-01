import express from 'express';
import type { RequestAuthenticator } from '../security/auth.ts';
import { sendSafeError } from '../security/errorHandler.ts';

export interface PushSubscriptionEntry {
  workspaceId: string;
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  createdAt: string;
}

const g = globalThis as typeof globalThis & {
  __yankhoPushSubs?: Map<string, PushSubscriptionEntry>;
};
const pushSubscriptions = (g.__yankhoPushSubs ??= new Map());

export function getVapidStatus() {
  const publicKey = (process.env.VAPID_PUBLIC_KEY || '').trim();
  const privateKey = (process.env.VAPID_PRIVATE_KEY || '').trim();
  const subject = (process.env.VAPID_SUBJECT || '').trim();
  const configured = Boolean(publicKey && privateKey);
  return {
    configured,
    publicKey: configured ? publicKey : null,
    subject: subject || null,
  };
}

export function createPushRouter(params: { authenticate: RequestAuthenticator }) {
  const router = express.Router();

  router.get('/config', (_req, res) => {
    const status = getVapidStatus();
    res.json({
      ...status,
      deliveryMode: status.configured ? 'vapid_ready_memory_registry' : 'not_configured',
    });
  });

  router.post('/subscribe', async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const workspaceId = typeof body.workspaceId === 'string' ? body.workspaceId.trim() : '';
      const auth = await params.authenticate({
        authorizationHeader: req.headers.authorization,
        workspaceId,
      });
      if (!auth.ok) {
        res.status(auth.status).json({ error: auth.error });
        return;
      }

      const vapid = getVapidStatus();
      if (!vapid.configured) {
        res.status(503).json({
          error:
            'Web Push notifications are not configured on the server (set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY).',
        });
        return;
      }

      const sub = (body.subscription ?? {}) as {
        endpoint?: unknown;
        keys?: { p256dh?: unknown; auth?: unknown };
      };
      const endpoint = typeof sub.endpoint === 'string' ? sub.endpoint.trim() : '';
      const p256dh = typeof sub.keys?.p256dh === 'string' ? sub.keys.p256dh.trim() : '';
      const authKey = typeof sub.keys?.auth === 'string' ? sub.keys.auth.trim() : '';

      let validEndpoint = false;
      try {
        const parsed = new URL(endpoint);
        validEndpoint = parsed.protocol === 'https:';
      } catch {
        validEndpoint = false;
      }

      if (!validEndpoint || !p256dh || !authKey) {
        res.status(400).json({ error: 'Valid HTTPS PushSubscription with p256dh and auth keys is required.' });
        return;
      }

      const entry: PushSubscriptionEntry = {
        workspaceId: auth.principal.workspaceId,
        userId: auth.principal.userId,
        endpoint,
        p256dh,
        auth: authKey,
        createdAt: new Date().toISOString(),
      };
      pushSubscriptions.set(`${auth.principal.workspaceId}:${auth.principal.userId}`, entry);

      res.status(201).json({
        ok: true,
        persistence: 'memory',
        subscriptionEndpoint: endpoint,
      });
    } catch (err) {
      sendSafeError(res, err, 'Failed to register push subscription.', 'api/push/subscribe');
    }
  });

  return router;
}
