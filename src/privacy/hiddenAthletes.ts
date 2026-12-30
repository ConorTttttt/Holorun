/**
 * Device-local list of muted and blocked athletes (docs/SECURITY_MODEL.md §8a).
 *
 * Who somebody blocks is sensitive, so the list never enters an entry, link, signal, log or
 * network payload. Each identity has its own IndexedDB database, separate from the Personal
 * Data Vault: hiding has to keep working while the vault is locked, so the list is stored
 * unencrypted and is readable by anyone with access to this browser profile.
 *
 * Hiding only changes what this device shows. It is not access control: the other athlete can
 * still read public content and comment on it, and other peers still see those comments.
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { sha256Hex } from '../domain/vaultCrypto';
import type { AgentPubKeyB64, HiddenAthlete, HideLevel } from '../domain/types';

export const HIDDEN_ATHLETES_DB_PREFIX = 'trailmesh_hidden_athletes_v1::';
const MAX_NAME_LENGTH = 120;
const MAX_AGENT_LENGTH = 200;

interface HiddenAthletesDB extends DBSchema {
  athletes: { key: string; value: HiddenAthlete };
}

/** `scope` identifies the owner of the list, e.g. `<dna hash>|<agent key>`. */
export async function hiddenAthletesDbName(scope: string): Promise<string> {
  const digest = await sha256Hex(`trailmesh.hidden-athletes.v1|${scope}`);
  return `${HIDDEN_ATHLETES_DB_PREFIX}${digest.slice(0, 32)}`;
}

export class HiddenAthletesStore {
  #db: IDBPDatabase<HiddenAthletesDB>;

  private constructor(db: IDBPDatabase<HiddenAthletesDB>) {
    this.#db = db;
  }

  static async open(scope: string): Promise<HiddenAthletesStore> {
    const db = await openDB<HiddenAthletesDB>(await hiddenAthletesDbName(scope), 1, {
      upgrade(database) {
        database.createObjectStore('athletes', { keyPath: 'agent' });
      },
    });
    return new HiddenAthletesStore(db);
  }

  /** Most recently hidden first. */
  async list(): Promise<HiddenAthlete[]> {
    return (await this.#db.getAll('athletes')).sort((a, b) => b.hiddenAt - a.hiddenAt);
  }

  /** `level: null` removes the athlete from the list. */
  async set(agent: AgentPubKeyB64, level: HideLevel | null, displayName?: string): Promise<void> {
    if (typeof agent !== 'string' || agent.length === 0 || agent.length > MAX_AGENT_LENGTH) {
      throw new Error('Invalid athlete identity.');
    }
    if (level === null) {
      await this.#db.delete('athletes', agent);
      return;
    }
    const name = displayName?.trim().slice(0, MAX_NAME_LENGTH);
    await this.#db.put('athletes', {
      agent,
      level,
      ...(name ? { displayName: name } : {}),
      hiddenAt: Date.now(),
    });
  }

  async clear(): Promise<void> {
    await this.#db.clear('athletes');
  }

  close(): void {
    this.#db.close();
  }
}

/** Lookup used by both repositories to filter what they return. */
export class HiddenLookup {
  #levels: Map<string, HideLevel>;

  constructor(athletes: readonly HiddenAthlete[]) {
    this.#levels = new Map(athletes.map((a) => [a.agent, a.level]));
  }

  /** Blocked: nothing they made is shown. */
  isBlocked(agent: string): boolean {
    return this.#levels.get(agent) === 'blocked';
  }

  /** Muted or blocked: their activities stay out of feeds and Explore. */
  isHiddenFromFeeds(agent: string): boolean {
    return this.#levels.has(agent);
  }
}
