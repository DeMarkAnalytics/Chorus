import { error } from "@/lib/api-response";
import { configProblem, problemDetails } from "@/services/external-comms/config/problems";

// The 401 of every config route, with its problem code.
export function signedOut() {
  const problem = configProblem("unauthenticated");
  return error("UNAUTHORIZED", problem.message, problemDetails(problem));
}
