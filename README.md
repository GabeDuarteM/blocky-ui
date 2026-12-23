# BlockyUI

BlockyUI is a dashboard for your [Blocky DNS](https://github.com/0xERR0R/blocky) server. It connects to a Blocky instance that you already run.

**[Documentation](https://blocky-ui.vercel.app/docs)** · **[Live demo](https://blocky-ui-demo.vercel.app)** · **[Changelog](https://blocky-ui.vercel.app/changelog)**

![BlockyUI Screenshot](docs/content/screenshot.png)

## ✨ Key Features

- Pause blocking, for a few minutes or until you turn it back on
- Test how Blocky answers a domain, and see whether it's blocked
- Clear the DNS cache and refresh the lists
- See statistics for the last 24 hours
- Search and filter past queries, with charts for up to 30 days (needs [query logs](https://blocky-ui.vercel.app/docs/query-logs))
- Manage several Blocky servers from one page
- Protect the dashboard with a password

## 🏁 Getting Started

Create a `blocky-ui.yml` file with the address of your Blocky server:

```yaml
servers:
  home:
    url: http://192.168.1.10:4000
```

Then start BlockyUI and open `http://localhost:3000`:

```bash
docker run -d \
  --name blocky-ui \
  -p 3000:3000 \
  -v "$(pwd)/blocky-ui.yml:/config/blocky-ui.yml" \
  ghcr.io/gabeduartem/blocky-ui:latest
```

The [installation guide](https://blocky-ui.vercel.app/docs/installation) also covers Docker Compose and executables that run without Docker, and [configuration](https://blocky-ui.vercel.app/docs/configuration) lists every option.

### Password protection

BlockyUI has no login by default. Before you open it to the internet, [set a password and close Blocky's own API](https://blocky-ui.vercel.app/docs/password).

## ⭐ Star History

[![Star History Chart](https://api.star-history.com/svg?repos=gabeduartem/blocky-ui&type=date&legend=top-left)](https://www.star-history.com/#gabeduartem/blocky-ui&type=date&legend=top-left)

## 🤝 Contributing

We welcome contributions! Whether it's bug fixes, new features, or documentation
improvements, your input helps make BlockyUI better. Check out our [Contributing Guide](CONTRIBUTING.md) to get started.
