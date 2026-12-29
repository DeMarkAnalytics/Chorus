// Shared by Pending and the agent queue. Answerability follows current project access.
import { prisma } from "@/lib/prisma";
import { privateProjectMembers } from "./project-access.service";

const ACTIVE_USER = { status: "active", deletedAt: null } as const;
export const ACTIVE_APPROVAL_ADMIN = { ...ACTIVE_USER, authType: "local", workspaceAdmin: true } as const;

interface ApprovalRecipientsInput {
  uuid: string;
  projectUuid: string;
  addressees: unknown;
}

function userAddressees(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.flatMap((row) =>
    row?.type === "user" && typeof row.uuid === "string" && row.uuid ? [row.uuid] : [],
  ))];
}

/** Resolve all reachable named users, or the reachable workspace admins if nobody named can answer. */
export async function loadApprovalRecipients(companyUuid: string, requests: ApprovalRecipientsInput[]) {
  if (!requests.length) return new Map<string, { type: "user"; uuid: string; name: string }[]>();

  const addressees = requests.map((request) => userAddressees(request.addressees));
  const [users, privateMembers] = await Promise.all([
    prisma.user.findMany({
      where: { companyUuid, ...ACTIVE_USER, OR: [
        { uuid: { in: [...new Set(addressees.flat())] } },
        ACTIVE_APPROVAL_ADMIN,
      ] },
      select: { uuid: true, name: true, email: true, authType: true, workspaceAdmin: true },
      orderBy: { uuid: "asc" },
    }),
    privateProjectMembers(companyUuid, [...new Set(requests.map((request) => request.projectUuid))]),
  ]);
  const usersByUuid = new Map(users.map((user) => [user.uuid, user]));
  const admins = users.filter((user) => user.authType === "local" && user.workspaceAdmin);
  const projectMembers = new Map([...privateMembers].map(([project, members]) => [project, new Set(members)]));
  const adminsByProject = new Map<string, typeof admins>();

  return new Map(requests.map((request, i) => {
    const members = projectMembers.get(request.projectUuid);
    const canRead = (uuid: string) => !members || members.has(uuid);
    const named = addressees[i].flatMap((uuid) => {
      const user = usersByUuid.get(uuid);
      return user && canRead(uuid) ? [user] : [];
    });
    if (!named.length && !adminsByProject.has(request.projectUuid)) {
      adminsByProject.set(request.projectUuid, members ? admins.filter((user) => canRead(user.uuid)) : admins);
    }
    const eligible = named.length ? named : adminsByProject.get(request.projectUuid) ?? [];
    return [request.uuid, eligible.map((user) => ({
      type: "user" as const, uuid: user.uuid, name: user.name || user.email || "",
    }))];
  }));
}
