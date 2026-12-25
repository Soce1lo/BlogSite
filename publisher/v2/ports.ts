import type { Snapshot, Target } from "../protocol";
import type { Plan } from "../workspace";

export type Review = Plan["reviewRequired"][number] & { id: string };
export type FrozenPlan = Omit<Plan, "reviewRequired" | "intent"> & {
  intent: "content" | "site" | "recovery";
  expectedHead: string;
  parentDigest?: string;
  reviewRequired: Review[];
};
export interface Confirmation {
  siteId: string;
  requestId: string;
  target: Target;
  baseRelease: string;
  planId: string;
  inputDigest: string;
  artifactDigest: string;
  confirmedAt: string;
  confirmedReviewIds: string[];
  confirmedWithdrawals: string[];
}
export interface Evidence {
  deployment: { id: number; runId: number; commit: string; status: "success" };
  online: { route: string; status: number; sha256: string }[];
  warnings: string[];
}
export type Artifact = { publicDir: string; hashes: Record<string, string>; artifactDigest: string };
export interface DeliveryInput extends Artifact {
  // Commits preceding an unverified correction and negative probes retained
  // with a verified receipt. Neither can be supplied in the client frame.
  earlierParents?: string[];
  absentRoutes?: string[];
  expectedHead: string;
  target: Target;
  sourceCommit: string;
  previous: Snapshot;
  candidate: Snapshot;
  intent: FrozenPlan["intent"];
}
export interface Delivery {
  head(): Promise<string>;
  checkWriter?(expectedHead: string): Promise<void>;
  prepare(input: DeliveryInput): Promise<string>;
  push(commit: string, expectedHead: string, onAttempt?: () => void): Promise<void>;
  verify(commit: string, input: DeliveryInput, onVerifying: () => void): Promise<Evidence>;
}
export interface ReceiptPage {
  result: "created" | "updated" | "withdrawn";
  permalink: string;
  previousPermalink?: string;
  firstPublished: string;
  aliases: string[];
  url: string;
}
export interface BackupState {
  local: "pending" | "saved";
  ecs: "notConfigured" | "pending" | "saved" | "failed";
}
export interface Receipt extends Confirmation {
  protocolVersion: 2;
  jobId: string;
  releaseId: string;
  commit: string;
  stage: "verified";
  verifiedAt: string;
  snapshotDigest: string;
  revision: number;
  pages: ReceiptPage[];
  checks: { deployment: "passed"; content: "passed"; discovery: "passed"; assets: "passed" };
  backup: BackupState;
}
export interface JobView {
  siteId: string;
  requestId: string;
  jobId: string;
  planId: string;
  baseRelease: string;
  target: Target;
  inputDigest: string;
  artifactDigest: string;
  stage: "accepted" | "preparing" | "pushing" | "pushed" | "deploying" | "verifying" | "verified";
  outcome: "running" | "completed" | "failed" | "needsAttention" | "cancelled";
  pushState: "notStarted" | "unknown" | "confirmed" | "notApplied";
  onlineVerified: boolean;
  revision: number;
  problem?: { code: string };
  allowedActions: string[];
  backup: BackupState;
  receipt?: Receipt;
}
export interface RecoveryInput extends Artifact, Evidence {
  output: string;
  contentDir: string;
  receipt: Receipt;
  build: {
    sourceCommit: string; inputDigest: string; candidateDigest: string; builderDigest: string;
    artifactDigest: string; quartzVersion: string; publisherVersion: string; nodeVersion: string;
  };
}
