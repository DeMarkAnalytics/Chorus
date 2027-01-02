import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const fixture = (name) => fileURLToPath(new URL(`../__fixtures__/${name}`, import.meta.url));

const installed = existsSync(new URL("../node_modules/@open-pencil/core", import.meta.url));

/** Without `npm ci` in scripts/design these tests are skipped, except in CI, where they fail. */
export const skipWithoutOpenPencil = !installed && !process.env.CI;

/** What a 0.19.0-beta.2 server answers, without its address. */
export const discovery = {"protocolVersion": "1", "deployment": "self-hosted", "authURL": "http://127.0.0.1:8788/api/auth", "localEditor": true, "authentication": {"emailPassword": {"signIn": true, "signUp": true, "listed": true, "minimumPasswordLength": 8}, "socialProviders": [], "enterpriseSSO": false, "enrollmentMode": "open", "mfa": {"deploymentAdminRequired": false, "totp": true, "passkeys": true, "recoveryCodes": true}}, "capabilities": {"documents": true, "workspaces": true, "collaboration": true, "embedding": false, "apps": false, "agents": false}};
