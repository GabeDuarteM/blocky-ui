---
"blocky-ui": patch
---

Searching for `%` or `_` on MySQL, PostgreSQL and SQLite now finds those exact characters. They used to act as wildcards, so `my_host` also matched `myxhost.example` and `%` matched every query. This applies to the query log search, the client filter and the chart's domain and client filters, which now behave the same as on CSV and VictoriaLogs.
