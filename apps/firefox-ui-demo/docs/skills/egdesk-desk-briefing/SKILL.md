---
name: egdesk-desk-briefing
description: Orchestrate live visual explanations directly on the EG-Desk canvas using 1st-class Desk tools (real cards, Entity Frames, magnetic connectors, 4 shared visual widgets, and opt-in Storyline camera tours) under Briefing-as-Principle.
---

# EG-Desk Briefing as a Principle (`desk_*` Native Canvas Tools)

**Briefing is a Principle, not a separate mini-app.** Instead of printing prose reports into detached slides, combine real Desk objects (files, web pages, terminals, memos), `Entity Frame` concept groups, magnetic port connectors, 4 elite visual widgets (`compare`, `chart`, `diagram`, `approval`), and opt-in `Storyline` camera paths.

## 3-Question Self-Gate (Check Before Calling Any Mutating Tool)

At least ONE must be true before you place or arrange anything on the Desk canvas:
1. **Real Cards Involved**: Does the explanation link 2+ real Desk cards (files, web pages, terminals, memos) or a causal workflow between them?
2. **3x Visual Advantage**: Is spatial placement, magnetic connection, comparison, proportional chart, or diagram 3x faster to understand than plain chat?
3. **Direct On-Canvas Action**: Does the user need to inspect, edit, zoom, or explicitly approve an irreversible external action (Philosophy #6) on the canvas?

If none apply, **do not touch the canvas**; reply in 1-3 crisp lines in chat.

## Five Commandments

1. **Real Cards First**: Arrange existing files, browser cards, terminals, and memos directly rather than duplicating their contents into text cards.
2. **Anti-Text-Dump**: Never dump prose paragraphs, commit logs, or test counts onto canvas cards.
3. **No Decorative Arrows**: Every magnetic connector MUST carry a concise 1-3 word deliverable or causal label (`단가 근거`, `검토 절차`, `승인 요청`). Unlabeled arrows are rejected.
4. **Shared Human-Agent Toolset**: Every frame, connector, widget, and memo you place is a 1st-class Desk object the user can drag, edit, cycle status, rename inline, or delete.
5. **Opt-In Camera & Atomic Undo**: Group related canvas mutations under ONE `undoGroupId` so `⌘Z` once cleanly reverts everything. Registering a `Storyline` NEVER steals the user's camera; it only offers `[흐름 따라가기 ▶]`.

## Native `desk_*` Tool Reference (6 Tools)

| Tool | Bridge Endpoint | Purpose |
|---|---|---|
| `desk_inspect` | `GET /v1/desk/inspect` | Read sanitized open cards, Entity Frames, connectors, zoom, and open canvas slots |
| `desk_arrange` | `POST /v1/desk/arrange` | Place/align real cards and create/group/fold/unfold `Entity Frame` containers (`undoGroupId`) |
| `desk_connect` | `POST /v1/desk/connect` | Create/update/remove magnetic port connectors (`label` required; `state`: `idle`/`active`/`done`/`blocked`) |
| `desk_annotate` | `POST /v1/desk/annotate` | Spawn/update 1st-class `memo`, `highlight`, `arrow`, or 4 shared visual widgets (`compare`/`chart`/`diagram`/`approval`) |
| `desk_choreograph` | `POST /v1/desk/choreograph` | Register an opt-in `Storyline` (`[{ targetId, targetKind, zoom: 'macro'|'meso'|'micro', caption }]`) without moving camera |
| `desk_resource_posture` | `GET /v1/resource-utilization` | Inspect host CPU/RAM/disk load posture before running heavy work |

## Quick MCP Setup

```bash
node apps/firefox-ui-demo/scripts/egdesk-desk-cli.mjs setup --agent all
```
