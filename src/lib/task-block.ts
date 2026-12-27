export interface TaskBlockActor {
  type: "user" | "agent";
  uuid: string;
  name: string;
}

export interface TaskBlock {
  reason: string;
  waitingOn: TaskBlockActor | null;
  since: string;
  until: string | null;
  setBy: TaskBlockActor | null;
}
