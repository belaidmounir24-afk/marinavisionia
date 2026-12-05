import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { GoogleGenAI } from '@google/genai';
import {
  getConfiguredAdminCode,
  hashAdminCode,
  isValidAdminCodeFormat,
  loadAuthConfig,
  signAdminSession,
  verifyAdminSession,
  verifyConfigAccessibility,
  verifyHashedAdminCode,
  verifyPlaintextConstantTime,
} from './auth.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const SESSION_SECRET: Buffer = process.env.SESSION_SECRET
  ? crypto.createHash('sha256').update(process.env.SESSION_SECRET).digest()
  : crypto.randomBytes(32);

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

interface PinRecord {
  salt: Buffer;
  hash: Buffer;
}

interface RateBucket {
  count: number;
  resetAt: number;
}

let claimedPinHash: PinRecord | null = null;
const authAttemptsByIp = new Map<string, RateBucket>();

function checkRateLimit(req: Request, res: Response): boolean {
  const cfg = loadAuthConfig();
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const bucket = authAttemptsByIp.get(ip);
  if (!bucket || now > bucket.resetAt) {
    authAttemptsByIp.set(ip, { count: 1, resetAt: now + cfg.rateLimitWindowMs });
    return true;
  }
  if (bucket.count >= cfg.maxAttempts) {
    res.status(429).json({
      error: 'Trop de tentatives. Réessayez dans quelques minutes.',
    });
    return false;
  }
  bucket.count += 1;
  return true;
}

