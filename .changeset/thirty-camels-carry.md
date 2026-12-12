---
"blocky-ui": patch
---

Match accented letters the same way on every log source. On SQLite, searching `ä` skipped rows with `Ä`. On MySQL, searching `a` also found `ä` and `á`. Searches and client filters now ignore case but not accents everywhere, like CSV and PostgreSQL already did.
