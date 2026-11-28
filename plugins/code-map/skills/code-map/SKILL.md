---
name: code-map
description: Read the notes on a part of this repository before changing it, and leave notes (rules, decisions, warnings, plans) that later sessions should know. Use when touching unfamiliar code, when a hook shows code-map notes, or when a decision or pitfall is found that the code alone does not show.
---

# code-map

The code map is a SQLite file inside this repository's git folder. It holds two things:

- **Structure**, rebuilt from git at session start: folders, files, top-level symbols (`file#name`), imports, and which test file tests which file.
- **Notes** that people and agents left on paths. A note has a kind (`rule`, `decision`, `warning`, `todo`, `note`) and a time state (`present`, `future`, `alt`, `past`, `vision`).

Hooks already bring some notes into the conversation: an overview at session start, notes that match a request, and notes on a file right before it is edited. After an edit, that file's notes are marked stale.

## Tools

| Tool | Use |
|---|---|
| `map_search` | Find notes and paths by words (substring match, Korean included) |
| `map_node` | Everything about one path: notes, symbols, children, imports, importers, tests |
| `map_note` | Add a note. `replaces=<id>` supersedes an older note |
| `map_note_update` | Edit a note, or `confirm=true` when a stale note still holds after the edit |
| `map_overview` | Counts, recent notes, stale notes |
| `map_refresh` | Rescan now (cheap: unchanged files are reused) |

## When to write a note

- A rule the next editor must keep (for example, "register conversation deletion only through egdesk-conversation-forgetters.mjs").
- A decision and its reason, with `source` pointing at the commit, document or conversation.
- A pitfall found while debugging.
- A planned change: `time_state: future`. An alternative considered and not taken: `alt`.

Do not copy what the code already says, and never put secrets, tokens or personal data in a note. The store refuses text that looks like a key.

## After editing a file with notes

The PostToolUse hook lists the notes that became stale. For each one, either `map_note_update` with `confirm=true` (still true), or `map_note` with `replaces=<id>` (no longer true).
