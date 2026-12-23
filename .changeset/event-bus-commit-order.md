---
'@backstage/plugin-events-backend': patch
---

Fixed an issue where a subscriber could permanently miss an event when several events were published to the PostgreSQL event bus at the same time.
