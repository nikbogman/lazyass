---
covers: app/page/thread.tsx, app/page/outbox.ts, app/page/send.ts, app/page/view.ts
checked: 2026-12-30
---
# One thread

A conversation: what the user asked, what was said since, and how it stands now. The user answers, asks for changes, pauses, resumes and cancels here.

## What it does
- The title is the thread's name, with its state under it. On a phone the project's name is there too.
- What the user wrote is on the right. Agents are on the left, each with its name. What an agent does, such as "writes the code", is only said the first time.
- A thread that is being built says which task it is at, such as "Building task 2 of 3", with a list of all tasks.
- If another unfinished thread changes some of the same files, it says so.
- A question from an agent is shown large. The text field under it says "Type your answer".
- After the answer the question stays in the conversation, above the answer and as said by the Dispatcher. The reply is below the answer. A question that was still open when the thread was cancelled stays too.
- The text field sends with Enter or with its arrow. The message shows at once. The reply comes when the agents have read it, between two steps. Until then "This is read after the current step." is under it, or "This is read once you resume." if the thread is paused, pausing or stopped.
- While a thread runs or waits its turn, "More" at the top has "Pause" and "Cancel thread". One that waits for something else, is paused, stuck or not merged yet can be cancelled there too.
- "Pause" waits for the step that is going on, and says "It pauses as soon as this step is done." A paused thread says "Paused by you" and has a button "Resume".
- A thread that stopped unexpectedly says so, and has "Resume" too.
- A thread that is stuck because the factory itself failed says at which step, and has "Resume" too. It goes on from that step with its work kept. If it fails again, it is stuck again.
- A thread that waits its turn says how many are running.
- "Cancel thread" asks first. "Keep it" and Escape change nothing. "Cancelling" is above the text field until it is done.
- A finished thread takes changes and questions until its pull request is merged or closed: the text field says "Ask for a change". On a stuck one it says "Tell it how to go on". While the message is read the thread says "Reading your message".
- A question is answered, and the thread is as it was. A change goes on in the same thread and ends in the same pull request. What was finished before, with its screenshots, stays above the change, and the new result is below.
- A change that can't start, say because there are uncommitted files or the pull request was just merged, says "Not sent" with the reason, and the text is back in the field.
- If the pull request was merged or closed while the change was built, the thread says so and names the branch that has the change. Nothing is added to the pull request.
- A thread that is merged, closed or cancelled takes no messages, nor does one whose working copy was removed. In place of the text field it has "New request" and says why. One that is stuck because the factory itself failed, or because its pull request could not be opened, has "Resume" first.
- What was not sent to a thread that is stuck and has "Resume" stays there, and can be sent once it goes on.
- "Update from main" in "More" of a finished thread brings in what is new on main, or says the one reason why it did not, such as "Not updated: main has not moved."
- What was typed and not sent is still there after a reload.

## Ways to reach it
- phone: tap a thread in the list. The arrow at the top goes back
- desktop: click a thread in the sidebar

## Proof it works
- Answer `sort-by-rating`: the question, the answer and the reply are in the conversation in that order, also after a reload, the thread goes on, and it ends as "Ready to merge".
- Ask `readable-dates` for a change: it says "Reading your message", then goes on. "Dates are written out everywhere" and its screenshots are above the change all the time, "The new way" is below it at the end, and it is "Ready to merge" again.
- Tell `csv-import` how to go on: it goes on and ends as "Ready to merge".
- Open `watch-later`: it says "Merged without your change" and that the change is on the branch `lazyass/watch-later`, and has "New request" in place of the text field.
- Send `star-filter` a message: "This is read after the current step." is under it. A reply of the Dispatcher follows within half a minute, and that line is gone.
- Resume `bigger-letters`: it says at which step the factory failed, goes on, and ends as done.
- Pause `person-page`: it says that it pauses after this step, and some seconds later "Paused by you". Resume it: it goes on.
- Cancel `offline-mode`, first with "Keep it", then for real: it says "Cancelled by you" and is in "Finished". That is still so after a reload.
- Type something at a thread and reload without sending: the text is still in the field.

## Traps
- A thread that was answered in an older version has only the answer and the reply, without the question.
- The name of a thread stands in for its title.
- An answer shows below "This one waits its turn" if all places are taken.
- "Cancelling" is there for about a second, so it is usually gone before the browser tools read the page.
