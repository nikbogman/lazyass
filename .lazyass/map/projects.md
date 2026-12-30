---
covers: app/page/projects.tsx, app/page/details.tsx, app/page/connect.tsx
checked: 2026-12-29
---
# Projects

Changing project, how a project is set up, and how another one gets here.

## What it does
- The project's name at the top opens the list of projects, as does the folder. Each has a line on how it stands, such as "1 question", and the number of threads that need the user.
- Choosing one on "Details" opens the details of the other project. Anywhere else it opens its list of threads.
- The list closes with Escape, or with a tap outside of it.
- "Details" shows what the project's settings file says: how a copy is prepared and tested, secret and off-limits files, how to try it and put it live, the model level, and how many screens can be checked.
- If nothing can start in a project, "Details" says why at the top, with "Try again".
- "Details" of a connected project without threads says that it is connected and offers "New request". No project here is like that: `walks` can't start anything.
- "Connect a project" says in three steps how the user's own coding agent does that, with a text to copy.

## Ways to reach it
- phone: the project's name or the folder at the top, and the tab "Details" at the bottom
- desktop: the same in the sidebar, where "Details" is under "New request"
- both: "Connect a project" is the last project in the list

## Proof it works
- Change to `pantry` and back to `films`: each shows its own threads.
- "Details" of `films` has "bun check.ts" to test it, ".env" as a secret file, "bun ship" to put it live, the level "Strong", and "1 of 1" screens.
- "Details" of `walks` says that nothing can start there now, because it has no "origin" remote.

## Traps
- A project can't be connected from the page: it only says how.
