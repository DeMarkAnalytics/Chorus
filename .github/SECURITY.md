# Security policy

## Report a vulnerability

Report it privately: open the [new advisory form](https://github.com/DeMarkAnalytics/Chorus/security/advisories/new).
You need a GitHub account. Only you and the maintainers of this repository can see the report.

Do not describe a vulnerability in a public pull request, commit or discussion.

Please include:

- the Chorus version or commit
- how you run it, for example with Docker, on Kubernetes or from source
- the steps to reproduce the problem, and what an attacker gains
- whether [upstream Chorus](https://github.com/Chorus-AIDLC/Chorus) has the problem too, if you know

Test only on a Chorus server that you own or have permission to test. Remove real credentials and personal
data from the report.

## Supported versions

Fixes go to `demark/main` and the next [release](https://github.com/DeMarkAnalytics/Chorus/releases) of this
fork. Older releases do not get separate fixes.

## If a credential was exposed

Revoke or rotate it first, then report it with the form above. Do not repeat the credential in the report.

- **Agent API key:** run `chorus agents rotate-key`. The old key stops working within five minutes. To stop it
  at once, a signed-in user can revoke it with `DELETE /api/api-keys/<key UUID>`. `GET /api/api-keys` lists
  the UUIDs.
- **`NEXTAUTH_SECRET`:** set a new random value and restart. Everyone has to sign in again.
- **Any other credential:** revoke it at the service that issued it.

Removing the file does not undo the exposure. The value stays in the Git history, in forks and in logs.
