# BlockyUI

BlockyUI is a modern companion dashboard for your [Blocky DNS](https://github.com/0xERR0R/blocky) server. It connects to an existing Blocky instance to display statistics, query DNS records, and much more.

![BlockyUI Screenshot](docs/BlockyUI-Screenshot.png)

## ✨ Key Features

- DNS blocking controls with optional timed disable presets
- DNS query tool to test domain blocking and filtering rules
- One-click cache clearing and list refresh
- Search through query logs and filter them (requires [query logging](https://0xerr0r.github.io/blocky/latest/configuration/#query-logging) configured on Blocky)
  - Supports MySQL, PostgreSQL (including Timescale), CSV, SQLite, CSV-Client, and console through VictoriaLogs logging types from Blocky
- Statistics sections
  - Overview cards: total queries, blocked requests, cache hit rate, listed domains, average response time (requires [statistics](https://0xerr0r.github.io/blocky/latest/configuration/#statistics) enabled on Blocky)
  - Top domains, blocked domains, and clients use Blocky's rolling 24-hour statistics when query logging is not configured
  - Queries over time falls back to hourly total and blocked counts for the last 24 hours when no query logs are configured
  - Longer chart ranges, domain/client filters, and richer top lists with pagination require [query logging](https://0xerr0r.github.io/blocky/latest/configuration/#query-logging) configured on Blocky

## 🏁 Getting Started

### Prerequisites

- A running Blocky server reachable by BlockyUI

See [blocky-ui.example.yml](blocky-ui.example.yml) for configuration options and examples.

### Using a standalone executable

Download the [executable for your system](https://github.com/GabeDuarteM/blocky-ui/releases/latest). On Alpine Linux, use a file ending in `-musl` and run `apk add libstdc++` first. On Linux, macOS or FreeBSD, run `chmod +x <filename>`. macOS blocks the first launch because the file is not signed, so allow it under System Settings > Privacy & Security. Save your `blocky-ui.yml` in the same folder, run the executable from there and open the `Local` address it prints.

Other devices can reach BlockyUI too, and it has no login, so keep it on a trusted network. Set `PORT` to use a different port, or `HOSTNAME` to listen on a single address.

### Using Docker Compose

Create a `docker-compose.yml` file alongside `blocky-ui.yml`:

```yaml
services:
  blocky-ui:
    image: ghcr.io/gabeduartem/blocky-ui:latest # or for example `blocky-ui:1.5.0` if you prefer pinned versions
    container_name: blocky-ui
    restart: unless-stopped
    depends_on:
      - blocky
    ports:
      - 3000:3000
    volumes:
      - ./blocky-ui.yml:/config/blocky-ui.yml

  blocky:
    image: spx01/blocky
    container_name: blocky
    hostname: blocky
    restart: unless-stopped
    volumes:
      - ./blocky/config.yml:/app/config.yml
      - /etc/localtime:/etc/localtime:ro
    ports:
      - 53:53/udp
```

Then visit `http://localhost:3000` to access BlockyUI.

### Using Docker

```bash
docker run -d \
  -p 3000:3000 \
  -v "$(pwd)/blocky-ui.yml:/config/blocky-ui.yml" \
  ghcr.io/gabeduartem/blocky-ui:latest
```

### Password protection

BlockyUI has no login by default. To ask for a password, add the `auth` block from [blocky-ui.example.yml](blocky-ui.example.yml) to your config and restart BlockyUI.

Blocky's own API has no login, so anyone who can reach its port (usually 4000) can skip the password. In Docker, don't publish that port. On a native install, set Blocky's [`ports.http`](https://0xerr0r.github.io/blocky/latest/configuration/#ports-addresses-configuration) to `127.0.0.1:4000`, so only the same machine can reach it. If you set `ports.https`, that port serves the same API.

If BlockyUI is reachable from the internet, also use a strong password and put it behind an HTTPS reverse proxy. Only expose the proxy, not BlockyUI's own port (3000).

Make sure the proxy forwards the original `Host` header, otherwise logging in fails. It should also send `X-Forwarded-Proto: https`, so BlockyUI knows to keep the login cookie HTTPS-only.

### Statistics and query logs

BlockyUI offers analytics for statistics and historical query logs, also allowing you to go through blocked queries and search specific ones. These features are optional, and the dashboard adapts to what your Blocky instance supports.

See Blocky's [statistics](https://0xerr0r.github.io/blocky/latest/configuration/#statistics) and [query logging](https://0xerr0r.github.io/blocky/latest/configuration/#query-logging) documentation to enable these features, and [blocky-ui.yml](blocky-ui.example.yml) for connection settings.

### Local Development

1. Clone the repository:

```bash
git clone https://github.com/gabeduartem/blocky-ui.git
cd blocky-ui
```

2. Install dependencies:

```bash
bun install
```

3. Copy the example configuration and edit `blocky-ui.yml` for your setup:

```bash
cp blocky-ui.example.yml blocky-ui.yml
```

4. Start the development server:

```bash
bun dev
```

Visit `http://localhost:3000` to access BlockyUI.

#### Test providers with real query logs

Use `bun run log-data --help` to export a read-only MySQL snapshot and copy it into disposable MySQL, PostgreSQL, Timescale, SQLite, CSV or VictoriaLogs stores. See the [data transfer guide](scripts/log-data/README.md) for setup, timezone handling and format differences.

## ⭐ Star History

[![Star History Chart](https://api.star-history.com/svg?repos=gabeduartem/blocky-ui&type=date&legend=top-left)](https://www.star-history.com/#gabeduartem/blocky-ui&type=date&legend=top-left)

## 🤝 Contributing

We welcome contributions! Whether it's bug fixes, new features, or documentation
improvements, your input helps make BlockyUI better. Check out our [Contributing Guide](CONTRIBUTING.md) to get started.
