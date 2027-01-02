---
covers: app/page/thread.tsx, app/page/outbox.ts, app/page/send.ts, app/page/view.ts
checked: 2026-12-31
---
# One thread

A conversation: what the user asked, what was said since, and how it stands now. The user answers, asks for changes, pauses, resumes and cancels here.

## What it does
- At the top is the title that the Dispatcher gave the thread, with its state under it. It is in the browser's tab too, and in the question before cancelling. Without a title the name of the thread stands there. A change may bring a new title. On a phone the project's name is there too.
- What the user wrote is on the right. Agents are on the left, each with its name. What an agent does, such as "writes the code", is only said the first time.
- A thread that is being built says which task it is at, such as "Building task 2 of 3", with a list of all tasks.
- Under that is one line with what the agent does right now, such as "Reading `films.ts`" or "Running `bun test`", and how long it has worked, which counts up. It is also there for the project's setup and checks. If nothing is known, there is no line.
- If another unfinished thread changes some of the same files, it says so, with a link to that thread. If two have the same title, the name is behind it.
- A question from an agent is shown large, with what was found and why it asks.
- Most questions have 2 to 4 answers to tap. Each says what it leads to, and maybe an example. The first is recommended, in purple. The text field says "Or type your own answer".
- A tapped answer stands in the text field, which then says "Add a note, if you like". Nothing is sent until the arrow or Enter. Tapping another answer takes its place and keeps the note, and tapping the same one again takes it out. An own answer can be typed instead.
- A question without answers to tap, or whose answers can't be read, is shown as text. The text field says "Type your answer".
- If another question came meanwhile, or it was answered elsewhere, what was tapped or typed is not sent without asking: "Send anyway" sends it, and "Remove" takes out a tapped answer.
- After the answer the question stays in the conversation, above the answer and as said by the Dispatcher. The reply is below the answer. A question that was still open when the thread was cancelled stays too.
- The text field sends with Enter or with its arrow. The message shows at once. It is read at once, while the work goes on: until the reply is there "Reading this now." is under it, or "This is read once you resume." if the thread is stopped. A paused thread reads it too and stays paused. While the first plan of the request is being written it says "This is read once the first spec is written.", at a usage limit when it will be read, and after the Dispatcher failed "Not read: the Dispatcher failed. This is read when the thread goes on." A change is made when the current step ends, and its reply ends with "I'll do this after the current task.", or, if it makes the step pointless, "I stopped the current task, because this changes it." ("and dropped its unfinished work" when a task was being built).
- A question that comes back while the work goes on is shown below what the agent does, with its answers, and the state says "Has a question, still working". It is answered like any other. Without an answer, the thread finishes the current task and then waits.
- While a thread runs or waits its turn, "More" at the top has "Pause" and "Cancel thread". One that waits for something else, is paused, stuck or not merged yet can be cancelled there too.
- "Pause" waits for the step that is going on, and says "It pauses as soon as this step is done." A paused thread says "Paused by you" and has a button "Resume". It answers a message and shows a question back, and builds nothing until "Resume".
- A thread that stopped unexpectedly says so, and has "Resume" too.
- A thread that is stuck because the factory itself failed says at which step, and has "Resume" too. It goes on from that step with its work kept. If it fails again, it is stuck again.
- A thread that waits its turn says how many are running.
- "Cancel thread" asks first. "Keep it" and Escape change nothing. "Cancelling" is above the text field until it is done.
- A finished thread takes changes and questions until its pull request is merged or closed: the text field says "Ask for a change". On a stuck one it says "Tell it how to go on". While the message is read the thread says "Reading your message".
- A question is answered, and the thread is as it was. A change goes on in the same thread and ends in the same pull request. What was finished before, with its screenshots, stays above the change, and the new result is below.
- A change that can't start, say because there are uncommitted files or the pull request was just merged, says "Not sent" with the reason, and the text is back in the field.
- If the pull request was merged or closed while the change was built, the thread says so. If something was built, it names the branch that has it. Nothing is added to the pull request.
- A thread that is merged, closed or cancelled takes no messages, nor does one whose working copy was removed. In place of the text field it has "New request" and says why. One that is stuck because the factory itself failed, or because its pull request could not be opened, has "Resume" first.
- What was not sent to a thread that is stuck and has "Resume" stays there, and can be sent once it goes on.
- "Update from main" in "More" of a finished thread brings in what is new on main, or says the one reason why it did not, such as "Not updated: main has not moved."
- What was typed and not sent is still there after a reload.

## Ways to reach it
- phone: tap a thread in the list. The arrow at the top goes back
- desktop: click a thread in the sidebar

## Proof it works
- Tap "Only convert while sorting" at `sort-by-rating`, type a note, then tap "Turn them all into stars": that one is in the text field and the note is still there. Reload: both are still there.
- Send that answer to `sort-by-rating`: the question, the answer and the reply are in the conversation in that order, also after a reload, the thread goes on, and it ends as "Ready to merge".
- Ask `readable-dates` for a change: it says "Reading your message", then goes on. "Dates are written out everywhere" and its screenshots are above the change all the time, "The new way" is below it at the end, and it is "Ready to merge" again.
- Tell `csv-import` how to go on: it goes on and ends as "Ready to merge".
- Open `watch-later`: it says "Merged without your change" and that the change is on the branch `lazyass/watch-later`, and has "New request" in place of the text field.
- Open `star-filter`: under "Building task 2 of 3" is "Changing" with a long path ending in `list.ts`, which wraps, and a time that counts up.
- Send `star-filter` a message: "Reading this now." is under it for a moment, then the reply of the Dispatcher is there, while the task goes on.
- Open `films-by-director`: it says "Building task 1 of 2" and, below, the question about old ratings with three answers. The state says "Has a question, still working". Tap an answer and send it: the reply follows and the question is gone from the bottom.
- Open `film-tags`: under the message "Add a colour to each." it says "Not read: the Dispatcher failed." The task goes on.
- Open `films-by-year`, a paused thread: its message has an answer, and it still says "Paused by you".
- Open `films-export`: the reply says "I stopped the current task and dropped its unfinished work, because this changes it."
- Open `film-notes`: under the message "Keep them short." it says that the usage limit is reached and when it is read. The task goes on.
- Resume `bigger-letters`: it says at which step the factory failed, goes on, and ends as done.
- Pause `person-page`: it says that it pauses after this step, and some seconds later "Paused by you". Resume it: it goes on.
- Cancel `offline-mode`, first with "Keep it", then for real: it says "Cancelled by you" and is in "Finished". That is still so after a reload.
- Type something at a thread and reload without sending: the text is still in the field.

## Traps
- A thread that was answered in an older version has only the answer and the reply, without the question.
- An answer shows below "This one waits its turn" if all places are taken.
- "Cancelling" is there for about a second, so it is usually gone before the browser tools read the page.
