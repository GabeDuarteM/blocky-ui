---
"blocky-ui": minor
---

IPv6 hosts for PostgreSQL and Timescale

## Highlights

PostgreSQL and Timescale log sources can now connect to an IPv6 address. Write the target as an object and put the address in `host`:

```yaml
logSources:
  postgres:
    type: postgresql
    target:
      host: "fd00::10"
      port: 5432
      username: blocky
      password: change-me
      database: blocky
```
