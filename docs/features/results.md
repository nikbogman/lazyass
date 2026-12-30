---
covers: app/page/results.tsx, app/page/document.tsx, app/page/markdown.tsx
checked: 2026-12-29
---
# What came out of a thread

A finished or stuck thread shows what was tried in the app, what was decided for the user, screenshots, documents, and what it used.

## What it does
- "Tried in the app" and "Decided for you" are a sentence, or a list if there are more.
- Screenshots are small pictures with a name. One opens over the whole page, with its number such as "1 of 2", and with "Previous", "Next" and "Close". Escape closes it too.
- "Open pull request" is the main button of a thread that is ready to merge, and under it stands that merging is up to the user.
- A stuck thread says why it is stuck and where it stands, and has "Open the draft". Where GitHub allows no drafts it says that the pull request is still marked ready, and has "Open pull request".
- "Documents and cost" unfolds. It has the documents, how many agent runs there were with their time, and the cost. For a merged thread it is open at first.
- A document opens on a screen of its own. "What will be built" doesn't repeat the user's request, and its points under "Done when" have a check mark if the thread is done.

## Ways to reach it
- Open a finished or stuck thread. `readable-dates` has all of it.
- phone: "Back" goes from a document to its thread
- desktop: the thread is in the sidebar

## Proof it works
- In `readable-dates`, open the first screenshot, go to the next one and close it: the thread is there again.
- Open "Documents and cost", then "What will be built", "Plan" and "Review": each shows its text.
- `csv-import` says "Checks still fail after 3 attempts", and that it is saved as a draft pull request.

## Traps
- The screenshots are drawn by the start script: a coloured bar and grey rows are right.
- The scripted agents cost nothing, so $0.00 is right.
