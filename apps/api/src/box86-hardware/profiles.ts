import { createHash } from 'node:crypto';
import release421 from './profiles/4.2.1.json' with { type: 'json' };
import release50 from './profiles/5.0.json' with { type: 'json' };
import release51 from './profiles/5.1.json' with { type: 'json' };
import release52 from './profiles/5.2.json' with { type: 'json' };
import release53 from './profiles/5.3.json' with { type: 'json' };
import release60 from './profiles/6.0.json' with { type: 'json' };
import release70beta from './profiles/7.0-beta.json' with { type: 'json' };
import { generatorRevision, releases, ruleRevision, supportedRelease } from './profile.js';
import type { Profile, Release } from './profile.js';
import type { MatchedProfile } from './inspect.js';

const bundled = {
  '4.2.1': release421,
  '5.0': release50,
  '5.1': release51,
  '5.2': release52,
  '5.3': release53,
  '6.0': release60,
  '7.0-beta': release70beta,
};
const cache = new Map<Release, MatchedProfile>();

export function loadProfile(version: string): MatchedProfile | undefined {
  if (!supportedRelease(version)) return;
  const previous = cache.get(version);
  if (previous) return previous;
  const data = bundled[version];
  if (
    data.formatVersion !== 1 ||
    data.emulatorVersion !== version ||
    data.upstream.commit !== releases[version].commit ||
    data.upstream.tag !== releases[version].tag ||
    data.upstream.prerelease !== (version === '7.0-beta') ||
    data.generatorRevision !== generatorRevision ||
    data.ruleRevision !== ruleRevision
  ) {
    throw new Error(`Bundled 86Box profile identity mismatch for ${version}.`);
  }
  const match = {
    // The local artifact is generated from the same Profile type, with byte-for-byte regeneration qualified.
    profile: data as Profile,
    sha256: createHash('sha256')
      .update(`${JSON.stringify(data)}\n`)
      .digest('hex'),
  };
  cache.set(version, match);
  return match;
}
