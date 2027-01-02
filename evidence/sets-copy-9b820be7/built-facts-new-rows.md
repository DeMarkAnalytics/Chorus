# The three rows without an approved picture: facts from the built screens

> **Note of 2027-01-02, second save.** This file was written before Chorus#361 was merged into `demark/main` (`9e8b7522a`). Two things in it are older than the app now: (1) a comment from Chorus is shown in full, however long, without “...”, “Show more” and “Show less” (`unified-comments.tsx`: `shouldCollapse = !isSystem && …`), and the two Comments frames were drawn again that way; (2) in the list of what a set waits for, a PR that belongs to one task shows the label of “Branches and PRs”; a PR that a set shares keeps “Open”. Where the file names the code at `447e2a7d9`, the commit that counts for the task is the one in the NOTE of “Ideas” ([note-ideas.txt](note-ideas.txt)). Row C2 (“Cancel”) holds for every size of the dialog, not only the phone.

Task: collect what the built app shows for (a) a comment from Chorus on an idea, (b) the notification row "A set of tasks can start", (c) the notification row "A pull request that a set waits for was closed without merging".

## Sources

- Pictures: `origin/feat/task-sets-evidence`, commit `3806bb4b3` (2026-12-27), built from the branch at `23ab4551a`; copies here: `comments-en-{light,dark}.png`, `expanded-light.png`, `popup-en-{light,dark}.png` (plus `*-zh-dark.png`, not used). The builder's scripts are in `scripts/`.
- Capture settings (`scripts/shoot.mjs`, `expand.mjs`): viewport 1440 x 1500, **device scale 2**. Every size below is in CSS px (picture px / 2). The pictures are clips of the comment list and of the popup, not whole pages.
- Font in the pictures: a system sans, not IBM Plex Sans. Text widths and line breaks will differ in the design font.
- Code: `origin/demark/main` = `447e2a7d9`. Between `23ab4551a` and today the row code of both components has no visible change for these rows (diff read: only review badges for agents' review comments, new notification types, and the link target of the two set notifications).
- Crops at full resolution: `crop-comment-system-{light,dark}.png` (short comment), `crop-comment-system-long-{light,dark}.png` (cut at 200 characters, "Show more"), `crop-comment-system-expanded-light.png`, `crop-popup-can-start-{light,dark}.png`, `crop-popup-pr-closed-{light,dark}.png`, neighbours: `crop-neighbour-comment-agent-{light,dark}.png`, `crop-neighbour-comment-person-{light,dark}.png`.
- Colors: sampled from pixels (the pixel farthest from the background inside the text box; the most frequent pixel for fills). Anti-aliasing can shift a text color by a step or two.

## (a) Comment from Chorus

**Component:** `src/components/unified-comments.tsx`, function `CommentItem`. The author comes from `src/lib/system-actor.ts`: `SYSTEM_ACTOR = { type: "system", uuid: "system", name: "Chorus" }`.

```tsx
<div className={`flex ${gap} py-3 border-b border-[#F0EDE8] dark:border-[#26241f] last:border-b-0`}>
  {isSystem ? (
    <img src="/chorus-icon.png" alt="" className={`${avatarSize} shrink-0 rounded-full`} />
  ) : …}
  <div className="flex-1 min-w-0">
    <div className="flex items-center justify-between gap-2">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        <span className={`${compact ? "text-xs" : "text-[13px]"} font-semibold text-[#1A1A1A] dark:text-[#CFCFCF]`}>{c.author.name}</span>
        <span className="inline-flex items-center rounded px-1.5 py-px text-[9px] font-medium bg-[#F0EDE8] dark:bg-[#1f1e1c] text-muted-foreground">
          {isSystem ? t("comments.roleSystem") : isAgent ? t("comments.roleAgent") : t("comments.roleHuman")}
        </span>
        <span className="text-[11px] text-muted-foreground">{formatRelativeTime(c.createdAt, t)}</span>
      </div>
      {canComment && !isSystem && (<CommentActions … />)}
    </div>
    <div className={`mt-1 ${compact ? "text-xs" : "text-[13px]"} leading-relaxed text-[#3D3D3D] dark:text-[#d8d2ca] … [&_a]:text-primary …`}>…</div>
  </div>
</div>
```

`avatarSize` is `h-6 w-6` (compact) or `h-[30px] w-[30px]`. The pictures show the compact form (24 px avatars).

**Texts**

| Text | Key or source | Value shown |
|---|---|---|
| Name | `SYSTEM_ACTOR.name` (not a message key) | Chorus |
| Label | `comments.roleSystem` | System |
| Time | `formatRelativeTime` | "8m ago", "26m ago"; "Just now" in `ev/flow/02b-closed-pr-comment.png` |
| Cut and open | `comments.showMore`, `comments.showLess` | Show more / Show less (a comment over 200 characters is cut and ends in "...") |
| Body, closed PR | written by the server in English, `src/services/task-set-notice.service.ts` | "https://github.com/example/api/pull/41 was closed without merging, so set 3 "Reports" keeps waiting. Record the PR that replaces it, or change the plan." The address is a link. |
| Body, can start | same file | "Set 2 "Billing screens" can start: every task in the earlier sets is finished and the recorded PRs are merged. Its branch starts from the updated main branch. Find its tasks with chorus_get_unblocked_tasks. No PR was recorded for: example/web, example/docs. If an earlier set changed one of them, record that PR before you start." (the last sentence pair only when a repository has no PR) |
| Body, a person let it start | same file; **no picture** | "{Set n "title"} can start: {name} let it start. Reason: {reason}" |

**No menu:** the "···" button (`CommentActions`: Reply, and Delete for one's own) is not drawn for a comment from Chorus. Nothing else takes its place: the right end of the first line is empty.

**Sizes (CSS px)**

| Part | Measured | Class |
|---|---|---|
| List width in the picture | 431 | |
| Row padding top and bottom | 12 | `py-3` |
| Line under a row | 1 | `border-b`, none under the last row |
| Icon box | 24 x 24, round; the note itself fills about 20 x 19.5 | `h-6 w-6 rounded-full`, file `public/chorus-icon.png` (unchanged since 2026-02-12) |
| Gap icon to text | text starts at x = 32.5 | |
| Name | 12 px, semibold | `text-xs font-semibold` |
| Label "System" | 46 x 15, ends fully round | `rounded px-1.5 py-px text-[9px] font-medium` (8 px radius in this theme) |
| Time | 11 px | `text-[11px]` |
| Body | 12 px, relaxed line height (about 19.5 px from line to line) | `text-xs leading-relaxed`, `mt-1` |
| "Show more" | 12 px, medium | `text-xs font-medium mt-1` |
| Row height | 104 (three lines of text), 146 (cut, with "Show more") | |

**Colors (sampled)**

| Part | Light | Dark |
|---|---|---|
| Background of the list | #FFFFFF | #292623 |
| Line under a row | #F0EDE8 | #26241F |
| Name | #1A1A1A | #CFCFCF |
| Label fill | #F0EDE8 | #1F1E1C |
| Label text | #6B6B6B | #B1A8A0 |
| Time (muted) | #6B6B6B | #B1A8A0 |
| Body text | #3D3D3D | #D8D2CA |
| Link in the body | #C47A53, underlined | #BF6F40, underlined |
| "Show more" | #E07A5F | #F0A088 |
| Icon | the two-color note of `chorus-icon.png` (teal and pink), same in both themes | |

**Neighbouring ordinary rows (same pictures)**

- Agent "Riley": pixel avatar 24 px, name, label "Agent" tinted with the agent's own color (fill #FDF9F3 / text #E5C07B in Light, fill #3B342B in Dark), time, and at the right end a "···" button (dots 16 px in a 24 px button, #6B6B6B Light, #B1A8A0 Dark). Second line "on behalf of dev", 11 px italic, muted. Row height 84.
- Person "dev": avatar 24 px, name, label "Human" with the same fill and text color as "System" (#F0EDE8 / #6B6B6B Light, #1F1E1C / #B1A8A0 Dark), time, "···" button. Row height 65.
- So a comment from Chorus differs from a person's in three things only: the Chorus icon instead of an avatar, the word "System", and no "···" button.
- Under the last row: "No more comments", italic, muted.

**Where the evidence shows it:** the Comments list of an idea: idea panel, tab "Activity", part "Comments" (`ev/flow/02b-closed-pr-comment.png`, Light). The crops are clips of that list in Light and Dark.

**Phone:** no phone picture exists. The captures were all made at 1440 px width.

## (b) and (c) Notification rows

**Component:** `src/components/notification-popup.tsx`, `renderItem` and `getTypeIcon`.

```tsx
case "task_set_can_start": … return { Icon: CheckCircle2, color: "text-green-600" };
case "task_set_pr_closed": … return { Icon: XCircle, color: "text-red-500" };

<button className="flex w-full gap-3 px-4 py-3 text-left hover:bg-muted/50 transition-colors border-b border-border last:border-b-0">
  <div className="mt-1.5 flex-shrink-0">{isUnread ? <div className="h-2 w-2 rounded-full bg-primary" /> : <div className="h-2 w-2" />}</div>
  <div className="mt-0.5 flex-shrink-0"><Icon className={`h-4 w-4 ${color}`} /></div>
  <div className="min-w-0 flex-1">
    <Badge variant="secondary" className={`mb-1 block h-auto max-w-full whitespace-normal break-words px-1.5 py-0 text-[10px] font-medium ${projectColor.bg} ${projectColor.text} border-0`}>{notification.projectName}</Badge>
    <div className="text-[13px] font-medium text-foreground break-words">{notification.entityTitle}</div>
    <div className="text-[12px] text-muted-foreground break-words">{t(`types.${notification.action}`)}</div>
    <div className="mt-0.5 text-[11px] text-muted-foreground break-words">{notification.actorName} &middot; {relativeTime(notification.createdAt)}</div>
  </div>
</button>
```

The popup is `w-[calc(100vw-2rem)] max-w-[360px]`.

**Texts**

| Text | Key | Value shown |
|---|---|---|
| Row (b) | `notifications.types.task_set_can_start` | A set of tasks can start |
| Row (c) | `notifications.types.task_set_pr_closed` | A pull request that a set waits for was closed without merging |
| Project | data | Billing |
| Title (the idea) | data | Invoices in three sets |
| Sender and time | `actorName`, `notifications.minutesAgo` | "Chorus · 26 min ago" (b), "Chorus · 8 min ago" (c) |
| Around the rows | `notifications.title`, `markAllRead`, `tabUnread`, `tabAll`, `notificationPreferences` | Notifications, Mark all as read, "Unread (2)", All, Notification Preferences |

The row does not show the long message text (the comment body); only the type line above.

**Sizes (CSS px)**

| Part | Measured | Class |
|---|---|---|
| Popup width | 362 with its border | `max-w-[360px]` |
| Row (b) height | 99 (type line on one line) | `py-3` |
| Row (c) height | 117 (type line on two lines: "… was closed / without merging") | |
| Unread dot | 8 x 8, at x = 17, 18 below the row top | `h-2 w-2`, `mt-1.5` |
| Type icon | drawn 15 x 15 in a 16 box, at x = 37 | `h-4 w-4`, `mt-0.5` |
| Text column | starts at x = 65 | gaps `gap-3` (12) |
| Project badge | 43 x 15 for "Billing", full pill, text 10 px medium | `px-1.5 py-0 text-[10px]` |
| Idea title | 13 px medium | |
| Type line | 12 px | |
| Sender and time | 11 px | |
| Line between the two rows | **none** in the pictures (the class has `border-b`, but each row is the last child of its own wrapper) | |

**Colors (sampled)**

| Part | Light | Dark |
|---|---|---|
| Popup background | #FFFFFF | #292623 |
| Popup border and inner lines | #E6E4E0 | #443F3B |
| Unread dot | #C47B54 | #BF6F40 |
| Icon (b): circle with a check | #00A63E | #00A63E |
| Icon (c): circle with an x | #FB2B35 | #FB2C36 |
| Project badge fill | #FEF3C6 | #41291A |
| Project badge text | #973C00 | #FFD230 |
| Idea title | #2B2B2B | #EFEBE7 |
| Type line, sender and time (muted) | #6B6B6B | #B1A8A0 |
| "Mark all as read", line under the active tab | #C47B54 | #BF6F40 |
| Active tab fill | #FAF8F5 | #211E1C |

The badge color is picked from eight by the project: amber for "Billing" here, violet for "Tasks app" in `ev/screens/path-pr-closed-popup-light.png`. The two icon colors have no Dark variant in the code.

**Neighbouring ordinary rows:** the two pictures hold only these two rows. Every notification row has the same build (dot, icon, project badge, title, type line, sender and time); only the icon and its color change with the type: for example "Proposal approved" and "Task verified" use the same green check circle, "Proposal rejected" and "Task reopened" the same red x circle, a mention a blue "@", a new comment an orange speech bubble. That comes from `getTypeIcon` in the code; I have no picture of another type beside these rows. A read row keeps an empty 8 px place instead of the dot.

**Where the evidence shows them:**
- The bell popup, tab "Unread": `popup-en-light.png`, `popup-en-dark.png` (clips of the popup).
- The popup over the dashboard, Light only: `ev/screens/path-can-start-popup-light.png`, `path-pr-closed-popup-light.png`. These were taken while the popup faded in, so their colors are pale: do not sample them.
- A toast for the same notification: `ev/screens/open-1-toast-light.png`: paper-plane icon, bold "Bulk export of tasks to CSV", "Chorus · A set of tasks can start", button "View". Not one of the three rows; named here because it is the other place the text appears.
- A click on either row opens the idea at its Sets section (`ideaNotificationPath` in `src/lib/idea-panel-tab.ts`).

**Phone:** no phone picture exists for the popup either. From the class, a phone shows the popup at the screen width less 32 px, up to 360.

## Not checked

- No screen of today's build was opened (no build, no server). The statement "unchanged since the pictures" rests on the diffs of the two components.
- Font sizes are from the classes; the pictures agree with them in height, but I did not measure glyph sizes one by one.
- The third comment text ("… let it start. Reason: …") has no picture.
