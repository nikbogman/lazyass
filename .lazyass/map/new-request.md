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
- "Builds on" lists the unfinished threads of the project by title. If two have the same one, the name is behind it.
- Under "Start" stands how many threads are running, and whether this one starts right away or waits its turn.
- After "Start" the new thread opens. Its name, which is in its address, is made from the first words of the request, or from the date and time if there are no Latin letters in it. A request can be in any language. The title comes when the Dispatcher has read the request.
- If it can't start, the text stays and it says why.
- What was typed is still there after a reload, and after a look at another screen.

## Ways to reach it
- phone: "New request" at the top of the list of threads
- desktop: "New request" in the sidebar
- both: "New request" in a thread that takes no messages, and in a project without threads

## Proof it works
- Start "Show the year behind each film": its thread opens and goes from "Getting started" to "Ready to merge".
- Start one with "Feature": it has two tasks, and a Reviewer reads the code.
- Start "Покажи годината до всеки филм": it starts too, with a name such as `request-20260131-154210`, and gets the request as its title.
- In the project `walks` a start is refused, because the project has no "origin" remote. The text is still there.
- Type something, open another screen and come back: the text is still there.

## Traps
- Only so many threads run at once (`docs/config.md` says how many): without a free place the new thread waits its turn.
