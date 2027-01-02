// Answers in place of https://api.github.com for test repositories, so that the real GitHub provider runs. Commits, sizes and
// conflicts come from local bare Git repositories. What a person or an agent does on GitHub (open, approve, merge) is a method here.
// The state is one file, so a test server and the script that drives it can share a folder.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface StandInPullRequest {
  state: "OPEN" | "CLOSED" | "MERGED";
  isDraft: boolean;
  approved: boolean;
  /** The newest commit at the approval. */
  approvedSha: string | null;
  branch: string;
  base: string;
  mergedAt: string | null;
  /** The commits that its diff is made of, once it is merged or closed: later pushes don't change it any more. */
  final: { base: string; head: string } | null;
}
interface State { repositories: Record<string, { approvalRequired: boolean; pullRequests: Record<string, StandInPullRequest> }> }
interface Comparison { additions: number; deletions: number; changedFiles: number; hasConflict: boolean }
type Fields = Record<string, unknown>;
const lineOf = (text: string) => text.trim().replace(/\s+/g, " ");

const API_ORIGIN = "https://api.github.com";
const API_URL = `${API_ORIGIN}/graphql`;
const CHECKS = /^\/repos\/([\w.-]+\/[\w.-]+)\/(?:(actions\/runs)\?head_sha=[0-9a-f]{40}&|commits\/[0-9a-f]{40}\/status\?)/;
const REVIEW = /^\/repos\/([\w.-]+\/[\w.-]+)\/pulls\/(\d+)\/reviews\/\d+$/;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } });

export class GitHubStandIn {
  /** Every pull request that was asked for, as `owner/name#number`. */
  readonly asked: string[] = [];
  /** What the stand-in could not answer. The provider reports a failed request like any other, so a test has to look here. */
  readonly problems: unknown[] = [];
  private readonly file: string;
  /** The commits for which it was asked whether they merge. GitHub works that out after the first question. */
  private readonly computed = new Map<string, string>();
  /** Size and conflicts of two commits never change. */
  private readonly comparisons = new Map<string, Comparison>();
  /** GitHub doesn't answer for a while. */
  isDown = false;

  constructor(private readonly dir: string, private readonly token: string) {
    this.file = path.join(dir, "github.json");
    if (!existsSync(this.file)) this.save({ repositories: {} });
  }

  private load = (): State => JSON.parse(readFileSync(this.file, "utf8")) as State;
  private save = (state: State) => writeFileSync(this.file, JSON.stringify(state));

