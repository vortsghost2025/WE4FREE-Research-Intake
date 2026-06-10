import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import {
  LaunchCandidate,
  CreatorEntity,
  PaperDecision,
  SignedLaunchPacket,
  RiskFlag,
} from '../types';
import { CreatorGraphStore, scoreCreator } from './creator-graph';
import { MicrostructureResult, analyzeMicrostructure } from './microstructure';

/**
 * Enriched candidate with all analysis data
 */
export interface EnrichedCandidate extends LaunchCandidate {
  creatorScore: number;
  structureScore: number;
  microstructure: MicrostructureResult;
  attentionScore: number;
  executionScore: number;
  allRiskFlags: RiskFlag[];
}

/**
 * Risk thresholds for hard no-trade filters
 * These prevent paper trading on clearly problematic tokens
 */
export const HARD_NO_TRADE_FILTERS: RiskFlag[] = [
  'mintable',
  'freezeable',
  'high_holder_concentration',
  'no_jupiter_route',
  'suspicious_price',
];

/**
 * Check if candidate passes hard no-trade filters
 */
export function passesHardFilters(riskFlags: RiskFlag[]): boolean {
  return !HARD_NO_TRADE_FILTERS.some(flag => riskFlags.includes(flag));
}

/**
 * Calculate structure score based on on-chain controls
 */
export function calculateStructureScore(securityFlags: string[]): number {
  let score = 1.0;

  if (securityFlags.includes('mintable')) {
    score -= 0.4;
  }
  if (securityFlags.includes('freezeable')) {
    score -= 0.3;
  }
  if (securityFlags.includes('mutable_metadata')) {
    score -= 0.2;
  }

  return Math.max(0, score);
}

/**
 * Calculate attention score from DEX Screener and secondary signals
 */
export function calculateAttentionScore(
  boosts: number,
  takeovers: number,
  volume: number
): number {
  let score = 0;

  // Active boosts (DEX Screener promotions)
  if (boosts > 0) {
    score += 0.3;
  }

  // Community takeovers
  if (takeovers > 0) {
    score += 0.2;
  }

  // Organic volume
  if (volume > 10000) {
    score += 0.25;
  }
  if (volume > 50000) {
    score += 0.25;
  }

  return Math.min(1, score);
}

/**
 * Generate paper decision with all scores combined
 */
export function generatePaperDecision(
  enriched: EnrichedCandidate,
  requiresHumanReview: boolean = false
): PaperDecision {
  // Weighted composite score
  const creatorWeight = 0.25;
  const structureWeight = 0.15;
  const microstructureWeight = 0.25;
  const attentionWeight = 0.15;
  const executionWeight = 0.2;

  const compositeScore = Math.max(0, Math.min(1,
    enriched.creatorScore * creatorWeight +
    enriched.structureScore * structureWeight +
    enriched.microstructure.score * microstructureWeight +
    enriched.attentionScore * attentionWeight +
    enriched.executionScore * executionWeight
  ));

  // Determine recommended action
  let recommendedAction: 'paper_buy' | 'paper_sell' | 'monitor' | 'discard' = 'discard';

  if (!passesHardFilters(enriched.allRiskFlags)) {
    recommendedAction = 'discard';
  } else if (compositeScore > 0.7) {
    recommendedAction = 'paper_buy';
  } else if (compositeScore > 0.5) {
    recommendedAction = 'monitor';
  } else {
    recommendedAction = 'discard';
  }

  // Build reasoning
  const reasons: string[] = [];
  if (enriched.creatorScore < 0.5) {
    reasons.push('low creator score');
  }
  if (enriched.structureScore < 0.7) {
    reasons.push('structure concerns');
  }
  if (enriched.microstructure.firstMinuteMetrics.priceReliable) {
    reasons.push('price available');
  }
  if (enriched.microstructure.firstMinuteMetrics.routeExists) {
    reasons.push('swap route exists');
  }
  if (enriched.allRiskFlags.length > 0) {
    reasons.push(`flags: ${enriched.allRiskFlags.join(',')}`);
  }

  return {
    id: `decision-${enriched.id}`,
    candidateId: enriched.id,
    evaluatedAt: new Date().toISOString(),
    creatorScore: enriched.creatorScore,
    structureScore: enriched.structureScore,
    microstructureScore: enriched.microstructure.score,
    attentionScore: enriched.attentionScore,
    executionScore: enriched.executionScore,
    compositeScore,
    riskFlags: enriched.allRiskFlags,
    recommendedAction,
    reasoning: reasons.join('; '),
  };
}

