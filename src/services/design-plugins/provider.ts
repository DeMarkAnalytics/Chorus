export type DesignAssetKind = "file" | "page" | "frame" | "component" | "tokens";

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
  signal: AbortSignal;
}

export interface SnapshotArtifacts {
  image?: { mime: "image/png" | "image/svg+xml"; bytes: Buffer };
  tokens?: unknown;
  code?: { lang: string; text: string };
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
  editorUrl(ctx: ProviderContext, ref: DesignAssetRef): Promise<string>;
  embedUrl?(ctx: ProviderContext, ref: DesignAssetRef): Promise<string | null>;
  // Pure and secret-free: built from config only.
  agentConnection?(ctx: Omit<ProviderContext, "credential">): AgentConnectionHint | null;
}

export type DesignFailure = { ok: false; code: DesignProviderErrorCode; message: string };
export type DesignResult<T extends object = object> = ({ ok: true } & T) | DesignFailure;

// Maps a provider failure to the result shape; routes and MCP handlers never see a throw.
export async function toDesignResult<T extends object>(run: () => Promise<T>): Promise<DesignResult<T>> {
  try {
    return { ok: true, ...(await run()) };
  } catch (e) {
    if (e instanceof DesignProviderError) return { ok: false, code: e.code, message: e.message };
    return { ok: false, code: "upstream", message: "Design provider failed" };
  }
}
