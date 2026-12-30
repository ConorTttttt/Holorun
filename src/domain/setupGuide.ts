import type { BackendMode, NetworkStatus } from './types';

/**
 * First-time setup guide: which network identities have finished it on this device.
 * Keyed per agent because privacy zones live in a per-identity vault, so a new identity
 * starts without any. Raise the version when the guide changes enough to be read again.
 */
const SETUP_GUIDE_KEY_PREFIX = 'trailmesh_setup_guide_v1:';

type ReadStorage = Pick<Storage, 'getItem'>;
type WriteStorage = Pick<Storage, 'setItem'>;

export function hasFinishedSetupGuide(storage: ReadStorage, agent: string): boolean {
  try {
    return storage.getItem(SETUP_GUIDE_KEY_PREFIX + agent) === 'done';
  } catch {
    return false;
  }
}

/** Returns false when the browser refuses storage; the guide then shows again next time. */
export function markSetupGuideFinished(storage: WriteStorage, agent: string): boolean {
  try {
    storage.setItem(SETUP_GUIDE_KEY_PREFIX + agent, 'done');
    return true;
  } catch {
    return false;
  }
}

/**
 * The identity that must go through the guide before it can use the network, or null.
 * Local Demo Mode shares nothing, so it never needs it.
 */
export function agentNeedingSetupGuide(
  backendMode: BackendMode,
  status: Pick<NetworkStatus, 'connected' | 'agentPubKey'> | null,
  storage: ReadStorage,
): string | null {
  if (backendMode !== 'holochain_network' || !status?.connected || !status.agentPubKey) return null;
  return hasFinishedSetupGuide(storage, status.agentPubKey) ? null : status.agentPubKey;
}