/**
 * Convert paper decision to signed launch packet
 */
export function toSignedLaunchPacket(
  decision: PaperDecision,
  candidate: LaunchCandidate,
  signingKey: string
): SignedLaunchPacket {
  const unsigned = {
    packet_type: 'launch_suggestion' as const,
    target_lane: decideTargetLane(decision, candidate),
    confidence: decision.compositeScore,
    candidate_id: decision.candidateId,
    creator_address: candidate.creatorAddress,
    mint_address: candidate.mintAddress,
    why_it_matters: buildWhyItMatters(decision, candidate),
    suggested_action: decision.recommendedAction,
    risk: decideRisk(decision.allRiskFlags),
    risk_flags: decision.riskFlags,
    requires_human_review: decision.recommendedAction === 'paper_buy' && decision.compositeScore > 0.8,
    source_trace: candidate.sourceTrace || [],
    created_at: decision.evaluatedAt,
    signature: '',
    signing_key_id: '',
  };

  const canonical = JSON.stringify(unsigned);
  const signature = crypto
    .createHmac('sha256', signingKey)
    .update(canonical)
    .digest('hex');

  return {
    ...unsigned,
    signature,
    signing_key_id: 'launch-intake-key',
  };
}

/**
 * Write signed packets to launch-specific quarantine
 */
export function writeLaunchQuarantine(
  packets: SignedLaunchPacket[],
  quarantineDir: string
): string {
  if (!fs.existsSync(quarantineDir)) {
    fs.mkdirSync(quarantineDir, { recursive: true });
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `launch-quarantine-${timestamp}.jsonl`;
  const filepath = path.join(quarantineDir, filename);

  const lines = packets.map(p => JSON.stringify(p));
  fs.writeFileSync(filepath, lines.join('\n') + '\n');

  console.log('');
  console.log('=== LAUNCH QUARANTINE REPORT ===');
  console.log(`Packets written: ${packets.length}`);
  console.log(`File location: ${filepath}`);
  if (packets.length > 0) {
    console.log('');
    packets.forEach((p, i) => {
      console.log(`Packet ${i + 1}:`);
      console.log(` Target Lane: ${p.target_lane}`);
      console.log(` Action: ${p.suggested_action}`);
      console.log(` Confidence: ${(p.confidence * 100).toFixed(0)}%`);
      console.log(` Risk Level: ${p.risk}`);
      console.log(` Risk Flags: ${p.risk_flags.join(', ') || 'none'}`);
      console.log(` Human Review Required: ${p.requires_human_review ? 'YES' : 'NO'}`);
      console.log('');
    });
  }
  console.log('=== END LAUNCH QUARANTINE REPORT ===');
  console.log('');

  return filepath;
}

/**
 * Decide which lane should receive this packet
 */
function decideTargetLane(
  decision: PaperDecision,
  candidate: LaunchCandidate
): 'kucoin' | 'research' | 'swarm' | 'archivist' {
  if (decision.recommendedAction === 'paper_buy' || decision.recommendedAction === 'paper_sell') {
    return 'kucoin';
  }
  if (candidate.platform === 'pump_dot_fun' || candidate.source === 'birdeye-meme') {
    return 'swarm';
  }
  return 'research';
}

/**
 * Decide risk level based on flags
 */
function decideRisk(flags: RiskFlag[]): 'low' | 'medium' | 'high' {
  const criticalFlags: RiskFlag[] = [
    'mintable',
    'freezeable',
    'high_holder_concentration',
    'no_jupiter_route',
  ];

  const critical = flags.filter(f => criticalFlags.includes(f)).length;
  if (critical > 0) {
    return 'high';
  }
  if (flags.length >= 2) {
    return 'medium';
  }
  return 'low';
}

/**
 * Build why_it_matters field based on decision
 */
function buildWhyItMatters(decision: PaperDecision, candidate: LaunchCandidate): string {
  const reasons: string[] = [];

  if (decision.compositeScore > 0.7) {
    reasons.push('high composite score');
  }
  if (decision.microstructureScore > 0.5) {
    reasons.push('healthy early microstructure');
  }
  if (decision.executionScore > 0.5) {
    reasons.push('execution path verified');
  }
  if (candidate.platform === 'pump_dot_fun') {
    reasons.push('pump.fun launch');
  }

  return reasons.join(', ') || 'investigate for potential';
}