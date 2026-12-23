---
'@backstage/backend-defaults': patch
---

Fixed two race conditions for scheduled tasks with global scope. A short task no longer runs twice for the same scheduled time when several backend instances see it as ready at once. On MySQL, the cleanup of timed out tasks no longer interrupts a run that has just started.
