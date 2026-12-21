import {
  browserRuntimeUrlSchema,
  constructionVersionsSchema,
  generatedNvramVideoSchema,
  generatedRawNvramSchema,
  PCX86_NVRAM_CODEC,
  type ConstructionBrowserLaunch,
} from '@emucat/contracts';
import { z } from 'zod';
import { authenticatePcx86CapabilityProfile } from '../browser-construction/capability-profile.js';
import { readBoundedFile } from './reference-package.js';

const digest = z.string().regex(/^[0-9a-f]{64}$/);
const pinSchema = z.strictObject({
  engine: z.literal('pcx86'),
  sourceRepository: z.literal('davidfriscia/pcjs'),
  release: z.string(),
  asset: z.string(),
  archiveSize: z
    .number()
    .int()
    .min(1)
    .max(8 * 1024 * 1024),
  archiveSha256: digest,
  sourceCommit: z.string().regex(/^[0-9a-f]{40}$/),
  bridgeProtocol: z.literal(3),
  adapterCompatibility: z.literal(3),
  engineBaseline: z.literal('3f4b8fb08c8552256623b9ab93916beda1fa375c'),
  constructionVersions: constructionVersionsSchema,
  profile: z.strictObject({
    id: z.literal('pcx86-2.30-construction-abi3'),
    version: z.literal(1),
    sha256: digest,
  }),
  manifestSha256: digest,
});
type Pin = z.infer<typeof pinSchema>;
type VerifiedProfile = ReturnType<typeof authenticatePcx86CapabilityProfile>;
const verified = Symbol('Verified construction artifact');

export interface ConstructionRuntime {
  readonly [verified]: true;
  readonly identity: ConstructionBrowserLaunch['runtime'];
  readonly profile: VerifiedProfile;
  readonly constructionVersions: Pin['constructionVersions'];
}

export async function loadConstructionRuntime(
  { url, pinPath, archivePath }: { url: string; pinPath: string; archivePath: string },
  publicOrigin: string,
): Promise<ConstructionRuntime> {
  const pin: unknown = JSON.parse((await readBoundedFile(pinPath, 16_384)).toString('utf8'));
  const archive = await readBoundedFile(archivePath, 8 * 1024 * 1024);
  return verifyConstructionRuntime(archive, pin, url, publicOrigin, 'production');
}

export async function verifyConstructionRuntime(
  archive: Buffer,
  rawPin: unknown,
  url: string,
  publicOrigin: string,
  mode: 'production' | 'integration-test',
): Promise<ConstructionRuntime> {
  const pin = pinSchema.parse(rawPin);
  const origin = new URL(browserRuntimeUrlSchema.parse(url)).origin;
  if (
    origin === new URL(publicOrigin).origin ||
    url !== `${origin}/${pin.archiveSha256}/runtime.html` ||
    (mode === 'production' && !url.startsWith('https://'))
  )
    throw new Error('The construction runtime URL does not match its isolated artifact origin');
  const verifier = new URL('../../../../deploy/bin/browser-runtime.mjs', import.meta.url);
  const {
    verifyBundle,
    verifyPreviewBundle,
  }: {
    verifyBundle: (archive: Buffer, pin: Pin) => Map<string, Buffer>;
    verifyPreviewBundle: (archive: Buffer, pin: Pin) => Map<string, Buffer>;
  } = await import(verifier.href);
  const entries =
    mode === 'production' ? verifyBundle(archive, pin) : verifyPreviewBundle(archive, pin);
  const manifestBytes = entries.get('manifest.json');
  if (!manifestBytes) throw new Error('The verified construction manifest is missing');
  const {
    constructionProfile,
    nvramCodec,
    generatedNvram,
    generatedNvramVideo,
    generatedRawNvram,
  } = z
    .object({
      constructionProfile: z.unknown(),
      nvramCodec: z.literal(PCX86_NVRAM_CODEC).optional(),
      generatedNvram: z.literal(true).optional(),
      generatedNvramVideo: generatedNvramVideoSchema.optional(),
      generatedRawNvram: generatedRawNvramSchema.optional(),
    })
    .parse(JSON.parse(manifestBytes.toString('utf8')));
  return {
    [verified]: true,
    constructionVersions: pin.constructionVersions,
    identity: {
      url,
      origin,
      protocol: 3,
      adapter: 3,
      release: pin.release,
      sourceRepository: pin.sourceRepository,
      sourceRevision: pin.sourceCommit,
      engineBaseline: pin.engineBaseline,
      archiveBytes: pin.archiveSize,
      archiveSha256: pin.archiveSha256,
      manifestSha256: pin.manifestSha256,
      profile: pin.profile,
      ...(nvramCodec ? { nvramCodec } : {}),
      ...(generatedNvram ? { generatedNvram } : {}),
      ...(generatedNvramVideo ? { generatedNvramVideo } : {}),
      ...(generatedRawNvram ? { generatedRawNvram } : {}),
    },
    profile: authenticatePcx86CapabilityProfile(constructionProfile, pin.profile.sha256),
  };
}
