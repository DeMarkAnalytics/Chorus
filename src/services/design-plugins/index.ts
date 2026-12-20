export { initDesignProviders as startDesignPlugins, getDesignProvider, listDesignProviders } from "./registry";
export { DESIGN_PERMISSIONS, requireWorkspaceAdmin } from "./permissions";
export { DesignProviderError, toDesignResult } from "./provider";
export type {
  AgentConnectionHint, DesignAssetKind, DesignAssetRef, DesignFailure, DesignProvider,
  DesignProviderErrorCode, DesignResult, ProviderContext, SnapshotArtifacts,
} from "./provider";
export { createAndLink, linkDesign, listLinks, unlinkDesign } from "./link.service";
export { getSnapshot, getSnapshotImage, pinForProposal, pinForProposalInBackground, refreshLink } from "./snapshot.service";
export { openSession } from "./session.service";
