---
"blocky-ui": patch
---

When a log source can't be read, the server log now says which source failed and why, like a refused connection or a wrong password.

The dashboard only shows "Unable to read this log source.", so before this a misconfigured source left you with nothing to go on.
