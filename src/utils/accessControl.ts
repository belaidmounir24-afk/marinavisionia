import {
  ManualLicenseRecord,
  MarineFeatureKey,
  MarineToolsConfig,
  PricingPlanConfig,
  SubscriptionTier,
} from '../types/marine';

export const PROJECT_CONTACT = {
  organization: 'Marina Visionnaire · MarineVision AI',
  version: '1.0.0',
  phone: '+213 6 97 29 60 59',
  email: 'belaid.mounir.40@gmail.com',
  supportEmail: 'support@marina-visionnaire.com',
  region: 'Méditerranée',
} as const;

export const DEVICE_FINGERPRINT_STORAGE_KEY = 'marina_device_fingerprint';

export const DEFAULT_MARINE_TOOLS_CONFIG: MarineToolsConfig = {
  schema: 'marine_tools_config.json',
  active_plan: 'free',
  plans: [
    {
      id: 'monthly',
      label: '1 mois',
      price_eur: 20,
      billing_cycle: 'Mensuel · 1 mois',
    },
    {
      id: 'quarterly',
      label: '3 mois',
      price_eur: 50,
      billing_cycle: 'Trimestriel · 3 mois',
    },
    {
      id: 'annual',
      label: 'PRO · 1 an',
      price_eur: 89,
      billing_cycle: 'Annuel PRO · 89 €/an',
    },
  ],
  pricing_revised: true,
  features: {
    ais_stream: {
      label: 'Flux AIS Temps Réel (AISStream)',
      required_tier: 'premium',
      enabled: true,
    },
    collision_ai_alerts: {
      label: 'Alertes Collision IA & Geofencing (/ollama)',
      required_tier: 'premium',
      enabled: true,
    },
    unlimited_history: {
      label: 'Historique Trajets Illimité (visionia_memoire)',
      required_tier: 'premium',
      enabled: true,
    },
    ollama_ai_scan: {
      label: 'Analyse Bathymétrique IA (/ollama)',
      required_tier: 'premium',
      enabled: true,
    },
    excel_auto_log: {
      label: 'Auto-Log Trajets Excel (60s)',
      required_tier: 'premium',
      enabled: true,
    },
    compass_gps: {
      label: 'Compas Magnétique + GPS Natif',
      required_tier: 'free',
      enabled: true,
    },
    bathymetry_3d: {
      label: 'Calques Bathymétriques & Satellite',
      required_tier: 'free',
      enabled: true,
    },
    nmea_bridge: {
      label: 'Passerelle NMEA 0183 ($GNRMC)',
      required_tier: 'free',
      enabled: true,
    },
  },
  sensors_api: {
    geolocation: 'navigator.geolocation',
    compass: 'DeviceOrientationEvent',
    ais_provider: 'AISStream',
  },
};

export const TURNKEY_LICENSE_PRESETS: Array<{
  code: string;
  tier: Exclude<SubscriptionTier, 'free'>;
  label: string;
}> = [
  { code: 'MV-1M-2026', tier: 'monthly', label: '1 mois (20 €)' },
  { code: 'MV-3M-2026', tier: 'quarterly', label: '3 mois (50 €)' },
  { code: 'MV-1Y-2026', tier: 'annual', label: 'PRO · 1 an (89 €/an)' },
];

