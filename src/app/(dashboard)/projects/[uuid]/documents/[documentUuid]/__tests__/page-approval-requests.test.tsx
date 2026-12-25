// @vitest-environment jsdom
// The real document page shows the document's approval requests. Services and the other parts are stubbed.
import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("next-intl/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("next/link", () => ({ default: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
vi.mock("../../../access-guard", () => ({
  requireProjectPageAccess: async () => ({ auth: { type: "user", companyUuid: "c", actorUuid: "u" }, accessLevel: "viewer" }),
  requireEntityInProject: async () => {},
}));
vi.mock("@/services/document.service", () => ({
  getDocument: async () => ({
    uuid: "doc-1", type: "prd", title: "The PRD", content: "text", version: 1, proposalUuid: null, createdBy: null, project: null,
    createdAt: "2026-06-20T00:00:00.000Z", updatedAt: "2026-06-20T00:00:00.000Z",
  }),
}));
vi.mock("@/services/design-plugins/permissions", () => ({ canWriteDesign: () => false }));
vi.mock("../document-actions", () => ({ DocumentActions: () => null }));
vi.mock("../document-content", () => ({ DocumentContent: () => null }));
vi.mock("../document-comments", () => ({ DocumentComments: () => null }));
vi.mock("@/components/question-rounds-section", () => ({ QuestionRoundsSection: () => null }));
vi.mock("@/components/design-links/designs-panel", () => ({ DesignsPanel: () => null }));
vi.mock("@/components/formatted-date-time", () => ({ FormattedDateTime: () => null }));
vi.mock("@/components/approval-requests-section", () => ({
  ApprovalRequestsSection: (props: { targetType: string; targetUuid: string }) => (
    <div data-testid="approval-requests" data-target={`${props.targetType}:${props.targetUuid}`} />
  ),
}));

import DocumentDetailPage from "../page";

afterEach(cleanup);

it("shows the document's approval requests", async () => {
  render(await DocumentDetailPage({ params: Promise.resolve({ uuid: "p", documentUuid: "doc-1" }) }));
  expect(screen.getByText("The PRD", { selector: "h1" })).toBeTruthy();
  expect(screen.getByTestId("approval-requests").getAttribute("data-target")).toBe("document:doc-1");
});
