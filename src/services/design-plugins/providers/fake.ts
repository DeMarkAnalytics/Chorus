import {
  DesignProviderError,
  type AgentConnectionHint,
  type DesignAssetKind,
  type DesignAssetRef,
  type DesignProvider,
  type ProviderContext,
  type SnapshotArtifacts,
} from "../provider";

export type FakeFailureMode = "auth" | "timeout" | "editor_not_open";

export const FAKE_PROVIDER_ID = "fake";
const DEFAULT_BASE_URL = "https://fake-design.example";
const KINDS: readonly DesignAssetKind[] = ["file", "page", "frame", "component", "tokens"];
// 1x1 transparent PNG.
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

export type FakeDesignProvider = DesignProvider & {
  setFailureMode(mode: FakeFailureMode | null): void;
};

function baseUrl(config: Record<string, unknown>) {
  return typeof config.baseUrl === "string" ? config.baseUrl.replace(/\/+$/, "") : DEFAULT_BASE_URL;
}

function assetUrl(config: Record<string, unknown>, kind: DesignAssetKind, id: string) {
  return `${baseUrl(config)}/${kind}/${encodeURIComponent(id)}`;
}

export function createFakeProvider(): FakeDesignProvider {
  let failure: FakeFailureMode | null = null;
  let created = 0;

  // auth and timeout hit every call; editor_not_open only the calls that need an open editor.
  function guard(ctx: Pick<ProviderContext, "signal">, needsEditor = false) {
    if (ctx.signal.aborted || failure === "timeout") throw new DesignProviderError("timeout", "Fake provider timed out");
    if (failure === "auth") throw new DesignProviderError("auth", "Fake provider rejected the credential");
    if (needsEditor && failure === "editor_not_open") {
      throw new DesignProviderError("editor_not_open", "Open the document in a signed-in editor first");
    }
  }

  function ref(ctx: ProviderContext, kind: DesignAssetKind, externalId: string, title?: string): DesignAssetRef {
    return { providerId: FAKE_PROVIDER_ID, externalId, kind, url: assetUrl(ctx.config, kind, externalId), title };
  }

  return {
    id: FAKE_PROVIDER_ID,
    displayName: "Fake design provider",
    capabilities: { embed: true, liveSession: true, snapshot: ["image", "tokens", "code"], create: true },
    setFailureMode(mode) {
      failure = mode;
    },

    validateConfig(config) {
      if (config === undefined || config === null) return { ok: true, config: {} };
      if (typeof config !== "object" || Array.isArray(config)) return { ok: false, error: "config must be an object" };
      const out: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(config)) {
        if (key !== "baseUrl" && key !== "mcpUrl") return { ok: false, error: `unknown config key: ${key}` };
        if (typeof value !== "string" || !/^https?:\/\//.test(value)) return { ok: false, error: `${key} must be an http(s) URL` };
        out[key] = value;
      }
      return { ok: true, config: out };
    },

    async resolve(ctx, urlOrId) {
      guard(ctx);
      const input = urlOrId.trim();
      const prefix = `${baseUrl(ctx.config)}/`;
      let kind: DesignAssetKind = "file";
      let id = input;
      if (input.startsWith(prefix)) {
        const [k, ...rest] = input.slice(prefix.length).split("/");
        if (!KINDS.includes(k as DesignAssetKind) || !rest.length) throw new DesignProviderError("not_found", `Not a fake design URL: ${input}`);
        kind = k as DesignAssetKind;
        id = decodeURIComponent(rest.join("/"));
      }
      if (!id || id.startsWith("missing")) throw new DesignProviderError("not_found", `No fake design asset ${id || "(empty)"}`);
      return ref(ctx, kind, id, `Fake ${kind} ${id}`);
    },

    async createFile(ctx, title) {
      guard(ctx, true);
      created += 1;
      return ref(ctx, "file", `fake-file-${created}`, title);
    },

    async snapshot(ctx, asset): Promise<SnapshotArtifacts> {
      guard(ctx, true);
      return {
        image: { mime: "image/png", bytes: Buffer.from(PNG_1X1) },
        tokens: { source: asset.externalId, color: { primary: "#336699" }, space: { md: 16 } },
        code: { lang: "tsx", text: `export const Design = () => <div data-design="${asset.externalId}" />;\n` },
      };
    },

    async editorUrl(ctx, asset) {
      guard(ctx);
      return `${assetUrl(ctx.config, asset.kind, asset.externalId)}/edit`;
    },

    async embedUrl(ctx, asset) {
      guard(ctx);
      return `${assetUrl(ctx.config, asset.kind, asset.externalId)}/embed`;
    },

    agentConnection(ctx): AgentConnectionHint {
      const base = baseUrl(ctx.config);
      const url = typeof ctx.config.mcpUrl === "string" ? ctx.config.mcpUrl : `${base}/mcp`;
      return {
        serverName: "fake-design",
        transport: "http",
        url,
        auth: "bearer",
        credential: "design-credential",
        preconditions: ["The document must be open in a signed-in editor"],
        setup: {
          claudeCode: `claude mcp add --transport http fake-design ${url} --header "Authorization: Bearer <YOUR_DESIGN_TOKEN>"`,
          codex: `codex mcp add fake-design --url ${url} --bearer-token-env-var DESIGN_TOKEN`,
        },
        docsUrl: `${base}/docs/mcp`,
      };
    },
  };
}
