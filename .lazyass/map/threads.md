---
covers: app/page/app.tsx, app/page/view.ts, app/page/parts.tsx
checked: 2026-12-30
---
# The list of threads

Shows every thread of a project, and first those that need the user.

## What it does
- The threads are in groups: "Your turn", "In progress", "On hold" and "Finished", each with its number of threads. A group without threads isn't there.
- Each thread shows its title and its state in words, with an icon and the agent that has it now or had it last.
- A thread shows its name until the Dispatcher has given it a title, and also if it never gets a usable one. If two threads of the project have the same title, both have their name behind it, such as "Shopping list (shopping-list-2)". In the sidebar the name is on a line of its own, and only a long title is cut.
- "Your turn" has threads with a question, stuck or stopped ones, and those that are ready to merge, in that order. Only these have a colour: violet, red and green.
- "In progress" has running threads. One at a usage limit says when it goes on, such as "Goes on at 15:40", with the date if that is another day.
- "On hold" has threads that are paused or wait their turn.
- "Finished" has merged and cancelled threads with their date, and pull requests that were closed without merging. One whose pull request was merged or closed while a change was built says "Merged without your change" or "Closed without your change".
- "Finished" is closed at first, and in the sidebar "On hold" too. A group with the open thread in it is open. Once the user opens or closes a group, it stays that way for as long as the tab is there, also after a reload. Each project has its own, and so do the sidebar and the phone's list.
- A change shows by itself within a few seconds, without a reload.
- The folder at the top has a number: how many threads need the user in other projects.
- A project without threads says "No threads yet" and offers "New request".

## Ways to reach it
- phone: it is the first screen, and the tab "Threads"
- desktop: always there, in the sidebar

## Proof it works
- Open the page: `films` has 5 threads in "Your turn", 3 in "In progress", 2 in "On hold" and 4 in "Finished".
- Open "Finished": "Faster search" says "Merged 2 January", with a year if that isn't this one, "A list of films to watch later" says "Merged without your change", "Film posters" "Closed, not merged", and "Export the list to PDF" "Cancelled" with today's date.
- Open a thread, then go back: the same threads are in the same groups. A group that was opened by hand is still open.
- Reload: the same threads are in the same groups.
- Change to the project `pantry`: the two threads called "Shopping list" have their names behind that.

## Traps
- For the first seconds a finished thread says "Done" in "Your turn", until GitHub has been asked about its pull request. Then it is "Ready to merge", or in "Finished".