export function getDeviceFingerprint(): string {
  if (typeof navigator === 'undefined') {
    return 'MV-FP-SERVER';
  }
  const ua = navigator.userAgent || 'unknown-ua';
  const lang = navigator.language || 'fr';
  const cores = typeof navigator.hardwareConcurrency === 'number' ? navigator.hardwareConcurrency : 0;
  const screenInfo =
    typeof window !== 'undefined' && window.screen
      ? `${window.screen.width}x${window.screen.height}x${window.screen.colorDepth}`
      : '0x0';
  let tz = 'UTC';
  try {
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    // ignore timezone errors
  }

  const raw = `${ua}|${lang}|${cores}|${screenInfo}|${tz}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(16).toUpperCase().padStart(8, '0');
  const part2 = (h2 >>> 0).toString(16).toUpperCase().padStart(8, '0').slice(0, 4);
  return `MV-FP-${part1}${part2}`;
}

export function normalizeSubscriptionTier(rawTier?: string): SubscriptionTier {
  const val = (rawTier || '').toLowerCase();
  if (val === 'free') return 'free';
  if (val === 'monthly' || val === '1m' || val === 'weekly') return 'monthly';
  if (val === 'quarterly' || val === '3m') return 'quarterly';
  if (val === 'annual' || val === '1y' || val === 'yearly' || val === 'one_time') return 'annual';
  return 'free';
}

export function validateLicenseCode(
  rawCode: string
): { valid: boolean; tier: Exclude<SubscriptionTier, 'free'>; normalized: string } {
  const normalized = String(rawCode || '')
    .trim()
    .toUpperCase();
  if (!normalized) {
    return { valid: false, tier: 'monthly', normalized: '' };
  }
  const preset = TURNKEY_LICENSE_PRESETS.find((p) => p.code === normalized);
  if (preset) {
    return { valid: true, tier: preset.tier, normalized };
  }
  if (/^MV-[A-Z0-9]{2,}-[A-Z0-9]{2,}$/.test(normalized)) {
    const tier: Exclude<SubscriptionTier, 'free'> =
      normalized.includes('1M') || normalized.includes('WEEK')
        ? 'monthly'
        : normalized.includes('3M')
          ? 'quarterly'
          : 'annual';
    return { valid: true, tier, normalized };
  }
  return { valid: false, tier: 'monthly', normalized };
}

export const EMPTY_MANUAL_LICENSE: ManualLicenseRecord = {
  code: '',
  tier: 'annual',
  provider: 'Manuel',
  status: 'none',
  activatedAt: '',
  storedIn: 'visionia_memoire',
};

export interface AccessCheckResult {
  allowed: boolean;
  reason: string;
  deviceMatched: boolean;
  fingerprint: string;
  tier: SubscriptionTier;
}

export function checkAccess(
  feature: MarineFeatureKey,
  toolsConfig: MarineToolsConfig,
  license?: ManualLicenseRecord
): AccessCheckResult {
  const fingerprint = getDeviceFingerprint();
  const rule = toolsConfig.features[feature];
  if (!rule || !rule.enabled) {
    return {
      allowed: false,
      reason: 'Fonctionnalité désactivée dans la configuration.',
      deviceMatched: true,
      fingerprint,
      tier: toolsConfig.active_plan,
    };
  }
  if (rule.required_tier === 'free') {
    return {
      allowed: true,
      reason: 'Accès Free inclus.',
      deviceMatched: true,
      fingerprint,
      tier: toolsConfig.active_plan,
    };
  }
  if (toolsConfig.active_plan === 'free') {
    return {
      allowed: false,
      reason: 'Fonctionnalité PRO (89 €/an) verrouillée en Mode Free.',
      deviceMatched: true,
      fingerprint,
      tier: 'free',
    };
  }
  if (
    license &&
    license.status === 'active' &&
    license.deviceFingerprint &&
    license.deviceFingerprint !== fingerprint
  ) {
    return {
      allowed: false,
      reason: `Verrouillage matériel : licence liée à ${license.deviceFingerprint} (appareil actuel ${fingerprint}).`,
      deviceMatched: false,
      fingerprint,
      tier: toolsConfig.active_plan,
    };
  }
  return {
    allowed: true,
    reason: 'Licence PRO vérifiée sur cet appareil.',
    deviceMatched: true,
    fingerprint,
    tier: toolsConfig.active_plan,
  };
}

export function hasAccess(
  feature: MarineFeatureKey,
  toolsConfig: MarineToolsConfig,
  license?: ManualLicenseRecord
): boolean {
  return checkAccess(feature, toolsConfig, license).allowed;
}

export interface RenderedToolItem {
  key: MarineFeatureKey;
  label: string;
  tier: 'free' | 'premium';
  unlocked: boolean;
  reason: string;
}

export function getRenderToolsGroups(
  toolsConfig: MarineToolsConfig,
  license?: ManualLicenseRecord
): { freeTools: RenderedToolItem[]; proTools: RenderedToolItem[]; fingerprint: string } {
  const fingerprint = getDeviceFingerprint();
  const freeTools: RenderedToolItem[] = [];
  const proTools: RenderedToolItem[] = [];

  (Object.keys(toolsConfig.features) as MarineFeatureKey[]).forEach((key) => {
    const rule = toolsConfig.features[key];
    const verdict = checkAccess(key, toolsConfig, license);
    const item: RenderedToolItem = {
      key,
      label: rule.label,
      tier: rule.required_tier,
      unlocked: verdict.allowed,
      reason: verdict.reason,
    };
    if (rule.required_tier === 'free') {
      freeTools.push(item);
    } else {
      proTools.push(item);
    }
  });

  return { freeTools, proTools, fingerprint };
}

export function isWeeklyPricingAnomalous(plans: PricingPlanConfig[]): boolean {
  const m1 = plans.find((p) => p.id === 'monthly');
  const y1 = plans.find((p) => p.id === 'annual');
  if (!m1 || !y1) return false;
  return m1.price_eur >= y1.price_eur;
}

export function getTierLabel(tier: SubscriptionTier): string {
  switch (tier) {
    case 'monthly':
    case 'weekly':
      return 'PRO · 1 mois (20 €)';
    case 'quarterly':
      return 'PRO · 3 mois (50 €)';
    case 'annual':
    case 'yearly':
    case 'one_time':
      return 'PRO · 89 €/an';
    default:
      return 'Mode Free (Gratuit)';
  }
}

export interface TemporaryAccessCodeRecord {
  code: string;
  tier: Exclude<SubscriptionTier, 'free'>;
  format?: 'dated' | 'studio_pro' | 'short';
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
  status: 'active' | 'used' | 'expired';
  deviceFingerprint?: string | null;
}

const ACCESS_CODE_ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export interface KeyStructureValidationResult {
  valid: boolean;
  format: 'dated' | 'studio_pro' | 'short' | 'unknown';
  tier: Exclude<SubscriptionTier, 'free'>;
  dateTag: string | null;
  uniqueId: string | null;
  reason: string;
}

export function validerStructureClePremium(rawCode: string): KeyStructureValidationResult {
  const clean = String(rawCode || '').trim().toUpperCase();
  if (!clean) {
    return {
      valid: false,
      format: 'unknown',
      tier: 'annual',
      dateTag: null,
      uniqueId: null,
      reason: 'Saisissez une clé au format MV-[DURÉE]-[DATE]-[ID_UNIQUE].',
    };
  }

  const datedMatch = clean.match(/^MV-(1M|3M|1Y)-(\d{4})(\d{2})(\d{2})-([A-Z0-9]{4,6})$/);
  if (datedMatch) {
    const [, durTag, yyyyStr, mmStr, ddStr, uid] = datedMatch;
    const yyyy = Number(yyyyStr);
    const mm = Number(mmStr);
    const dd = Number(ddStr);
    const dateObj = new Date(Date.UTC(yyyy, mm - 1, dd));
    const dateValid =
      dateObj.getUTCFullYear() === yyyy &&
      dateObj.getUTCMonth() === mm - 1 &&
      dateObj.getUTCDate() === dd;

    if (!dateValid) {
      return {
        valid: false,
        format: 'dated',
        tier: durTag === '1M' ? 'monthly' : durTag === '3M' ? 'quarterly' : 'annual',
        dateTag: `${yyyyStr}${mmStr}${ddStr}`,
        uniqueId: uid,
        reason: 'Date intégrée dans la clé invalide (YYYYMMDD attendu).',
      };
    }

    const tier: Exclude<SubscriptionTier, 'free'> =
      durTag === '1M' ? 'monthly' : durTag === '3M' ? 'quarterly' : 'annual';
    return {
      valid: true,
      format: 'dated',
      tier,
      dateTag: `${yyyyStr}${mmStr}${ddStr}`,
      uniqueId: uid,
      reason: `Structure MV-${durTag}-${yyyyStr}${mmStr}${ddStr}-${uid} valide (${getTierLabel(tier)}).`,
    };
  }

  const studioMatch = clean.match(/^MV-(1M|3M|12M)-(\d{2})-([A-Z0-9]{6})$/);
  if (studioMatch) {
    const [, durTag, yyStr, uid] = studioMatch;
    const tier: Exclude<SubscriptionTier, 'free'> =
      durTag === '1M' ? 'monthly' : durTag === '3M' ? 'quarterly' : 'annual';
    return {
      valid: true,
      format: 'studio_pro',
      tier,
      dateTag: `20${yyStr}`,
      uniqueId: uid,
      reason: `Format Studio Pro valide (${getTierLabel(tier)}).`,
    };
  }

  if (/^MV-\d{4}-[A-Z0-9]{2}$/.test(clean)) {
    return {
      valid: true,
      format: 'short',
      tier: 'monthly',
      dateTag: null,
      uniqueId: clean.slice(3),
      reason: 'Format court Invité valide.',
    };
  }

  const compactMatch = clean.match(/^MV-([A-Z0-9]{2,4})-(\d{4})$/);
  if (compactMatch) {
    const [, prefixTag, yearStr] = compactMatch;
    const tier: Exclude<SubscriptionTier, 'free'> =
      prefixTag === '1M'
        ? 'monthly'
        : prefixTag === '3M'
          ? 'quarterly'
          : 'annual';
    return {
      valid: true,
      format: 'short',
      tier,
      dateTag: yearStr,
      uniqueId: prefixTag,
      reason: `Format MV-XX-AAAA valide (${getTierLabel(tier)}).`,
    };
  }

  return {
    valid: false,
    format: 'unknown',
    tier: 'annual',
    dateTag: null,
    uniqueId: null,
    reason: 'Format non reconnu. Attendu : MV-[DURÉE]-[DATE]-[ID_UNIQUE] ou MV-XX-AAAA.',
  };
}

export function genererCodeAcces(
  format: 'dated' | 'short' | 'studio_pro' = 'dated',
  tier: Exclude<SubscriptionTier, 'free'> = 'annual'
): string {
  const now = new Date();
  const dateStamp = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}${String(now.getUTCDate()).padStart(2, '0')}`;

  if (format === 'dated') {
    const tierTag = tier === 'monthly' || tier === 'weekly' ? '1M' : tier === 'quarterly' ? '3M' : '1Y';
    let uid = '';
    for (let i = 0; i < 4; i += 1) {
      uid += ACCESS_CODE_ALPHA[randomIndex(ACCESS_CODE_ALPHA.length)];
    }
    return `MV-${tierTag}-${dateStamp}-${uid}`;
  }

  if (format === 'studio_pro') {
    const yearTag = String(now.getUTCFullYear()).slice(-2);
    const tierTag = tier === 'monthly' || tier === 'weekly' ? '1M' : tier === 'quarterly' ? '3M' : '12M';
    let suffix = '';
    for (let i = 0; i < 6; i += 1) {
      suffix += ACCESS_CODE_ALPHA[randomIndex(ACCESS_CODE_ALPHA.length)];
    }
    return `MV-${tierTag}-${yearTag}-${suffix}`;
  }

  const bytes = new Uint8Array(6);
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const numVal = ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
  const digits = String(numVal % 10000).padStart(4, '0');
  const c1 = ACCESS_CODE_ALPHA[bytes[4] % ACCESS_CODE_ALPHA.length];
  const c2 = ACCESS_CODE_ALPHA[bytes[5] % ACCESS_CODE_ALPHA.length];
  return `MV-${digits}-${c1}${c2}`;
}

