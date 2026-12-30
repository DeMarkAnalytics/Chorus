// src/services/user.service.ts
// User service for OIDC-authenticated users
// UUID-Based Architecture: All operations use UUIDs

import { didUpdate } from "@/lib/conditional-update";
import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api-handler";

function rejectManagedAccount(user: { authType?: string; status?: string; deletedAt?: Date | null } | null) {
  if (user && (user.authType === "local" || user.deletedAt || (user.status && user.status !== "active"))) {
    throw new ApiError("UNAUTHORIZED", "Invalid credentials", 401);
  }
}

function defaultOidcSubject(email: string): string {
  return `default_${email.toLowerCase()}`;
}

// User creation/update input from OIDC
export interface OidcUserInput {
  oidcSub: string;
  email: string;
  emailVerified?: boolean;
  name?: string;
  companyUuid: string;
}

const oidcUserSelect = {
  id: true,
  uuid: true,
  email: true,
  name: true,
  avatarSeed: true,
  oidcSub: true,
  companyUuid: true,
  authType: true,
  status: true,
  deletedAt: true,
  company: { select: { uuid: true, name: true } },
} as const;

async function syncOidcName(userId: number, companyUuid: string, name: string | undefined) {
  if (name !== undefined) {
    await didUpdate(prisma.user.update({
      where: { id: userId, companyUuid, nameCustomized: false },
      data: { name },
      select: { uuid: true },
    }));
  }
  return prisma.user.findUniqueOrThrow({ where: { id: userId }, select: oidcUserSelect });
}

// Find or create user by OIDC subject
export async function findOrCreateUserByOidc(input: OidcUserInput) {
  const { oidcSub, email, emailVerified, name, companyUuid } = input;
  const companyState = await prisma.company.findFirst({ where: { uuid: companyUuid }, select: { localAuthEnabled: true } });
  if (!companyState || companyState.localAuthEnabled) throw new ApiError("UNAUTHORIZED", "Invalid credentials", 401);

  // First try to find existing user by OIDC subject in this company
  const user = await prisma.user.findFirst({
    where: {
      oidcSub,
      companyUuid,
    },
    select: {
      id: true,
      uuid: true,
      email: true,
      name: true,
      avatarSeed: true,
      oidcSub: true,
      companyUuid: true,
      authType: true,
      status: true,
      deletedAt: true,
      company: {
        select: {
          uuid: true,
          name: true,
        },
      },
    },
  });

  if (user) {
    rejectManagedAccount(user);
    // Update user info if changed
    if (emailVerified !== false && user.email !== email) {
      await prisma.user.update({
        where: { id: user.id },
        data: { email },
        select: {
          id: true,
          uuid: true,
          email: true,
          name: true,
          avatarSeed: true,
          oidcSub: true,
          companyUuid: true,
          authType: true,
          status: true,
          deletedAt: true,
          company: {
            select: {
              uuid: true,
              name: true,
            },
          },
        },
      });
    }
    return syncOidcName(user.id, companyUuid, name);
  }

  // Check if user exists by email (might have been pre-created)
  const existingByEmail = await prisma.user.findFirst({
    where: {
      email,
      companyUuid,
    },
  });

  if (existingByEmail) {
    rejectManagedAccount(existingByEmail);
    const previousSubject = existingByEmail.oidcSub;
    if (emailVerified === false || (previousSubject !== "" && previousSubject !== defaultOidcSubject(email))) {
      throw new ApiError("UNAUTHORIZED", "Invalid credentials", 401);
    }
    const linked = await didUpdate(prisma.user.update({
      where: {
        id: existingByEmail.id,
        companyUuid,
        email,
        oidcSub: previousSubject,
        authType: "oidc",
        status: "active",
        deletedAt: null,
      },
      data: { oidcSub },
      select: { uuid: true },
    }));
    if (!linked) throw new ApiError("UNAUTHORIZED", "Invalid credentials", 401);
    return syncOidcName(existingByEmail.id, companyUuid, name);
  }

  // Create new user
  return prisma.user.create({
    data: {
      email,
      name,
      oidcSub,
      companyUuid,
    },
    select: {
      id: true,
      uuid: true,
      email: true,
      name: true,
      avatarSeed: true,
      oidcSub: true,
      companyUuid: true,
      authType: true,
      status: true,
      deletedAt: true,
      company: {
        select: {
          uuid: true,
          name: true,
        },
      },
    },
  });
}

// Find or create user for default auth (auto-provision company + user)
export async function findOrCreateDefaultUser(email: string) {
  const domain = email.split("@")[1]?.toLowerCase();
  if (!domain) {
    throw new Error("Invalid email: no domain");
  }

  // Look for company by email domain (without requiring oidcEnabled)
  let company = await prisma.company.findFirst({
    where: {
      emailDomains: {
        has: domain,
      },
    },
    select: {
      id: true,
      uuid: true,
      name: true,
      localAuthEnabled: true,
    },
  });

  if (company?.localAuthEnabled) throw new ApiError("UNAUTHORIZED", "Invalid credentials", 401);

  // If no company, create one
  if (!company) {
    company = await prisma.company.create({
      data: {
        name: domain,
        emailDomains: [domain],
        oidcEnabled: false,
      },
      select: {
        id: true,
        uuid: true,
        name: true,
        localAuthEnabled: true,
      },
    });
  }

  const oidcSub = defaultOidcSubject(email);
  const existing = await prisma.user.findFirst({ where: { companyUuid: company.uuid, OR: [{ email: { equals: email, mode: "insensitive" } }, { oidcSub }] } });
  rejectManagedAccount(existing);
  const userSelect = {
    id: true,
    uuid: true,
    email: true,
    name: true,
    avatarSeed: true,
    oidcSub: true,
    companyUuid: true,
    company: {
      select: {
        uuid: true,
        name: true,
      },
    },
  } as const;

  // Upsert to handle concurrent requests safely
  const user = await prisma.user.upsert({
    where: {
      companyUuid_oidcSub: {
        companyUuid: company.uuid,
        oidcSub,
      },
    },
    update: {
      email,
    },
    create: {
      email,
      name: email.split("@")[0],
      oidcSub,
      companyUuid: company.uuid,
    },
    select: userSelect,
  });

  return user;
}

// Get user by UUID with company info
export async function getUserByUuid(userUuid: string) {
  return prisma.user.findUnique({
    where: { uuid: userUuid },
    select: {
      id: true,
      uuid: true,
      email: true,
      name: true,
      avatarSeed: true,
      oidcSub: true,
      companyUuid: true,
      authType: true,
      status: true,
      deletedAt: true,
      company: {
        select: {
          uuid: true,
          name: true,
          oidcIssuer: true,
          oidcClientId: true,
        },
      },
    },
  });
}

// Get company by UUID (for OIDC callback)
export async function getCompanyByUuid(uuid: string) {
  return prisma.company.findFirst({
    where: { uuid },
    select: {
      id: true,
      uuid: true,
      name: true,
      oidcIssuer: true,
      oidcClientId: true,
      oidcEnabled: true,
      localAuthEnabled: true,
    },
  });
}
