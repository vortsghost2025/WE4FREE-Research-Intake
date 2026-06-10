import { describe, it, expect } from 'vitest';
import { CreatorGraphStore, scoreCreator, detectBundlerPattern } from '../creator-graph';
import { calculateStructureScore, passesHardFilters } from '../launch-adjudicator';
import { RiskFlag } from '../../types';

describe('Creator Graph', () => {
  it('should create a creator with default values', () => {
    const store = new CreatorGraphStore('/tmp/test-creator-graph');
    const creator = store.getOrCreate('test-address');

    expect(creator.address).toBe('test-address');
    expect(creator.launchCount).toBe(0);
    expect(creator.graduatedCount).toBe(0);
    expect(creator.platformsUsed).toEqual([]);
    expect(creator.isLikelyBundler).toBe(false);
    expect(creator.isLikelySniper).toBe(false);
  });

  it('should score creator with low launches negatively', () => {
    const creator = {
      address: 'test',
      firstSeenAt: new Date().toISOString(),
      launchCount: 1,
      graduatedCount: 0,
      platformsUsed: [],
      isLikelyBundler: false,
      isLikelySniper: false,
    };

    const { score, riskFlags } = scoreCreator(creator, [], null);
    expect(score).toBeLessThan(0.5);
    expect(riskFlags).toEqual([]);
  });

  it('should score creator with high graduation rate positively', () => {
    const creator = {
      address: 'test',
      firstSeenAt: new Date().toISOString(),
      launchCount: 10,
      graduatedCount: 7,
      platformsUsed: [],
      isLikelyBundler: false,
      isLikelySniper: false,
    };

    const { score } = scoreCreator(creator, [], null);
    expect(score).toBeGreaterThan(0.5);
  });
});

describe('Risk Detection', () => {
  it('should detect bundler pattern from uniform trading', () => {
    // All trades with similar volume (low variance)
    const uniformTraders = [
      { wallet: 'w1', pnl: 100, volume: 1000 },
      { wallet: 'w2', pnl: 95, volume: 1020 },
      { wallet: 'w3', pnl: 105, volume: 980 },
    ];

    expect(detectBundlerPattern(uniformTraders)).toBe(true);
  });

  it('should not detect bundler pattern from diverse trading', () => {
    // Trades with varied volume (high variance)
    const diverseTraders = [
      { wallet: 'w1', pnl: 100, volume: 10000 },
      { wallet: 'w2', pnl: 50, volume: 100 },
      { wallet: 'w3', pnl: 500, volume: 5000 },
    ];

    expect(detectBundlerPattern(diverseTraders)).toBe(false);
  });

  it('should fail hard filters for mintable tokens', () => {
    const flags: RiskFlag[] = ['mintable'];
    expect(passesHardFilters(flags)).toBe(false);
  });

  it('should pass hard filters for clean tokens', () => {
    const flags: RiskFlag[] = ['bundler_activity']; // Not a hard filter
    expect(passesHardFilters(flags)).toBe(true);
  });
});

describe('Structure Score', () => {
  it('should penalize mintable tokens', () => {
    const score = calculateStructureScore(['mintable']);
    expect(score).toBeLessThan(1);
  });

  it('should penalize freezeable tokens', () => {
    const score = calculateStructureScore(['freezeable']);
    expect(score).toBeLessThan(1);
  });

  it('should give full score for clean tokens', () => {
    const score = calculateStructureScore([]);
    expect(score).toBe(1);
  });
});