  /** The bare repository behind `owner/name`. */
  remote = (repo: string) => path.join(this.dir, `${repo.replace("/", "-")}.git`);
  private git = (repo: string, ...args: string[]) => execFileSync("git", args, { cwd: this.remote(repo), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  private tip = (repo: string, branch: string) => this.git(repo, "rev-parse", "--verify", `refs/heads/${branch}`);

  /** The bare repository must exist already. `approvalRequired`: GitHub allows a merge only after an approval. */
  addRepository(repo: string, { approvalRequired = false } = {}) {
    const state = this.load();
    state.repositories[repo] = { approvalRequired, pullRequests: {} };
    this.save(state);
  }

  private change(repo: string, number: number, change: (pullRequest: StandInPullRequest) => void) {
    const state = this.load();
    const found = state.repositories[repo]?.pullRequests[number];
    if (found?.state !== "OPEN") throw new Error(`${repo}#${number} is not open`);
    change(found);
    this.save(state);
  }

  /** `gh pr create --draft`. Returns the number. */
  open(repo: string, branch: string, base = "main"): number {
    const state = this.load();
    const { pullRequests } = state.repositories[repo];
    this.tip(repo, branch);
    const number = Object.keys(pullRequests).length + 1;
    pullRequests[number] = { state: "OPEN", isDraft: true, approved: false, approvedSha: null, branch, base, mergedAt: null, final: null };
    this.save(state);
    return number;
  }

  /** `gh pr ready`, and with `false` the way back to a draft. */
  ready = (repo: string, number: number, isReady = true) => this.change(repo, number, (found) => { found.isDraft = !isReady; });
  close = (repo: string, number: number) => this.change(repo, number, (found) => {
    Object.assign(found, { state: "CLOSED", final: { base: this.tip(repo, found.base), head: this.tip(repo, found.branch) } });
  });
  approve = (repo: string, number: number) => this.change(repo, number, (found) => { Object.assign(found, { approved: true, approvedSha: this.tip(repo, found.branch) }); });

  /** A person merges it, as one new commit on the base branch. Refused where GitHub would refuse it. */
  merge(repo: string, number: number) {
    if (this.view(repo, number)?.mergeStateStatus === "UNKNOWN") this.view(repo, number);
    const status = this.view(repo, number)?.mergeStateStatus;
    if (status !== "CLEAN") throw new Error(`${repo}#${number} can't be merged: ${String(status)}`);
    this.change(repo, number, (found) => {
      const [base, head] = [this.tip(repo, found.base), this.tip(repo, found.branch)];
      const tree = this.git(repo, "merge-tree", "--write-tree", base, head);
      const identity = ["-c", "user.name=GitHub", "-c", "user.email=noreply@example.invalid"];
      const commit = this.git(repo, ...identity, "commit-tree", tree, "-p", base, "-m", `Merge pull request #${number}`);
      this.git(repo, "update-ref", `refs/heads/${found.base}`, commit, base);
      Object.assign(found, { state: "MERGED", mergedAt: new Date().toISOString().replace(/\.\d+Z$/, "Z"), final: { base, head } });
    });
  }

  private compare(repo: string, base: string, head: string): Comparison {
    const key = `${repo} ${base} ${head}`;
    const known = this.comparisons.get(key);
    if (known) return known;
    const files = this.git(repo, "diff", "--numstat", "-M", `${base}...${head}`).split("\n").filter(Boolean).map((line) => line.split("\t"));
    const sum = (column: number) => files.reduce((total, columns) => total + (Number(columns[column]) || 0), 0);
    const merge = spawnSync("git", ["merge-tree", "--write-tree", base, head], { cwd: this.remote(repo) });
    const found = { additions: sum(0), deletions: sum(1), changedFiles: files.length, hasConflict: merge.status !== 0 };
    this.comparisons.set(key, found);
    return found;
  }

  /** What `gh pr view --json` and the GraphQL API say about a pull request. null: there is none. */
  view(repo: string, number: number) {
    const repository = this.load().repositories[repo];
    const found = repository?.pullRequests[number];
    if (!found) return null;
    const [base, head] = found.final ? [found.final.base, found.final.head] : [this.tip(repo, found.base), this.tip(repo, found.branch)];
    const { hasConflict, ...size } = this.compare(repo, base, head);

    const mergeStateStatus = () => {
      if (found.state !== "OPEN") return "UNKNOWN";
      const key = `${repo}#${number}`;
      if (this.computed.get(key) !== `${base} ${head}`) {
        this.computed.set(key, `${base} ${head}`);
        return "UNKNOWN";
      }
      if (hasConflict) return "DIRTY";
      return found.isDraft || (repository.approvalRequired && !found.approved) ? "BLOCKED" : "CLEAN";
    };
    const approval = { state: "APPROVED", submittedAt: "2026-12-25T12:00:00Z" };
    return {
      state: found.state, isDraft: found.isDraft, mergedAt: found.mergedAt,
      ...size, headRefOid: head, headRefName: found.branch,
      mergeStateStatus: mergeStateStatus(),
      reviewDecision: found.approved ? "APPROVED" : repository.approvalRequired ? "REVIEW_REQUIRED" : null,
      mergeable: found.state !== "OPEN" || this.computed.get(`${repo}#${number}`) !== `${base} ${head}` ? "UNKNOWN" : hasConflict ? "CONFLICTING" : "MERGEABLE",
      repository: { nameWithOwner: repo, isPrivate: true },
      author: { login: "acme-author" },
      latestOpinionatedReviews: { nodes: found.approved ? [{ ...approval, fullDatabaseId: String(parseInt(found.approvedSha!.slice(0, 8), 16)) }] : [] },
      reviews: { nodes: found.approved ? [{ ...approval, id: `review-${number}`, url: `https://github.com/${repo}/pull/${number}#pullrequestreview-1`,
        body: "", author: { login: "acme-reviewer" }, comments: { totalCount: 0 } }] : [] },
    };
  }

  /** Takes the place of the global `fetch`. */
  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    try {
      return this.respond(input, init);
    } catch (error) {
      this.problems.push(error);
      throw error;
    }
  };

  private respond(input: string | URL | Request, init?: RequestInit): Response {
    if (this.isDown) return json({ message: "Service unavailable" }, 503);
    const route = String(input).replace(API_ORIGIN, "");
    const checks = CHECKS.exec(route);
    const review = REVIEW.exec(route);
    if (String(input) !== API_URL && !checks && !review) throw new Error(`The test asked for an address other than GitHub's: ${String(input)}`);
    if (new Headers(init?.headers).get("authorization") !== `Bearer ${this.token}`) {
      return json({ message: "Bad credentials", documentation_url: "https://docs.github.com/graphql", status: "401" }, 401);
    }
    if (review) return json({ commit_id: this.load().repositories[review[1]].pullRequests[review[2]].approvedSha });
    // No workflow ever runs in these repositories.
    if (checks) return json(checks[2] ? { total_count: 0, workflow_runs: [] } : { state: "pending", total_count: 0, statuses: [] });
    const { query, variables } = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, string | number> };
    if (/\bviewer\b/.test(query)) return json({ data: { viewer: { login: "acme-reader" } } });
    return json(this.answer(query, variables));
  }

  /** Only the fields that the query names are in the answer, so a field that the provider forgets to ask for is missing here too. */
  private answer(query: string, variables: Record<string, string | number>) {
    const [, body] = /fragment PullRequestFields on PullRequest \{([\s\S]*)\}\s*$/.exec(query) ?? [];
    const lookups = [...query.matchAll(/(\w+): repository\(owner: \$(\w+), name: \$(\w+)\) \{ pullRequest\(number: \$(\w+)\) \{ \.\.\.PullRequestFields \} \}/g)];
    if (!body || !lookups.length) throw new Error(`The stand-in doesn't know this query: ${query}`);
    // Without arguments and nested selections, the names of the pull request's own fields are left.
    let fields = body.replace(/\([^)]*\)/g, "");
    while (fields.includes("{")) fields = fields.replace(/\{[^{}]*\}/g, "");
    const names = lineOf(fields).split(" ");
    const data: Record<string, { pullRequest: Fields | null } | null> = {};
    const errors: Fields[] = [];
    for (const [, alias, owner, name, number] of lookups) {
      const repo = `${variables[owner]}/${variables[name]}`;
      const asked = Number(variables[number]);
      this.asked.push(`${repo}#${asked}`);
      const found: Fields | null = this.view(repo, asked);
      data[alias] = { pullRequest: found && Object.fromEntries(names.map((field) => {
        if (!(field in found)) throw new Error(`The stand-in doesn't know the field ${field}`);
        return [field, found[field]];
      })) };
      if (!found) errors.push({ type: "NOT_FOUND", path: [alias, "pullRequest"], message: `Could not resolve to a PullRequest with the number of ${asked}.` });
    }
    return { data, ...(errors.length && { errors }) };
  }
}
