# Collaborative Implementation Lab

**Software Engineering I · Universidad Nacional de Colombia · 2026-II**  
**Class 19 · Student field guide · 60 minutes**

> **Mission.** Use your existing design, selected increment, and repository to organize the next verifiable result, agree on collaboration, and produce honest engineering evidence. This is a working guide, **not a new graded assignment**.

## How to use this guide

Work in your existing repository, issue board, pull requests, and project documentation. **Do not create extra documents** merely to complete this guide. Record links or short notes wherever your team already works. Time boxes are guidance: teams may move faster through resolved decisions and spend more time executing.

### Choose one starting route (not a grade or maturity level)

| Route | When it fits | Focus |
|---|---|---|
| **A — Extend & Verify** | Relevant business behavior already exists | Extend, correct, or verify a specific behavior |
| **B — Build First Behavior** | Technical foundation exists but business behavior is not yet observable | Implement the smallest meaningful business behavior |
| **C — Integrate Existing Work** | Relevant implementation exists in a branch or elsewhere outside the shared version | Review, reconcile, integrate, and verify existing work |

**Success is not necessarily a finished feature in 60 minutes.** A reviewed change, a verified behavior, an integration result, or a reproducible blocker with a responsible next step are legitimate evidence. **They are not equivalent claims.**

## 01 · Inspect the actual state — 7 minutes

- Locate the selected increment and related requirements or acceptance criteria.
- Identify relevant implementation in `main` and in other branches; check for unmerged work.
- Distinguish **code present**, **change integrated**, **application executable**, and **behavior verified**.
- If execution is feasible, run a focused check; otherwise capture the precise obstacle.

| Question | Team note / link |
|---|---|
| What exists and where? | |
| What has actually been executed or verified? | |
| What is uncertain or blocked? | |

## 02 · Select the next verifiable result — 5 minutes

Keep the increment selected previously unless repository evidence justifies adjusting its immediate scope. Describe a result, not a department or a vague activity (avoid “finish backend”).

| Field | Your answer |
|---|---|
| Expected behavior | |
| Current evidence | |
| Next change or integration | |
| How to verify it | |

**Decision test:** Could another engineer observe whether this result was achieved? Does it reduce an important delivery risk?

## 03 · Organize executable work — 10 minutes

Define only the tasks needed for this result. For each, identify an outcome, owner, reviewer, dependency, and evidence. Assign one person to coordinate integration; this does not remove shared responsibility.

| Task / outcome | Owner | Reviewer | Dependency | Evidence |
|---|---|---|---|---|
| | | | | |
| | | | | |
| | | | | |

**Increment integrator:** __________________  
**Why this distribution?** __________________

## 04 · Confirm agreements before changing code — 7 minutes

- **Contract:** confirm the existing input/output shape, meanings, units, constraints, and error behavior relevant to this change; amend only if needed.
- **Review:** identify author and reviewer; focus comments on correctness, impact, and evidence.
- **Integration:** decide the shared target branch and the check needed after integration.
- **Definition of Done:** agree on criterion satisfied, relevant verification, review, and integration evidence.

**Unresolved agreement:** __________________  
**Decision owner:** __________________

## 05 · Execute, review, verify — 18 minutes

Make the smallest coherent change that moves the result forward.

- **Route A:** extend or verify.
- **Route B:** implement one meaningful behavior.
- **Route C:** review and integrate existing work.

Do not force a merge or claim verification when conditions are not met.

### Peer-review microprotocol

**Author:** explain the change, acceptance criterion, and evidence.  
**Reviewer:** ask: What behavior changed? What proves it? What risk remains?

Mark genuine blocking defects clearly; distinguish minor suggestions. **Do not invent comments** to satisfy a quota.

**Useful comment:** “If saving fails, the API still confirms the order. Could we report failure and verify that scenario?”  
**Weak comment:** “This is wrong. Fix it.”

**Observed evidence / link:** __________________

## 06 · Surface the unexpected — 4 minutes

If something prevents the result, identify the exact failure, reproduce it where feasible, describe impact, and name a safe next action. **A reproducible blocker is diagnostic evidence—not completed behavior.**

| Problem | Reproduction / evidence | Impact | Next owner and action |
|---|---|---|---|
| | | | |

## 07 · Close with evidence and next action — 10 minutes

Show **three evidence groups** using existing project tools. Avoid submitting three new documents.

| Evidence group | Show |
|---|---|
| **Implementation plan** | Next result, actionable tasks, owners/reviewers/integrator, dependencies |
| **Working agreements** | Relevant contracts, review process, integration approach, Definition of Done |
| **Execution evidence** | Change, review, executed result or reproducible blocker; link and next action |

**30-second team report:**

> “Today we attempted ________. We can demonstrate ________ (link/evidence). The next action is ________, owned by ________, dependent on ________.”

**Reminder:** Merged ≠ executable ≠ verified. State precisely what was demonstrated.

---

**Reference for review culture:** Google Engineering Practices — Code Review (`https://google.github.io/eng-practices/review/`). This lab adapts those practices for teaching; it does not reproduce Google's internal process.