function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!verifyAdminSession(req.headers.authorization, SESSION_SECRET)) {
    res.status(401).json({
      error: 'Session Administrateur requise (5 clics sur le logo + code administrateur).',
    });
    return;
  }
  next();
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '12mb' }));

  app.use((req: Request, res: Response, next: NextFunction) => {
    const p = req.path.toLowerCase();
    if (
      p === '/config.json' ||
      p === '/auth.js' ||
      p === '/server.ts' ||
      p.startsWith('/.env') ||
      p.startsWith('/data/')
    ) {
      res.status(404).end();
      return;
    }
    next();
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  app.get('/api/config/public', (_req: Request, res: Response) => {
    try {
      const cfgPath = path.resolve(__dirname, 'config.json');
      const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
        app?: string;
        version?: string;
        support?: { email?: string; phone?: string };
        monetization?: {
          currency?: string;
          pro_annual_eur?: number;
          pro_label?: string;
          plans?: Array<{ id: string; label: string; price_eur: number; billing_cycle: string }>;
        };
      };
      res.json({
        app: raw.app || 'Marina Visionnaire',
        version: raw.version || '1.0.0',
        support: {
          email: raw.support?.email || 'support@marina-visionnaire.com',
          phone: raw.support?.phone || '+213 6 97 29 60 59',
        },
        monetization: {
          currency: raw.monetization?.currency || 'EUR',
          pro_annual_eur: Number(raw.monetization?.pro_annual_eur) || 89,
          pro_label: raw.monetization?.pro_label || 'PRO · 89 €/an',
          plans: Array.isArray(raw.monetization?.plans) ? raw.monetization.plans : [],
        },
      });
    } catch {
      res.json({
        app: 'Marina Visionnaire',
        version: '1.0.0',
        support: {
          email: 'support@marina-visionnaire.com',
          phone: '+213 6 97 29 60 59',
        },
        monetization: {
          currency: 'EUR',
          pro_annual_eur: 89,
          pro_label: 'PRO · 89 €/an',
          plans: [],
        },
      });
    }
  });

  app.get('/api/admin/status', (req: Request, res: Response) => {
    const envPin = getConfiguredAdminCode();
    const configured = Boolean(envPin || claimedPinHash);
    const source = envPin ? 'env' : claimedPinHash ? 'claimed' : 'unconfigured';
    const unlocked = verifyAdminSession(req.headers.authorization, SESSION_SECRET);
    const configCheck = verifyConfigAccessibility();
    res.json({
      configured,
      source,
      unlocked,
      role: configCheck.role,
      configAccessible: configCheck.accessible,
    });
  });

  app.post('/api/admin/setup', (req: Request, res: Response) => {
    if (!checkRateLimit(req, res)) return;
    if (getConfiguredAdminCode() || claimedPinHash) {
      res.status(403).json({
        error: 'Le code administrateur est déjà configuré.',
      });
      return;
    }
    const rawPin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
    if (!isValidAdminCodeFormat(rawPin)) {
      res.status(400).json({
        error: 'Le code administrateur doit contenir 4 à 32 caractères (chiffres, lettres, - ou _).',
      });
      return;
    }
    const salt = crypto.randomBytes(16);
    const hash = hashAdminCode(rawPin, salt);
    claimedPinHash = { salt, hash };
    const session = signAdminSession(SESSION_SECRET);
    res.status(201).json({ ok: true, ...session });
  });

  app.post('/api/admin/unlock', (req: Request, res: Response) => {
    if (!checkRateLimit(req, res)) return;
    const rawPin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
    if (!isValidAdminCodeFormat(rawPin)) {
      res.status(400).json({
        error: 'Code administrateur invalide (4 à 32 caractères alphanumériques).',
      });
      return;
    }

    const envPin = getConfiguredAdminCode();
    let valid = false;

    if (envPin) {
      valid = verifyPlaintextConstantTime(rawPin, envPin);
    } else if (claimedPinHash) {
      valid = verifyHashedAdminCode(rawPin, claimedPinHash.salt, claimedPinHash.hash);
    } else {
      res.status(409).json({
        error: 'Aucun code administrateur configuré. Définissez-le d’abord.',
      });
      return;
    }

    if (!valid) {
      res.status(401).json({ error: 'Code administrateur incorrect.' });
      return;
    }

    const session = signAdminSession(SESSION_SECRET);
    res.json({ ok: true, ...session });
  });

  app.post('/api/admin/lock', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  app.post('/api/capture-ocr', requireAdmin, async (req: Request, res: Response) => {
    try {
      const mimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType.trim() : '';
      const rawBase64 =
        typeof req.body?.imageBase64 === 'string' ? req.body.imageBase64.trim() : '';

      if (!ALLOWED_MIME_TYPES.has(mimeType)) {
        res.status(400).json({
          error: 'Format image non supporté (JPEG, PNG ou WebP uniquement).',
        });
        return;
      }

      const cleanBase64 = rawBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
      if (!cleanBase64 || !/^[A-Za-z0-9+/=]+$/.test(cleanBase64)) {
        res.status(400).json({ error: 'Contenu image invalide.' });
        return;
      }

      const approxBytes = Math.floor((cleanBase64.length * 3) / 4);
      if (approxBytes > MAX_IMAGE_BYTES) {
        res.status(413).json({ error: 'Image trop volumineuse (max 10 Mo).' });
        return;
      }

      const apiKey = (process.env.GEMINI_API_KEY || '').trim();
      if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
        res.status(503).json({
          error:
            'Clé GEMINI_API_KEY absente côté serveur. Configurez-la dans les secrets ou utilisez le copier-coller brut.',
        });
        return;
      }

      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: [
          {
            role: 'user',
            parts: [
              {
                inlineData: {
                  mimeType,
                  data: cleanBase64,
                },
              },
              {
                text: [
                  'Transcris exactement tout le code source visible dans cette image (HTML, attributs, <button>, <script>, gestion des points POI).',
                  'Retourne uniquement le code brut transcrit sans aucune balise Markdown (pas de ```), sans explication ni commentaire ajouté.',
                ].join(' '),
              },
            ],
          },
        ],
      });

      const extracted = (response.text || '')
        .replace(/^```[a-zA-Z]*\n?/gm, '')
        .replace(/```$/gm, '')
        .trim();

      if (!extracted) {
        res.status(422).json({
          error: 'Aucun code lisible détecté sur cette photo. Essayez un cliché plus net ou le copier-coller.',
        });
        return;
      }

      res.json({
        code: extracted,
        note: 'Code extrait via OCR serveur (Capture IA)',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erreur OCR serveur';
      res.status(502).json({
        error: `Impossible de traiter la capture OCR : ${msg}`,
      });
    }
  });

  // --- Temporary Guest & Studio Pro Access Keys JSON Backend ---
  const ACCESS_CODES_DIR = path.resolve(__dirname, 'data');
  const ACCESS_CODES_FILE = path.join(ACCESS_CODES_DIR, 'access_codes.json');
  const ACCESS_CODE_PATTERN =
    /^MV-(?:(?:1M|3M|1Y)-\d{8}-[A-Z0-9]{4,6}|(?:1M|3M|12M)-\d{2}-[A-Z0-9]{6}|\d{4}-[A-Z0-9]{2}|[A-Z0-9]{1,4}-\d{4})$/;
  const ACCESS_CODE_ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

  interface StoredAccessCode {
    code: string;
    tier: 'monthly' | 'quarterly' | 'annual';
    format?: 'dated' | 'studio_pro' | 'short';
    createdAt: string;
    expiresAt: string;
    usedAt: string | null;
    status: 'active' | 'used' | 'expired';
    deviceFingerprint?: string | null;
  }

  function genererCodeAcces(
    existing: Set<string>,
    format: 'dated' | 'short' | 'studio_pro' = 'dated',
    tier: 'monthly' | 'quarterly' | 'annual' = 'annual'
  ): string {
    const now = new Date();
    const yearTag = String(now.getUTCFullYear()).slice(-2);
    const dateStamp = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}${String(now.getUTCDate()).padStart(2, '0')}`;
    const datedTierTag = tier === 'monthly' ? '1M' : tier === 'quarterly' ? '3M' : '1Y';
    const studioTierTag = tier === 'monthly' ? '1M' : tier === 'quarterly' ? '3M' : '12M';

    for (let attempt = 0; attempt < 30; attempt += 1) {
      let candidate = '';
      if (format === 'dated') {
        let uid = '';
        for (let i = 0; i < 4; i += 1) {
          uid += ACCESS_CODE_ALPHA[crypto.randomInt(0, ACCESS_CODE_ALPHA.length)];
        }
        candidate = `MV-${datedTierTag}-${dateStamp}-${uid}`;
      } else if (format === 'studio_pro') {
        let suffix = '';
        for (let i = 0; i < 6; i += 1) {
          suffix += ACCESS_CODE_ALPHA[crypto.randomInt(0, ACCESS_CODE_ALPHA.length)];
        }
        candidate = `MV-${studioTierTag}-${yearTag}-${suffix}`;
      } else {
        const digits = String(crypto.randomInt(0, 10000)).padStart(4, '0');
        const c1 = ACCESS_CODE_ALPHA[crypto.randomInt(0, ACCESS_CODE_ALPHA.length)];
        const c2 = ACCESS_CODE_ALPHA[crypto.randomInt(0, ACCESS_CODE_ALPHA.length)];
        candidate = `MV-${digits}-${c1}${c2}`;
      }
      if (!existing.has(candidate)) {
        return candidate;
      }
    }
    const fallbackDigits = String(crypto.randomInt(1000, 9999));
    return `MV-${fallbackDigits}-${crypto.randomBytes(1).toString('hex').toUpperCase()}`;
  }

  function readAccessCodesStore(): StoredAccessCode[] {
    try {
      if (!fs.existsSync(ACCESS_CODES_FILE)) return [];
      const raw = fs.readFileSync(ACCESS_CODES_FILE, 'utf8');
      const parsed = JSON.parse(raw) as { codes?: StoredAccessCode[] };
      if (!parsed || !Array.isArray(parsed.codes)) return [];
      const now = Date.now();
      return parsed.codes.map((item) => {
        if (item.status === 'active' && new Date(item.expiresAt).getTime() <= now) {
          return { ...item, status: 'expired' };
        }
        return item;
      });
    } catch {
      return [];
    }
  }

  function writeAccessCodesStore(codes: StoredAccessCode[]): void {
    fs.mkdirSync(ACCESS_CODES_DIR, { recursive: true });
    fs.writeFileSync(
      ACCESS_CODES_FILE,
      JSON.stringify(
        {
          schema: 'marinevision.access_codes/v1',
          updated_at: new Date().toISOString(),
          codes,
        },
        null,
        2
      ),
      'utf8'
    );
  }

  app.get('/api/access-codes', requireAdmin, (_req: Request, res: Response) => {
    const codes = readAccessCodesStore();
    res.json({ codes });
  });

  app.post('/api/access-codes/generate', requireAdmin, (req: Request, res: Response) => {
    const rawTier = typeof req.body?.tier === 'string' ? req.body.tier.trim() : 'annual';
    const tier: 'monthly' | 'quarterly' | 'annual' =
      rawTier === 'quarterly' ? 'quarterly' : rawTier === 'monthly' ? 'monthly' : 'annual';
    const format: 'dated' | 'short' | 'studio_pro' =
      req.body?.format === 'short'
        ? 'short'
        : req.body?.format === 'studio_pro'
          ? 'studio_pro'
          : 'dated';
    const rawCount = Number(req.body?.count);
    const count =
      Number.isFinite(rawCount) && rawCount >= 1 && rawCount <= 10 ? Math.round(rawCount) : 1;
    const rawDays = Number(req.body?.validDays);
    const validDays =
      Number.isFinite(rawDays) && rawDays >= 1 && rawDays <= 365
        ? Math.round(rawDays)
        : tier === 'annual'
          ? 365
          : tier === 'quarterly'
            ? 90
            : 30;

    const existingList = readAccessCodesStore();
    const existingSet = new Set(existingList.map((c) => c.code));
    const now = new Date();
    const expiresAt = new Date(now.getTime() + validDays * 24 * 60 * 60 * 1000);
    const created: StoredAccessCode[] = [];

    for (let i = 0; i < count; i += 1) {
      const code = genererCodeAcces(existingSet, format, tier);
      existingSet.add(code);
      created.push({
        code,
        tier,
        format,
        createdAt: now.toISOString(),
        expiresAt: expiresAt.toISOString(),
        usedAt: null,
        status: 'active',
      });
    }

    writeAccessCodesStore([...created, ...existingList]);
    res.status(201).json({ ok: true, record: created[0], records: created });
  });

  app.delete('/api/access-codes/:code', requireAdmin, (req: Request, res: Response) => {
    const target = String(req.params.code || '').trim().toUpperCase();
    if (!ACCESS_CODE_PATTERN.test(target)) {
      res.status(400).json({ error: 'Format de code invalide.' });
      return;
    }
    const existingList = readAccessCodesStore();
    const filtered = existingList.filter((item) => item.code !== target);
    if (filtered.length === existingList.length) {
      res.status(404).json({ error: 'Code introuvable.' });
      return;
    }
    writeAccessCodesStore(filtered);
    res.json({ ok: true, removed: target });
  });

  app.post('/api/access-codes/verify', (req: Request, res: Response) => {
    if (!checkRateLimit(req, res)) return;
    const rawCode = typeof req.body?.code === 'string' ? req.body.code.trim().toUpperCase() : '';
    const rawFp =
      typeof req.body?.deviceFingerprint === 'string'
        ? req.body.deviceFingerprint.trim().toUpperCase().slice(0, 32)
        : '';
    const deviceFingerprint = /^MV-FP-[A-Z0-9]{6,20}$/.test(rawFp) ? rawFp : null;
    if (!ACCESS_CODE_PATTERN.test(rawCode)) {
      res.status(400).json({
        valid: false,
        error: 'Format invalide (MV-[DURÉE]-[DATE]-[ID_UNIQUE], MV-12M-26-XXXXXX ou MV-XXXX-XX).',
      });
      return;
    }

    const codes = readAccessCodesStore();
    const idx = codes.findIndex((item) => item.code === rawCode);
    if (idx === -1) {
      res.status(404).json({
        valid: false,
        error: 'Code d’accès introuvable ou non reconnu.',
      });
      return;
    }

    const match = codes[idx];
    if (match.status === 'used' || match.usedAt) {
      res.status(409).json({
        valid: false,
        error: 'Ce code temporaire a déjà été utilisé.',
      });
      return;
    }

    if (match.status === 'expired' || new Date(match.expiresAt).getTime() <= Date.now()) {
      codes[idx] = { ...match, status: 'expired' };
      writeAccessCodesStore(codes);
      res.status(410).json({
        valid: false,
        error: 'Ce code temporaire est expiré.',
      });
      return;
    }

    const usedAt = new Date().toISOString();
    codes[idx] = { ...match, status: 'used', usedAt, deviceFingerprint };
    writeAccessCodesStore(codes);

    res.json({
      valid: true,
      code: match.code,
      tier: match.tier,
      expiresAt: match.expiresAt,
      usedAt,
      deviceFingerprint,
    });
  });

  // --- Modular data_points.json Persistence (nom, region, lat, lon, note) ---
  const DATA_POINTS_RUNTIME_FILE = path.join(ACCESS_CODES_DIR, 'data_points.json');
  const DATA_POINTS_PUBLIC_FILE = path.resolve(__dirname, 'public', 'data_points.json');

  interface StoredDataPoint {
    id: string;
    nom: string;
    region: string;
    type: 'mouillage' | 'peche' | 'danger' | 'navigation';
    lat: number;
    lon: number;
    gps: {
      lat: number;
      lon: number;
      datum: 'WGS84';
    };
    note: string;
    updated_at: string;
  }

  function readDataPointsStore(): StoredDataPoint[] {
    for (const candidate of [DATA_POINTS_RUNTIME_FILE, DATA_POINTS_PUBLIC_FILE]) {
      try {
        if (!fs.existsSync(candidate)) continue;
        const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as {
          points?: Array<Partial<StoredDataPoint>>;
        };
        if (parsed && Array.isArray(parsed.points)) {
          return parsed.points.map((item, index) => {
            const lat = Number(item.lat) || 0;
            const lon = Number(item.lon) || 0;
            return {
              id:
                typeof item.id === 'string' && item.id.trim()
                  ? item.id.trim()
                  : `POI_MED_${String(index + 1).padStart(3, '0')}`,
              nom: String(item.nom || `POI ${index + 1}`),
              region: String(item.region || 'Méditerranée'),
              type:
                item.type === 'peche' || item.type === 'danger' || item.type === 'navigation'
                  ? item.type
                  : 'mouillage',
              lat,
              lon,
              gps: {
                lat,
                lon,
                datum: 'WGS84',
              },
              note: String(item.note || ''),
              updated_at:
                typeof item.updated_at === 'string' && item.updated_at.trim()
                  ? item.updated_at
                  : new Date().toISOString(),
            };
          });
        }
      } catch {
        // try next source
      }
    }
    return [];
  }

  function writeDataPointsStore(points: StoredDataPoint[]): void {
    fs.mkdirSync(ACCESS_CODES_DIR, { recursive: true });
    fs.writeFileSync(
      DATA_POINTS_RUNTIME_FILE,
      JSON.stringify(
        {
          schema: 'marinevision.data_points/v2',
          app: 'MarineVision AI',
          storage: 'visionia_memoire',
          updated_at: new Date().toISOString(),
          points,
        },
        null,
        2
      ),
      'utf8'
    );
  }

  app.get('/api/data-points', (_req: Request, res: Response) => {
    res.json({
      schema: 'marinevision.data_points/v2',
      points: readDataPointsStore(),
    });
  });

  app.post('/api/data-points', requireAdmin, (req: Request, res: Response) => {
    const rawPoint = req.body?.point;
    const rawList = req.body?.points;
    const existing = readDataPointsStore();

    const sanitizePoint = (item: unknown, idxOffset = 0): StoredDataPoint | null => {
      if (!item || typeof item !== 'object') return null;
      const obj = item as Record<string, unknown>;
      const nom = typeof obj.nom === 'string' ? obj.nom.trim().slice(0, 120) : '';
      const region =
        typeof obj.region === 'string' && obj.region.trim()
          ? obj.region.trim().slice(0, 80)
          : 'Méditerranée';
      const lat = Number(obj.lat);
      const lon = Number(obj.lon);
      const note =
        typeof obj.note === 'string' ? obj.note.trim().slice(0, 300) : 'Point enregistré';
      const rawType = typeof obj.type === 'string' ? obj.type.trim().toLowerCase() : 'mouillage';
      const type: StoredDataPoint['type'] =
        rawType === 'peche' || rawType === 'danger' || rawType === 'navigation'
          ? rawType
          : 'mouillage';
      if (
        !nom ||
        !Number.isFinite(lat) ||
        lat < -90 ||
        lat > 90 ||
        !Number.isFinite(lon) ||
        lon < -180 ||
        lon > 180
      ) {
        return null;
      }
      const cleanLat = Number(lat.toFixed(5));
      const cleanLon = Number(lon.toFixed(5));
      const id =
        typeof obj.id === 'string' && /^POI_MED_[A-Z0-9_]+$/i.test(obj.id.trim())
          ? obj.id.trim().toUpperCase()
          : `POI_MED_${String(existing.length + 1 + idxOffset).padStart(3, '0')}`;

      return {
        id,
        nom,
        region,
        type,
        lat: cleanLat,
        lon: cleanLon,
        gps: {
          lat: cleanLat,
          lon: cleanLon,
          datum: 'WGS84',
        },
        note,
        updated_at: new Date().toISOString(),
      };
    };

    if (Array.isArray(rawList)) {
      const cleaned = rawList
        .map((item, idx) => sanitizePoint(item, idx))
        .filter((p): p is StoredDataPoint => p !== null);
      writeDataPointsStore(cleaned);
      res.json({ ok: true, count: cleaned.length, points: cleaned });
      return;
    }

    const single = sanitizePoint(rawPoint, 0);
    if (!single) {
      res.status(400).json({ error: 'Point GPS invalide (nom, lat, lon requis).' });
      return;
    }

    const existingIdx = existing.findIndex(
      (p) => p.nom.toLowerCase() === single.nom.toLowerCase()
    );
    const next =
      existingIdx >= 0
        ? existing.map((p, idx) => (idx === existingIdx ? { ...single, id: p.id } : p))
        : [single, ...existing];
    writeDataPointsStore(next);
    res.status(201).json({ ok: true, point: single, count: next.length });
  });

  if (process.env.NODE_ENV !== 'production') {
    const viteModule = await import('vite');
    const vite = await viteModule.createServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build dist/introuvable.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Marina Visionnaire server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
