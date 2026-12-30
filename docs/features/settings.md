---
covers: app/page/settings.tsx, app/page/machine.ts, app/page/look.ts
checked: 2026-12-29
---
# Settings

For all projects together: how much runs at once, the look, disk space, and whether GitHub and Claude can be used.

## What it does
- "Threads at once" is changed with "-" and "+", and is at least 1. Under it stands how many are running. A higher number starts threads that wait their turn.
- "Look" is "Device", "Light" or "Dark". It changes at once and stays after a reload.
- "Finished working copies" says how many merged threads still take up space. "Remove" removes their copies and says what was removed, and what was not and why. The threads stay in the list.
- "Connections" says for GitHub and Claude whether they can be used.

## Ways to reach it
- phone: the last line in the list of projects
- desktop: at the bottom of the sidebar

## Proof it works
- Set "Threads at once" from 3 to 6: `share-a-list` starts. After a reload it still says 6.
- Choose "Dark", then reload: the page is still dark.
- "Remove": it says "Removed 1 working copy." `faster-search` is still in "Finished", and nothing takes up space anymore.
- GitHub and Claude both have a check mark.

## Traps
- "Remove" also names the finished threads whose pull request isn't merged, as not removed. That is right.
