import { z } from "zod";

/** A full commit ID, in lower case: a short one can't be compared with the newest commit of a pull request. */
export const commitIdSchema = z.string().toLowerCase().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, "Give the full commit ID");
