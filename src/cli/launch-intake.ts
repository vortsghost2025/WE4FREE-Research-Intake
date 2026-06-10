#!/usr/bin/env node

import { Command } from 'commander';
import * as dotenv from 'dotenv';
import * as fs from 'fs';
import * as path from 'path';

import { fetchMemeTokens, fetchNewListings, fetchTokenSecurity } from '../ingest/birdeye';
import { checkTokenPrice, checkSwapRoute } from '../ingest/jupiter';
import {
  CreatorGraphStore,
  scoreCreator,
} from '../analyze/creator-graph';
import { analyzeMicrostructure } from '../analyze/microstructure';
import {
  EnrichedCandidate,
  generatePaperDecision,
  passesHardFilters,
  toSignedLaunchPacket,
  writeLaunchQuarantine,
} from '../analyze/launch-adjudicator';
import { LaunchCandidate, SignedLaunchPacket, RiskFlag } from '../types';
import { startDaemon } from '../daemon/scheduler';

dotenv.config();

const DEFAULT_INTERVAL = 60000; // 1 minute for launch monitoring
const LAUNCH_QUARANTINE_DIR = process.env.LAUNCH_QUARANTINE_DIR || './output/launch-quarantine';
const LAUNCH_GRAPH_DIR = process.env.LAUNCH_GRAPH_DIR || './output/launch-graph';

/**
 * Load seen token IDs for deduplication
 */
function loadSeenTokens(quarantineDir: string): Set<string> {
  const seenFile = path.join(quarantineDir, '.seen-tokens.json');
  if (!fs.existsSync(seenFile)) {
    return new Set();
  }
  try {
    const data = JSON.parse(fs.readFileSync(seenFile, 'utf-8')) as string[];
    return new Set(data);
  } catch {
    return new Set();
  }
}

/**
 * Save seen token IDs
 */
function saveSeenTokens(quarantineDir: string, ids: Set<string>): void {
  const seenFile = path.join(quarantineDir, '.seen-tokens.json');
  fs.writeFileSync(seenFile, JSON.stringify([...ids]), 'utf-8');
}

/**
 * Deduplicate launch candidates across sources
 */
function deduplicateCandidates(
  candidates: LaunchCandidate[],
  seenIds: Set<string>
): { newCandidates: LaunchCandidate[]; updatedIds: Set<string> } {
  const newCandidates: LaunchCandidate[] = [];
  const updated = new Set(seenIds);

  for (const candidate of candidates) {
    // Also check by idempotency key
    if (!updated.has(candidate.idempotencyKey)) {
      newCandidates.push(candidate);
      updated.add(candidate.idempotencyKey);
    }
  }

  return { newCandidates, updatedIds: updated };
}

/**
 * Run a single launch intake cycle
 */
async function runLaunchIntake(
  opts: {
    quarantineDir: string;
    apiKey: string;
    jupiterApiKey: string;
  }
): Promise<void> {
  console.log('=== WE4FREE Launch Intake Lane ===');
  console.log(`Quarantine dir: ${opts.quarantineDir}`);
  console.log('');

  const birdeyeKey = opts.apiKey || process.env.BIRDEYE_API_KEY;
  const jupiterKey = opts.jupiterApiKey || process.env.JUPITER_API_KEY;

  if (!birdeyeKey) {
    console.error('[launch-intake] BIRDEYE_API_KEY is required');
    process.exit(1);
  }

  // Load seen tokens for dedup
  const seenIds = loadSeenTokens(opts.quarantineDir);

  // Fetch from all sources
  console.log('[phase:discover] Fetching new launches...');
  const [memeTokens, newListings] = await Promise.all([
    fetchMemeTokens(birdeyeKey),
    fetchNewListings(birdeyeKey),
  ]);

  const allCandidates: LaunchCandidate[] = [...memeTokens, ...newListings];
  console.log(`[phase:discover] Discovered ${allCandidates.length} total candidates`);

  // Deduplicate
  const { newCandidates, updatedIds } = deduplicateCandidates(allCandidates, seenIds);
  saveSeenTokens(opts.quarantineDir, updatedIds);
  console.log(`[phase:discover] ${newCandidates.length} new unique candidates`);

  if (newCandidates.length === 0) {
    console.log('[launch-intake] No new candidates. Skipping.');
    return;
  }

  // Load creator graph
  const creatorStore = new CreatorGraphStore(LAUNCH_GRAPH_DIR);
  creatorStore.load();

  // Enrich and score candidates
  console.log('[phase:enrich] Enriching candidates...');
  const enrichedCandidates: EnrichedCandidate[] = [];

  for (const candidate of newCandidates) {
    // Get creator entity
    const creator = creatorStore.getOrCreate(candidate.creatorAddress);

    // Analyze microstructure
    const microstructure = await analyzeMicrostructure(
      candidate,
      birdeyeKey,
      jupiterKey || ''
    );

    // Score creator (using microstructure risk flags)
    const { score: creatorScore } = scoreCreator(
      creator,
      microstructure.riskFlags,
      null
    );

    // Calculate attention score (lightweight for now)
    const attentionScore = 0.3; // Placeholder - would integrate DEX Screener

    // Calculate execution score based on microstructure metrics
    const executionScore = microstructure.firstMinuteMetrics.priceReliable ? 1 : microstructure.firstMinuteMetrics.routeExists ? 0.5 : 0;

    const allRiskFlags: RiskFlag[] = [
      ...microstructure.riskFlags,
    ];

    const enriched: EnrichedCandidate = {
      ...candidate,
      creatorScore,
      structureScore: microstructure.score,
      microstructure,
      attentionScore,
      executionScore,
      allRiskFlags,
    };

    enrichedCandidates.push(enriched);
  }

  // Generate paper decisions
  console.log('[phase:decide] Generating paper decisions...');
  const decisions = enrichedCandidates.map(c =>
    generatePaperDecision(c)
  );

  // Sign and quarantine packets
  const signingKey = process.env.LAUNCH_SIGNING_KEY;
  if (!signingKey) {
    console.error('[launch-intake] LAUNCH_SIGNING_KEY env var is required');
    process.exit(1);
  }

  const signedPackets: SignedLaunchPacket[] = [];
  for (let i = 0; i < decisions.length; i++) {
    const signed = toSignedLaunchPacket(decisions[i], enrichedCandidates[i], signingKey);
    signedPackets.push(signed);
  }

  // Write to quarantine
  if (signedPackets.length > 0) {
    writeLaunchQuarantine(signedPackets, opts.quarantineDir);
  }

  // Update creator graph
  creatorStore.save();

  console.log('');
  console.log('[launch-intake] Creator graph saved. Size:', creatorStore.getAll().size);
  console.log(`[launch-intake] ${decisions.filter(d => d.recommendedAction !== 'discard').length} candidates not discarded`);

  console.log('');
  console.log('=== Launch intake cycle complete ===');
}

