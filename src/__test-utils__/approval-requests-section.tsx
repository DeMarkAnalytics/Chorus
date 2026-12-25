/** Stands in for the section and shows which item it was mounted for. */
export const ApprovalRequestsSection = (props: { targetType: string; targetUuid: string }) => (
  <div data-testid="approval-requests" data-target={`${props.targetType}:${props.targetUuid}`} />
);
