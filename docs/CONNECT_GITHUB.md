# Connect GitHub

Chorus shows the branches and pull requests of each idea. Agents and people record them. With a connection to GitHub, Chorus also
reads the real status of every recorded pull request: draft, open, approved, merged or closed. It also reads the reviews, conflicts and
checks. When something changes, it wakes the agent that works on the pull request, and it tells the person who merges when it is ready.
Without a connection, Chorus shows the status that was recorded, and agents check their pull requests themselves.

One read-only token serves the whole workspace. There are two ways to give it to Chorus:

| | In Settings | In the server's environment |
|---|---|---|
| **Who** | A workspace admin | The person who runs the server |
| **For** | Workspaces with [local accounts](WORKSPACE_LOCAL_USERS.md). Only they have workspace admins | Every workspace, also with SSO or the default user. One workspace per server |
| **Stored** | Encrypted in the database. Needs `CHORUS_SECRETS_KEY` | Only in the environment. Chorus stores a hash, to notice a new token |
| **Replace it** | In Settings, at once | Change the variable and restart |

If both exist, the one from the environment is used, unless it has the wrong format. Only workspace admins can see the connection. Agents can't.

> Checked against GitHub's documentation on 2026-12-26.

## Before you start

- **To connect in Settings, the server needs `CHORUS_SECRETS_KEY`**, because Chorus stores the token encrypted. Create a key with `openssl rand -base64 32`,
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
5. **Permissions:** add three repository permissions, each with the access **Read-only**: **Pull requests**, **Actions** and **Commit statuses**.
   Only the first one is required, see [Permissions for checks](#permissions-for-checks). If GitHub adds **Metadata: Read-only** by
   itself, leave it. Chorus needs no other permission.
6. Click **Generate token** and copy it. GitHub shows it only once.

### Permissions for checks

A pull request's checks come from two places on GitHub, and each has its own permission. Both are read-only:

| Permission | What Chorus reads with it |
|---|---|
| **Actions** | The runs of GitHub Actions workflows for the newest commit |
| **Commit statuses** | The statuses that other services, such as an external CI system, set on that commit |

**Without them, everything else works.** Chorus still reads the status, reviews, conflicts and approvals of private repositories, and still says
when a pull request can be merged, because GitHub itself decides that. Only the checks are missing: ideas and tasks don't name failed checks,
and no agent is woken when one fails. With one of the two permissions, Chorus reads the checks from that place only. Public repositories need
neither.

**Settings → Integrations** names a permission that the token lacks.

**Not visible with any permission:** checks of apps that use only GitHub's Checks API, because fine-grained tokens can't read them. If such a
check is required and fails, the pull request just isn't ready to merge.

### Add a permission to an existing token

1. On GitHub, open **Settings → Developer settings → Personal access tokens → Fine-grained tokens** with the account that created the token,
   and click the token's name.
2. Edit its repository permissions: add **Actions** and **Commit statuses**, both **Read-only**, and save. Don't regenerate the token, because
   that gives it a new value.
3. If the token belongs to an organization, an owner may have to approve the change like a new token, see
   [the next step](#2-get-the-organizations-approval).
4. Change nothing in Chorus. About 3 minutes later it reads the checks, and **Settings → Integrations** no longer names the permission.

GitHub's documentation doesn't describe how to edit a token (checked on 2027-01-01), so the page can look different. If Settings still names the
permission after the approval, create a new token with all three permissions and replace the old one: with **Replace token** in Settings, or in
the server's environment.

## 2. Get the organization's approval

By default, an organization owner must approve each fine-grained token of a member. Until then, the token is `pending` and reads only public
repositories. Tokens of an organization owner need no approval.

An owner approves it in the organization's **Settings → Personal access tokens → Pending requests**. GitHub tells the owners about open
requests in a daily email, so ask one directly if you don't want to wait.

You can already connect a pending token. Until it is approved, ideas say that GitHub can't find the pull requests of private repositories.

## 3. Connect it in Chorus

### In Settings

1. In Chorus, open **Settings → Integrations** and choose **GitHub** under **Git hosts**.
2. Paste the token and click **Connect**. Chorus asks GitHub whether the token is valid before it stores it.
3. Check the account under **Connected as**. **Connected** means that GitHub accepts the token, not that it can read every repository.
4. Open an idea with a recorded pull request. Its status now names GitHub as the source.

### In the server's environment

1. Find the UUID of your workspace. In the database: `SELECT uuid, name FROM "Company";`
2. Set both variables where the server gets its environment, for example in `.env`, and restart Chorus:

   ```
   GIT_HOST_COMPANY_UUID=<UUID of the workspace>
   GIT_HOST_GITHUB_TOKEN=github_pat_...
   ```

   With several server instances, give all of them the same values. With the Helm chart, use `extraEnv` and read the token from a
   Kubernetes Secret.
3. Look at the server's log. It says that the token is used, or why it is ignored: the workspace is missing, malformed or
   unknown, or the token is missing or has the wrong format. The log never contains the token.
4. Open an idea with a recorded pull request. Its status now names GitHub as the source.

Only this workspace uses the token, so other workspaces on the server never see the status of your private repositories. **Settings →
Integrations** shows the connection to workspace admins, without **Replace token** and **Disconnect**.

To disconnect, remove the variables and restart. A token that was saved in Settings before is then used again.

### What Chorus reads

Chorus reads each pull request after it was recorded, when someone opens its idea, and every 3 minutes until it is merged, or closed with
its work finished. It also reads a pull request that a blocked task waits for, until it is merged. It sends only queries and never changes
anything on GitHub.

GitHub works out whether a pull request has a conflict only when it is asked, and often doesn't know yet at the first question. The check
every 3 minutes then asks once more about 10 seconds later.

Of a review, Chorus stores who wrote it, its result, its time and its link, never its text. In a public repository, everybody can review a
pull request, so Chorus uses only the reviews of people with write access and of installed GitHub Apps. The checks are read for at most 55 pull requests
at a time, so with more open ones a failed check can take longer than 3 minutes to show.

## Expiry

- An organization's default policy allows at most 366 days. A token that lives longer than the policy allows is refused for that organization's repositories.
- GitHub also removes a token that was not used for a year.
- **Settings → Integrations** shows workspace admins the expiry date if GitHub reports one. Put it in a calendar: Chorus sends no reminder.
- An expired token can't be renewed by Chorus. Create a new one, click **Replace token** and paste it. The old token stays in use until GitHub accepts the new one.
  For a token from the environment, change the variable and restart.

After the expiry, ideas show the newer of the last status from GitHub and the recorded one, with a warning. No record is lost.

## When something is wrong

| What you see | What to do |
|---|---|
| **GitHub rejected the token** | It expired, was revoked or was not copied completely. Create a new one and replace it. After a refusal Chorus waits 30 minutes before it tries the same token again; a new token is used at once |
| **GitHub can't find this PR**, on an idea or a task | Check the pull request's number. If it is right, add the repository to the token, check its resource owner, or have the organization approve the token. GitHub gives the same answer for a wrong number, a deleted repository and one that the token can't read |
| **Chorus can't read the checks**, in Settings | The token lacks the permission that is named there. [Add it](#add-a-permission-to-an-existing-token), or leave it: everything else works |
| **GitHub's rate limit is reached** | Nothing. Chorus waits until the time that GitHub names |
| **The stored token can't be decrypted** | `CHORUS_SECRETS_KEY` is missing or has changed. Restore it, or replace the token |

If nobody in your workspace can open **Settings → Integrations**, look at the idea's page and the server's log. The log says when GitHub rejects the token.

**Disconnect** deletes the stored token from Chorus. Delete the token on GitHub too.

## GitHub's documentation

- [Managing your personal access tokens](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)
- [Setting a personal access token policy for your organization](https://docs.github.com/en/organizations/managing-programmatic-access-to-your-organization/setting-a-personal-access-token-policy-for-your-organization)
- [Managing requests for personal access tokens in your organization](https://docs.github.com/en/organizations/managing-programmatic-access-to-your-organization/managing-requests-for-personal-access-tokens-in-your-organization)
