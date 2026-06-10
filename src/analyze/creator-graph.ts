import * as fs from 'fs';
import * as path from 'path';
import { CreatorEntity, LaunchCandidate, RiskFlag } from '../types';
import { fetchTokenSecurity, fetchTokenTopTraders } from '../ingest/birdeye';

/**
 * Creator graph store - persists creator entities to disk
 */
export class CreatorGraphStore {
  private creators: Map<string, CreatorEntity>;
  private dir: string;

  constructor(dir: string) {
    this.dir = dir;
    this.creators = new Map();
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  load(): boolean {
    const filePath = path.join(this.dir, 'creator-graph.json');
    if (!fs.existsSync(filePath)) return false;
    try {
      const raw = fs.readFileSync(filePath, 'utf-8');
      const data = JSON.parse(raw) as Record<string, CreatorEntity>;
      this.creators = new Map(Object.entries(data));
      console.log(`[analyze:creator-graph] Loaded ${this.creators.size} creators`);
      return true;
    } catch (err) {
      console.error('[analyze:creator-graph] Failed to load creator graph:', err);
      return false;
    }
  }

  save(): void {
    const filePath = path.join(this.dir, 'creator-graph.json');
    const data = Object.fromEntries(this.creators);
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
    console.log(`[analyze:creator-graph] Saved creator graph to ${filePath}`);
  }

  getOrCreate(address: string): CreatorEntity {
    if (this.creators.has(address)) {
      return this.creators.get(address)!;
    }

    const creator: CreatorEntity = {
      address,
      firstSeenAt: new Date().toISOString(),
      launchCount: 0,
      graduatedCount: 0,
      platformsUsed: [],
      isLikelyBundler: false,
      isLikelySniper: false,
    };

    this.creators.set(address, creator);
    return creator;
  }

  update(address: string, updates: Partial<CreatorEntity>): void {
    const creator = this.getOrCreate(address);
    Object.assign(creator, updates);
    this.creators.set(address, creator);
  }

  get(address: string): CreatorEntity | undefined {
    return this.creators.get(address);
  }

  getAll(): Map<string, CreatorEntity> {
    return this.creators;
  }
}

/**
 * Score a creator based on historical behavior and wallet patterns
 */
export function scoreCreator(
  creator: CreatorEntity,
  securityFlags: RiskFlag[],
  topTraders: Array<{ wallet: string; pnl: number; volume: number }> | null
): { score: number; riskFlags: RiskFlag[] } {
  let score = 0.5; // Neutral baseline
  const riskFlags: RiskFlag[] = [...securityFlags];

  // Launch count bonus (more launches = more experience)
  if (creator.launchCount > 10) {
    score += 0.2;
  } else if (creator.launchCount > 5) {
    score += 0.1;
  } else if (creator.launchCount < 2) {
    score -= 0.1; // New creators have less track record
  }

  // Graduation rate (graduated / total launches)
  if (creator.launchCount > 0) {
    const graduationRate = creator.graduatedCount / creator.launchCount;
    if (graduationRate > 0.5) {
      score += 0.15; // Good graduation rate
    } else if (graduationRate < 0.1) {
      score -= 0.2; // Poor graduation rate
    }
  }

  // Multi-platform usage (diversity is neutral-good)
  if (creator.platformsUsed.length > 1) {
    score += 0.05;
  }

  // Negative flags
  if (creator.isLikelyBundler) {
    score -= 0.3;
    riskFlags.push('bundler_activity');
  }

  if (creator.isLikelySniper) {
    score -= 0.3;
    riskFlags.push('sniper_activity');
  }

  // Check for inorganic trading patterns
  if (topTraders) {
    const topTraderVolume = topTraders.reduce((sum, t) => sum + t.volume, 0);
    if (topTraderVolume < 100) {
      riskFlags.push('inorganic_trading');
      score -= 0.2;
    }
  }

  return { score: Math.max(0, Math.min(1, score)), riskFlags };
}

/**
 * Detect bundler behavior from top trader patterns
 * Bundlers often have many small wallets trading similar amounts
 */
export function detectBundlerPattern(
  topTraders: Array<{ wallet: string; pnl: number; volume: number }> | null
): boolean {
  if (!topTraders || topTraders.length < 3) return false;

  // Check if volumes are very similar (bundler signature)
  const volumes = topTraders.slice(0, 5).map(t => t.volume);
  const avg = volumes.reduce((a, b) => a + b, 0) / volumes.length;
  if (avg === 0) return false;

  const variance = volumes.reduce((sum, v) => sum + Math.pow(v - avg, 2), 0) / volumes.length;
  const stdDev = Math.sqrt(variance);
  const cv = stdDev / avg; // Coefficient of variation

  // Low CV indicates uniform trading (bundler pattern)
  return cv < 0.3;
}

/**
 * Update creator graph with new launch candidates
 */
export async function updateCreatorGraph(
  store: CreatorGraphStore,
  candidates: LaunchCandidate[],
  birdeyeApiKey: string
): Promise<void> {
  for (const candidate of candidates) {
    let creator = store.get(candidate.creatorAddress);

    if (!creator) {
      creator = {
        address: candidate.creatorAddress,
        firstSeenAt: candidate.createdAt,
        launchCount: 1,
        graduatedCount: 0,
        platformsUsed: [candidate.platform],
        isLikelyBundler: false,
        isLikelySniper: false,
      };
      store.creators.set(candidate.creatorAddress, creator);
    } else {
      creator.launchCount += 1;
      if (!creator.platformsUsed.includes(candidate.platform)) {
        creator.platformsUsed.push(candidate.platform);
      }
    }

    // Enrich with security and trading data
    const security = await fetchTokenSecurity(birdeyeApiKey, candidate.mintAddress);
    const topTraders = await fetchTokenTopTraders(birdeyeApiKey, candidate.mintAddress);

    const securityFlags: RiskFlag[] = [];
    if (security?.mintable) {
      securityFlags.push('mintable');
    }
    if (security?.freezeable) {
      securityFlags.push('freezeable');
    }

    // Detect bundler patterns
    const bundlerPattern = detectBundlerPattern(topTraders);
    if (bundlerPattern) {
      creator.isLikelyBundler = true;
    }
  }

  store.save();
}