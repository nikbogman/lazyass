---
name: behaviour
---
## Checklist: behaviour

A point that doesn't hold is blocking.

- Other callers of the changed code still work.
- Nothing changed in behaviour beyond what the spec asks for.
- Tests or checks were not weakened to make them pass.

For a bug fix:

- The reported bug is gone at its cause, everywhere that shares it, not hidden or handled at one symptom.
- A new test fails without the fix, and for the right reason: it shows the bug, not a compile, type or setup error.
