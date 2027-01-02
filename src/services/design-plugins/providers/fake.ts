import { safeUrl } from "./safe-url";
import { randomUUID } from "node:crypto";
import {
  DESIGN_ASSET_KINDS,
  DesignProviderError,
  type DesignProviderErrorCode,
  type AgentConnectionHint,
  type DesignAssetKind,
  type DesignAssetRef,
  type DesignProvider,
  type ProviderContext,
  type SnapshotArtifacts,
} from "../provider";

export type FakeFailureMode = DesignProviderErrorCode;

export const FAKE_PROVIDER_ID = "fake";
const DEFAULT_BASE_URL = "https://fake-design.example";
// 1x1 transparent PNG.
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

/** What the fake design tool holds for one file. `savedAt` is null when the tool does not tell the save time. */
export interface FakeFileState { revision: string; savedAt: Date | null }

export type FakeDesignProvider = DesignProvider & {
  setFailureMode(mode: FakeFailureMode | null): void;
  /**
   * Saves a file again: a new revision and save time for the file and all its frames. The file of an asset is the
   * part of its ID before the first "/". Null deletes the file, so it and its frames are not found.
   */
  setFile(file: string, state: Partial<FakeFileState> | null): void;
  /** What one asset looks like. Null deletes it from its file, so it is not found while the file still answers. */
  setPicture(externalId: string, bytes: Buffer | null): void;
};

const fileOf = (externalId: string) => externalId.split("/")[0];
const FIRST_SAVE: FakeFileState = { revision: "fake-v1", savedAt: new Date("2026-01-01T00:00:00Z") };

function baseUrl(config: Record<string, unknown>) {
  return safeUrl(config.baseUrl) ?? DEFAULT_BASE_URL;
}

function assetUrl(config: Record<string, unknown>, kind: DesignAssetKind, id: string) {
  return `${baseUrl(config)}/${kind}/${encodeURIComponent(id)}`;
}

