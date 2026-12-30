# The page of `lazyass app`

The page is where a user starts work, answers questions and looks at results. It says **thread** for one request and all work for it. Threads belong to a project.

`bun app/scripts/verify.ts` starts it with made-up data. The agents are scripted, `gh` is a stub, and everything is in `app/node_modules/.verify`, which is removed at the end. Every start begins anew.

## Signing in

There is no login. The address that the start script prints lets you in.

## Screens

| Name | Size | Touch | Controlled with |
|---|---|---|---|
| phone | 390x844 | yes | Taps. "Threads" and "Details" are tabs at the bottom, and the other projects are behind the project's name at the top |
| desktop | 1440x900 | no | Mouse and keyboard. The project, its threads and "Settings" are in the sidebar on the left |

Both show the same in light and in dark, which follows the device unless Settings says otherwise.

## Sample data

The page shows the title of a thread, and its address has the name. The project `films` opens first. Its threads:

| Name | Title | State |
|---|---|---|
| `sort-by-rating` | Sort films by rating | Has a question with three answers to tap |
| `csv-import` | Import from the old CSV format | Stuck, with a draft pull request |
| `bigger-letters` | None that can be shown, so its name | Stuck because the factory itself failed |
| `yearly-overview` | Films seen each year | Stopped unexpectedly |
| `readable-dates` | Readable dates | Ready to merge, with two screenshots and three documents |
| `star-filter` | Show only films with 4 stars or more | Building task 2 of 3 |
| `person-page` | None yet, so its name | Getting started |
| `offline-mode` | Work without a connection | Waits for a usage limit |
| `dark-covers` | Darker covers at night | Paused by the user, and changes the same files as `star-filter` |
| `share-a-list` | None yet, so its name | Waits its turn |
| `faster-search` | Faster search | Merged |
| `watch-later` | A list of films to watch later | Merged while a change to it was built |
| `film-posters` | Film posters | Its pull request was closed without merging |
| `export-to-pdf` | Export the list to PDF | Cancelled |

The project `pantry` has two threads that are both called "Shopping list": `shopping-list` has a question without answers to tap, and `shopping-list-2` is ready to merge. The project `walks` has none, and nothing can start there because it has no "origin" remote.

## Before you start, answer, change or resume a thread

Three threads run at once, and three do already, so another one waits its turn. Set "Threads at once" in Settings to 6 first. Then `share-a-list` starts too.

- A thread that you start is done in about 15 seconds. Its title is what you asked for, or its name if that is over 80 characters. The scripted agents do the same whatever you ask, and a change you ask for is always answered with "Will do: the new way". That goes for finished and stuck threads too.
- `star-filter` and `person-page` stand still until you send them a message or pause them. They go on about 5 seconds later.
- With "Fix" or "Clean up" as the kind of work a thread gets stuck: the scripted agents can't do these. That is no error of the page.

## Features

- [threads.md](threads.md): the list of threads, by whose turn it is
- [thread.md](thread.md): one thread: how it stands, answering, changing, pausing and cancelling
- [results.md](results.md): what came out of a thread: screenshots, documents and cost
- [new-request.md](new-request.md): starting a thread
- [projects.md](projects.md): changing project, the details of one, and connecting another
- [settings.md](settings.md): threads at once, the look, working copies and connections

## Not tested here

- `lazyass app` itself: how it opens the browser, and the link that works once. The tests in `factory/test/app.test.ts` do that.
- "Open pull request" and "Open the draft": they lead to another site, which isn't there.
- "Copy": the clipboard can't be read.
- "No connection": the server can't be stopped from the page. The tests do that too.

## Still open

- No real Dispatcher has written a title or a question with answers yet, only the scripted agents of the tests and of the sample data. Whether it keeps to the form is not known.
- Bold in what an answer leads to shows its asterisks on the button. They are never sent.
- When "Update from main" is refused because of another thread, the message calls that one by its name, not its title.