export function buildClientOnboardingMessage(
  code: string,
  tier: Exclude<SubscriptionTier, 'free'>,
  expiresAtIso: string
): string {
  const expDate = new Date(expiresAtIso).toLocaleDateString('fr-FR');
  return [
    `Bonjour, voici votre clé d'accès Marina Visionnaire v${PROJECT_CONTACT.version} (${getTierLabel(tier)}) :`,
    `Clé : ${code}`,
    `Validité : jusqu'au ${expDate} (verrouillage matériel sur votre appareil)`,
    `Pour passer du Mode Free au Mode PRO (AISStream & Alertes IA débloqués), ouvrez l'app puis cliquez sur « Activer mon accès Premium » dans le tableau Bento ou Paramètres.`,
    `Support : ${PROJECT_CONTACT.supportEmail} · ${PROJECT_CONTACT.phone}`,
  ].join('\n');
}

export interface PasswordGeneratorOptions {
  avecSymboles?: boolean;
  avecMajuscules?: boolean;
  avecChiffres?: boolean;
}

const PWD_LOWER = 'abcdefghijkmnopqrstuvwxyz';
const PWD_UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const PWD_DIGITS = '23456789';
const PWD_SYMBOLS = '!@#$%&*-_+=';

function randomIndex(max: number): number {
  if (max <= 1) return 0;
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    const limit = Math.floor(0x100000000 / max) * max;
    const buf = new Uint32Array(1);
    let val = 0;
    do {
      globalThis.crypto.getRandomValues(buf);
      val = buf[0];
    } while (val >= limit);
    return val % max;
  }
  return Math.floor(Math.random() * max);
}

