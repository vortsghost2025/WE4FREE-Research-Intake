import { LaunchCandidate } from '../types';

const BIRDEYE_API = 'https://public-api.birdeye.so/api/v3';
const BIRDEYE_WS = 'wss://public-api.birdeye.so/ws';

/**
 * Birdeye REST client configuration
 */
interface BirdeyeConfig {
  apiKey: string;
  baseUrl?: string;
}

/**
 * Response types from Birdeye APIs
 */
interface MemeTokenInfo {
  address: string;
  symbol: string;
  name: string;
  creator: string;
  created_at: string;
  platform: string;
  progress?: number;
  liquidity?: number;
  market_cap?: number;
}

interface SecurityInfo {
  mintable: boolean;
  freezable: boolean;
  mutable_metadata: boolean;
  top_holders: Array<{
    address: string;
    percentage: number;
  }>;
}

/**
 * Fetch new meme tokens from Birdeye REST API
 * Uses meme_platform_enabled=true filter to include pump.fun
 */
export async function fetchMemeTokens(
  apikey: string,
  limit: number = 50,
  offset: number = 0
): Promise<LaunchCandidate[]> {
  console.log(`[ingest:birdeye] Fetching meme tokens (limit=${limit}, offset=${offset})`);

  const url = `${BIRDEYE_API}/token/meme?meme_platform_enabled=true&limit=${limit}&offset=${offset}`;

  try {
    const res = await fetch(url, {
      headers: {
        'X-API-KEY': apikey,
        'Accept': 'application/json',
      },
    });

    if (!res.ok) {
      console.error(`[ingest:birdeye] HTTP ${res.status} for meme tokens`);
      return [];
    }

    const data = await res.json() as { data?: { tokens?: MemeTokenInfo[] } };
    const tokens = data.data?.tokens || [];

    const candidates: LaunchCandidate[] = [];
    for (const token of tokens) {
      const candidate: LaunchCandidate = {
        id: token.address,
        source: 'birdeye-meme',
        mintAddress: token.address,
        symbol: token.symbol,
        name: token.name,
        creatorAddress: token.creator,
        createdAt: token.created_at,
        initialLiquidity: token.liquidity,
        firstSeenAt: new Date().toISOString(),
        platform: token.platform === 'pump_dot_fun' ? 'pump_dot_fun' : 'unknown',
        idempotencyKey: `${token.address}-${token.created_at}`,
        sourceTrace: [url],
      };
      candidates.push(candidate);
    }

    console.log(`[ingest:birdeye] Found ${candidates.length} meme tokens`);
    return candidates;
  } catch (err: any) {
    console.error(`[ingest:birdeye] Fetch failed: ${err.message}`);
    return [];
  }
}

/**
 * Fetch token security information from Birdeye
 */
export async function fetchTokenSecurity(
  apikey: string,
  mintAddress: string
): Promise<SecurityInfo | null> {
  console.log(`[ingest:birdeye] Fetching security info for ${mintAddress.slice(0, 8)}...`);

  const url = `${BIRDEYE_API}/token/security?address=${mintAddress}`;

  try {
    const res = await fetch(url, {
      headers: {
        'X-API-KEY': apikey,
        'Accept': 'application/json',
      },
    });

    if (!res.ok) {
      console.error(`[ingest:birdeye] HTTP ${res.status} for security info`);
      return null;
    }

    const data = await res.json() as { data?: SecurityInfo };
    return data.data || null;
  } catch (err: any) {
    console.error(`[ingest:birdeye] Security fetch failed: ${err.message}`);
    return null;
  }
}

/**
 * Fetch token creation info (creator address, creation time)
 */
export async function fetchTokenCreationInfo(
  apikey: string,
  mintAddress: string
): Promise<{ creator: string; created_at: string } | null> {
  console.log(`[ingest:birdeye] Fetching creation info for ${mintAddress.slice(0, 8)}...`);

  const url = `${BIRDEYE_API}/token/creation-info?address=${mintAddress}`;

  try {
    const res = await fetch(url, {
      headers: {
        'X-API-KEY': apikey,
        'Accept': 'application/json',
      },
    });

    if (!res.ok) {
      console.error(`[ingest:birdeye] HTTP ${res.status} for creation info`);
      return null;
    }

    const data = await res.json() as { data?: { creator: string; created_at: string } };
    return data.data || null;
  } catch (err: any) {
    console.error(`[ingest:birdeye] Creation info fetch failed: ${err.message}`);
    return null;
  }
}

