"use client";

import { createContext } from "react";

/** Ideas in the current list with an unanswered elaboration round, for the IdeaCard badge. */
export const OpenQuestionIdeasContext = createContext<ReadonlySet<string>>(new Set());
