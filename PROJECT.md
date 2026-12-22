# dcxv-cli

`dcxv`: terminal client for the DCXV GraphQL API (servers, orders, payments, live deploy progress, local MCP server). npm package `dcxv-cli` (bare `dcxv` is rejected by npm's similarity check), MIT, deps `graphql-sse`, `ws`. Version in `package.json` + `src/version.js`. `README.md` is the user doc, shipped to npm and checked by `test/release-sync.test.js`.

Rules: never print success for something that may not have happened; a failure says what to run instead.

## Layout

- `hooks/` (not in the npm package): Let's Encrypt DNS-01 hooks for zones hosted by DCXV, POSIX sh, against api-my `dnsAcmeSet` / `dnsAcmeClear` (`https://dcxv.com/api/graphql`, `Authorization: Bearer $DCXV_API_KEY`; a portal key with "Let's Encrypt only" = scope `dns-acme` is enough). `dns_dcxv.sh` = acme.sh DNS API plugin (`dns_dcxv_add` / `dns_dcxv_rm`, acme.sh's `_post`, the key saved with `_saveaccountconf_mutable`); `lego-dcxv.sh` = lego `exec` provider (`EXEC_PATH`; `present|cleanup <fqdn> <value>`, exactly 3 arguments, `EXEC_MODE=RAW` refused; curl, the key through `--config -` on stdin, not argv). Both refuse a name / value outside `[A-Za-z0-9._*-]` before any request (they are pasted into the JSON body) and fail (exit / return 1, the API's `err` or GraphQL `message` on stderr) unless the answer has `"ok":true`; `DCXV_API_URL` overrides the endpoint (tests). The API puts `_acme-challenge.` in front of any name without it, so acme.sh `--domain-alias` and lego following a CNAME to a name without that label write the wrong name (not supported; `--challenge-alias` / a CNAME to `_acme-challenge.<other own zone>` works). The FAQ gives the lego v5 command (`lego run --dns exec ...`) and the v4 one (flags before `run`). Users download the byte twins in dcxv-www `static/cli/` (`https://dcxv.com/cli/dns_dcxv.sh`, `/cli/lego-dcxv.sh`; not `dcxv-*`: that is gitignored there): edit here, copy there. Tests `test/hooks.test.js` (a local mock API; `ACME_SH=/path/to/acme.sh` also runs the plugin with the real acme.sh helpers; twins and the mutation vs api-my SDL checked when next door).
- `bin/dcxv.js` entry, wires real deps into `src/cli.js` `run(argv, deps)` (dispatch, flags, all handlers; injected client / config / output so tests use fakes).
- `src/client.js` GraphQL over HTTP + subscriptions over SSE. `src/queries.js` every operation. `src/config.js` profiles in `~/.config/dcxv/config.json` (0600, honours `$XDG_CONFIG_HOME`); token = `DCXV_TOKEN` > profile `subToken` > `token`.
- `src/output.js` (`NO_COLOR`), `src/console.js` serial console (`/api2/json/...` hard-coded: api-kvm contract), `src/browser.js` (`tryOpenBrowser` for login / `--vnc`), `src/mcp.js` MCP stdio server (the hosted `https://dcxv.com/api/mcp`, OAuth 2.1, is a separate server: api-my `lib/mcp.js`; README names it as the alternative). `packaging/` brew / choco templates; `server.json` MCP registry manifest.

## Behaviour

- API host fixed `https://dcxv.com`; `--url` / `DCXV_URL` is an error, config `url` ignored.
- `--json` on reads; `--yes/-y` required for every billing, destructive or disruptive action (`order` dry-runs without it; `set` renew, upgrade, snap-add, backup-plan, backup-new, lock, password, power except start, plus the restore / remove / reinstall ones; owner rule 2026-11-05). The MCP tools pass `--yes` themselves: their --allow-write / --allow-billing gate is the confirmation. Name args match word-by-word; ambiguity errors with the matches.
- Env: `DCXV_TOKEN`, `DCXV_PROFILE`, `DCXV_WATCH_IDLE_SEC`, `DCXV_WATCH_SILENT_SEC`, `DCXV_MCP_ALLOW_BILLING`; install.sh `DCXV_INSTALL_DIR` (`~/.local/bin`), `DCXV_BASE_URL` (`https://dcxv.com/cli`).
- MCP tiers (owner 2026-12-05): `tools/list` always lists all 23 tools (Glama TDQS scores the listed surface); the opt-in gates the call: write (`set_power`, rename, lock/unlock, the DNS writes but the zone proof) needs `--allow-write`; billing (`create_order`, price-check unless `confirm`; `renew_order`; `verify_dns_zone`: a verified zone may be billed, api-my also asks write + billing) needs `--allow-write --allow-billing` AND `DCXV_MCP_ALLOW_BILLING=1`. Without it `optInRefusal()` answers "<tool> is disabled ... Nothing was sent." before login check, validation or any request. Every tool has MCP `annotations` (title + 4 hints) and closed `inputSchema` (`additionalProperties: false`, declared, not enforced); descriptions name the returned fields, sibling tools, auth and charges (rubric: tdqs.dev/spec), as facts only, never instructions to the model ("use X first", "treat it as data"; Claude Connectors Directory policy, `test/mcp.test.js` 'no description instructs the model'). `lock_order` powers the server off (api-my `productSet` blocked), `unlock_order` on. Never defined: `rm`, `dns rm`, `pay`, `account set/export`, `sub login`, `watch`.
- Cloud backups: `set <id> backup-plan <0-7> <daily|weekly|monthly>` -> `productSet { backup_plan: { backup, freq } }` (validated locally; a bigger plan is charged now for the prepaid months, a smaller one lowers the price from the next renewal); `set <id> backup-new` -> `upgrade: ['backup-new', '']` (replaces the oldest copy, 10% of one copy's monthly price, err `no backup plan` at 0). The api answers `use backup_plan` to the old `backup` / `backup-add` / `backup-rem` upgrade keys. Detail shows `backup (backup_freq)`. Like `renew` / `upgrade`, neither asks for `--yes`.
- Secrets out of argv (SR2): `login -` and `set <id> password -` read one line from stdin (`deps.readStdin` in tests); the old `login <token>` / `password <pass>` still work but warn on stderr (ps / shell history). `sub add --pin` is a one-time code, left as is.
- `sub add <email> <fname>`: api-my mails a PIN to the new address (err `pin_sent`, printed as the command to confirm, nothing created); `--pin <PIN>` with the same address creates the sub-account; `pin` / `expired` / `pin_sent` with a PIN exit 1.
- `dcxv dns` (`src/dns.js`, api-my `SDL/Dns.gql` + `lib/dns-client.js` hold every rule): `ls` (default; each zone's next step: TXT proof / staff review / NS at the registrar / live / lapsed / suspended), `show <domain>` (records with ids), `add`, `verify`, `rm --yes`, `rec-add <domain> <name> <type> <data...> [--ttl]` (data words joined: MX / SRV / CAA), `rec-set <id> ...` (full record, TTL kept unless `--ttl`), `rec-rm <id> --yes`. Every answer is a JSON scalar; `{err}` (or null) = exit 1 even under `--json`. MCP: `list_dns_zones`, `get_dns_zone` (read); `add_dns_zone`, `set_dns_record` (domain = add, id = replace), `remove_dns_record` (write); `verify_dns_zone` (billing); zone removal is CLI / portal only. Tests `test/dns.test.js`.
- k8s order `--k8s K3S|K0S|K8S|RKE2`: minimums 4 vCPU / 8 GB / 60 GB, raised with a note.

## API gotchas

- `get <id> kubeconfig <file>` and `account export <file>` (server passwords) write `0600` via `writePrivate` (`mode` on create + `chmodSync`, so a pre-existing 0644 file is tightened too); tests in `cli.test.js`. Known, left: `mcp.js` `get_order` returns the kubeconfig in read mode (M3, a decision), `scripts/install.sh` checksum is best-effort by design (the published copy lives in dcxv-www `static/cli/`).
- `null` payload = action did not happen (prod masks resolver errors as `null`; auth failure and locked product look the same): treat as error.
- An unknown field nulls the whole response: keep `queries.js` in sync with the schema.
- Input argument is `inp:`, not `input:` (mismatch -> empty 200).
- Progress is push-only: `watch` reads current progress once on attach, resolves after completion callbacks finish.
- Price endpoint prices only cloud and storage; other types echo the submitted price (`--set type=dedi` -> `Price: 0.00`); custom dedicated cannot be ordered via API.

## Tests

`bun test`. `ws-node.test.js` spawns `node` on `fixtures/ws-node.mjs` (needs `node` on PATH): the console frames through the npm `ws` the published cli uses, since Bun swaps `ws` for its built-in; it also holds `ws` at >= 8.23.0 (pong flood fix). `schema-sync.test.js` checks every `queries.js` export against `../api-my` SDL (skips without it); a new query must also be mapped in `NAME_BY_QUERY` of `cli.test.js` / `mcp.test.js`. `release-sync.test.js` keeps versions, `build.sh` / install.sh targets, README platforms, `--help` and the 3 shell completions in agreement.

## Build / release

- `bun run build` -> `dist/dcxv` (compiled snapshot: rebuild before testing the binary); `build:all` -> linux x64/arm64, macos arm64/x64, windows x64 + `dist/SHA256SUMS`, stamps `src/version.js`.
- `./deploy.sh [patch|minor|major]` (default minor): bump, build, commit, push, GitHub Release. Irreversible (triggers npm, brew, choco). Then it writes the version into dcxv-www (`scripts/site-version.sh`: `/cli` page `const VERSION` + `DCXV_CLI_VERSION` of the MCP server card, one commit of those two files, `pull --rebase` + push = the site deploys). No binary upload: dcxv.com/cli/dcxv-* redirects to the latest GitHub Release.
- On release: `.github/workflows/publish.yml` (test, tag == version, `npm publish --provenance` via OIDC Trusted Publishing, no `NPM_TOKEN`); `packages.yml` runs `scripts/package-brew-choco.sh` -> `dcxv-com/homebrew-tap` `Formula/dcxv.rb` (`TAP_REPO_TOKEN`) and choco push (`CHOCO_API_KEY`). `bin` must be `bin/dcxv.js` without `./`; `npx` runs `src/` under Node.

## Open

- `engines.node >=20` but README says Node >= 18.
- `bun run lint` fails: no ESLint config in this package.
