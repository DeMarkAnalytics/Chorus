import logger from "@/lib/logger";

const log = logger.child({ module: "design-plugins" });

export const DESIGN_ASSET_KINDS = ["file", "page", "frame", "component", "tokens"] as const;
export type DesignAssetKind = (typeof DESIGN_ASSET_KINDS)[number];

export interface DesignAssetRef {
  providerId: string;
  externalId: string;
  kind: DesignAssetKind;
  url?: string;
  title?: string;
}

export interface ProviderContext {
  companyUuid: string;
  config: Record<string, unknown>;
  credential?: string;
  credentialScope?: "read" | "write";
  signal: AbortSignal;
}

export interface SnapshotArtifacts {
  source?: { revision: string; savedAt: Date | null };
  // The current name of the linked frame. Chorus updates the link's title from it.
  title?: string;
  // `reduced` is true when the provider stored the image smaller than the design, to fit a size limit.
  image?: { mime: "image/png" | "image/svg+xml"; bytes: Buffer; reduced?: boolean };
  tokens?: unknown;
  code?: { lang: string; text: string };
}

export interface SnapshotBatch {
  read(index: number): Promise<DesignResult<{ artifacts: SnapshotArtifacts }>>;
  dispose(): Promise<void>;
}

export interface AgentConnectionHint {
  serverName: string;
  transport: "http" | "stdio";
  url?: string;
  command?: string[];
  auth: "oauth" | "bearer" | "none";
  credential?: "design-credential";
  preconditions?: string[];
  setup?: { claudeCode?: string; codex?: string };
  docsUrl?: string;
}

export type DesignProviderErrorCode =
  | "unsupported" | "auth" | "not_found" | "editor_not_open" | "timeout" | "upstream";

export class DesignProviderError extends Error {
  constructor(readonly code: DesignProviderErrorCode, message: string) {
    super(message);
    this.name = "DesignProviderError";
  }
}

const ERROR_CODES: ReadonlySet<string> = new Set<DesignProviderErrorCode>([
  "unsupported", "auth", "not_found", "editor_not_open", "timeout", "upstream",
]);

// Structural, not instanceof: instrumentation and route bundles each hold their own copy of the class.
export function isDesignProviderError(e: unknown): e is DesignProviderError {
  if (e instanceof DesignProviderError) return true;
  const o = e as { name?: unknown; code?: unknown; message?: unknown } | null;
  return typeof o === "object" && o !== null && o.name === "DesignProviderError" &&
    typeof o.code === "string" && ERROR_CODES.has(o.code) && typeof o.message === "string";
}

export type ConfigValidation =
  | { ok: true; config: Record<string, unknown> }
  | { ok: false; error: string };

export interface DesignProvider {
  id: string;
  displayName: string;
  capabilities: {
    embed: boolean;
    liveSession: boolean;
    snapshot: ("image" | "tokens" | "code")[];
    create: boolean;
  };
  validateConfig(config: unknown): ConfigValidation;
  resolve(ctx: ProviderContext, urlOrId: string): Promise<DesignAssetRef>;
  createFile?(ctx: ProviderContext, title: string): Promise<DesignAssetRef>;
  snapshot(ctx: ProviderContext, ref: DesignAssetRef): Promise<SnapshotArtifacts>;
  // The saved version that a snapshot taken now would have as `source.revision`, without drawing anything. Null
  // when nothing was saved yet. Without this method, a check before an approval draws the picture each time.
  currentRevision?(ctx: ProviderContext, ref: DesignAssetRef): Promise<string | null>;
  snapshotBatch?: {
    groupKey(ref: DesignAssetRef): string;
    capture(ctx: ProviderContext, refs: DesignAssetRef[]): Promise<SnapshotBatch>;
  };
  editorUrl(ctx: ProviderContext, ref: DesignAssetRef): Promise<string>;
  listAssets?(ctx: ProviderContext, file: DesignAssetRef): Promise<DesignAssetRef[]>;
  // Grants are opaque secrets. A null result means the file has no saved version yet.
  openEmbed?(ctx: ProviderContext, ref: DesignAssetRef): Promise<{ grant: string; expiresAt: Date } | null>;
  renewEmbed?(ctx: ProviderContext, ref: DesignAssetRef, grant: string): Promise<{ expiresAt: Date }>;
  closeEmbed?(ctx: ProviderContext, ref: DesignAssetRef, grant: string): Promise<void>;
  // Mutable grants must still be safe to disclose before reusing a stored address.
  canReuseEmbed?(ctx: ProviderContext, ref: DesignAssetRef, grant: string): Promise<boolean>;
  // Construct locally from config and grant, without contacting the provider.
  embedUrl?(ctx: ProviderContext, ref: DesignAssetRef, grant?: string): Promise<string | null>;
  // Pure and secret-free: built from config only.
  agentConnection?(ctx: Omit<ProviderContext, "credential">): AgentConnectionHint | null;
}

// providerId is set on auth failures of a provider call, for hints about that provider's credential setup. REST replies leave it out.
export type DesignFailure = { ok: false; code: DesignProviderErrorCode; message: string; providerId?: string };
export type DesignResult<T extends object = object> = ({ ok: true } & T) | DesignFailure;

const MAX_MESSAGE_LENGTH = 300;

// Maps a provider failure to the result shape; routes and MCP handlers never see a throw.
// DesignProviderError messages reach clients verbatim: providers must not put upstream bodies or tokens in them.
export async function toDesignResult<T extends object>(run: () => Promise<T>): Promise<DesignResult<T>> {
  try {
    return { ...(await run()), ok: true };
  } catch (e) {
    if (isDesignProviderError(e)) return { ok: false, code: e.code, message: e.message.slice(0, MAX_MESSAGE_LENGTH) };
    const name = (e as { name?: unknown } | null)?.name;
    if (name === "AbortError" || name === "TimeoutError") {
      return { ok: false, code: "timeout", message: "Design provider timed out" };
    }
    log.error({ err: e }, "Design provider call failed unexpectedly");
    return { ok: false, code: "upstream", message: "Design provider failed" };
  }
}
