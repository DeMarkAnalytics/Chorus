"""Post-tool reminder text and the ``chorus_admin_verify_task`` branch logic.

Ported from the Codex hooks in ``plugins/chorus/hooks/``:

- ``on-post-submit-proposal.sh``  -> :func:`proposal_submitted`
- ``on-post-submit-for-verify.sh`` -> :func:`task_submitted`
- ``on-post-verify-task.sh``       -> :func:`verify_task_reminders` (branches A, C, B)

Hermes differences: sub-agents are spawned with ``delegate_task(goal, context)``
instead of Codex ``spawn_agent``; the reviewer ``context`` (and ``goal``) start
with the ``[chorus-reviewer:<kind>]`` marker that the read-only reviewer guard
(``skills.py``) keys on; the child loads its workflow with
``skill_view("chorus:chorus-<kind>-reviewer")``. The guard blocks general terminal
commands inside reviewers, so the parent prepares an evidence bundle first.

This module never raises on bad data from Chorus: every gate that cannot be
evaluated is a silent skip, exactly like the shell hooks.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
from typing import Any, Callable, Mapping, Optional

from .skills import CHECKOUT_COMMAND

PROPOSAL_OP = "chorus_pm_submit_proposal"
SUBMIT_VERIFY_OP = "chorus_submit_for_verify"
VERIFY_OP = "chorus_admin_verify_task"
OPERATIONS = (PROPOSAL_OP, SUBMIT_VERIFY_OP, VERIFY_OP)

ENV_OPENSPEC_MODE = "CHORUS_OPENSPEC_MODE"
# Hermes equivalent of CLAUDE_PLUGIN_OPTION_ENABLECODEREVIEWER (default true).
ENV_ENABLE_CODE_REVIEWER = "CHORUS_ENABLE_CODE_REVIEWER"

# Chorus list tools cap pageSize at 100; the total>returned guard below makes a
# wider proposal skip silently instead of evaluating a partial page.
PAGE_SIZE = 100

_SLUG_RE = re.compile(r"^OpenSpec change slug: (.+)$", re.MULTILINE)

CallTool = Callable[[str, Mapping[str, Any]], Any]


def match_operation(tool_name: Any) -> Optional[str]:
    """Any prefix, but the identifier must END with the full operation name (Pi/dsh rule)."""
    if not isinstance(tool_name, str) or not tool_name:
        return None
    for op in OPERATIONS:
        if tool_name.endswith(op):
            return op
    return None


def reviewer_marker(kind: str) -> str:
    return f"[chorus-reviewer:{kind}]"


_EVIDENCE = (
    "The reviewer keeps the project read-only. On the local terminal backend the only checkout command "
    "you may pass to the reviewer is `{checkout}`; general test and Git commands still need evidence. Before delegating, "
    "prepare the evidence bundle yourself — write `git diff` / `git log` of the change{tests} to files "
    "(e.g. under /tmp/chorus-review/{uuid}/) and pass the file paths in `context` "
    "(\"Evidence: /tmp/chorus-review/{uuid}/diff.patch, tests.txt\"); the reviewer reads them with read_file."
)


def _delegate_block(kind: str, uuid: str, goal: str, child_text: str) -> str:
    marker = reviewer_marker(kind)
    return (
        "How to spawn (delegate_task blocks until the child returns its summary):\n"
        "  delegate_task(\n"
        f"    goal=\"{marker} {goal}\",\n"
        f"    context=\"{marker}\\n"
        f"First call skill_view(\\\"chorus:chorus-{kind}-reviewer\\\") and follow it. {child_text}\\n"
        "Evidence: <paths of the evidence files>\"\n"
        "  )\n"
        f"Keep `{marker}` on the first line of `context` (and in `goal`): the plugin uses it to run the child "
        "under the read-only reviewer guard."
    )


def _review_request(target_type: str, target_uuid: str, authority: str, *, max_rounds: int = 3) -> str:
    return (
        f"{authority} If the round exceeds {max_rounds}, stop and ask a person before requesting or starting a reviewer. "
        f"Call `chorus_request_review` with targetType={target_type}, targetUuid={target_uuid}, "
        "and the current round. Omit `reviewerUuid`. "
        "Give the work head and review evidence accessible to the reviewer in the note where available. "
        "On `requested`, end the turn without polling. On `self_review`, start the matching read-only "
        "reviewer sub-agent. If the tool is missing or an older server requires `reviewerUuid`, "
        "take that local fallback once. Escalate a round-limit rejection to a person."
    )


def proposal_submitted(proposal_uuid: Optional[str]) -> str:
    uuid = proposal_uuid or "<uuid>"
    return (
        "[Chorus — Proposal Submitted for Review]\n"
        f"Proposal {uuid} has been submitted.\n\n"
        + _review_request("proposal", uuid,
                          "For managed Ideas, only the active orchestrator asks; the developer or product delegate "
                          "submits and leaves dispatch to the orchestrator. For unmanaged work, the submitter asks.")
        + "\n\nLocal reviewer fallback instructions:\n\n"
        + _delegate_block(
            "proposal", uuid,
            f"Review Chorus proposal {uuid} and post one VERDICT comment",
            f"Review proposal {uuid}. Max review rounds: 3. First read existing comments to determine the "
            "round number; post VERDICT as a comment.")
        + "\n\nThis gate depends on the verdict, so wait for the child. Use a fresh context: put everything the "
        "reviewer needs (entity UUIDs, evidence paths) in `context`.\n\n"
        "The reviewer is read-only and posts its VERDICT as a comment on the proposal. Read comments after it "
        "returns and find THIS round's `VERDICT:` line — the comment posted after you dispatched the reviewer, "
        "not an older round's:\n"
        "- **VERDICT: PASS** — Follow the proposal approval gate. Use `chorus_admin_approve_proposal` only if "
        "that gate gives you authority to approve. Otherwise, leave approval to the human owner.\n"
        "- **VERDICT: PASS WITH NOTES** — Follow the same approval gate and include the notes.\n"
        "- **VERDICT: FAIL** — Send the findings to the actor authorized to reject and route fixes via "
        "`chorus_pm_reject_proposal`."
    )


def design_task_waits(task_uuid: Optional[str], call: CallTool) -> Optional[bool]:
    """Is this a design task whose proposal is not approved yet? ``None`` when a read failed."""
    if not task_uuid:
        return None
    try:
        task = call("chorus_get_task", {"taskUuid": task_uuid})
        if not isinstance(task, Mapping) or not task.get("uuid"):
            return None
        if task.get("isDesign") is not True:
            return False
        proposal = call("chorus_get_proposal", {"proposalUuid": task.get("proposalUuid")})
        status = proposal.get("status") if isinstance(proposal, Mapping) else None
        return status != "approved" if status else None
    except Exception:
        return None


def task_submitted(task_uuid: Optional[str], design_waits: Optional[bool] = None) -> str:
    """Reviewer reminder; ``design_waits`` is the :func:`design_task_waits` answer (``None`` = unknown)."""
    uuid = task_uuid or "<uuid>"
    pass_lines = ("- **VERDICT: PASS / PASS WITH NOTES** — Follow the task verification gate. Only the authorized verifier "
                  "marks AC and calls `chorus_admin_verify_task`.\n")
    if design_waits:
        pass_lines = (
            "- **VERDICT: PASS / PASS WITH NOTES** — Do NOT verify the task now: this is a design task, and its "
            "proposal is not approved yet. Check the design against the task: every screen and state it lists has a "
            "linked frame with a captured image, or a reason for leaving it out. Then leave the task submitted and "
            "wait for the proposal's approval.\n")
    elif design_waits is None:
        pass_lines += (
            "- If this is a design task (`isDesign` on chorus_get_task) whose proposal is not approved yet, do NOT "
            "verify it after a PASS: check the design against the task, then wait for the proposal's approval.\n")
    return (
        "[Chorus — Task Submitted for Verification]\n"
        f"Task {uuid} has been submitted for verification.\n\n"
        + _review_request("task", uuid,
                          "For managed Ideas, only the active orchestrator asks; submitters leave dispatch to that agent. "
                          "Before ending a managed last-task submission turn, request any due aggregate review too. "
                          "For unmanaged work, the submitter asks.")
        + "\n\nLocal reviewer fallback instructions:\n\n"
        + _EVIDENCE.format(tests=" and the project test command output", uuid=uuid, checkout=CHECKOUT_COMMAND)
        + "\n\n"
        + _delegate_block(
            "task", uuid,
            f"Review Chorus task {uuid} and post one VERDICT comment",
            f"Review Chorus task {uuid}. Max review rounds: 3. Post VERDICT as a comment.")
        + "\n\nThis gate depends on the verdict, so wait for the child. Use a fresh context: put everything the "
        "reviewer needs (entity UUIDs, evidence paths) in `context`.\n\n"
        "The reviewer is read-only and posts its VERDICT as a comment. After it returns, read THIS round's "
        "`VERDICT:` comment on the task — the one posted after you dispatched the reviewer, not an older "
        "round's. Do not verify or reopen before you have read it:\n"
        + pass_lines +
        "- **VERDICT: FAIL** — Leave verification pending. Send the findings to the actor authorized "
        "to reopen via `chorus_admin_reopen_task` and route fixes."
    )


def openspec_archive(proposal_uuid: str, slug: str, project_uuid: str) -> str:
    return (
        "[Chorus — OpenSpec Archive Trigger]\n"
        f"The last task of OpenSpec-mode proposal {proposal_uuid} (slug `{slug}`) has been admin-verified.\n\n"
        "ACTION REQUIRED: archive the OpenSpec change locally and mirror updated specs back to the Chorus "
        "Documents. Run the steps below in order; HALT immediately on any error (no silent errors).\n\n"
        f"1. Run `openspec archive {slug}` in the repo root. This moves `openspec/changes/{slug}/` under "
        f"`openspec/changes/archive/<date>-{slug}/` and emits/updates one `openspec/specs/<capability>/spec.md` "
        "per capability. If the CLI prompts interactively and a `--yes`/`--no-confirm` flag is available, use it "
        "(verify with `openspec archive --help`).\n\n"
        "2. For EACH newly-emitted `openspec/specs/<capability>/spec.md`:\n"
        f"   - List all spec-type Documents in this project: `chorus_get_documents({{projectUuid: \"{project_uuid}\", "
        "type: \"spec\"})`. The `type` filter is the only server-side filter — do client-side title matching "
        "against the documents you get back.\n"
        "   - Find the Document whose title matches the capability (typical title shape `Spec: <capability>`).\n"
        "   - Call `chorus_pm_update_document` with the new content from the on-disk spec.md — fill `content` "
        "from the file (`chorus mcp call chorus_pm_update_document '<json>' --arg-file content=<file>`), never "
        "hand-typed.\n\n"
        "3. On any error from `openspec archive` or `chorus_pm_update_document`: print stderr verbatim, post a "
        "comment on the proposal recording the failure (`chorus_add_comment({targetType: \"proposal\", "
        f"targetUuid: \"{proposal_uuid}\", content: \"...\"}})`), and HALT. No retry, no silent skip.\n\n"
        "4. Confirm each updated spec round-trips byte-exactly: fetch it with `chorus mcp call chorus_get_document` "
        "and compare against the local file with an exact-byte check (e.g. `cmp` or SHA-256 of both); report only "
        "byte counts and hashes on mismatch. Do not normalize newlines.\n\n"
        "References: openspec-aware skill (`skill_view(\"chorus:openspec-aware\")`) — mirror-back contract and "
        "this archive trigger."
    )


def _max_code_review_rounds() -> int:
    configured_limit = os.getenv("CHORUS_MAX_CODE_REVIEW_ROUNDS", "").strip()
    return int(configured_limit) if configured_limit in ("1", "2") else 3


def code_review(proposal_uuid: Optional[str], idea_uuid: str) -> str:
    """Gateway reminder; ``proposal_uuid=None`` means a linked Quick Task (no proposal) closed the idea."""
    marker = reviewer_marker("code")
    max_rounds = _max_code_review_rounds()
    if proposal_uuid:
        headline = (f"All tasks of idea-rooted proposal {proposal_uuid} (and any Quick Tasks linked to the idea) "
                    "are now done.")
        fix_target = "create Proposal-linked fix tasks"
        report_line = "Run the code-review gateway BEFORE writing any idea-completion report."
    else:
        headline = (f"Every task of idea {idea_uuid} is now done — its linked Quick Tasks and any "
                    "approved-proposal tasks.")
        fix_target = f"create fix Quick Tasks linked to the idea (chorus_create_tasks with ideaUuid=\"{idea_uuid}\")"
        report_line = ("A linked Quick Task closed this idea, so no completion-report reminder follows here. If the "
                       "idea has no proposal, no idea-completion report applies and the VERDICT comment on the idea "
                       "is the ship record; if it also has an approved proposal, write that proposal's "
                       "idea-completion report only after this gateway passes.")
    return (
        "[Chorus — Code-Review Gateway Trigger]\n"
        f"{headline} This is the final ship-time gateway for idea {idea_uuid}.\n\n"
        + _review_request("idea", idea_uuid,
                          "For a managed Idea, only its active orchestrator routes aggregate review; avoid a duplicate. "
                          "For an unmanaged Idea, the agent who verified the last task asks.",
                          max_rounds=max_rounds)
        + "\n\nOn local fallback, spawn code-reviewer for this idea — an independent, read-only review of the idea's "
        "AGGREGATE code change (the whole feature across all its tasks), not a single task. "
        + _EVIDENCE.format(tests=" across all of the idea's tasks and the project test command output",
                           uuid=idea_uuid, checkout=CHECKOUT_COMMAND)
        + f" Then call delegate_task(goal=\"{marker} Review aggregate code for idea {idea_uuid} and post one "
        f"VERDICT comment\", context=\"{marker}\\nFirst call skill_view(\\\"chorus:chorus-code-reviewer\\\") and "
        f"follow it. Review aggregate code for idea {idea_uuid}. Round: <N>. Max review rounds: {max_rounds}. Post VERDICT.\\nEvidence: <paths>\"), "
        "keeping the marker on the first line of `context`; the round number comes from prior code-review "
        "verdict comments on the idea. It reviews cross-task integration, architecture/convention consistency, "
        "security, regression/performance, feature-level test coverage, and overall code soundness, then posts "
        "ONE VERDICT comment on the idea. Read THIS round's VERDICT on the idea (chorus_get_comments "
        "targetType=\"idea\") — the comment posted after your dispatch, not an earlier round's, and do not "
        "declare the feature shippable before you have read it: PASS / PASS WITH NOTES -> may ship; FAIL -> the "
        f"orchestrator must invoke Quick Dev to {fix_target} (group related small BLOCKERs; "
        "split only materially large or independently testable work; never reopen completed tasks or apply "
        "untracked fixes). Re-run only after every fix task passes AC self-check, independent task review, and "
        "admin verification to `done`; failed or cancelled fixes stop and escalate. Honor the effective maxCodeReviewRounds "
        f"of {max_rounds}. {report_line}"
    )


def shared_group_review(idea_uuid: str, branch: str) -> str:
    return (
        "[Chorus — Code-Review Gateway Trigger]\n"
        f"Review group {branch} of idea {idea_uuid}: its tasks are finished and its final review is missing.\n\n"
        "Load the Chorus orchestrate or review skill for shared pull requests. For a managed Idea, only "
        "its active orchestrator requests review. For unmanaged work, the verifier asks. "
        f"Request `chorus_request_review` for targetType=idea, targetUuid={idea_uuid}, and branch={branch}, "
        "omitting reviewerUuid. Determine the review kind from the group's open pull requests and count "
        "rounds for this branch since its last recorded pass. Start at round 1 for a new cycle and stop "
        f"after round {_max_code_review_rounds()}. On requested, end the turn. On self_review, use the read-only local reviewer "
        "for this group with the current branch evidence. Use the reviewer marker and pass the evidence bundle "
        f"and scoped checkout helper `{CHECKOUT_COMMAND}` when the local terminal backend can run it. "
        "Run tests at the current heads and record the "
        "verdict and reviewed commits with `chorus_record_final_review`. Only take pull requests out of "
        "draft when `canLeaveDraft` is true. A person merges them. Archive and write a completion report only after "
        "the whole Idea is done and its final review passes."
    )


def completion_report(proposal_uuid: str) -> str:
    return (
        "[Chorus — Idea-Completion Report Trigger]\n"
        f"All tasks of proposal {proposal_uuid} are now done; no completion report yet.\n\n"
        "ACTION REQUESTED: create idea-completion report for this Idea. Call `chorus_create_report` with "
        f"proposalUuid=\"{proposal_uuid}\". The `content` parameter's description carries the Summary / "
        "Decisions / Follow-ups template."
    )


# --------------------------------------------------------------------------- verify-task branches


def _openspec_cli_ok(which: Callable[[str], Optional[str]],
                     run: Callable[..., Any]) -> bool:
    exe = which("openspec")
    if not exe:
        return False
    try:
        proc = run([exe, "--version"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5)
    except Exception:
        return False
    return getattr(proc, "returncode", 1) == 0


def _page(data: Any, key: str) -> Optional[list]:
    """Items of a paginated Chorus list, or ``None`` when unusable / truncated (total > returned)."""
    if not isinstance(data, Mapping):
        return None
    items = data.get(key) or []
    if not isinstance(items, list):
        return None
    try:
        total = int(data.get("total") or 0)
    except (TypeError, ValueError):
        return None
    if total > len(items):
        return None
    return items


def _statuses(tasks: list) -> list:
    return [t.get("status") if isinstance(t, Mapping) else None for t in tasks]


def verify_task_reminders(
    task_uuid: Optional[str],
    call: CallTool,
    *,
    project_root: Optional[str] = None,
    env: Optional[Mapping[str, str]] = None,
    which: Callable[[str], Optional[str]] = shutil.which,
    run: Callable[..., Any] = subprocess.run,
) -> str:
    """Combined post-verify reminder, ``[A archive][C code review][B report]``; ``""`` when none fires.

    ``call(name, args)`` returns the decoded Chorus tool result and may raise;
    any failure of a shared lookup skips every branch, a failure inside one
    branch skips only that branch (same as the shell hook).

    No branch runs for a design task (``isDesign``) whose proposal is not
    approved: only an older server allows verifying it that early, and nothing
    is finished yet. Other tasks are unaffected.

    A Quick Task with no proposal but a linked ``ideaUuid`` runs only branch C;
    A and B stay proposal-only. Branch C resolves the idea (proposal
    ``inputUuids[0]`` or ``task.ideaUuid``). A shared delivery checks the
    verified task's review group. Without groups it fires only when the server's
    ``chorus_get_idea`` ``derivedStatus`` is ``"done"`` (union of
    approved-proposal and linked Quick Tasks), so a mixed idea never fires
    while either side is still building. When ``derivedStatus`` is absent
    (older server / idea read failed) it falls back to the client-side
    task-count check: proposal tasks plus linked Quick Tasks terminal.
    """
    env = os.environ if env is None else env
    root = project_root or os.getcwd()
    if not task_uuid:
        return ""
    try:
        task = call("chorus_get_task", {"taskUuid": task_uuid})
        proposal_uuid = task.get("proposalUuid") if isinstance(task, Mapping) else None
        project = task.get("project") if isinstance(task, Mapping) else None
        project_uuid = project.get("uuid") if isinstance(project, Mapping) else None
        task_idea_uuid = task.get("ideaUuid") if isinstance(task, Mapping) else None
        if not project_uuid or not (proposal_uuid or task_idea_uuid):
            return ""
        proposal: Mapping = {}
        if proposal_uuid:
            proposal = call("chorus_get_proposal", {"proposalUuid": proposal_uuid})
            if not isinstance(proposal, Mapping):
                return ""
            if task.get("isDesign") is True and proposal.get("status") != "approved":
                return ""
    except Exception:
        return ""

    def linked_tasks(idea_uuid: str) -> Optional[list]:
        """Quick Tasks linked directly to the idea (Task.ideaUuid), or ``None`` when unusable / truncated."""
        try:
            return _page(call("chorus_list_tasks", {
                "projectUuid": project_uuid, "ideaUuid": idea_uuid, "pageSize": PAGE_SIZE,
            }), "tasks")
        except Exception:
            return None

    tasks_cache: dict = {}

    def tasks() -> Optional[list]:
        if "v" not in tasks_cache:
            try:
                tasks_cache["v"] = _page(call("chorus_list_tasks", {
                    "projectUuid": project_uuid, "proposalUuids": [proposal_uuid], "pageSize": PAGE_SIZE,
                }), "tasks")
            except Exception:
                tasks_cache["v"] = None
        return tasks_cache["v"]

    def branch_a() -> str:
        if not proposal_uuid:  # proposal-only
            return ""
        if env.get(ENV_OPENSPEC_MODE) == "off":
            return ""
        if not os.path.isdir(os.path.join(root, "openspec")):
            return ""
        if not _openspec_cli_ok(which, run):
            return ""
        desc = proposal.get("description") or ""
        m = _SLUG_RE.search(desc) if isinstance(desc, str) else None
        slug = m.group(1).strip() if m else ""
        if not slug:
            return ""
        items = tasks()
        if not items:  # unusable, truncated, or zero-task proposal
            return ""
        if any(s != "done" for s in _statuses(items)) or not shared_idea_finished():
            return ""
        return openspec_archive(proposal_uuid, slug, project_uuid)

    def all_terminal(items: Optional[list]) -> bool:
        return items is not None and all(s in ("done", "closed") for s in _statuses(items))

    idea_uuid = task_idea_uuid
    if proposal_uuid:
        inputs = proposal.get("inputUuids") or []
        idea_uuid = inputs[0] if proposal.get("inputType") == "idea" and isinstance(inputs, list) and inputs else None

    idea_cache: Optional[Mapping] = None

    def idea_result() -> Mapping:
        nonlocal idea_cache
        if idea_cache is None:
            try:
                idea = call("chorus_get_idea", {"ideaUuid": idea_uuid})
                idea_cache = idea if isinstance(idea, Mapping) else {}
            except Exception:
                idea_cache = {}
        return idea_cache

    delivery = task.get("delivery") or {}

    code_reviewer_enabled = (env.get(ENV_ENABLE_CODE_REVIEWER) or "true") == "true"

    def shared_idea_finished() -> bool:
        # A design task has a delivery of its own, so for it the idea says whether a review is missing.
        if delivery.get("mode") != "idea_branch" and not (task.get("isDesign") is True and idea_uuid):
            return True
        idea = idea_result() if idea_uuid else {}
        groups = idea.get("reviewGroups") or []
        return bool(idea) and (
            not groups or (
                idea.get("derivedStatus") == "done"
                # Switched off, nobody asks for a review, so only the tasks count.
                and (not code_reviewer_enabled or all(not group.get("missing") for group in groups))
            )
        )

    def branch_c() -> str:
        if not code_reviewer_enabled:
            return ""
        if not idea_uuid:
            return ""
        idea = idea_result()
        groups = idea.get("reviewGroups") or []
        if groups:
            if delivery.get("mode") != "idea_branch" or task.get("isDesign") is True:
                return ""
            branch = delivery.get("branch")
            for group in groups:
                if not branch or group.get("branch") != branch:
                    continue
                counts = group.get("tasks") or {}
                if (isinstance(counts.get("total"), int) and counts["total"] > 0
                        and counts.get("finished") == counts["total"]
                        and "final_review" in (group.get("missing") or [])):
                    return shared_group_review(idea_uuid, branch)
            return ""
        derived = idea.get("derivedStatus")
        if isinstance(derived, str) and derived:
            # Server is the single source of truth (tracker/dashboard parity).
            if derived != "done":
                return ""
        elif not proposal_uuid:
            # Legacy fallback, proposal-less Quick Task: every linked Quick Task
            # must be terminal (the verified task is in the list, so empty = stale).
            linked = linked_tasks(idea_uuid)
            if not linked or not all_terminal(linked):
                return ""
        else:
            # Legacy fallback, proposal task: this proposal's tasks terminal
            # (zero-task proposal -> skip) and linked Quick Tasks terminal (none is fine).
            items = tasks()
            if not items or not all_terminal(items):
                return ""
            if not all_terminal(linked_tasks(idea_uuid)):
                return ""
        return code_review(proposal_uuid or None, idea_uuid)

    def branch_b() -> str:
        if not proposal_uuid:  # proposal-only
            return ""
        if proposal.get("inputType") != "idea":
            return ""
        if not all_terminal(tasks()):
            return ""
        if not shared_idea_finished():
            return ""
        try:
            docs = _page(call("chorus_get_documents", {
                "projectUuid": project_uuid, "type": "report", "pageSize": PAGE_SIZE,
            }), "documents")
        except Exception:
            return ""
        if docs is None:
            return ""
        if any(isinstance(d, Mapping) and d.get("proposalUuid") == proposal_uuid for d in docs):
            return ""
        return completion_report(proposal_uuid)

    parts = []
    for branch in (branch_a, branch_c, branch_b):
        try:
            text = branch()
        except Exception:
            text = ""
        if text:
            parts.append(text)
    return "\n\n".join(parts)
