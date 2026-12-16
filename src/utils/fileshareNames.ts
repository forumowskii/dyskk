import type { FileShareDeviceType } from '../types/fileshare';

export const FILESHARE_ADJECTIVES = [
  'Flying',
  'Golden',
  'Wild',
  'Silver',
  'Swift',
  'Brave',
  'Cosmic',
  'Azure',
  'Crimson',
  'Amber',
  'Emerald',
  'Cobalt',
  'Electric',
  'Royal',
  'Noble',
  'Velvet',
  'Arctic',
  'Solar',
  'Nimble',
  'Stormy',
  'Coral',
  'Jade',
  'Lucky',
  'Silent',
] as const;

export const FILESHARE_ANIMALS = [
  'Fish',
  'Bison',
  'Fox',
  'Falcon',
  'Otter',
  'Lynx',
  'Dolphin',
  'Panda',
  'Wolf',
  'Owl',
  'Badger',
  'Penguin',
  'Gecko',
  'Moose',
  'Stag',
  'Flamingo',
  'Hawk',
  'Orca',
  'Toucan',
  'Jaguar',
  'Koala',
  'Seal',
  'Heron',
  'Puffin',
] as const;

export const ICONIC_ANIMAL_NAMES = [
  'Flying Fish',
  'Wild Bison',
  'Golden Bison',
  'Silver Fox',
  'Swift Falcon',
  'Brave Otter',
  'Cosmic Lynx',
  'Azure Dolphin',
  'Crimson Panda',
  'Amber Wolf',
  'Emerald Owl',
  'Arctic Penguin',
] as const;

const ANIMAL_COLOR_PALETTE = [
  { bg: '#E8F0FE', text: '#0B57D0', ring: '#C2E7FF' },
  { bg: '#E6F4EA', text: '#137333', ring: '#CEEAD6' },
  { bg: '#FEF7E0', text: '#B06000', ring: '#FEEFC3' },
  { bg: '#FCE8E6', text: '#C5221F', ring: '#FAD2CF' },
  { bg: '#F3E8FD', text: '#7627BB', ring: '#E9D2FD' },
  { bg: '#E4F7FB', text: '#007B83', ring: '#CBF0F8' },
];

export function generateRandomAnimalNickname(excludeNames?: Iterable<string>): string {
  const taken = new Set<string>();
  if (excludeNames) {
    for (const name of excludeNames) {
      taken.add(name.trim().toLowerCase());
    }
  }

  // First try a fresh iconic combination ~40% of the time so favorites like Flying Fish & Bison appear often
  if (Math.random() < 0.4) {
    const shuffledIconic = [...ICONIC_ANIMAL_NAMES].sort(() => Math.random() - 0.5);
    for (const candidate of shuffledIconic) {
      if (!taken.has(candidate.toLowerCase())) {
        return candidate;
      }
    }
  }

  for (let attempt = 0; attempt < 40; attempt += 1) {
    const adj =
      FILESHARE_ADJECTIVES[Math.floor(Math.random() * FILESHARE_ADJECTIVES.length)];
    const animal =
      FILESHARE_ANIMALS[Math.floor(Math.random() * FILESHARE_ANIMALS.length)];
    const candidate = `${adj} ${animal}`;
    if (!taken.has(candidate.toLowerCase())) {
      return candidate;
    }
  }

  const fallbackAdj =
    FILESHARE_ADJECTIVES[Math.floor(Math.random() * FILESHARE_ADJECTIVES.length)];
  const fallbackAnimal =
    FILESHARE_ANIMALS[Math.floor(Math.random() * FILESHARE_ANIMALS.length)];
  const suffix = Math.floor(10 + Math.random() * 89);
  return `${fallbackAdj} ${fallbackAnimal} ${suffix}`;
}

export function sanitizeNickname(raw: string): string {
  return raw
    .replace(/[\x00-\x1F\x7F<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 36);
}

export function normalizeRoomCode(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 20);
}

export function generateRandomRoomCode(): string {
  const words = [
    'FISH',
    'BISON',
    'FOX',
    'OWL',
    'LYNX',
    'HAWK',
    'ORCA',
    'SEAL',
    'WOLF',
    'BEAR',
    'DEER',
    'PUMA',
    'SWAN',
    'FROG',
    'DUCK',
    'CRAB',
  ];
  const word = words[Math.floor(Math.random() * words.length)];
  const num = Math.floor(100 + Math.random() * 900);
  return `${word}${num}`;
}

export function getPeerVisualTone(seed: string): {
  bg: string;
  text: string;
  ring: string;
  initials: string;
} {
  const clean = (seed || 'Device').trim();
  let hash = 0;
  for (let i = 0; i < clean.length; i += 1) {
    hash = (hash * 31 + clean.charCodeAt(i)) >>> 0;
  }
  const palette = ANIMAL_COLOR_PALETTE[hash % ANIMAL_COLOR_PALETTE.length];
  const parts = clean.split(/\s+/).filter(Boolean);
  const initials =
    parts.length >= 2
      ? `${parts[0][0] || ''}${parts[1][0] || ''}`.toUpperCase()
      : clean.slice(0, 2).toUpperCase();

  return {
    ...palette,
    initials: initials || 'FS',
  };
}

export function detectClientDeviceMetadata(): {
  deviceType: FileShareDeviceType;
  osLabel: string;
  browserLabel: string;
} {
  if (typeof navigator === 'undefined') {
    return { deviceType: 'desktop', osLabel: 'System', browserLabel: 'Przeglądarka' };
  }
  const ua = navigator.userAgent || '';
  const lower = ua.toLowerCase();
  const isIpadOs = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;

  let deviceType: FileShareDeviceType = 'desktop';
  if (/ipad|tablet|playbook|silk/.test(lower) || isIpadOs) {
    deviceType = 'tablet';
  } else if (/iphone|ipod|android.*mobile|windows phone|blackberry/.test(lower)) {
    deviceType = 'mobile';
  } else if (/android/.test(lower)) {
    deviceType = 'tablet';
  }

  let osLabel = 'Desktop';
  if (/iphone|ipad|ipod/.test(lower) || isIpadOs) {
    osLabel = 'iOS';
  } else if (/android/.test(lower)) {
    osLabel = 'Android';
  } else if (/windows/.test(lower)) {
    osLabel = 'Windows';
  } else if (/mac os x|macintosh/.test(lower)) {
    osLabel = 'macOS';
  } else if (/linux|cros/.test(lower)) {
    osLabel = /cros/.test(lower) ? 'ChromeOS' : 'Linux';
  }

  let browserLabel = 'Przeglądarka';
  if (/edg\//.test(lower)) {
    browserLabel = 'Edge';
  } else if (/opr\/|opera/.test(lower)) {
    browserLabel = 'Opera';
  } else if (/firefox|fxios/.test(lower)) {
    browserLabel = 'Firefox';
  } else if (/crios|chrome/.test(lower)) {
    browserLabel = 'Chrome';
  } else if (/safari/.test(lower)) {
    browserLabel = 'Safari';
  }

  return { deviceType, osLabel, browserLabel };
}
