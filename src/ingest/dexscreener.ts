import { LaunchCandidate } from '../types';

const DEXSCREENER_API = 'https://api.dexscreener.com/v1';

/**
 * DEX Screener pair info
 */
interface DexPair {
  pairAddress: string;
  baseToken: {
    address: string;
    name: string;
    symbol: string;
  };
  quoteToken?: {
    address: string;
    name: string;
    symbol: string;
  };
  priceUsd?: string;
  liquidity?: {
    usd?: number;
  };
  volume?: {
    h24?: number;
  };
  chainId?: string;
}

/**
 * DEX Screener token profile
 */
interface TokenProfile {
  tokenAddress: string;
  profile?: {
    symbol: string;
    name: string;
  };
  boosts?: {
    active?: number;
  };
}

/**
 * DEX Screener community takeover
 */
interface CommunityTakeover {
  tokenAddress: string;
  takeover?: boolean;
  boosted?: boolean;
}

/**
 * Search for token pairs on DEX Screener
 * Tokens appear automatically once added to liquidity pool with at least one transaction
 */
export async function searchPairs(
  query: string,
  limit: number = 20
): Promise<DexPair[]> {
  console.log(`[ingest:dexscreener] Searching pairs for "${query}"`);

  const url = `${DEXSCREENER_API}/search?q=${encodeURIComponent(query)}`;

  try {
    const res = await fetch(url, {
      headers: { 'Accept': 'application/json' },
    });

    if (!res.ok) {
      console.error(`[ingest:dexscreener] HTTP ${res.status} for pair search`);
      return [];
    }

    const data = await res.json() as { pairs?: DexPair[] };
    const pairs = (data.pairs || []).slice(0, limit);

    console.log(`[ingest:dexscreener] Found ${pairs.length} pairs`);
    return pairs;
  } catch (err: any) {
    console.error(`[ingest:dexscreener] Pair search failed: ${err.message}`);
    return [];
  }
}

/**
 * Get latest token profiles (includes boosts and ads)
 * Provides attention signals for trending tokens
 */
export async function getTokenProfiles(
  limit: number = 100
): Promise<TokenProfile[]> {
  console.log(`[ingest:dexscreener] Fetching token profiles (limit=${limit})`);

  const url = `${DEXSCREENER_API}/token-profiles/latest`;

  try {
    const res = await fetch(url, {
      headers: { 'Accept': 'application/json' },
    });

    if (!res.ok) {
      console.error(`[ingest:dexscreener] HTTP ${res.status} for profiles`);
      return [];
    }

    const data = await res.json() as TokenProfile[];
    console.log(`[ingest:dexscreener] Found ${data.length} profiles`);
    return data.slice(0, limit);
  } catch (err: any) {
    console.error(`[ingest:dexscreener] Profiles fetch failed: ${err.message}`);
    return [];
  }
}

/**
 * Get latest community takeovers
 */
export async function getCommunityTakeovers(): Promise<CommunityTakeover[]> {
  console.log(`[ingest:dexscreener] Fetching community takeovers`);

  const url = `${DEXSCREENER_API}/communities`;

  try {
    const res = await fetch(url, {
      headers: { 'Accept': 'application/json' },
    });

    if (!res.ok) {
      console.error(`[ingest:dexscreener] HTTP ${res.status} for communities`);
      return [];
    }

    const data = await res.json() as CommunityTakeover[];
    console.log(`[ingest:dexscreener] Found ${data.length} community takeovers`);
    return data;
  } catch (err: any) {
    console.error(`[ingest:dexscreener] Communities fetch failed: ${err.message}`);
    return [];
  }
}

/**
 * Convert DEX Screener pair to LaunchCandidate
 */
export function pairToCandidate(
  pair: DexPair,
  seenIds: Set<string>
): LaunchCandidate | null {
  if (!pair.baseToken?.address) {
    return null;
  }

  const id = `dexscreener-${pair.pairAddress}`;
  if (seenIds.has(id)) {
    return null;
  }

  const candidate: LaunchCandidate = {
    id,
    source: 'dexscreener',
    mintAddress: pair.baseToken.address,
    symbol: pair.baseToken.symbol,
    name: pair.baseToken.name,
    creatorAddress: 'unknown',
    createdAt: new Date().toISOString(),
    initialLiquidity: pair.liquidity?.usd,
    firstSeenAt: new Date().toISOString(),
    platform: 'unknown',
    idempotencyKey: id,
    sourceTrace: [`dexscreener:pair:${pair.pairAddress}`],
  };

  seenIds.add(id);
  return candidate;
}

/**
 * Calculate attention score from DEX Screener signals
 * Combines boosts, takeovers, and trading volume
 */
export function calculateAttentionScore(
  pair: DexPair | null,
  profile: TokenProfile | null,
  takeover: CommunityTakeover | null
): number {
  let score = 0;

  // Boost active gives significant attention signal
  if (profile?.boosts?.active && profile.boosts.active > 0) {
    score += 0.3;
  }

  // Community takeover indicates attention
  if (takeover?.takeover || takeover?.boosted) {
    score += 0.2;
  }

  // Trading volume indicates organic attention
  if (pair?.volume?.h24 && pair.volume.h24 > 10000) {
    score += 0.2;
    if (pair.volume.h24 > 100000) {
      score += 0.1;
    }
  }

  // Liquidity indicates visibility
  if (pair?.liquidity?.usd && pair.liquidity.usd > 5000) {
    score += 0.2;
  }

  return Math.min(1, score);
}