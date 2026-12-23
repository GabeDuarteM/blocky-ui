# blocky-ui

## 2.4.0

### Highlights

#### Light and dark themes

Blocky UI now follows your system theme by default. Use the theme menu in the top right of the dashboard to choose **Light** or **Dark** instead. Your browser remembers the choice and keeps open tabs in sync.

![Blocky UI in light mode with the Light, Dark and System theme menu open](https://github.com/user-attachments/assets/5f6334c6-dad1-44a2-b837-c39a2705e9df)

#### Admin password

You can now protect Blocky UI with a password. Add an `auth` block to the YAML config and the dashboard asks for the password before showing anything. After logging in, you stay signed in on that browser for 30 days.

![Blocky UI login page asking for a password](https://github.com/user-attachments/assets/bc599e0c-c6f8-407d-bfcd-301f29160514)

````yaml
auth:
  password: file:/run/secrets/blocky_ui_password
  secret: file:/run/secrets/blocky_ui_secret
````

The secret stops anyone from faking a login session. It needs to be at least 32 characters long, and you can generate one with `openssl rand -base64 32`. Like other values in the config, both can be read from a file with `file:` or `file://`.

Blocky's own API has no login, so anyone who can reach it can skip the password. If your compose file publishes Blocky's port 4000, as our old example did, remove that line. Before opening Blocky UI to the internet, also check the [password protection docs](https://blocky-ui.vercel.app/docs/password).

To slow down password guessing, 10 wrong passwords lock the login, and one more try opens up every 30 seconds. Browsers that logged in before have a separate limit, so a bot guessing passwords can't lock you out of them.

Changing the password or the secret signs out every browser once you restart Blocky UI. Without an `auth` block, Blocky UI works the same as before.

#### Standalone downloads

Run BlockyUI without installing Docker, Node.js or Bun. GitHub releases now include executables for Linux (including Alpine), macOS, Windows and FreeBSD on x64 and ARM64.

### Other improvements

- If `BLOCKY_UI_CONFIG` isn't set, BlockyUI now automatically looks for `blocky-ui.yml` in the project root, or at `/config/blocky-ui.yml` in Docker. If you want to use a custom path, you can keep using that env variable.

- Update dependencies

  Includes security fixes in Next.js.

### Contributions

- Add light, dark and system themes to the dashboard · [#599](https://github.com/GabeDuarteM/blocky-ui/pull/599) [`5c59da2`](https://github.com/GabeDuarteM/blocky-ui/commit/5c59da2909db712af0b64ebba2dfd72f96807adb) by [@GabeDuarteM](https://github.com/GabeDuarteM)
- Find blocky-ui.yml without BLOCKY\_UI\_CONFIG · [#607](https://github.com/GabeDuarteM/blocky-ui/pull/607) [`96270b5`](https://github.com/GabeDuarteM/blocky-ui/commit/96270b5d837e3cbd2f10b751830a95e58b163464) by [@GabeDuarteM](https://github.com/GabeDuarteM)
- Add an optional admin password · [#611](https://github.com/GabeDuarteM/blocky-ui/pull/611) [`e8733ee`](https://github.com/GabeDuarteM/blocky-ui/commit/e8733ee78077ccbedc17c69cddeb3fe9486acbca) by [@GabeDuarteM](https://github.com/GabeDuarteM)
- Publish standalone BlockyUI binaries for FreeBSD, Linux, macOS and Windows · [#601](https://github.com/GabeDuarteM/blocky-ui/pull/601) [`cc7c885`](https://github.com/GabeDuarteM/blocky-ui/commit/cc7c88582bab89328716f468dc6d22ebb434122f) by [@GabeDuarteM](https://github.com/GabeDuarteM)
- Update dependencies from the Renovate dashboard and Bun to 1.5.0 · [#608](https://github.com/GabeDuarteM/blocky-ui/pull/608) [`86b03d4`](https://github.com/GabeDuarteM/blocky-ui/commit/86b03d4d8188985b3575aa9f10ad14884f36c6c8) by [@GabeDuarteM](https://github.com/GabeDuarteM)

## 2.3.0

### Highlights

#### Blocky API headers from files

Blocky API headers in the YAML config can now be read from a file, so you don't have to keep tokens in plain text. Prefix the value with `file:` or `file://`, the same way as in log source targets:

````yaml
servers:
  nas:
    url: http://blocky:4000
    headers:
      Authorization: file:/run/secrets/blocky_token
````

The file should have the whole header value, like `Bearer your-token-here`. If a header value really needs to start with `file:`, add `!raw` in front of it so it's used as is.

#### IPv6 hosts for PostgreSQL and Timescale

PostgreSQL and Timescale log sources can now connect to an IPv6 address. Write the target as an object and put the address in `host`:

````yaml
logSources:
  postgres:
    type: postgresql
    target:
      host: "fd00::10"
      port: 5432
      username: blocky
      password: change-me
      database: blocky
````

### Other improvements

- The Query Tool now checks the domain before sending it to Blocky. Blank names, double dots like `example..com` and names that are too long for DNS show an error right away.

- The pagers under the query log and the top lists no longer disappear for a moment while the next page loads. They also stay in place when you change the page size, time range or filter.

- Fix the chart filter picking a suggestion from your previous search when you type and press Enter quickly, before the new suggestions show up.

- Queries logged slightly ahead of the dashboard's clock now show up in the most recent slot of the queries chart, instead of being left out. With CSV logs, Top Clients, Top Domains and the query type totals count them too.

- Searching for `%` or `_` on MySQL, PostgreSQL and SQLite now finds those exact characters. They used to act as wildcards, so `my_host` also matched `myxhost.example` and `%` matched every query. This applies to the query log search, the client filter and the chart's domain and client filters, which now behave the same as on CSV and VictoriaLogs.

- On VictoriaLogs, the `unknown` row in Top Clients and Top Domains now shows the right blocked count and percentage. That row groups queries that have no domain or client name.

- Fix the Query Tool sometimes losing the Retry button for your latest DNS query when two queries failed one right after the other.

- The dashboard now updates the blocking status as soon as a timed pause ends. It used to keep showing blocking as disabled for up to 30 more seconds.

- When a log source can't be read, the server log now says which source failed and why, like a refused connection or a wrong password.

  The dashboard only shows "Unable to read this log source.", so before this a misconfigured source left you with nothing to go on.

- With CSV logs, Top Clients, Top Domains, the query types and the queries chart could show rows from an old undated log file when all your dated log files were older than the selected time range. They now ignore that file, so they show the same queries as the query log.

- Searches and client filters now handle accented letters the same way on every log source. Each database used to do it differently, so for example SQLite didn't match `ä` with `Ä` and MySQL matched `a` with `ä`. Now case is ignored everywhere but accents are not, so `ä` finds `Ä`, but `a` doesn't find `ä`.

### Contributions

- Read Blocky API headers from files with file: references · [#532](https://github.com/GabeDuarteM/blocky-ui/pull/532) [`69306f8`](https://github.com/GabeDuarteM/blocky-ui/commit/69306f83c9b2cc02c29db07a1409b815701c4cf3) by [@GabeDuarteM](https://github.com/GabeDuarteM)
- Update dependencies from the Renovate dashboard · [#568](https://github.com/GabeDuarteM/blocky-ui/pull/568) [`acded06`](https://github.com/GabeDuarteM/blocky-ui/commit/acded063419d069966401f7d259488bbfc70d5db) by [@GabeDuarteM](https://github.com/GabeDuarteM)
- Fix four dashboard bugs and expand local Bombadil testing · [#575](https://github.com/GabeDuarteM/blocky-ui/pull/575) [`05107cd`](https://github.com/GabeDuarteM/blocky-ui/commit/05107cd2172b2345c73ae31e31c5f7befdc78923) by [@GabeDuarteM](https://github.com/GabeDuarteM)
- Keep pagers on screen while the next page loads · [#533](https://github.com/GabeDuarteM/blocky-ui/pull/533) [`d25e3df`](https://github.com/GabeDuarteM/blocky-ui/commit/d25e3df36a55100929536505a4e8aa0ffbf8861e) by [@GabeDuarteM](https://github.com/GabeDuarteM)
- Fix four dashboard bugs and expand local Bombadil testing · [#575](https://github.com/GabeDuarteM/blocky-ui/pull/575) [`f01244a`](https://github.com/GabeDuarteM/blocky-ui/commit/f01244a9fecf3ebff51a9e1f01234bcf8a5426bc) by [@GabeDuarteM](https://github.com/GabeDuarteM)
- Match literal chart filters and accented searches across SQL providers · [#563](https://github.com/GabeDuarteM/blocky-ui/pull/563) [`c00761c`](https://github.com/GabeDuarteM/blocky-ui/commit/c00761ca951eee1f7d90d735783835f4b1e963ea) by [@GabeDuarteM](https://github.com/GabeDuarteM)
- Match log searches and client filters literally on SQL providers · [#537](https://github.com/GabeDuarteM/blocky-ui/pull/537) [`e1972b8`](https://github.com/GabeDuarteM/blocky-ui/commit/e1972b80797a2dc0efe61e0b5fcffc11d69d74ca) by [@GabeDuarteM](https://github.com/GabeDuarteM)
- Match literal chart filters and accented searches across SQL providers · [#563](https://github.com/GabeDuarteM/blocky-ui/pull/563) [`2ac0df5`](https://github.com/GabeDuarteM/blocky-ui/commit/2ac0df5629c6eaaa061cf485f72d3a6950bab513) by [@GabeDuarteM](https://github.com/GabeDuarteM)
- Fix four dashboard bugs and expand local Bombadil testing · [#575](https://github.com/GabeDuarteM/blocky-ui/pull/575) [`371ca11`](https://github.com/GabeDuarteM/blocky-ui/commit/371ca110a9e9b9a4e9e4a4d942a8169040acddcd) by [@GabeDuarteM](https://github.com/GabeDuarteM)
- Fix four dashboard bugs and expand local Bombadil testing · [#575](https://github.com/GabeDuarteM/blocky-ui/pull/575) [`f55cc31`](https://github.com/GabeDuarteM/blocky-ui/commit/f55cc316476a208cafefb4143e615be7b54ac249) by [@GabeDuarteM](https://github.com/GabeDuarteM)
- Log why a log source failed on the server · [#536](https://github.com/GabeDuarteM/blocky-ui/pull/536) [`9a27770`](https://github.com/GabeDuarteM/blocky-ui/commit/9a27770ed8604809782ad40de6574cfdc4a5ca93) by [@GabeDuarteM](https://github.com/GabeDuarteM)
- Add oracles for CSV caching, merged pagination, rankings and statistics · [#572](https://github.com/GabeDuarteM/blocky-ui/pull/572) [`e9aa460`](https://github.com/GabeDuarteM/blocky-ui/commit/e9aa460e360f64c43843ad5ad462ec261ceb3152) by [@GabeDuarteM](https://github.com/GabeDuarteM)
- Match literal chart filters and accented searches across SQL providers · [#563](https://github.com/GabeDuarteM/blocky-ui/pull/563) [`2566aec`](https://github.com/GabeDuarteM/blocky-ui/commit/2566aec033b0903bbb90e7e710745c79b7101420) by [@GabeDuarteM](https://github.com/GabeDuarteM)

## 2.2.1

### Upgrade notes

#### PostgreSQL and Timescale read `PGSSLMODE`

BlockyUI now reads the `PGSSLMODE` environment variable when it connects to PostgreSQL or Timescale. It was ignored before, so check it if it is set in the BlockyUI container:

- `require` fails if your database does not have TLS enabled. Enable TLS on the database, or remove `PGSSLMODE`.
- `verify-ca` and `verify-full` check the database certificate against the Node.js default trust store, and don't read `PGSSLROOTCERT` or `~/.postgresql/root.crt`. If your database uses a private certificate authority, add `sslrootcert=/path/to/ca.pem` to the connection URL, or set `ssl.ca: file:/path/to/ca.pem` under `logSources.<id>.target.options` when the target is written as an object.

An `ssl` option or an `sslmode` in the connection URL still takes priority over `PGSSLMODE`.

### Improvements

- Update dependencies

  Includes security fixes in Next.js.

### Contributions

- Update dependencies from the Renovate dashboard · [#526](https://github.com/GabeDuarteM/blocky-ui/pull/526) [`ff3241b`](https://github.com/GabeDuarteM/blocky-ui/commit/ff3241bc64eea1b65b66da6e9bf399605945c4d3) by [@GabeDuarteM](https://github.com/GabeDuarteM)

## 2.2.0

### Highlights

#### More flexible query log searches

Find domains containing text anywhere in their name, such as `ads`, or select a domain from the suggestions for an exact match.

Keyboard navigation, editing an applied filter, and clearing the search now work consistently.

![Search suggestions offer domains containing the entered text or an exact domain match](https://github.com/user-attachments/assets/63a6625d-971d-46b8-a3ed-73ecd111b633)

![Query logs filtered to domain names containing ads](https://github.com/user-attachments/assets/8f3e9d23-190b-4127-99e6-51570b40b39c)

#### Separate database settings and file references

MySQL, PostgreSQL, and Timescale log sources now accept connection settings as an object. You can keep credentials separate from the connection URL and load credentials and TLS certificates from mounted files. Existing connection URLs still work.

##### URL or structured configuration

For example, this MySQL URL includes two driver options in its query string:

````yaml
logSources:
  home:
    type: mysql
    target: mysql://blocky:change-me@mariadb:3306/blocky?connectionLimit=5&connectTimeout=30000
````

The same connection can now be written as:

````yaml
logSources:
  home:
    type: mysql
    target:
      host: mariadb
      port: 3306
      username: blocky
      password: change-me
      database: blocky
      options:
        connectionLimit: 5
        connectTimeout: 30000
````

`options` passes settings directly to the database driver, using its native option names and value types. Explicit connection fields take priority over options. Port and options are optional.

##### Read the password from a secret file

Combined with the settings above, you can now also read the password from a file by configuring it with:

````yaml
password: file:/run/secrets/db_password
````

The file should contain only the password. Mount it into the BlockyUI container at that path. This lets you reuse the same password file wherever it's needed, including your database.

Whether you write the password in the structured configuration or read it from a file, characters such as `@` and `#` do not need URL encoding.

##### File references in connection settings

Use `file:` or `file://` to read a complete target, host, username, password, database, or strings inside driver options from files, including strings in arrays.

For example, inside a database target:

````yaml
options:
  ssl:
    ca: file:/run/secrets/db_ca.pem
    cert: file:/run/secrets/db_cert.pem
    key: file:/run/secrets/db_key.pem
````

Use `!raw` when a string should reach the database driver unchanged, such as a SQLite file URI:

````yaml
logSources:
  home:
    type: sqlite
    target: !raw "file:/logs/blocky.db?mode=ro"
````

#### CSV history across daily log rotation

Previously, CSV and csv-client only showed the latest day's logs. Query logs and charts reset at midnight, and the 7-day and 30-day views could not show older activity. They now include the full history, including previous days as long as those log files are still available.

We also improved CSV performance on the first load, before any results are cached. Later requests can reuse results from files that haven't changed, reducing repeat reads.

#### Mobile query logs and consistent dashboard controls

The dashboard is easier to read and use on smaller screens, with a compact query-log layout and more consistent controls throughout.

##### Mobile query logs

- Show the domain and client in two-line rows, with the reason badge and time alongside them.
- Expand a row inline to see its record type, duration, reason details, server when applicable, and full timestamp. Long domain and client names remain available in the expanded view.

##### Pagination

- Use the same grouped pagination controls in Query Logs, Top Clients, and Top Domains.
- Show `1 / …` while the total page count is loading, keeping the controls steady as the count arrives.
- Give mobile controls larger touch targets and keep the rows-per-page selector readable at every size.

##### Dashboard controls

- Align the sizing and appearance of fields, filters, buttons, and status badges across the dashboard.

![Mobile query logs with two demo results, inline details, and single-page pagination](https://github.com/user-attachments/assets/44d76e0b-4ee7-4306-abb8-67b2c19919ac)

### Contributions

- Improve query log search with exact and contains filters · [#481](https://github.com/GabeDuarteM/blocky-ui/pull/481) [`2754e25`](https://github.com/GabeDuarteM/blocky-ui/commit/2754e254b5b583648f013a99e81338f92bbf260a) by [@GabeDuarteM](https://github.com/GabeDuarteM)
- Support structured database targets and password files · [#464](https://github.com/GabeDuarteM/blocky-ui/pull/464) [`0c7a677`](https://github.com/GabeDuarteM/blocky-ui/commit/0c7a6778a38ebfd6bdb8c57a6094c71e6258187b) by [@GabeDuarteM](https://github.com/GabeDuarteM)
- Keep CSV query history across days · [#487](https://github.com/GabeDuarteM/blocky-ui/pull/487) [`966ac28`](https://github.com/GabeDuarteM/blocky-ui/commit/966ac28c24e261188c5525fffe1883d24f609ff6) by [@GabeDuarteM](https://github.com/GabeDuarteM)
- Improve mobile query logs and unify dashboard controls · [#482](https://github.com/GabeDuarteM/blocky-ui/pull/482) [`26d3078`](https://github.com/GabeDuarteM/blocky-ui/commit/26d3078978463cc699445f438aeb6f1e1548c3f3) by [@GabeDuarteM](https://github.com/GabeDuarteM)

## 2.1.1

### Improvements

- Fix speed regression in PostgreSQL query log loading introduced in v2.1.0, especially on large databases.

### Contributions

- fix: use existing postgres index for query logs · [#457](https://github.com/GabeDuarteM/blocky-ui/pull/457) [`43c9146`](https://github.com/GabeDuarteM/blocky-ui/commit/43c9146d1afdf0aad4ddd89a2cb75711b646517b) by [@aclerici38](https://github.com/aclerici38)

## 2.1.0

### Minor Changes

- [#423](https://github.com/GabeDuarteM/blocky-ui/pull/423) [`94f553b`](https://github.com/GabeDuarteM/blocky-ui/commit/94f553b96e65ce3ff5686cfd174863a35962998c) Thanks [@GabeDuarteM](https://github.com/GabeDuarteM)! - Manage multiple Blocky servers from one dashboard, with combined statistics and query logs, and independent action targets.

  #### Dashboard and actions
  - Adds a picker to choose which servers contribute to the overview cards, history charts, Top Lists, and query logs.
  - Enable, pause, or disable blocking across selected servers, and run cache clearing or list reloads against independent targets.
  - Show combined statistics across selected servers, accounting for each server’s query volume.
  - Run a DNS query against several servers and inspect separate, labelled result cards.
  - Show when a server is unresponsive in a shared diagnostics panel.

  ![Multi-server dashboard and server selection](https://github.com/user-attachments/assets/805ab97c-0fe0-45c3-80fa-f4d6ac1a1036)

  ![DNS query results from multiple servers](https://github.com/user-attachments/assets/d14b6b66-349f-4326-a45e-7320cb3729e5)

  #### Combined query history

  With multiple query logging configured, query logs merge into one chronological, paginated list with server attribution, filtering, and auto-refresh. Charts, domain/client rankings, and filter suggestions use the same server selection configured on the top-level "View" select.

  #### Query performance and reliability

  We improved performance throughout various different areas. Query logs appear sooner when opening the table, searching domains, filtering clients, and navigating older pages. Top Lists page changes also reuse recent results.

  Benchmarked through the MySQL provider with ~3 million real query-log entries per server. The three-server setup uses independent database copies, ~10 million entries combined:

  | Operation                                      | Before, 1 server | After, 1 server | After, 3 servers | % Less time, 1 server |
  | ---------------------------------------------- | ---------------: | --------------: | ---------------: | --------------------: |
  | Load the first page of log rows                |          ~700 ms |           ~2 ms |          ~2.5 ms |                 99.7% |
  | Load log rows after a domain search            |           ~2.5 s |          ~13 ms |           ~11 ms |                 99.5% |
  | Load log rows filtered by client               |          ~850 ms |           ~7 ms |            ~7 ms |                 99.2% |
  | Load log rows one million entries into history |             ~2 s |         ~130 ms |          ~146 ms |                   93% |
  | Load Top Domains, 30 days                      |            ~13 s |          ~8.5 s |           ~8.8 s |                   37% |
  | Load Top Clients, 30 days                      |             ~7 s |         ~2.93 s |           ~3.5 s |                   60% |

  Median server-side times from five runs, using MariaDB with empty application caches and all databases on the same host. Results may vary by provider and dataset.

  Also fixes inconsistent log timestamps and ordering, missing or misaligned chart data, CSV entries containing tabs or line breaks, and searches containing special characters in VictoriaLogs.

  ### Deprecation notice: environment-variable configuration

  Due to the more complex nature of multiple servers configuration, YAML now replaces environment variables for configuring BlockyUI, for both single-server and multi-server setups. `BLOCKY_API_URL`, `BLOCKY_REQUEST_HEADERS`, `QUERY_LOG_*`, `INSTANCE_NAME` and `DEMO_MODE` are deprecated.

  Existing environment-variable configurations still work in this release when no YAML file is configured, but support will be removed in a next major release.

  Move your settings to a YAML file using [blocky-ui.example.yml](https://github.com/GabeDuarteM/blocky-ui/blob/main/blocky-ui.example.yml) as reference, then point the `BLOCKY_UI_CONFIG` environment variable to it:

  ```sh
  BLOCKY_UI_CONFIG=/config/blocky-ui.yml
  ```

- [#440](https://github.com/GabeDuarteM/blocky-ui/pull/440) [`43f2de9`](https://github.com/GabeDuarteM/blocky-ui/commit/43f2de9ea0c4449e38a32e3acfd700232042a5cf) Thanks [@GabeDuarteM](https://github.com/GabeDuarteM)! - Support reading query log targets from secret files in YAML configuration. Use a `file:` or `file://` prefix instead of writing the target inline:

  ```yaml
  logSources:
    home:
      type: mysql
      target: file:/run/secrets/query_log_target
  ```

  The file contains the complete target value, such as a database connection URL.

- [#456](https://github.com/GabeDuarteM/blocky-ui/pull/456) [`7e652bc`](https://github.com/GabeDuarteM/blocky-ui/commit/7e652bc71d3a6103bdb424d1801af40388e5e723) Thanks [@GabeDuarteM](https://github.com/GabeDuarteM)! - Show a 24-hour traffic chart for setups without query logs, using hourly total and blocked queries from Blocky's statistics API.

  Enable [statistics](https://0xerr0r.github.io/blocky/latest/configuration/#statistics) in Blocky to use it. The history resets when Blocky restarts. Query logs still provide longer history and filtering.

### Patch Changes

- [#455](https://github.com/GabeDuarteM/blocky-ui/pull/455) [`a2a565f`](https://github.com/GabeDuarteM/blocky-ui/commit/a2a565fe2e044129c740d385e1cc0e424dc9ce04) Thanks [@GabeDuarteM](https://github.com/GabeDuarteM)! - Recognize `REBIND` responses in query logs, with a response filter, a red badge, and a tooltip explaining DNS rebinding protection.

## 2.0.0

### Major Changes

- [#390](https://github.com/GabeDuarteM/blocky-ui/pull/390) [`4c38f85`](https://github.com/GabeDuarteM/blocky-ui/commit/4c38f8502bb74fdf34f6b57446626b1aba7b29c7) Thanks [@GabeDuarteM](https://github.com/GabeDuarteM)! - Replace Prometheus-backed overview statistics with Blocky's statistics API, add rolling 24-hour top lists for installations without query logging, and remove deprecated configuration.

  #### Blocky statistics

  BlockyUI now reads various statistics from Blocky's `/api/stats` endpoint, instead of requiring a prometheus integration and reading from it. Query logging remains optional and continues to provide longer time ranges, filtering, pagination, and detailed query logs when configured.

  Without query logging, the statistics API provides rolling 24-hour Top Domains with All and Blocked views, plus Top Clients.

  Overview total queries, outcomes, cache hit rate, and average response time now use Blocky's rolling 24-hour statistics.

  ![Statistics overview](https://i.imgur.com/SYJvGfe.png)

  #### Breaking changes

  ##### Statistics configuration

  BlockyUI no longer queries Prometheus for dashboard statistics, and the `PROMETHEUS_PATH` environment variable has been removed. Installations that only expose Prometheus metrics, run a Blocky version older than v0.33.0, or do not enable Blocky's statistics API will no longer display the Overview cards or fallback Top Lists.

  To migrate, upgrade to Blocky v0.33.0 or newer and enable statistics:

  ```yaml
  statistics:
    enable: true
  ```

  ##### Query log configuration

  `DATABASE_URL` has been deprecated since v1.2.0 and is now no longer accepted. Configure the query log provider explicitly:

  ```env
  QUERY_LOG_TYPE=mysql
  QUERY_LOG_TARGET=mysql://username:password@localhost:3306/blocky_query_log
  ```

### Minor Changes

- [#390](https://github.com/GabeDuarteM/blocky-ui/pull/390) [`4c38f85`](https://github.com/GabeDuarteM/blocky-ui/commit/4c38f8502bb74fdf34f6b57446626b1aba7b29c7) Thanks [@GabeDuarteM](https://github.com/GabeDuarteM)! - Improved dashboard usability with independent Top Lists timeframes, redesigned Query Tool results, and selectable log domains.

  #### Query Tool results

  Query Tool results got a complete redesign and now separates the query outcome from the returned DNS answers in a clearer layout.

  ![Blocked Query Tool results](https://i.imgur.com/pQgqE33.png)

  ![Cached Query Tool results](https://i.imgur.com/YkXbmHC.png)

  #### Top Lists controls

  Previously, the Top Lists used to share the time-frame options with the Queries over time chart, which could be confusing in some cases. Now they have their own time-frame selector on the top right, so they can be explored completely independently.

  ![Top Lists controls](https://i.imgur.com/FH2eSYp.png)

  #### Query log usability

  Domains in the query log can now be selected like normal text. Full-domain tooltips only appear when the displayed value is truncated. Also, on the page switcher large page counts now use grouped digits for easier reading.

### Patch Changes

- [#383](https://github.com/GabeDuarteM/blocky-ui/pull/383) [`194e8c7`](https://github.com/GabeDuarteM/blocky-ui/commit/194e8c7761fdd3eb0a5957b5910fa58eee8c0454) Thanks [@GabeDuarteM](https://github.com/GabeDuarteM)! - Clarify the Blocking Status card to show that its controls enable or disable query blocking without stopping the DNS server. Fixes [#353](https://github.com/GabeDuarteM/blocky-ui/issues/353)

- [#390](https://github.com/GabeDuarteM/blocky-ui/pull/390) [`4c38f85`](https://github.com/GabeDuarteM/blocky-ui/commit/4c38f8502bb74fdf34f6b57446626b1aba7b29c7) Thanks [@GabeDuarteM](https://github.com/GabeDuarteM)! - Fixes the seven-day Queries over time hover points so they properly follow the active time bucket on mouse movements.

## 1.9.1

### Patch Changes

- [#350](https://github.com/GabeDuarteM/blocky-ui/pull/350) [`ab567c0`](https://github.com/GabeDuarteM/blocky-ui/commit/ab567c0af99b787bfe5bb59a5ee777b99c497d54) Thanks [@GabeDuarteM](https://github.com/GabeDuarteM)! - Fix SQLite query log support in armv6 and armv7 Docker images.

  The Docker build now compiles the `better-sqlite3` native addon for each target runtime platform before copying it into the final image, so SQLite query logs work on 32-bit ARM images.

- [#347](https://github.com/GabeDuarteM/blocky-ui/pull/347) [`7f567dd`](https://github.com/GabeDuarteM/blocky-ui/commit/7f567dd9669db4d091aaeb170b58137876f2ffa6) Thanks [@GabeDuarteM](https://github.com/GabeDuarteM)! - Fix SQLite query log support in Docker images. Fixes [#342](https://github.com/GabeDuarteM/blocky-ui/issues/342)

  The Docker build now installs dependencies in a Node-based builder so the `better-sqlite3` native module matches the Node runtime used by the production image.

## 1.9.0

### Minor Changes

- [#327](https://github.com/GabeDuarteM/blocky-ui/pull/327) [`560baa3`](https://github.com/GabeDuarteM/blocky-ui/commit/560baa3f955718b633ec3482d2a6a40cc5ff9b6a) Thanks [@GabeDuarteM](https://github.com/GabeDuarteM)! - Add full support for Blocky's new SQLite query log target.

  #### Configuration

  Set `QUERY_LOG_TYPE` to `sqlite` and `QUERY_LOG_TARGET` to the SQLite database file path used by Blocky's `queryLog.target`:

  ```env
  QUERY_LOG_TYPE=sqlite
  QUERY_LOG_TARGET=/path/to/blocky/query-log.db
  ```

## 1.8.1

### Patch Changes

- [#300](https://github.com/GabeDuarteM/blocky-ui/pull/300) [`2f2dbc7`](https://github.com/GabeDuarteM/blocky-ui/commit/2f2dbc7242563ca1162e69758ea9fe8d5e07f4d0) Thanks [@GabeDuarteM](https://github.com/GabeDuarteM)! - Improve dashboard layout on narrow screens.

  Dashboard controls now stack more cleanly on mobile, giving the queries-over-time controls, top list filters, and query log filters enough room on narrow screens.

## 1.8.0

### Minor Changes

- [#277](https://github.com/GabeDuarteM/blocky-ui/pull/277) [`b3db3c2`](https://github.com/GabeDuarteM/blocky-ui/commit/b3db3c271d8daa4dad43c7345db8bb341fc9d684) Thanks [@bellorr](https://github.com/bellorr)! - Add VictoriaLogs query log support

  #### Configuration

  Set `QUERY_LOG_TYPE` to `console`, `QUERY_LOG_CONSOLE_PROVIDER` to `victorialogs`, and `QUERY_LOG_TARGET` to a VictoriaLogs base URL:

  ```env
  QUERY_LOG_TYPE=console
  QUERY_LOG_CONSOLE_PROVIDER=victorialogs
  QUERY_LOG_TARGET=http://victoria-logs-host:9428
  ```

### Patch Changes

- [#293](https://github.com/GabeDuarteM/blocky-ui/pull/293) [`6dcb276`](https://github.com/GabeDuarteM/blocky-ui/commit/6dcb276f91460ce64afdddc3f58eb506295bb2bf) Thanks [@GabeDuarteM](https://github.com/GabeDuarteM)! - Keep dashboard data visible during background refreshes.

  Automatic query refreshes no longer replace query logs, top lists, or the queries-over-time chart with full loading states. Loading placeholders are now reserved for initial loads and uncached page or filter changes, and the queries-over-time chart uses an improved chart-shaped loading state.

  ![Queries over time loading state](https://i.imgur.com/hzrRhvI.png)

## 1.7.0

### Minor Changes

- [#272](https://github.com/GabeDuarteM/blocky-ui/pull/272) [`2786fc8`](https://github.com/GabeDuarteM/blocky-ui/commit/2786fc837c004a1a969212662873b57a481cba1e) Thanks [@mlhynfield](https://github.com/mlhynfield)! - Add optional BLOCKY_REQUEST_HEADERS environment variable supporting multiple custom request headers as a JSON object

### Patch Changes

- [#285](https://github.com/GabeDuarteM/blocky-ui/pull/285) [`2094933`](https://github.com/GabeDuarteM/blocky-ui/commit/2094933c1b4ec02df2548a580572092eac4b4ba3) Thanks [@GabeDuarteM](https://github.com/GabeDuarteM)! - Dramatically improve MySQL-backed dashboard performance on large query log tables

  Statistics queries that could take tens of seconds now complete in sub-second time in typical cases. This makes the initial dashboard load, top domains, top clients, queries-over-time, and adjacent page prefetches much faster when using `QUERY_LOG_TYPE=mysql`.

  #### Before and After

  Measured locally against a large MySQL query log table:

  | Query                       | Before |  After |
  | --------------------------- | -----: | -----: |
  | Top Clients                 |   ~60s | ~500ms |
  | Top Domains                 |   ~20s | ~650ms |
  | Queries Over Time           |    ~6s | ~400ms |
  | Overview                    |    ~5s | ~500ms |
  | Initial dashboard data load |   ~70s |    ~1s |

## 1.6.1

### Patch Changes

- [#260](https://github.com/GabeDuarteM/blocky-ui/pull/260) [`7ad8467`](https://github.com/GabeDuarteM/blocky-ui/commit/7ad846766fc56567eed2aa9ce907fa4274b58375) Thanks [@GabeDuarteM](https://github.com/GabeDuarteM)! - Fix layout overflow on mobile when domain or client names are long

  Long domain names in the Top Domains and Top Clients lists no longer push the layout wider than the screen on mobile devices. Names are now properly truncated with an ellipsis.

## 1.6.0

### Minor Changes

- [#242](https://github.com/GabeDuarteM/blocky-ui/pull/242) [`d2b3960`](https://github.com/GabeDuarteM/blocky-ui/commit/d2b39600f7adeef0ea3e902764b62b74b2d0e67a) Thanks [@aclerici38](https://github.com/aclerici38)! - Add PostgreSQL and TimescaleDB query log support

  #### Configuration

  Set `QUERY_LOG_TYPE` to `postgresql` or `timescale` and `QUERY_LOG_TARGET` to a PostgreSQL connection URI:

  ```env
  QUERY_LOG_TYPE=postgresql
  QUERY_LOG_TARGET=postgresql://username:password@localhost:5432/blocky_query_log
  ```

## 1.5.0

### Minor Changes

- [#211](https://github.com/GabeDuarteM/blocky-ui/pull/211) [`86d08e4`](https://github.com/GabeDuarteM/blocky-ui/commit/86d08e4f4470ab2cd1765397eea84bee70e76b46) Thanks [@GabeDuarteM](https://github.com/GabeDuarteM)! - Improve query logs with new filters, auto-refresh, and better duration display

  #### New Filters and Auto-Refresh

  You can now filter query logs by DNS record type (A, AAAA, CNAME, MX, etc.) and by all Blocky response types. A new auto-refresh toggle lets you enable or disable automatic refresh every 30 seconds.

  ![Query logs filters and auto-refresh toggle](https://i.imgur.com/dh4cUQR.png)

  #### Duration Column

  The Duration column now better indicates when no external DNS lookup was needed:
  - **Dash (—)**: Locally-resolved responses with 0ms duration (cached, blocked, hosts file, etc.)
  - **0ms**: Externally-resolved responses that returned instantly (e.g., due to upstream caching)
  - **Xms**: Normal duration for any response that took measurable time

  ![Duration column showing dash for cached entries](https://i.imgur.com/ILTIDb6.png)

- [#211](https://github.com/GabeDuarteM/blocky-ui/pull/211) [`86d08e4`](https://github.com/GabeDuarteM/blocky-ui/commit/86d08e4f4470ab2cd1765397eea84bee70e76b46) Thanks [@GabeDuarteM](https://github.com/GabeDuarteM)! - Add optional instance name in browser tab title

  #### Custom instance name

  When running multiple BlockyUI instances, you can now set an `INSTANCE_NAME` environment variable to display a custom name in the browser tab title (e.g., "BlockyUI @ blocky-vm2").

  To enable, add the environment variable to your configuration:

  ```sh
  INSTANCE_NAME=blocky-vm2
  ```

### Patch Changes

- [#211](https://github.com/GabeDuarteM/blocky-ui/pull/211) [`86d08e4`](https://github.com/GabeDuarteM/blocky-ui/commit/86d08e4f4470ab2cd1765397eea84bee70e76b46) Thanks [@GabeDuarteM](https://github.com/GabeDuarteM)! - Fix CSV log provider errors not showing in the UI

  CSV log provider errors (such as permission issues or missing directories) now display in the UI instead of failing silently with an empty table.

## 1.4.0

### Minor Changes

- aa37165: Add client filtering for query logs and support for CSV per-client log format

  #### Filter Query Logs by Client

  You can now filter query logs by client name in addition to domain. The search box shows suggestions for both domains and clients with their query counts.

  ![Filter by domain or client](https://i.imgur.com/pArfERS.png)

  #### CSV Per-Client Log Format Support

  Added support for Blocky's `csv-client` logging format, which stores logs in separate files per client.

  To enable, set in your environment:

  ```bash
  QUERY_LOG_TYPE=csv-client
  QUERY_LOG_TARGET=/path/to/blocky/logs/folder/
  ```

### Patch Changes

- e4b8349: Docker images are now published to **GitHub Container Registry** (GHCR)

  #### New Registry

  Blocky UI Docker images are now available on GitHub Container Registry at `ghcr.io/gabeduartem/blocky-ui`.

  Update your `docker-compose.yml` to use the new registry:

  ```yaml
  services:
    blocky-ui:
      image: ghcr.io/gabeduartem/blocky-ui:latest
  ```

  Or if using `docker run`:

  ```bash
  docker run -d ghcr.io/gabeduartem/blocky-ui:latest
  ```

  #### Docker Hub Deprecation Notice

  The existing Docker Hub image (`gabrielduartem/blocky-ui`) will continue to receive updates for the time being, but **may be discontinued in the future**. We recommend updating your configuration to use the GHCR image to avoid disruption.

## 1.3.0

### Minor Changes

- d0fe909: **Statistics Section**

  A new statistics section providing insights into your DNS queries and blocking activity.

  #### Features
  - **Overview Cards** - Total queries, blocked requests, cache hit rate, and listed domains

  _Requires [Prometheus](https://0xerr0r.github.io/blocky/latest/configuration/#prometheus) configured on Blocky_

  ![Overview Cards](https://i.imgur.com/Sf2T5Kl.png)
  - **Queries Over Time Chart** - Interactive chart with selectable time ranges (1h, 24h, 7d, 30d)
  - **Top Domains Table** - Most queried domains with filter for blocked only
  - **Top Clients Table** - Devices with the most DNS queries

  _Requires [query logging](https://0xerr0r.github.io/blocky/latest/configuration/#query-logging) (MySQL or CSV)_

  ![Statistics Dashboard](https://i.imgur.com/NtAdFhc.png)

  ### Configuration

  Metrics are fetched from `$BLOCKY_API_URL/metrics` by default.

  ```yaml
  environment:
    - PROMETHEUS_PATH=/custom-path # Optional, defaults to /metrics
    - QUERY_LOG_TYPE=mysql # or csv
    - QUERY_LOG_TARGET=mysql://user:pass@host:3306/database
  ```

## 1.2.0

### Minor Changes

- 218624b: feat: Add support for Query Logs of type "CSV"

  ### DEPRECATION NOTICE

  To better align with the configuration schema from blocky, the `DATABASE_URL` environment variable is now deprecated and replaced by `QUERY_LOG_TYPE` and `QUERY_LOG_TARGET`.
  While `DATABASE_URL` still works in this version, it will be removed in a future release.

  Replace it with:

  ```sh
  QUERY_LOG_TYPE=mysql
  QUERY_LOG_TARGET=mysql://your-database
  ```

### Patch Changes

- 190dd16: Update dependencies

## 1.1.6

### Patch Changes

- 1b3fd87: Fix React Server Components CVE

## 1.1.5

### Patch Changes

- ca002bc: Bump packages to cover CVEs

## 1.1.4

### Patch Changes

- 179e82f: fix a bug where some results were not shown on query logs

## 1.1.3

### Patch Changes

- c4763fe: Improve docs and validation for the DATABASE_URL env variable

## 1.1.2

### Patch Changes

- a4927a3: Remove unecessary url validation on the database env variable

## 1.1.1

### Patch Changes

- ca4d28f: Fix a bug where the docker builds would never show the new query logs table, even when configured to be shown

## 1.1.0

### Minor Changes

- bd05417: Add a Query Log search/filter when you have it [configured on blocky](https://0xerr0r.github.io/blocky/latest/configuration/#query-logging) and have the DATABASE_URL ENV variable filled (check the README for full instructions)

## 1.0.4

### Patch Changes

- 703b0ef: fix(deps): bump dependencies

## 1.0.3

### Patch Changes

- cc2fe44: chore: Automate docker image releases