export function createFakeProvider(): FakeDesignProvider {
  let failure: FakeFailureMode | null = null;
  let created = 0;
  const grants = new Map<string, string>();
  const expiry = () => new Date(Date.now() + 90 * 86_400_000);

  const files = new Map<string, FakeFileState | null>();
  const pictures = new Map<string, Buffer | null>();

  // editor_not_open hits only the calls that need an open editor; every other failure hits every call.
  function guard(ctx: Pick<ProviderContext, "signal">, needsEditor = false) {
    if (ctx.signal.aborted || failure === "timeout") throw new DesignProviderError("timeout", "Fake provider timed out");
    if (failure === "auth") throw new DesignProviderError("auth", "Fake provider rejected the credential");
    if (failure === "editor_not_open") {
      if (needsEditor) throw new DesignProviderError("editor_not_open", "Open the document in a signed-in editor first");
    } else if (failure) {
      throw new DesignProviderError(failure, `Fake provider failed: ${failure}`);
    }
  }

  function savedFile(asset: DesignAssetRef): FakeFileState {
    const file = files.get(fileOf(asset.externalId));
    if (file === null) throw new DesignProviderError("not_found", "No such fake design file");
    return file ?? FIRST_SAVE;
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
    setFile(file, state) {
      files.set(file, state && { ...(files.get(file) ?? FIRST_SAVE), ...state });
    },
    setPicture(externalId, bytes) {
      pictures.set(externalId, bytes);
    },

    validateConfig(config) {
      if (config === undefined || config === null) return { ok: true, config: {} };
      if (typeof config !== "object" || Array.isArray(config)) return { ok: false, error: "config must be an object" };
      const out: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(config)) {
        if (key !== "baseUrl" && key !== "mcpUrl") return { ok: false, error: `unknown config key: ${key}` };
        const url = safeUrl(value);
        if (!url) return { ok: false, error: `${key} must be a plain http(s) URL without credentials, query or special characters` };
        out[key] = url;
      }
      return { ok: true, config: out };
    },

    async resolve(ctx, urlOrId) {
      guard(ctx);
      const input = urlOrId.trim();
      const prefix = `${baseUrl(ctx.config)}/`;
      let kind: DesignAssetKind = "file";
      let id = input;
      if (/\/frame-[12]$/.test(input)) kind = "frame";
      if (/[\t\r\n]/.test(input)) throw new DesignProviderError("not_found", "Not a fake design URL");
      if (/^https?:/i.test(input)) {
        // URL normalizes dot segments away, which could turn /file/./embed into a link to an asset named "embed".
        const rawPath = input.split(/[?#]/, 1)[0];
        const hasDotSegment = rawPath.split("/").some((part) => /^(?:\.|%2e){1,2}$/i.test(part));
        if (rawPath.includes("\\") || hasDotSegment || !URL.canParse(input)) {
          throw new DesignProviderError("not_found", "Not a fake design URL");
        }
        const parsed = new URL(input);
        if (parsed.username || parsed.password) throw new DesignProviderError("not_found", "Not a fake design URL");
        const path = parsed.origin + parsed.pathname;
        const [k, ...rest] = path.startsWith(prefix) ? path.slice(prefix.length).split("/") : [];
        // Ids are percent-encoded, so one segment is the id; our own editor/embed URLs add a trailing verb.
        while (rest.length && rest[rest.length - 1] === "") rest.pop();
        if (rest.length === 2 && (rest[1] === "edit" || rest[1] === "embed")) rest.pop();
        if (!DESIGN_ASSET_KINDS.includes(k as DesignAssetKind) || rest.length !== 1) throw new DesignProviderError("not_found", "Not a fake design URL");
        kind = k as DesignAssetKind;
        try {
          id = decodeURIComponent(rest[0]);
        } catch {
          throw new DesignProviderError("not_found", "Not a fake design URL");
        }
      }
      if (!id || id === "." || id === ".." || id.startsWith("missing")) throw new DesignProviderError("not_found", "No such fake design asset");
      return ref(ctx, kind, id, `Fake ${kind} ${id}`);
    },

    async createFile(ctx, title) {
      guard(ctx, true);
      created += 1;
      return ref(ctx, "file", `fake-file-${created}`, title);
    },

    async currentRevision(ctx, asset) {
      guard(ctx);
      return savedFile(asset).revision;
    },

    async snapshot(ctx, asset): Promise<SnapshotArtifacts> {
      guard(ctx, true);
      const { revision, savedAt } = savedFile(asset);
      const picture = pictures.get(asset.externalId);
      if (picture === null) throw new DesignProviderError("not_found", "No such fake design asset");
      return {
        source: { revision, savedAt },
        image: { mime: "image/png", bytes: Buffer.from(picture ?? PNG_1X1) },
        tokens: { source: asset.externalId, color: { primary: "#336699" }, space: { md: 16 } },
        code: { lang: "tsx", text: `export const Design = () => <div data-design={${JSON.stringify(asset.externalId)}} />;\n` },
      };
    },

    async editorUrl(ctx, asset) {
      guard(ctx);
      return `${assetUrl(ctx.config, asset.kind, asset.externalId)}/edit`;
    },

    async listAssets(ctx, file) {
      guard(ctx);
      return [1, 2].map((n) => ref(ctx, "frame", `${file.externalId}/frame-${n}`, `Frame ${n}`));
    },

    async openEmbed(ctx, asset) {
      guard(ctx);
      const grant = randomUUID();
      grants.set(grant, asset.externalId);
      return { grant, expiresAt: expiry() };
    },

    async renewEmbed(ctx, asset, grant) {
      guard(ctx);
      if (grants.get(grant) !== asset.externalId) throw new DesignProviderError("not_found", "Unknown preview");
      return { expiresAt: expiry() };
    },

    async closeEmbed(ctx, asset, grant) {
      guard(ctx);
      if (grants.get(grant) === asset.externalId) grants.delete(grant);
    },

    async embedUrl(ctx, asset, grant) {
      guard(ctx);
      return `${assetUrl(ctx.config, asset.kind, asset.externalId)}/embed${grant ? "#" + grant : ""}`;
    },

    agentConnection(ctx): AgentConnectionHint {
      const base = baseUrl(ctx.config);
      const url = safeUrl(ctx.config.mcpUrl) ?? `${base}/mcp`;
      return {
        serverName: "fake-design",
        transport: "http",
        url,
        auth: "bearer",
        credential: "design-credential",
        preconditions: ["The document must be open in a signed-in editor"],
        setup: {
          claudeCode: `claude mcp add --transport http fake-design '${url}' --header "Authorization: Bearer <YOUR_DESIGN_TOKEN>"`,
          codex: `codex mcp add fake-design --url '${url}' --bearer-token-env-var DESIGN_TOKEN`,
        },
        docsUrl: `${base}/docs/mcp`,
      };
    },
  };
}
