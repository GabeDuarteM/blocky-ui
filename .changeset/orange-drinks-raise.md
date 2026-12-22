---
"blocky-ui": minor
---

Admin password

## Highlights

You can now protect Blocky UI with a password. Add an `auth` block to the YAML config and the dashboard asks for the password before showing anything. After logging in, you stay signed in on that browser for 30 days.

![Blocky UI login page asking for a password](https://github.com/user-attachments/assets/bc599e0c-c6f8-407d-bfcd-301f29160514)

```yaml
auth:
  password: file:/run/secrets/blocky_ui_password
  secret: file:/run/secrets/blocky_ui_secret
```

The secret stops anyone from faking a login session. It needs to be at least 32 characters long, and you can generate one with `openssl rand -base64 32`. Like other values in the config, both can be read from a file with `file:` or `file://`.

Blocky's own API has no login, so anyone who can reach it can skip the password. If your compose file publishes Blocky's port 4000, as our old example did, remove that line. Before opening Blocky UI to the internet, also check the [password section in the README](https://github.com/GabeDuarteM/blocky-ui#password-protection).

To slow down password guessing, 10 wrong passwords lock the login, and one more try opens up every 30 seconds. Browsers that logged in before have a separate limit, so a bot guessing passwords can't lock you out of them.

Changing the password or the secret signs out every browser once you restart Blocky UI. Without an `auth` block, Blocky UI works the same as before.