export function genererMotDePasse(
  longueur = 14,
  options: PasswordGeneratorOptions = {}
): string {
  const len = Math.max(8, Math.min(64, Math.round(longueur)));
  const useUpper = options.avecMajuscules !== false;
  const useDigits = options.avecChiffres !== false;
  const useSymbols = options.avecSymboles !== false;

  const pools = [PWD_LOWER];
  if (useUpper) pools.push(PWD_UPPER);
  if (useDigits) pools.push(PWD_DIGITS);
  if (useSymbols) pools.push(PWD_SYMBOLS);

  const combined = pools.join('');
  const chars: string[] = [];

  for (const pool of pools) {
    if (chars.length < len) {
      chars.push(pool[randomIndex(pool.length)]);
    }
  }
  while (chars.length < len) {
    chars.push(combined[randomIndex(combined.length)]);
  }

  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomIndex(i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }

  return chars.join('');
}

export function buildAndroidModularSnippet(): string {
  return [
    '// Module JavaScript Marina Visionnaire v1.0.0 (compatible Android · Acode / Spck)',
    'function getDeviceFingerprint() {',
    '  const raw = `${navigator.userAgent}|${navigator.language}|${screen.width}x${screen.height}`;',
    '  let hash = 0x811c9dc5;',
    '  for (let i = 0; i < raw.length; i++) {',
    '    hash ^= raw.charCodeAt(i);',
    '    hash = Math.imul(hash, 0x01000193);',
    '  }',
    "  return 'MV-FP-' + (hash >>> 0).toString(16).toUpperCase().padStart(8, '0');",
    '}',
    '',
    'function checkAccess(featureTier) {',
    "  if (featureTier === 'free') return true;",
    "  const status = localStorage.getItem('marina_premium_status');",
    "  const boundFp = localStorage.getItem('marina_device_fingerprint');",
    "  return status === 'active' && (!boundFp || boundFp === getDeviceFingerprint());",
    '}',
    '',
    'function renderTools(tools) {',
    '  const freeList = tools.filter((t) => t.tier === "free");',
    '  const proList = tools.filter((t) => t.tier === "pro" && checkAccess("pro"));',
    '  return { freeList, proList, fingerprint: getDeviceFingerprint() };',
    '}',
  ].join('\n');
}


