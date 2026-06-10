import { LaunchCandidate } from '../types';

const HELIUS_API = 'https://api.helius.xyz';

/**
 * Helius DAS API response types
 */
interface HeliusAsset {
  id: string;
  content?: {
    metadata?: {
      symbol?: string;
      name?: string;
    };
  };
  authorities?: {
    mintAuthority?: string | null;
    freezeAuthority?: string | null;
  };
  ownership?: {
    owner?: string;
    updatable?: boolean;
  };
}

interface HeliusWebhookEvent {
  type: string;
  timestamp: number;
  signature: string;
  accountData?: Array<{
    account: string;
    mint?: string;
  }>;
}

/**
 * Fetch asset metadata using Helius DAS API
 * Useful for creator resolution and authority tracking
 */
export async function fetchAsset(
  apiKey: string,
  mintAddress: string
): Promise<HeliusAsset | null> {
  console.log(`[ingest:helius] Fetching asset ${mintAddress.slice(0, 8)}...`);

  const url = `${HELIUS_API}/v1/asset/${mintAddress}?api-key=${apiKey}`;

  try {
    const res = await fetch(url, {
      headers: { 'Accept': 'application/json' },
    });

    if (!res.ok) {
      console.error(`[ingest:helius] HTTP ${res.status} for asset`);
      return null;
    }

    const data = await res.json() as HeliusAsset;
    return data;
  } catch (err: any) {
    console.error(`[ingest:helius] Asset fetch failed: ${err.message}`);
    return null;
  }
}

/**
 * Get all assets owned by an address
 * Useful for identifying tokens created by a single creator
 */
export async function getAssetsByOwner(
  apiKey: string,
  ownerAddress: string,
  page: number = 1
): Promise<HeliusAsset[]> {
  console.log(`[ingest:helius] Fetching assets for owner ${ownerAddress.slice(0, 8)}...`);

  const url = `${HELIUS_API}/v1/owner-assets/${ownerAddress}?api-key=${apiKey}&page=${page}`;

  try {
    const res = await fetch(url, {
      headers: { 'Accept': 'application/json' },
    });

    if (!res.ok) {
      console.error(`[ingest:helius] HTTP ${res.status} for owner assets`);
      return [];
    }

    const data = await res.json() as HeliusAsset[];
    return data;
  } catch (err: any) {
    console.error(`[ingest:helius] Owner assets fetch failed: ${err.message}`);
    return [];
  }
}

/**
 * Get assets by creator authority
 * Useful for finding tokens created by the same authority
 */
export async function getAssetsByAuthority(
  apiKey: string,
  authorityAddress: string
): Promise<HeliusAsset[]> {
  console.log(`[ingest:helius] Fetching assets by authority ${authorityAddress.slice(0, 8)}...`);

  const url = `${HELIUS_API}/v1/assets/by-authority/${authorityAddress}?api-key=${apiKey}`;

  try {
    const res = await fetch(url, {
      headers: { 'Accept': 'application/json' },
    });

    if (!res.ok) {
      console.error(`[ingest:helius] HTTP ${res.status} for authority assets`);
      return [];
    }

    const data = await res.json() as HeliusAsset[];
    return data;
  } catch (err: any) {
    console.error(`[ingest:helius] Authority assets fetch failed: ${err.message}`);
    return [];
  }
}

/**
 * Check if token has frozen mint authority (security check)
 */
export function hasFreezeAuthority(asset: HeliusAsset | null): boolean {
  if (!asset?.authorities?.freezeAuthority) {
    return false;
  }
  return asset.authorities.freezeAuthority !== null;
}

/**
 * Check if token is mintable (security check)
 */
export function isMintable(asset: HeliusAsset | null): boolean {
  if (!asset?.authorities?.mintAuthority) {
    return false;
  }
  return asset.authorities.mintAuthority !== null;
}

/**
 * Check if token metadata is mutable (security check)
 */
export function isMutableMetadata(asset: HeliusAsset | null): boolean {
  if (!asset?.ownership) {
    return false;
  }
  return asset.ownership.updatable === true;
}

/**
 * Process webhook events for token creation detection
 * Handles idempotent processing (Helius may retry with duplicates)
 */
export function processWebhookEvent(
  event: HeliusWebhookEvent,
  seenIds: Set<string>
): LaunchCandidate | null {
  // Only process token creation events
  if (event.type !== 'TOKEN_METADATA' && event.type !== 'CREATE_METADATA_ACCOUNT') {
    return null;
  }

  // Extract mint address from account data
  const mintAccount = event.accountData?.find(d => d.mint);
  if (!mintAccount?.mint) {
    return null;
  }

  const id = `${event.type}-${event.signature}`;
  if (seenIds.has(id)) {
    console.log(`[ingest:helius] Skipping duplicate event ${id}`);
    return null;
  }

  const candidate: LaunchCandidate = {
    id,
    source: 'helius-webhook',
    mintAddress: mintAccount.mint,
    creatorAddress: event.accountData?.find(d => !d.mint)?.account || 'unknown',
    createdAt: new Date(event.timestamp * 1000).toISOString(),
    firstSeenAt: new Date().toISOString(),
    platform: 'unknown',
    idempotencyKey: id,
    sourceTrace: [`helius-webhook:${event.signature}`],
  };

  seenIds.add(id);
  return candidate;
}

/**
 * Build webhook subscription body for Helius
 * Subscribe to token creation events
 */
export function buildWebhookSubscription(
  webhookUrl: string
): Record<string, unknown> {
  return {
    webhookURL: webhookUrl,
    transactionTypes: ['TOKEN_METADATA', 'CREATE_METADATA_ACCOUNT'],
    accountAddresses: [], // Will be populated by watched addresses
    authHeader: '', // Optional auth for webhook endpoint
  };
}

/**
 * Fetch token info with security checks
 * Consolidates asset, creation, and authority info
 */
export async function enrichCandidateWithHelius(
  apiKey: string,
  candidate: LaunchCandidate
): Promise<LaunchCandidate & { securityFlags?: string[] }> {
  const asset = await fetchAsset(apiKey, candidate.mintAddress);

  if (!asset) {
    return { ...candidate };
  }

  const securityFlags: string[] = [];

  if (isMintable(asset)) {
    securityFlags.push('mintable');
  }
  if (hasFreezeAuthority(asset)) {
    securityFlags.push('freezeable');
  }
  if (isMutableMetadata(asset)) {
    securityFlags.push('mutable_metadata');
  }

  // Update creator address if available from asset
  const enriched: LaunchCandidate & { securityFlags?: string[] } = { ...candidate };

  if (asset.authorities?.mintAuthority && candidate.creatorAddress === 'unknown') {
    enriched.creatorAddress = asset.authorities.mintAuthority;
  }

  if (securityFlags.length > 0) {
    enriched.securityFlags = securityFlags;
    enriched.sourceTrace = [...(candidate.sourceTrace || []), 'helius-das'];
  }

  return enriched;
}