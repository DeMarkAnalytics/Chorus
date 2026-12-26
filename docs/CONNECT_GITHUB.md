# Connect GitHub

Chorus shows the branches and pull requests of each idea. Agents and people record them. With a connection to GitHub, Chorus also
reads the real status of every recorded pull request: draft, open, approved, merged or closed. Without one, it shows the status
that was recorded.

One read-only token serves the whole workspace. Only workspace admins can see or change the connection. Agents can't.

> Checked against GitHub's documentation on 2026-12-26.

## Before you start

- **The server needs `CHORUS_SECRETS_KEY`**, because Chorus stores the token encrypted. Create a key with `openssl rand -base64 32`,
  set it in the server's environment and restart. Keep it: a token that was stored with another key can't be read any more.
- **The server must reach** `https://api.github.com`. Chorus works with github.com, not with GitHub Enterprise Server.
- **Use an account that is a member of the organization** that owns the repositories. GitHub doesn't let outside collaborators use
  this kind of token for an organization's repositories. The token stops working when its account loses access, so a shared
  service account is safer than a personal one.

## 1. Create the token on GitHub

Create a **fine-grained personal access token**. It starts with `github_pat_`. Chorus refuses classic tokens, because a classic token that
can read private repositories can also write to them.

1. On GitHub, open **Settings → Developer settings → Personal access tokens → Fine-grained tokens** and click **Generate new token**.
2. Enter a name, for example "Chorus, read pull requests", and choose an **expiration**. See [Expiry](#expiry).
3. **Resource owner:** choose the organization or account that owns the repositories. An organization that is missing from the list has blocked
   these tokens. A token works for one owner, and Chorus stores one token, so private repositories of a second owner can't be read.
4. **Repository access:** choose **Only select repositories** and select the ones your ideas change.
5. **Permissions:** add one repository permission, **Pull requests**, with the access **Read-only**. If GitHub adds **Metadata: Read-only** by
   itself, leave it. Chorus needs no other permission.
6. Click **Generate token** and copy it. GitHub shows it only once.

## 2. Get the organization's approval

By default, an organization owner must approve each fine-grained token of a member. Until then, the token is `pending` and reads only public
repositories. Tokens of an organization owner need no approval.

An owner approves it in the organization's **Settings → Personal access tokens → Pending requests**. GitHub tells the owners about open
requests in a daily email, so ask one directly if you don't want to wait.

You can connect a pending token. Until it is approved, ideas say that GitHub can't find the pull requests of private repositories.

## 3. Connect it in Chorus

1. In Chorus, open **Settings → Integrations** and choose **GitHub** under **Git hosts**.
2. Paste the token and click **Connect**. Chorus asks GitHub whether the token is valid before it stores it.
3. Check the account under **Connected as**. **Connected** means that GitHub accepts the token, not that it can read every repository.
4. Open an idea with a recorded pull request. Its status now names GitHub as the source.

Chorus reads each pull request after it was recorded, when someone opens its idea, and every 3 minutes until it is merged or closed.
It sends only queries and never changes anything on GitHub.

## Expiry

- An organization's default policy allows at most 366 days. A token that lives longer than the policy allows is refused for that organization's repositories.
- GitHub also removes a token that was not used for a year.
- **Settings → Integrations** shows the expiry date if GitHub reports one. Put it in a calendar: Chorus sends no reminder.
- An expired token can't be renewed by Chorus. Create a new one, click **Replace token** and paste it. The old token stays in use until GitHub accepts the new one.

After the expiry, ideas show the newer of the last status from GitHub and the recorded one, with a warning. No record is lost.

## When something is wrong

| What you see | What to do |
|---|---|
| **GitHub rejected the token** | It expired, was revoked or was not copied completely. Create a new one and replace it. After a refusal Chorus waits 30 minutes before it tries the same token again; a new token is used at once |
| **GitHub can't find this PR**, on an idea or a task | Check the pull request's number. If it is right, add the repository to the token, check its resource owner, or have the organization approve the token. GitHub gives the same answer for a wrong number, a deleted repository and one that the token can't read |
| **GitHub's rate limit is reached** | Nothing. Chorus waits until the time that GitHub names |
| **The stored token can't be decrypted** | `CHORUS_SECRETS_KEY` is missing or has changed. Restore it, or replace the token |

**Disconnect** deletes the stored token from Chorus. Delete the token on GitHub too.

## GitHub's documentation

- [Managing your personal access tokens](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)
- [Setting a personal access token policy for your organization](https://docs.github.com/en/organizations/managing-programmatic-access-to-your-organization/setting-a-personal-access-token-policy-for-your-organization)
- [Managing requests for personal access tokens in your organization](https://docs.github.com/en/organizations/managing-programmatic-access-to-your-organization/managing-requests-for-personal-access-tokens-in-your-organization)
