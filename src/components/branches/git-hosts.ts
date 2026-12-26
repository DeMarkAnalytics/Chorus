import { FolderGit2, Github, type LucideIcon } from "lucide-react";

/** Name and icon of each Git host for the pages. A new host in the registry needs a line here; a test checks that. */
export const GIT_HOSTS: Record<string, { name: string; icon: LucideIcon }> = { github: { name: "GitHub", icon: Github } };

export const gitHost = (hostId: string) => GIT_HOSTS[hostId] ?? { name: hostId, icon: FolderGit2 };
export const allGitHostNames = Object.values(GIT_HOSTS).map(({ name }) => name).join(", ");
