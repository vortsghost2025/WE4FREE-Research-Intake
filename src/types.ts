// Canonical object for all ingested research artifacts
export interface ResearchArtifact {
  id: string;
  source: 'arxiv' | 'github' | 'osf' | 'openalex' | 'semantic-scholar' | 'web' | 'local';
  title: string;
  authors: string[];
  url: string;
  abstract: string;
  claims: string[];
  codeLinks: string[];
  citations: number;
  topics: string[];
  evidenceLevel: 'experimental' | 'peer-reviewed' | 'preprint' | 'production' | 'specification';
  license: string;
  discoveredAt: string; // ISO timestamp
}

// Scoring output for a compared artifact
export interface ScoredArtifact {
  artifact: ResearchArtifact;
  relevanceScore: number;    // 0-1
  authorityScore: number;    // 0-1
  noveltyScore: number;      // 0-1
  riskScore: number;         // 0-1
  implementationCost: 'low' | 'medium' | 'high';
  laneTarget: LaneTarget;
  recommendedAction: 'review' | 'adopt' | 'monitor' | 'discard';
}

// Quarantine packet written to disk
export interface SuggestionPacket {
  packet_type: 'research_suggestion';
  target_lane: LaneTarget;
  confidence: number;
  source_url: string;
  claim: string;
  why_it_matters: string;
  suggested_change: string;
  risk: 'low' | 'medium' | 'high';
  requires_human_review: boolean;
  created_at: string; // ISO timestamp
}

// Local repo manifest structure
export interface RepoManifest {
  name: string;
  lane: string;
  description: string;
  keywords: string[];
  docsSummary?: string;
}

// ─── Phase B: Ontology / Semantic Graph ───

export type ClaimVeracity = 'supported' | 'contradicted' | 'unverified' | 'disputed';

export interface Claim {
  id: string;
  text: string;
  sourceArtifactId: string;
  veracity: ClaimVeracity;
  confidence: number;
  topics: string[];
  createdAt: string;
}

export interface Evidence {
  id: string;
  claimId: string;
  type: 'citation' | 'doi' | 'url' | 'code_link' | 'experimental_result' | 'peer_review';
  value: string;
  sourceArtifactId: string;
  weight: number;
}

export interface AuthorityLink {
  id: string;
  fromArtifactId: string;
  toArtifactId: string;
  type: 'cites' | 'cited_by' | 'same_author' | 'same_group' | 'supersedes' | 'reproduces';
  weight: number;
}

export interface ContradictionEdge {
  id: string;
  claimAId: string;
  claimBId: string;
  strength: number;
  reason: string;
  detectedAt: string;
}

export interface CanonicalGraph {
  claims: Map<string, Claim>;
  evidence: Map<string, Evidence>;
  authorityLinks: Map<string, AuthorityLink>;
  contradictions: Map<string, ContradictionEdge>;
  artifactIndex: Map<string, string[]>;
}

// ─── Phase C: Controlled Recommendations ───

export type SuggestionAction =
  | 'investigate_contradiction'
  | 'adopt_evidence'
  | 'monitor_development'
  | 'review_authority'
  | 'update_ontology';

export type LaneTarget = 'archivist' | 'library' | 'swarm' | 'kernel' | 'control-plane' | 'research' | 'unknown';

export interface GraphAwareScore {
  baseConfidence: number;
  evidenceBonus: number;
  contradictionPenalty: number;
  authorityBonus: number;
  veracityModifier: number;
  finalConfidence: number;
}

export interface SignedSuggestionPacket extends SuggestionPacket {
  suggestion_action: SuggestionAction;
  graph_confidence: GraphAwareScore;
  signature: string;
  signing_key_id: string;
}

// ─── Phase D: Autonomous Evolution ───

export type SuggestionState = 'pending' | 'auto_applied' | 'human_approved' | 'rejected' | 'rolled_back' | 'degraded';

export type FeedbackOutcome = 'success' | 'failure' | 'partial' | 'no_effect' | 'pending';

export interface AppliedPacket {
  packet_id: string;
  original_packet: SignedSuggestionPacket;
  applied_at: string;
  applied_by: 'auto' | 'human';
  state: SuggestionState;
  target_repo: string;
  target_file: string;
  change_description: string;
  pre_state_snapshot: string;
}

export interface RollbackRecord {
  id: string;
  packet_id: string;
  rolled_back_at: string;
  reason: string;
  rolled_back_by: 'auto' | 'human';
  restored_snapshot: string;
}

export interface FeedbackEntry {
  id: string;
  packet_id: string;
  outcome: FeedbackOutcome;
  observed_at: string;
  details: string;
  confidence_before: number;
  confidence_after: number;
}

export interface TrustScoreEntry {
  source_id: string;
  source_type: 'artifact' | 'claim' | 'authority_link';
  trust_score: number;
  evidence_count: number;
  contradiction_count: number;
  last_updated: string;
  decay_factor: number;
  accumulated_weight: number;
}

// ─── Phase A: Launch Intake Lane ───

export type RiskFlag =
  | 'mintable'
  | 'freezeable'
  | 'mutable_metadata'
  | 'high_holder_concentration'
  | 'creator_balance_risk'
  | 'no_jupiter_route'
  | 'suspicious_price'
  | 'bundler_activity'
  | 'sniper_activity'
  | 'low_liquidity'
  | 'inorganic_trading'
  | 'mayhem_mode';

export interface LaunchCandidate {
  id: string;           // Token mint address
  source: 'birdeye-meme' | 'birdeye-listing' | 'helius-webhook' | 'dexscreener' | 'jupiter';
  mintAddress: string;
  symbol?: string;
  name?: string;
  creatorAddress: string;
  createdAt: string;    // ISO timestamp
  initialLiquidity?: number;
  firstSeenAt: string;
  platform: 'pump_dot_fun' | 'pump_swap' | 'raydium' | 'orca' | 'unknown';
  idempotencyKey: string; // For dedup across sources
  sourceTrace?: string[]; // URLs/sources that reported this token
}

export interface CreatorEntity {
  address: string;
  firstSeenAt: string;
  launchCount: number;
  graduatedCount: number;
  totalVolume?: number;
  creatorBehaviorScore?: number; // 0-1, based on wallet patterns
  feeClaimSuccessRate?: number;  // % of launches where fees were claimed successfully
  platformsUsed: string[];
  isLikelyBundler: boolean;
  isLikelySniper: boolean;
}

export interface PaperDecision {
  id: string;
  candidateId: string;
  evaluatedAt: string;
  creatorScore: number;        // 0-1
  structureScore: number;      // 0-1
  microstructureScore: number; // 0-1
  attentionScore: number;      // 0-1
  executionScore: number;      // 0-1
  compositeScore: number;      // weighted average
  riskFlags: RiskFlag[];
  recommendedAction: 'paper_buy' | 'paper_sell' | 'monitor' | 'discard';
  reasoning: string;
}

// Signed paper decision packet for lane routing
export interface SignedLaunchPacket {
  packet_type: 'launch_suggestion';
  target_lane: 'kucoin' | 'research' | 'swarm' | 'archivist';
  confidence: number;
  candidate_id: string;
  creator_address: string;
  mint_address: string;
  why_it_matters: string;
  suggested_action: 'paper_buy' | 'paper_sell' | 'monitor' | 'discard';
  risk: 'low' | 'medium' | 'high';
  risk_flags: RiskFlag[];
  requires_human_review: boolean;
  source_trace: string[];
  created_at: string;
  signature: string;
  signing_key_id: string;
}