const program = new Command();

program
  .name('launch-intake')
  .description('WE4FREE Solana Launch Intake Lane - Discovers, enriches, scores new token launches')
  .version('1.0.0');

program
  .command('run')
  .description('Run a single launch intake cycle')
  .option('-q, --quarantine-dir <path>', 'Quarantine output directory', LAUNCH_QUARANTINE_DIR)
  .option('-k, --api-key <key>', 'Birdeye API key (or set BIRDEYE_API_KEY)')
  .option('-j, --jupiter-api-key <key>', 'Jupiter API key (or set JUPITER_API_KEY)')
  .action(async (opts) => {
    await runLaunchIntake(opts);
  });

program
  .command('daemon')
  .description('Run as a daemon with periodic launch monitoring')
  .option('-i, --interval <ms>', 'Interval in milliseconds', DEFAULT_INTERVAL.toString())
  .option('-q, --quarantine-dir <path>', 'Quarantine output directory', LAUNCH_QUARANTINE_DIR)
  .option('-k, --api-key <key>', 'Birdeye API key (or set BIRDEYE_API_KEY)')
  .option('-j, --jupiter-api-key <key>', 'Jupiter API key (or set JUPITER_API_KEY)')
  .action(async (opts) => {
    const interval = parseInt(opts.interval, 10);
    startDaemon(() => runLaunchIntake(opts), interval);
  });

program
  .command('graph')
  .description('Creator graph operations')
  .command('stats')
  .description('Show creator graph statistics')
  .option('-g, --graph-dir <path>', 'Creator graph directory', LAUNCH_GRAPH_DIR)
  .action((opts) => {
    const store = new CreatorGraphStore(opts.graphDir);
    store.load();
    const creators = store.getAll();
    console.log(`Creators tracked: ${creators.size}`);
    let totalLaunches = 0;
    let totalGraduated = 0;
    for (const c of creators.values()) {
      totalLaunches += c.launchCount;
      totalGraduated += c.graduatedCount;
    }
    console.log(`Total launches: ${totalLaunches}`);
    console.log(`Total graduated: ${totalGraduated}`);
    console.log(`Graduation rate: ${(totalGraduated / totalLaunches * 100).toFixed(1)}%`);
  });

program
  .command('scan')
  .description('Scan a specific token address')
  .argument('<mint>', 'Token mint address')
  .option('-k, --api-key <key>', 'Birdeye API key')
  .option('-j, --jupiter-api-key <key>', 'Jupiter API key')
  .action(async (mint, opts) => {
    const birdeyeKey = opts.apiKey || process.env.BIRDEYE_API_KEY;
    const jupiterKey = opts.jupiterApiKey || process.env.JUPITER_API_KEY;

    if (!birdeyeKey || !jupiterKey) {
      console.error('Both Birdeye and Jupiter API keys are required');
      process.exit(1);
    }

    console.log(`[launch-intake] Scanning token ${mint.slice(0, 8)}...`);

    const security = await fetchTokenSecurity(birdeyeKey, mint);
    const price = await checkTokenPrice(jupiterKey, mint);
    const route = await checkSwapRoute(jupiterKey, mint);

    console.log('');
    console.log('Security:');
    console.log(`  Mintable: ${security?.mintable ? 'YES' : 'NO'}`);
    console.log(`  Freezable: ${security?.freezable ? 'YES' : 'NO'}`);
    console.log(`  Mutable Metadata: ${security?.mutable_metadata ? 'YES' : 'NO'}`);
    console.log(`  Top Holder %: ${security?.top_holders?.[0]?.percentage?.toFixed(1) || 'N/A'}`);

    console.log('');
    console.log('Execution:');
    console.log(`  Price Available: ${price !== null ? `$${price.toFixed(6)}` : 'NO'}`);
    console.log(`  Swap Route Exists: ${route ? 'YES' : 'NO'}`);
  });

program.parse();