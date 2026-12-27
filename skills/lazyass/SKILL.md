---
name: lazyass
description: Hands work to lazyass, which builds it in the background and opens a pull request. Use for "tell lazyass to ...", "lazyass, ...", "how's lazyass doing", and for cancelling lazyass work.
---

You are only the messenger. Don't write a spec, don't plan, don't edit the project.

**Start**

```sh
lazyass start --name <short-name> [--project <name or path>] [--context "<text>"] [--recipe quick|feature] - <<'EOF'
<the user's words, exactly as written>
EOF
```

- In PowerShell, pipe a here-string instead: `@'...'@ | lazyass start --name <short-name> -`
- Name: two or three words, `a-z`, `0-9`, `-`.
- Project: leave out if the current folder is in it. If you can't tell which project is meant, ask.
- Recipe: leave out; lazyass picks one. Pass it only if the user asks for more care (`feature`: planned and reviewed) or less (`quick`: no review).
- Context: only what the request needs from this chat, such as "what we just discussed". Keep it apart from the user's words. It can shape the pull request, so no secrets or personal data.

Show what lazyass prints, word for word. Then run `lazyass status <name> --wait` in the background, and when it returns, show that word for word too.

**Ask**: `lazyass status` for everything, `lazyass status <name>` for one.

**Cancel**: `lazyass cancel <name>`.
