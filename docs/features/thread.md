---
covers: app/page/thread.tsx, app/page/outbox.ts, app/page/send.ts, app/page/view.ts
checked: 2026-12-29
---
# One thread

A conversation: what the user asked, what was said since, and how it stands now. The user answers, asks for changes, pauses, resumes and cancels here.

## What it does
- The title is the thread's name, with its state under it. On a phone the project's name is there too.
- What the user wrote is on the right. Agents are on the left, each with its name. What an agent does, such as "writes the code", is only said the first time.
- A thread that is being built says which task it is at, such as "Building task 2 of 3", with a list of all tasks.
- If another unfinished thread changes some of the same files, it says so.
- A question from an agent is shown large. The text field under it says "Type your answer".
- The text field sends with Enter or with its arrow. The message shows at once. The reply comes when the agents have read it, between two steps.
- While a thread runs or waits its turn, "More" at the top has "Pause" and "Cancel thread". One that waits for something else, is paused, stuck or not merged yet can be cancelled there too.
- "Pause" waits for the step that is going on, and says "It pauses as soon as this step is done." A paused thread says "Paused by you" and has a button "Resume".
- A thread that stopped unexpectedly says so, and has "Resume" too.
- A thread that waits its turn says how many are running.
- "Cancel thread" asks first. "Keep it" and Escape change nothing. "Cancelling" is above the text field until it is done.
- A thread that is stuck, finished or cancelled takes no messages. In place of the text field it has "New request" and says why.
- "Update from main" in "More" of a finished thread brings in what is new on main, or says why it did not.
- What was typed and not sent is still there after a reload.

## Ways to reach it
- phone: tap a thread in the list. The arrow at the top goes back
- desktop: click a thread in the sidebar

## Proof it works
- Answer `sort-by-rating`: the answer is in the conversation, the thread goes on, and it ends as "Ready to merge".
- Send `star-filter` a message: a reply of the Dispatcher follows within half a minute.
- Pause `person-page`: it says that it pauses after this step, and some seconds later "Paused by you". Resume it: it goes on.
- Cancel `offline-mode`, first with "Keep it", then for real: it says "Cancelled by you" and is in "Finished". That is still so after a reload.
- Type something at a thread and reload without sending: the text is still in the field.

## Traps
- After an answer the question itself is no longer in the conversation, only the answer and the reply.
- The name of a thread stands in for its title.
- An answer shows below "This one waits its turn" if all places are taken.
- "Cancelling" is there for about a second, so it is usually gone before the browser tools read the page.
