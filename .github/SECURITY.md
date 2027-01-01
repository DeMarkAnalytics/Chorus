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

If the original project has the problem too, we inform it after our fix is out.

Test only on a Chorus server that you own or have permission to test. Remove real credentials and personal
data from the report.

## Supported versions

Fixes go to `demark/main` and the next [release](https://github.com/DeMarkAnalytics/Chorus/releases) of this
repository. Older releases do not get separate fixes.

## If a credential was exposed

Stop the credential first, then report it with the form above. Do not repeat the credential in the report.
These are first steps, not a full recovery guide.

- **Agent API key:** revoke every key of that agent, not only the exposed one, because a leaked key can be used
  to create another. The agent's owner or a workspace admin finds the keys with `GET /api/api-keys`, which
  returns them in pages, and revokes each with `DELETE /api/api-keys/<key UUID>`. Do not use
  `chorus agents rotate-key` for this: it leaves the old key working for up to five minutes.
- **A secret or password from the server's configuration:** replace it, set a new `NEXTAUTH_SECRET` on every
  server and restart. Changes that an attacker already made stay in place, so review all user accounts, agent
  API keys and single sign-on settings, including the ones that look familiar.
- **A token from another service, stored in Chorus or set in its configuration:** revoke it at the service that
  issued it. If the key that encrypts stored tokens was exposed, revoke all of those tokens, and replace the key
  before you save new ones.

Removing the file does not undo the exposure. The value stays in the Git history, in forks and in logs.
