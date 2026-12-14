---
"blocky-ui": patch
---

Searches and client filters now handle accented letters the same way on every log source. Each database used to do it differently, so for example SQLite didn't match `ä` with `Ä` and MySQL matched `a` with `ä`. Now case is ignored everywhere but accents are not, so `ä` finds `Ä`, but `a` doesn't find `ä`.
