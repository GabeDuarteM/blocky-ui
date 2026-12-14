---
"blocky-ui": minor
---

Blocky API headers from files

## Highlights

Blocky API headers in the YAML config can now be read from a file, so you don't have to keep tokens in plain text. Prefix the value with `file:` or `file://`, the same way as in log source targets:

```yaml
servers:
  nas:
    url: http://blocky:4000
    headers:
      Authorization: file:/run/secrets/blocky_token
```

The file should have the whole header value, like `Bearer your-token-here`. If a header value really needs to start with `file:`, add `!raw` in front of it so it's used as is.