/**
 * Fetch token top traders / wallet PnL data
 */
export async function fetchTokenTopTraders(
  apikey: string,
  mintAddress: string,
  limit: number = 10
): Promise<Array<{ wallet: string; pnl: number; volume: number }> | null> {
  console.log(`[ingest:birdeye] Fetching top traders for ${mintAddress.slice(0, 8)}...`);

  const url = `${BIRDEYE_API}/token/top-traders?address=${mintAddress}&limit=${limit}`;

  try {
    const res = await fetch(url, {
      headers: {
        'X-API-KEY': apikey,
        'Accept': 'application/json',
      },
    });

    if (!res.ok) {
      console.error(`[ingest:birdeye] HTTP ${res.status} for top traders`);
      return null;
    }

    const data = await res.json() as {
      data?: Array<{ wallet_address: string; pnl: number; volume: number }>;
    };

    return (data.data || []).map(t => ({
      wallet: t.wallet_address,
      pnl: t.pnl,
      volume: t.volume,
    }));
  } catch (err: any) {
    console.error(`[ingest:birdeye] Top traders fetch failed: ${err.message}`);
    return null;
  }
}

/**
 * Fetch new listing tokens (includes meme platform tokens)
 */
export async function fetchNewListings(
  apikey: string,
  limit: number = 50
): Promise<LaunchCandidate[]> {
  console.log(`[ingest:birdeye] Fetching new listings (limit=${limit})`);

  const url = `${BIRDEYE_API}/token/new-listing?limit=${limit}`;

  try {
    const res = await fetch(url, {
      headers: {
        'X-API-KEY': apikey,
        'Accept': 'application/json',
      },
    });

    if (!res.ok) {
      console.error(`[ingest:birdeye] HTTP ${res.status} for new listings`);
      return [];
    }

    const data = await res.json() as {
      data?: Array<{
        address: string;
        symbol: string;
        name: string;
        creator_address?: string;
        created_at?: string;
      }>;
    };

    const tokens = data.data || [];
    const candidates: LaunchCandidate[] = [];

    for (const token of tokens) {
      const candidate: LaunchCandidate = {
        id: token.address,
        source: 'birdeye-listing',
        mintAddress: token.address,
        symbol: token.symbol,
        name: token.name,
        creatorAddress: token.creator_address || 'unknown',
        createdAt: token.created_at || new Date().toISOString(),
        firstSeenAt: new Date().toISOString(),
        platform: 'unknown',
        idempotencyKey: `${token.address}-listing`,
        sourceTrace: [url],
      };
      candidates.push(candidate);
    }

    console.log(`[ingest:birdeye] Found ${candidates.length} new listings`);
    return candidates;
  } catch (err: any) {
    console.error(`[ingest:birdeye] New listings fetch failed: ${err.message}`);
    return [];
  }
}

/**
 * Check if a token price is reliable via Jupiter Price API check
 * This is a helper to identify suspicious/unreliable tokens
 */
export async function checkTokenPriceReliability(
  apikey: string,
  mintAddress: string
): Promise<{ hasPrice: boolean; price?: number; suspicious?: boolean }> {
  console.log(`[ingest:birdeye] Checking price reliability for ${mintAddress.slice(0, 8)}...`);

  // Birdeye provides price endpoint; returns null for unreliable tokens
  const url = `${BIRDEYE_API}/price?address=${mintAddress}`;

  try {
    const res = await fetch(url, {
      headers: {
        'X-API-KEY': apikey,
        'Accept': 'application/json',
      },
    });

    if (!res.ok) {
      console.error(`[ingest:birdeye] HTTP ${res.status} for price check`);
      return { hasPrice: false };
    }

    const data = await res.json() as {
      data?: {
        value: number;
        suspicious?: boolean;
      };
    };

    if (!data.data) {
      return { hasPrice: false, suspicious: true };
    }

    return {
      hasPrice: true,
      price: data.data.value,
      suspicious: data.data.suspicious,
    };
  } catch (err: any) {
    console.error(`[ingest:birdeye] Price check failed: ${err.message}`);
    return { hasPrice: false };
  }
}