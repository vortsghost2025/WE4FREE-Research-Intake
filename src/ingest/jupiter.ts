import { LaunchCandidate, RiskFlag } from '../types';

const JUPITER_API = 'https://api.jup.ag';

/**
 * Jupiter Price API response
 */
interface PriceResponse {
  data?: {
    [mint: string]: {
      price: number;
      priceChangePct?: number;
    } | null;
  };
  extra?: {
    updatedAt?: number;
  };
}

/**
 * Jupiter quote response
 */
interface QuoteResponse {
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  otherAmountThreshold: string;
  swapMode: 'ExactIn' | 'ExactOut';
  slippageBps: number;
  platformFee?: {
    amount?: string;
    feeBps?: number;
  };
}

/**
 * Check if token has a valid price via Jupiter Price API
 * Returns null for suspicious/unreliable tokens
 */
export async function checkTokenPrice(
  apiKey: string,
  mintAddress: string
): Promise<number | null> {
  console.log(`[ingest:jupiter] Checking price for ${mintAddress.slice(0, 8)}...`);

  const url = `${JUPITER_API}/price/v2?ids=${mintAddress}`;

  try {
    const res = await fetch(url, {
      headers: {
        'X-API-KEY': apiKey,
        'Accept': 'application/json',
      },
    });

    if (!res.ok) {
      console.error(`[ingest:jupiter] HTTP ${res.status} for price check`);
      return null;
    }

    const data = await res.json() as PriceResponse;
    const tokenData = data.data?.[mintAddress];

    if (!tokenData || tokenData.price === null || tokenData.price === undefined) {
      console.log(`[ingest:jupiter] No price available for ${mintAddress.slice(0, 8)} (may be too new or suspicious)`);
      return null;
    }

    return tokenData.price;
  } catch (err: any) {
    console.error(`[ingest:jupiter] Price check failed: ${err.message}`);
    return null;
  }
}

/**
 * Check if token has a valid swap route via Jupiter Swap API
 * This is a key filter for execution viability
 */
export async function checkSwapRoute(
  apiKey: string,
  inputMint: string,
  outputMint: string = 'So11111111111111111111111111111111111111112', // SOL
  amount: string = '1000000' // 0.001 SOL default
): Promise<QuoteResponse | null> {
  console.log(`[ingest:jupiter] Checking swap route for ${inputMint.slice(0, 8)}...`);

  const params = new URLSearchParams({
    inputMint,
    outputMint,
    amount,
    slippageBps: '50', // 0.5% slippage
  });

  const url = `${JUPITER_API}/swap/v2/quote?${params}`;

  try {
    const res = await fetch(url, {
      headers: {
        'X-API-KEY': apiKey,
        'Accept': 'application/json',
      },
    });

    if (!res.ok) {
      console.error(`[ingest:jupiter] HTTP ${res.status} for swap route`);
      return null;
    }

    const data = await res.json() as QuoteResponse;

    // Check if route exists (outAmount should be reasonable)
    if (!data.outAmount || parseFloat(data.outAmount) <= 0) {
      return null;
    }

    return data;
  } catch (err: any) {
    console.error(`[ingest:jupiter] Swap route check failed: ${err.message}`);
    return null;
  }
}

/**
 * Evaluate execution score for a launch candidate
 * Checks if Jupiter can provide price and swap route
 */
export async function evaluateExecutionScore(
  apiKey: string,
  candidate: LaunchCandidate
): Promise<{
  score: number;
  hasPrice: boolean;
  hasRoute: boolean;
  riskFlags: RiskFlag[];
}> {
  const riskFlags: RiskFlag[] = [];
  let hasPrice = false;
  let hasRoute = false;

  // Check price availability
  const price = await checkTokenPrice(apiKey, candidate.mintAddress);
  if (price === null) {
    riskFlags.push('suspicious_price');
  } else {
    hasPrice = true;
  }

  // Check swap route availability
  const quote = await checkSwapRoute(apiKey, candidate.mintAddress);
  if (!quote) {
    riskFlags.push('no_jupiter_route');
  } else {
    hasRoute = true;
  }

  // Calculate execution score
  let score = 0;
  if (hasPrice) {
    score += 0.5;
  }
  if (hasRoute) {
    score += 0.5;
  }

  return { score, hasPrice, hasRoute, riskFlags };
}

/**
 * Simulate paper-trade execution using Jupiter quote
 * Returns estimated output and route information
 */
export async function simulatePaperTrade(
  apiKey: string,
  candidate: LaunchCandidate,
  inputAmountUsd: number = 10 // Default $10 paper trade
): Promise<{
  viable: boolean;
  estimatedOutput?: number;
  estimatedCost?: number;
  reason?: string;
} | null> {
  const solPerUsd = 1 / 150; // Approximate SOL price, should fetch real price
  const inputAmountLamports = Math.floor(inputAmountUsd * solPerUsd * 1e9).toString();

  const quote = await checkSwapRoute(apiKey, candidate.mintAddress, 'So11111111111111111111111111111111111111112', inputAmountLamports);

  if (!quote) {
    return {
      viable: false,
      reason: 'No swap route available',
    };
  }

  const outAmount = parseFloat(quote.outAmount);
  const decimals = 9; // Most SPL tokens use 9 decimals
  const estimatedOutput = outAmount / Math.pow(10, decimals);

  // Jupiter has a 0.6% processing fee for Birdeye-originated trades
  // For programmatic, check platformFee in response
  const platformFee = quote.platformFee?.amount ? parseFloat(quote.platformFee.amount) / Math.pow(10, 9) : 0;

  return {
    viable: true,
    estimatedOutput,
    estimatedCost: inputAmountUsd,
  };
}