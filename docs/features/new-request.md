---
covers: app/page/request.tsx, app/page/starts.ts, app/page/storage.ts
checked: 2026-12-29
---
# New request

Starts a thread: the user says what they want, and how it should be done if they care.

## What it does
- "What do you want?" is the only thing to fill in. With an empty field "Start" does nothing.
- "More options" has the kind of work, the model level, and a thread to build on. It is closed at first on a phone and open on a desktop.
- The kinds are "Decide for me", "Quick", "Fix", "Clean up" and "Feature". "Decide for me" is chosen at first.
- "Builds on" lists the unfinished threads of the project.
- Under "Start" stands how many threads are running, and whether this one starts right away or waits its turn.
- After "Start" the new thread opens. Its name is made from the first words of the request.
- If it can't start, the text stays and it says why.
- What was typed is still there after a reload, and after a look at another screen.

## Ways to reach it
- phone: "New request" at the top of the list of threads
- desktop: "New request" in the sidebar
- both: "New request" in a thread that takes no messages, and in a project without threads

## Proof it works
- Start "Show the year behind each film": its thread opens and goes from "Getting started" to "Ready to merge".
- Start one with "Feature": it has two tasks, and a Reviewer reads the code.
- In the project `walks` a start is refused, because the project has no "origin" remote. The text is still there.
- Type something, open another screen and come back: the text is still there.

## Traps
- See the README for the number of threads at once: without a free place the new thread waits its turn.
