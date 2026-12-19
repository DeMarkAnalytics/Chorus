export { initDesignProviders as startDesignPlugins, getDesignProvider, listDesignProviders } from "./registry";
export { DESIGN_PERMISSIONS, requireWorkspaceAdmin } from "./permissions";
export { DesignProviderError, toDesignResult } from "./provider";
export type {
  AgentConnectionHint, DesignAssetKind, DesignAssetRef, DesignFailure, DesignProvider,
  DesignProviderErrorCode, DesignResult, ProviderContext, SnapshotArtifacts,
} from "./provider";
