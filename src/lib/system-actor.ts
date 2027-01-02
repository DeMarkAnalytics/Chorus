import { PRODUCT_NAME } from "@/lib/brand";

/** What the app itself sends or writes: a notification or comment that no person and no agent is the sender of. */
export const SYSTEM_ACTOR = { type: "system", uuid: "system", name: PRODUCT_NAME } as const;
