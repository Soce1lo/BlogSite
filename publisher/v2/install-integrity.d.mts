export const manifestName: string;
export const buildIdentityName: string;
export interface InstallManifest {
  formatVersion: 2;
  version: string;
  node: string;
  appDigest: string;
  runtimeDigest: string;
  publisherVersion?: string;
  sourceCommit?: string | null;
}
export function exists(name: string): Promise<{ isFile(): boolean } | undefined>;
export function loadManifest(name: string): Promise<InstallManifest>;
export function verifyVersion(root: string, manifest: InstallManifest, runtime?: boolean): Promise<void>;
