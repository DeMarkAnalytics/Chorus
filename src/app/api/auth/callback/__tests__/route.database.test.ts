import { createServer } from "node:http";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { startDatabase } from "@/services/design-plugins/__tests__/design-database-kit";
import { findOrCreateDefaultUser } from "@/services/user.service";
import { POST } from "../route";

vi.mock("@/generated/prisma/client", async () => import("../../../../../generated/prisma/client"));
const database = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return database.current; } }));

const clientId = "callback-client";
const subject = "provider-subject";
const email = "person@example.test";
const name = "Provider Name";
const keyPair = await generateKeyPair("RS256");
const jwk = await exportJWK(keyPair.publicKey);
const server = createServer((request, response) => {
  if (request.url !== "/.well-known/jwks.json") {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(JSON.stringify({ keys: [{ ...jwk, kid: "callback-test" }] }));
});
let issuer: string;
let backend: Awaited<ReturnType<typeof startDatabase>>;

beforeAll(async () => {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing JWKS listener");
  issuer = `http://127.0.0.1:${address.port}`;
  backend = await startDatabase();
  database.current = backend.db;
}, 60_000);

afterAll(async () => {
  await Promise.all([
    backend?.stop(),
    new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  ]);
});

async function createCompany() {
  return backend.db.company.create({
    data: { name: "Callback test", oidcEnabled: true, oidcIssuer: issuer, oidcClientId: clientId },
  });
}

async function credentials(
  options: { issuer?: string; idClient?: string; accessClient?: string; expiry?: string; emailVerified?: boolean } = {},
) {
  const sign = (claims: Record<string, unknown>) => new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: "callback-test" })
    .setIssuer(options.issuer ?? issuer)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime(options.expiry ?? "5m")
    .sign(keyPair.privateKey);
  return {
    idToken: await sign({
      token_use: "id",
      aud: options.idClient ?? clientId,
      email,
      email_verified: options.emailVerified,
      name,
    }),
    accessToken: await sign({ token_use: "access", client_id: options.accessClient ?? clientId }),
  };
}

function callback(body: Record<string, unknown>) {
  return POST(new NextRequest("http://localhost/api/auth/callback", {
    method: "POST",
    body: JSON.stringify(body),
  }));
}

it("returns the same UUID for a returning user with a verified token pair", async () => {
  const { uuid: companyUuid } = await createCompany();
  const user = await backend.db.user.create({ data: { companyUuid, oidcSub: subject, email } });
  const tokens = await credentials();
  const response = await callback({ companyUuid, ...tokens });
  expect(response.status).toBe(200);
  expect((await response.json()).data.user).toEqual({ uuid: user.uuid, email, name });
  expect(response.cookies.get("oidc_access_token")?.value).toBe(tokens.accessToken);
});

it.each([undefined, true])("links a pre-created email when email_verified is %s", async emailVerified => {
  const { uuid: companyUuid } = await createCompany();
  const user = await backend.db.user.create({ data: { companyUuid, email, oidcSub: "", name: "Pre-created" } });
  const response = await callback({ companyUuid, ...await credentials({ emailVerified }) });
  expect(response.status).toBe(200);
  expect((await response.json()).data.user.uuid).toBe(user.uuid);
  expect(await backend.db.user.findMany({ where: { companyUuid } })).toEqual([
    expect.objectContaining({ uuid: user.uuid, oidcSub: subject, name }),
  ]);
});

it("keeps the UUID when an account created by default login moves to SSO", async () => {
  const original = await findOrCreateDefaultUser(email);
  const companyUuid = original.companyUuid;
  expect(original.oidcSub).toBe(`default_${email}`);
  await backend.db.company.update({
    where: { uuid: companyUuid },
    data: { oidcEnabled: true, oidcIssuer: issuer, oidcClientId: clientId },
  });

  const response = await callback({ companyUuid, ...await credentials({ emailVerified: true }) });
  expect(response.status).toBe(200);
  expect((await response.json()).data.user.uuid).toBe(original.uuid);
  expect(await backend.db.user.findMany({ where: { companyUuid } })).toEqual([
    expect.objectContaining({ uuid: original.uuid, oidcSub: subject }),
  ]);
});

it("signs in a returning user without copying an unverified email", async () => {
  const { uuid: companyUuid } = await createCompany();
  const previousEmail = "original@example.test";
  const user = await backend.db.user.create({ data: { companyUuid, oidcSub: subject, email: previousEmail } });
  const response = await callback({ companyUuid, ...await credentials({ emailVerified: false }) });

  expect(response.status).toBe(200);
  expect((await response.json()).data.user).toMatchObject({ uuid: user.uuid, email: previousEmail });
  expect(await backend.db.user.findUnique({ where: { uuid: user.uuid } })).toMatchObject({
    email: previousEmail,
  });
});

it.each([
  { label: "conflicting body identity", body: { email: "other@example.test" } },
  { label: "wrong issuer", tokens: { issuer: "https://unconfigured.example.test" } },
  { label: "wrong ID token client", tokens: { idClient: "different-client" } },
  { label: "wrong access token client", tokens: { accessClient: "different-client" } },
  { label: "expired tokens", tokens: { expiry: "-5m" } },
  { label: "explicitly unverified email", tokens: { emailVerified: false } },
  { label: "different stored subject", existingSubject: "existing-subject" },
  { label: "default subject for a different email", existingSubject: "default_other@example.test" },
])("refuses $label without changing users or cookies", async ({ body, tokens, existingSubject }) => {
  const { uuid: companyUuid } = await createCompany();
  const existing = await backend.db.user.create({
    data: { companyUuid, email, oidcSub: existingSubject ?? "", name: "Unchanged" },
  });
  const response = await callback({ companyUuid, ...await credentials(tokens), ...body });
  expect(response.status).toBe(401);
  expect(response.headers.has("set-cookie")).toBe(false);
  expect(await backend.db.user.findMany({ where: { companyUuid } })).toEqual([existing]);
});
