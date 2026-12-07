# Issue tracker: GitHub

Issues and specs for this repo live as GitHub issues. Use the `gh` CLI for all operations.

## Conventions

- **Create an issue**: `gh issue create --title "..." --body "..."`. Use a heredoc for multi-line bodies.
- **Read an issue**: `gh issue view <number> --json number,title,body,labels,comments`.
- **List issues**: `gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'` with appropriate `--label` and `--state` filters.
- **Make an issue a sub-issue of a parent**: `gh issue create --parent <parent> ...`, or `gh issue edit <parent> --add-sub-issue <child>` afterwards (`gh` 2.94+). Older `gh`: `gh api --method POST repos/<owner>/<repo>/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>` (database id, as in **Blocking** below). Without sub-issues, put `Part of #<parent>` at the top of the child body.
- **Comment on an issue**: `gh issue comment <number> --body "..."`
- **Apply / remove labels**: `gh issue edit <number> --add-label "..."` / `--remove-label "..."`
- **Close**: `gh issue close <number> --comment "..."`

Infer the repo from `git remote -v`; `gh` does this automatically when run inside a clone.

## Dependencies and sub-issues

`gh issue view --json` names the edges `parent`, `blockedBy`, `blocking` and
`subIssuesSummary`. `blockedBy` and `blocking` are `{ nodes, totalCount }`, not
arrays, and there is no `issueDependenciesSummary` field:

```sh
gh issue view <n> --json parent,blockedBy,blocking,subIssuesSummary \
  --jq '{parent: .parent.number, blockedBy: [.blockedBy.nodes[].number], blocking: [.blocking.nodes[].number], subIssues: .subIssuesSummary.total}'
```

`gh issue create` sets them in one call, so tickets published in dependency
order carry their real edges from the start:

```sh
gh issue create --title "..." --body-file <path> --label ready-for-agent \
  --parent <n> --blocked-by <n>,<n>
```

`--blocking` sets the reverse edge.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests; `/triage` reads this flag.)_

When set to `yes`, PRs run through the same labels and states as issues, using the `gh pr` equivalents:

- **Read a PR**: `gh pr view <number> --comments` and `gh pr diff <number>` for the diff.
- **List external PRs for triage**: `gh api --paginate 'repos/{owner}/{repo}/pulls?state=open' --jq '.[] | select(.author_association | IN("OWNER","MEMBER","COLLABORATOR") | not) | {number, title, author: .user.login, author_association, labels: [.labels[].name]}'`.
- **Comment / label / close**: `gh pr comment`, `gh pr edit --add-label`/`--remove-label`, `gh pr close`.

GitHub shares one number space across issues and PRs, so a bare `#42` may be either: resolve with `gh pr view 42` and fall back to `gh issue view 42`.

## When a skill says "publish to the issue tracker"

Create a GitHub issue.

## When a skill says "fetch the relevant ticket"

Read it as in **Read an issue** above.

## When a spec is taken up for implementation

A spec and its tickets are read by every agent in the run — the lead, each
implementer, each reviewer — and again when the pull request quotes an
acceptance criterion. Fetching them per agent is the same text over the network
a dozen times, and leaves each reader re-deriving what the spec asked.

Fetch once, as files, and pass the **paths**:

```sh
scratch=$(mktemp -d)/arcula-<spec>
mkdir -p "$scratch"
gh issue view <spec> > "$scratch/spec.md"
for n in <ticket> <ticket>; do gh issue view "$n" > "$scratch/$n.md"; done
```

Each ticket keeps its number in the filename, so a prompt names
`$scratch/<ticket>.md` instead of restating the ticket, and the ticket's
`Blocked by` line stays with it — that is the task graph the run needs.

Keep the directory outside the repository. It is working material, not a
record: a worktree must not carry it, and it is not the place a decision ends
up (that is an ADR, `DESIGN.md` or `docs/`).

**The integration PR closes the spec as well as its tickets.** GitHub's closing
keywords are the only thing that closes an issue, so the PR body carries
`Closes #<spec>` beside `Closes #<ticket>` for each ticket. A plain reference
("Implements #<spec>") leaves the spec open after the release, and nothing else
will close it.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a single issue with **child** issues as tickets.

- **Map**: a single issue labelled `wayfinder:map`, holding the Notes / Decisions-so-far / Fog body. `gh issue create --label wayfinder:map`.
- **Child ticket**: an issue linked to the map as a GitHub sub-issue (see **Make an issue a sub-issue of a parent**). Where sub-issues aren't enabled, add the child to a task list in the map body and put `Part of #<map>` at the top of the child body. Labels: `wayfinder:<type>` (`research`/`prototype`/`grilling`/`task`). Once claimed, the ticket is assigned to the driving dev.
- **Blocking**: GitHub's **native issue dependencies**, the canonical, UI-visible representation. Add an edge with `gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`, where `<blocker-db-id>` is the blocker's numeric **database id** (`gh api repos/<owner>/<repo>/issues/<n> --jq .id`, _not_ the `#number` or `node_id`). GitHub reports `issue_dependencies_summary.blocked_by` (open blockers only, the live gate). Where dependencies aren't available, fall back to a `Blocked by: #<n>, #<n>` line at the top of the child body. A ticket is unblocked when every blocker is closed.
- **Frontier query**: list the map's open children (`gh issue list --state open`, scoped to the map's sub-issues / task list), drop any with an open blocker (`issue_dependencies_summary.blocked_by > 0`, or an open issue in the `Blocked by` line) or an assignee; first in map order wins.
- **Claim**: `gh issue edit <n> --add-assignee @me`, the session's first write.
- **Resolve**: `gh issue comment <n> --body "<answer>"`, then `gh issue close <n>`, then append a context pointer (gist + link) to the map's Decisions-so-far.
