import { LaunchCandidate, RiskFlag } from '../types';
import { fetchTokenSecurity, fetchTokenTopTraders } from '../ingest/birdeye';
import { checkTokenPrice, checkSwapRoute } from '../ingest/jupiter';

/**
 * Microstructure analysis result
 */
export interface MicrostructureResult {
  score: number;
  riskFlags: RiskFlag[];
  firstMinuteMetrics: {
    liquiditySpike: boolean;
    tradingCadence: number; // trades per minute estimate
    topTraderHealthy: boolean;
    priceReliable: boolean;
    routeExists: boolean;
  };
}

/**
 * Analyze the first minutes of a token's life
 * This is where Birdeye and Jupiter do most of the heavy lifting
 */
export async function analyzeMicrostructure(
  candidate: LaunchCandidate,
  birdeyeApiKey: string,
  jupiterApiKey: string
): Promise<MicrostructureResult> {
  const riskFlags: RiskFlag[] = [];
  const metrics = {
    liquiditySpike: false,
    tradingCadence: 0,
    topTraderHealthy: false,
    priceReliable: false,
    routeExists: false,
  };

  let score = 0.5; // Neutral baseline

  // Fetch security info
  const security = await fetchTokenSecurity(birdeyeApiKey, candidate.mintAddress);
  if (security) {
    // Security flags affect score
    if (security.mintable || security.freezable || security.mutable_metadata) {
      score -= 0.2;
    }

    // Holder concentration check
    const topHolder = security.top_holders?.[0];
    if (topHolder && topHolder.percentage > 20) {
      riskFlags.push('high_holder_concentration');
      score -= 0.15;
    }
  }

  // Analyze top traders for healthy money patterns
  const topTraders = await fetchTokenTopTraders(birdeyeApiKey, candidate.mintAddress);
  if (topTraders) {
    metrics.tradingCadence = Math.min(topTraders.length, 60); // Cap at 60 trades/min

    // Check for healthy trader distribution vs inorganic churn
    const totalPnl = topTraders.reduce((sum, t) => sum + t.pnl, 0);
    const positivePnLRatio = topTraders.filter(t => t.pnl > 0).length / topTraders.length;

    if (totalPnl === 0 || positivePnLRatio < 0.3) {
      riskFlags.push('inorganic_trading');
      score -= 0.15;
    } else {
      metrics.topTraderHealthy = true;
      score += 0.1;
    }

    // Check for sniping patterns (all same timestamp/size)
    const volumes = topTraders.map(t => t.volume);
    const uniqueVolumes = new Set(volumes).size;
    if (uniqueVolumes <= 2 && topTraders.length > 5) {
      riskFlags.push('sniper_activity');
    }
  }

  // Check liquidity
  if (candidate.initialLiquidity) {
    if (candidate.initialLiquidity < 1000) {
      riskFlags.push('low_liquidity');
      score -= 0.2;
    } else {
      metrics.liquiditySpike = true;
      score += 0.15;
    }
  }

  // Check price reliability via Jupiter
  const price = await checkTokenPrice(jupiterApiKey, candidate.mintAddress);
  if (price === null) {
    riskFlags.push('suspicious_price');
    score -= 0.1;
  } else {
    metrics.priceReliable = true;
    score += 0.1;
  }

  // Check swap route availability
  const hasRoute = await checkSwapRoute(jupiterApiKey, candidate.mintAddress);
  if (!hasRoute) {
    riskFlags.push('no_jupiter_route');
    score -= 0.05;
  } else {
    metrics.routeExists = true;
    score += 0.05;
  }

  return {
    score: Math.max(0, Math.min(1, score)),
    riskFlags,
    firstMinuteMetrics: metrics,
  };
}

/**
 * Determine if early trading looks healthy vs inorganic
 */
export function evaluateTradingHealth(
  topTraders: Array<{ wallet: string; pnl: number; volume: number }> | null
): { healthy: boolean; reason: string } {
  if (!topTraders || topTraders.length === 0) {
    return { healthy: false, reason: 'No trader data available' };
  }

  // Check for uniform trading (bundler signature)
  const volumes = topTraders.map(t => t.volume);
  const avgVol = volumes.reduce((a, b) => a + b, 0) / volumes.length;

  if (avgVol === 0) {
    return { healthy: false, reason: 'Zero trading volume' };
  }

  // Variance check
  const variance = volumes.reduce((sum, v) => Math.pow(v - avgVol, 2), 0) / volumes.length;
  const stdDev = Math.sqrt(variance);
  const cv = stdDev / avgVol;

  if (cv < 0.2) {
    return { healthy: false, reason: 'Uniform trading pattern suggests bundler activity' };
  }

  // PnL distribution check
  const positiveCount = topTraders.filter(t => t.pnl > 0).length;
  const positiveRatio = positiveCount / topTraders.length;

  if (positiveRatio < 0.3) {
    return { healthy: false, reason: 'Most traders have negative PnL - likely snipers' };
  }

  return { healthy: true, reason: 'Healthy trader distribution observed' };
}