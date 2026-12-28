import crypto from 'node:crypto';

let ephemeralDevKey: Buffer | null = null;

function resolveEncryptionKey(): Buffer {
  const raw = (process.env.CREDENTIAL_ENCRYPTION_KEY || '').trim();
  const isProd = process.env.NODE_ENV === 'production';

  if (raw) {
    if (/^[0-9a-f]{64}$/i.test(raw)) {
      return Buffer.from(raw, 'hex');
    }
    if (isProd && raw.length < 32) {
      throw new Error(
        'CREDENTIAL_ENCRYPTION_KEY must be a 64-character hex string or at least 32 characters in production.'
      );
    }
    return crypto.createHash('sha256').update(raw, 'utf8').digest();
  }

  if (isProd) {
    throw new Error(
      'CREDENTIAL_ENCRYPTION_KEY is required in production for OAuth credential encryption.'
    );
  }

  if (!ephemeralDevKey) {
    ephemeralDevKey = crypto.randomBytes(32);
  }
  return ephemeralDevKey;
}

export function isEncryptionKeyConfigured(): boolean {
  const raw = (process.env.CREDENTIAL_ENCRYPTION_KEY || '').trim();
  if (!raw) return false;
  if (/^[0-9a-f]{64}$/i.test(raw)) return true;
  return process.env.NODE_ENV !== 'production' || raw.length >= 32;
}

export interface EncryptedTokenPayload {
  accessTokenEnc: string;
  refreshTokenEnc: string | null;
  iv: string;
  authTag: string;
  keyVersion: number;
}

/**
 * Encrypts access + refresh tokens together using AES-256-GCM.
 * Never logs or persists plaintext tokens.
 */
export function encryptTokenSet(accessToken: string, refreshToken: string | null): EncryptedTokenPayload {
  const key = resolveEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);

  const envelope = JSON.stringify({ accessToken, refreshToken });
  const encrypted = Buffer.concat([cipher.update(envelope, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  // Encrypt refreshToken separately with its own fresh random IV (never reuse a GCM nonce/IV with the same key)
  let refreshTokenEnc: string | null = null;
  if (refreshToken) {
    const rIv = crypto.randomBytes(12);
    const rCipher = crypto.createCipheriv('aes-256-gcm', key, rIv);
    const rBuf = Buffer.concat([rCipher.update(refreshToken, 'utf8'), rCipher.final()]);
    refreshTokenEnc = `${rIv.toString('base64')}.${rBuf.toString('base64')}.${rCipher.getAuthTag().toString('base64')}`;
  }

  return {
    accessTokenEnc: encrypted.toString('base64'),
    refreshTokenEnc,
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    keyVersion: 1,
  };
}

export function decryptTokenSet(payload: EncryptedTokenPayload): {
  accessToken: string;
  refreshToken: string | null;
} {
  const key = resolveEncryptionKey();
  const iv = Buffer.from(payload.iv, 'base64');
  const authTag = Buffer.from(payload.authTag, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(payload.accessTokenEnc, 'base64')),
    decipher.final(),
  ]).toString('utf8');

  const parsed = JSON.parse(decrypted) as { accessToken?: string; refreshToken?: string | null };
  if (!parsed.accessToken || typeof parsed.accessToken !== 'string') {
    throw new Error('Decrypted credential envelope is invalid.');
  }
  return {
    accessToken: parsed.accessToken,
    refreshToken: typeof parsed.refreshToken === 'string' ? parsed.refreshToken : null,
  };
}
