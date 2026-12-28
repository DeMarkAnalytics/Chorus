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

Stop the credential first, then report it with the form above. Do not repeat the credential in the report.

- **Agent API key:** the agent's owner or a workspace admin lists the keys with `GET /api/api-keys` and revokes
  the exposed one with `DELETE /api/api-keys/<key UUID>`. It stops working at once. Then list the keys again and
  revoke every key of that agent that you do not recognize, because a leaked key can be used to create a new one.
  Do not rely on `chorus agents rotate-key` here: it leaves the old key working for up to five minutes.
- **`NEXTAUTH_SECRET`, `DEFAULT_PASSWORD` or the super admin password:** replace it, set a new `NEXTAUTH_SECRET`
  on every server and restart. This ends all sessions except single sign-on. Then revoke any agent API key that
  you do not recognize, because those keep working.
- **`CHORUS_SECRETS_KEY` or `DESIGN_CREDENTIALS_KEY`:** revoke the tokens that Chorus stored with it at the
  services they belong to. Then set a new key, restart, and save new tokens.
- **Any other credential:** revoke it at the service that issued it, or replace it if you created it yourself.

Removing the file does not undo the exposure. The value stays in the Git history, in forks and in logs.
