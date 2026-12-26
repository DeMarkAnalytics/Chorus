import type { GitHostProvider } from "./provider";
import { githubProvider } from "./providers/github";

const providers: GitHostProvider[] = [githubProvider];

export function listGitHosts(): readonly GitHostProvider[] {
  return providers;
}

export function getGitHost(id: string): GitHostProvider | undefined {
  return providers.find(provider => provider.id === id);
}

// Returns a function that removes the provider again. Only tests register one.
export function registerGitHostForTests(provider: GitHostProvider): () => void {
  providers.push(provider);
  return () => { providers.splice(providers.indexOf(provider), 1); };
}
