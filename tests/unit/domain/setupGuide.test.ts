import { describe, expect, it } from 'vitest';
import type { AgentPubKeyB64 } from '../../../src/domain/types';
import {
  agentNeedingSetupGuide,
  hasFinishedSetupGuide,
  markSetupGuideFinished,
} from '../../../src/domain/setupGuide';

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}
const blocked = {
  getItem: (): string | null => {
    throw new Error('blocked');
  },
  setItem: (): void => {
    throw new Error('blocked');
  },
};
const alice = { connected: true, agentPubKey: 'uhCAkAlice' as unknown as AgentPubKeyB64 };
const bob = { connected: true, agentPubKey: 'uhCAkBob' as unknown as AgentPubKeyB64 };

describe('first-time setup guide', () => {
  it('is required for a connected network identity until that identity finishes it', () => {
    const storage = memoryStorage();
    expect(agentNeedingSetupGuide('holochain_network', alice, storage)).toBe('uhCAkAlice');
    expect(markSetupGuideFinished(storage, 'uhCAkAlice')).toBe(true);
    expect(agentNeedingSetupGuide('holochain_network', alice, storage)).toBeNull();
    // Another identity has its own vault, and so no privacy zones yet.
    expect(agentNeedingSetupGuide('holochain_network', bob, storage)).toBe('uhCAkBob');
  });

  it('is not required in Local Demo Mode or without a connected identity', () => {
    const storage = memoryStorage();
    expect(agentNeedingSetupGuide('local_demo', alice, storage)).toBeNull();
    expect(agentNeedingSetupGuide('holochain_network', null, storage)).toBeNull();
    expect(agentNeedingSetupGuide('holochain_network', { ...alice, connected: false }, storage)).toBeNull();
  });

  it('stays required when the browser refuses storage', () => {
    expect(markSetupGuideFinished(blocked, 'uhCAkAlice')).toBe(false);
    expect(hasFinishedSetupGuide(blocked, 'uhCAkAlice')).toBe(false);
    expect(agentNeedingSetupGuide('holochain_network', alice, blocked)).toBe('uhCAkAlice');
  });
});
