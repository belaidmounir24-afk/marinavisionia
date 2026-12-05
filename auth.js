import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_AUTH_CONFIG = {
  role: 'Administrateur',
  envSecretKey: 'ADMIN_PIN',
  fallbackEnvSecretKey: 'ADMIN_ACCESS_CODE',
  codePattern: '^[A-Za-z0-9_-]{4,32}$',
  tokenTtlHours: 12,
  rateLimitWindowMs: 300000,
  maxAttempts: 8,
};

/**
 * Charge dynamiquement les paramètres depuis config.json via require().
 * Aucun mot de passe en clair n'est stocké dans config.json :
 * le secret réel provient exclusivement des variables d'environnement serveur.
 */
export function loadAuthConfig() {
  try {
    const rawConfig = require('./config.json');
    const auth = rawConfig && typeof rawConfig.auth === 'object' ? rawConfig.auth : {};
    return {
      role: typeof auth.role === 'string' && auth.role ? auth.role : DEFAULT_AUTH_CONFIG.role,
      envSecretKey:
        typeof auth.envSecretKey === 'string' && auth.envSecretKey
          ? auth.envSecretKey
          : DEFAULT_AUTH_CONFIG.envSecretKey,
      fallbackEnvSecretKey:
        typeof auth.fallbackEnvSecretKey === 'string' && auth.fallbackEnvSecretKey
          ? auth.fallbackEnvSecretKey
          : DEFAULT_AUTH_CONFIG.fallbackEnvSecretKey,
      codePattern:
        typeof auth.codePattern === 'string' && auth.codePattern
          ? auth.codePattern
          : DEFAULT_AUTH_CONFIG.codePattern,
      tokenTtlHours:
        Number.isFinite(Number(auth.tokenTtlHours)) && Number(auth.tokenTtlHours) > 0
          ? Number(auth.tokenTtlHours)
          : DEFAULT_AUTH_CONFIG.tokenTtlHours,
      rateLimitWindowMs:
        Number.isFinite(Number(auth.rateLimitWindowMs)) && Number(auth.rateLimitWindowMs) > 0
          ? Number(auth.rateLimitWindowMs)
          : DEFAULT_AUTH_CONFIG.rateLimitWindowMs,
      maxAttempts:
        Number.isFinite(Number(auth.maxAttempts)) && Number(auth.maxAttempts) > 0
          ? Number(auth.maxAttempts)
          : DEFAULT_AUTH_CONFIG.maxAttempts,
    };
  } catch {
    return { ...DEFAULT_AUTH_CONFIG };
  }
}

export function verifyConfigAccessibility() {
  const configPath = path.resolve(__dirname, 'config.json');
  try {
    fs.accessSync(configPath, fs.constants.R_OK);
    const loaded = loadAuthConfig();
    return {
      accessible: true,
      role: loaded.role,
      envSecretKey: loaded.envSecretKey,
    };
  } catch {
    return {
      accessible: false,
      role: DEFAULT_AUTH_CONFIG.role,
      envSecretKey: DEFAULT_AUTH_CONFIG.envSecretKey,
    };
  }
}

export function getConfiguredAdminCode() {
  const cfg = loadAuthConfig();
  const primary = process.env[cfg.envSecretKey];
  const fallback = process.env[cfg.fallbackEnvSecretKey];
  return String(fallback || primary || '').trim();
}

export function isValidAdminCodeFormat(candidate) {
  if (typeof candidate !== 'string') return false;
  const cfg = loadAuthConfig();
  const regex = new RegExp(cfg.codePattern);
  return regex.test(candidate.trim());
}

export function hashAdminCode(pin, salt) {
  return crypto.scryptSync(pin, salt, 64);
}

export function verifyHashedAdminCode(pin, salt, expectedHash) {
  const candidateHash = hashAdminCode(pin, salt);
  return (
    candidateHash.length === expectedHash.length &&
    crypto.timingSafeEqual(candidateHash, expectedHash)
  );
}

export function verifyPlaintextConstantTime(candidate, expected) {
  const a = crypto.createHash('sha256').update(candidate).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

export function signAdminSession(sessionSecret) {
  const cfg = loadAuthConfig();
  const now = Date.now();
  const expiresAt = now + cfg.tokenTtlHours * 60 * 60 * 1000;
  const payloadObj = { role: 'admin', label: cfg.role, iat: now, exp: expiresAt };
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', sessionSecret).update(payloadB64).digest('base64url');
  return { token: `${payloadB64}.${sig}`, expiresAt };
}

export function verifyAdminSession(authHeader, sessionSecret) {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
  const rawToken = authHeader.slice(7).trim();
  const dotIdx = rawToken.indexOf('.');
  if (dotIdx <= 0) return false;
  const payloadB64 = rawToken.slice(0, dotIdx);
  const sigB64 = rawToken.slice(dotIdx + 1);
  if (!payloadB64 || !sigB64) return false;

  const expectedSig = crypto
    .createHmac('sha256', sessionSecret)
    .update(payloadB64)
    .digest('base64url');

  const sigBuf = Buffer.from(sigB64, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return false;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    return parsed.role === 'admin' && typeof parsed.exp === 'number' && parsed.exp > Date.now();
  } catch {
    return false;
  }
}
