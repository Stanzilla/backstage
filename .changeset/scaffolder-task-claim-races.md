---
'@backstage/plugin-scaffolder-backend': patch
---

Fixed several race conditions in the processing of scaffolder tasks. A task that is created while a worker looks for work no longer stays open until another task is created. A worker that lost its task to another worker through task recovery can no longer complete the task or overwrite its state. The cleanup of stale tasks no longer fails a task that has resumed. This adds a `claim_id` column to the `tasks` table.
