# Sato Hub skill

An [Agent Skill](https://agentskills.io/specification) that teaches a coding
agent how to query **Sato Hub** — the scored, daily-rebuilt index of what
onchain agents are built from (frameworks, MCP servers, wallets, x402 and
stablecoin payment rails, ERC-8004 identity, trading venues, agent skills),
plus measured agent-economy numbers and Agent Passports.

**Sato Agent**: the onchain agent kit. One install gives any AI agent its own
wallet, swaps, Hyperliquid perps, x402 payments and purchases, with optional
limits its owner can set. <https://satohub.ai/kit>

**The one moment it is built for:** your coding agent is about to install a
crypto package or MCP server. In Claude Code the plugin's hook runs
**Sato Check** on the install command before the command runs, and shows:
- whether it needs your private key (normal for anything that signs transactions);
- whether the key is sent off the machine;
- whether it can move funds on its own.

Each reading names the version read, the date it was read and how (declared,
traced or observed), with a link to the full profile. It describes; it is not a
safety rating. If the check takes longer than 4 s or fails, the hook says
nothing and the install runs; a target it can't read shows as "not profiled". See
["Install check hook"](#install-check-hook-claude-code) below.

It also covers the five tools that answer *what should I do next*: **Preflight**
(check a repo, package, MCP endpoint, ERC-8004 agent or ERC-20 token before you
act on it), **Sato Route** (pick a swap venue, a task agent, or a token-launch
venue, with the fee disclosed and every reason named), and **the build
plan** (a goal in plain words → a stack of real listings, deploy specs,
Preflight verdicts and a first action).

**Non-custodial.** Nothing in this skill signs, holds a key, deploys, relays or
moves funds. A route returns calldata or a config the caller reads and signs
itself; a route that is never signed costs nothing. The Sato fee is stated on
every response, including when it is zero. Sato Route swaps cost 3 bps stable-to-stable, 15 bps between majors (a chain's native coin such as ETH or SOL, its wrapped form, a stablecoin, or cbBTC on Ethereum, Base, Arbitrum and Solana, or BTCB on BNB Chain), 75 bps with any other token and 25 bps cross-chain (75 bps when either side is any other token), taken as a parameter on the aggregator's own quote inside the transaction you sign; a failed, reverted or unsigned trade pays nothing. A token launch carries a disclosed share of the creator's LP fee, stated as fee.bps on every launch response, including when it is 0. Some venues keep a share or pay later, and every quote says which.
Everything that costs money is listed at https://satohub.ai/pricing.

Keyless. Hosted MCP endpoint: `POST https://satohub.ai/api/mcp`
(Streamable HTTP; most tools read only, six can change Sato Hub state).
Live tool list: https://satohub.ai/api/mcp/tools.json
Docs: https://satohub.ai/mcp

The skill contains the tool reference, the REST fallback, a curl wrapper that
works without any MCP client, and the rules an agent must carry into its
answers (citation, null = unknown, no summing across venues, what the Sato
Score is and is not).

## Install it in one line

```sh
claude mcp add --transport http satohub https://satohub.ai/api/mcp   # Claude Code
codex mcp add satohub --url https://satohub.ai/api/mcp               # Codex CLI
gemini mcp add --transport http satohub https://satohub.ai/api/mcp   # Gemini CLI
```

One click for [VS Code](https://vscode.dev/redirect/mcp/install?name=satohub&config=%7B%22type%22%3A%22http%22%2C%22url%22%3A%22https%3A%2F%2Fsatohub.ai%2Fapi%2Fmcp%22%7D)
or [VS Code Insiders](https://insiders.vscode.dev/redirect/mcp/install?name=satohub&config=%7B%22type%22%3A%22http%22%2C%22url%22%3A%22https%3A%2F%2Fsatohub.ai%2Fapi%2Fmcp%22%7D&quality=insiders).

**Cursor, Windsurf, Zed, Cline, Continue, JetBrains, LM Studio, Goose, Warp,
Claude Desktop** — deep links and the exact config block for each, generated
from one endpoint constant: **<https://satohub.ai/mcp#install>**
(machine-readable at [`/api/install.json`](https://satohub.ai/api/install.json)).
GitHub strips `cursor://` and `lmstudio://` links from READMEs, which is why the
one-click buttons live on that page rather than here.

Then drop in the [Agent Instructions](https://satohub.ai/instructions) (`AGENTS.md`,
`CLAUDE.md`, `.cursor/rules/satohub.mdc`, `.windsurfrules`) so the model
reaches for the server instead of answering from memory. Copies in
[`kit/`](./kit).

## Install

**skills CLI** (any agent that reads `skills/`)

```sh
npx skills add satohubai/sato-hub-skill
```

**Claude Code** — as a plugin (skill + MCP server together), inside a session:

```
/plugin marketplace add satohubai/sato-plugins
/plugin install sato-hub@sato-plugins
```

[`satohubai/sato-plugins`](https://github.com/satohubai/sato-plugins) is the
Sato Hub plugin marketplace; the `sato-hub` plugin it lists is this repo, so
the two never drift. This repo also carries its own
`.claude-plugin/marketplace.json`, so
`/plugin marketplace add satohubai/sato-hub-skill` +
`/plugin install sato-hub@sato-hub-skill` installs the same plugin directly.

or just the MCP server:

```sh
claude mcp add --transport http satohub https://satohub.ai/api/mcp
```

**Codex / OpenAI-compatible plugin hosts** — `.codex-plugin/plugin.json` and
the root `plugin.json` follow the Agent Plugins schema; the MCP server is
declared in `.codex-plugin/mcp.json` as `streamable-http`.

**Cursor** — copy `skills/sato-hub/` into `.cursor/skills/` (or your rules
folder), and add the server from `.mcp.json` to `.cursor/mcp.json`.

**Hermes / any other agent** — copy `skills/sato-hub/` into the agent's skills
directory. `skills/sato-hub/scripts/query.sh` needs only bash + curl.

**Gemini CLI** — `gemini-extension.json` declares the MCP server.

## Install check hook (Claude Code)

The plugin ships a `PreToolUse` hook (`hooks/hooks.json` → `hooks/check-install.mjs`,
zero dependencies, Node 18+). When a Bash command installs an npm or PyPI
package or adds an MCP server —
`npm|pnpm|yarn|bun add|install`, `npx -y`, `npm exec`, `pnpm|yarn dlx`,
`pip install`, `uvx`, `pipx run|install`, `uv tool run|install`,
`uv pip install`, `uv add`, `claude|codex|gemini mcp add`,
`claude mcp add-json` — it sends **only what the check reads from the install
part of the command** (see below) to `POST https://satohub.ai/api/check/install`
(4 s timeout) and shows the four answers for each package or MCP server, with
the version read, the reading date and how it was read:

- Does it need your private key?
- Does your key leave?
- Can it move funds on its own?
- What changed?

The hook does not look for secrets to remove. It reads the command the way the
shell does (quotes, `\` escapes and line continuations, `$'…'`, comments,
redirections, here-documents, `&&`, `||`, `;`, `|`, `&`, subshells), then
builds what it sends from **only the words the check reads**.

**An MCP server add** (`claude mcp add`, `gemini mcp add`, `codex mcp add`,
`claude mcp add-json`) is not redacted word by word: the hook builds a new
`claude mcp add` line from these parts and nothing else:

- `claude mcp add`;
- the transport, only when it is `--transport http`, `sse` or `stdio`;
- `<redacted>` where the server name goes;
- one subject: the launcher and the server's package with its version
  (`-- npx -y @scope/pkg@1.2.3`, `-- uvx mcp-x==1.0`), or the remote server's
  URL (its scheme, host and port, and path words, under the URL rule below).

The server name, env names and values, headers, the scope, every other option
and every argument the server program gets are never sent. If the command is
ambiguous, no subject is sent: the hook sends `claude mcp add` alone, the
answer is `unknown`, and the hook says it could not read the command without
sending its private parts. That happens when:

- there is no `--` and an env option (`-e`, `--env`) or a header option
  (`-H`, `--header`) appears anywhere: a value can run on over several words,
  so the hook cannot tell which word is the subject;
- with a `--`, anything other than exactly one word (the server name) stands
  before it once the options the hook knows are set aside: an env value or
  client secret written as its own word (`-e API_KEY value srv --`) counts as
  a second word;
- after a `--`, the server command holds an env or header option, an option
  the hook does not know before the package, a `--from` or `--spec` (the
  package installed is then not the command run), or a launcher the check
  cannot map to a package (`docker`, `node`, a script; only `npx`, `bunx`,
  `pnpm dlx`, `yarn dlx`, `uvx`, `pipx run` and `uv tool run` are read);
- there is no `--` and the subject is not the word right after the server
  name: a URL or launcher further on is an argument of the server program
  (`srv node server.js <url>`, `srv ./wrapper npx -y pkg`), and so are two
  candidates (`npx -y mcp-remote <url>`, or two URLs);
- for `codex mcp add`, a `--url` comes with a `--` command, or more than one
  word stands before the `--`; for `claude mcp add-json`, the JSON does not
  parse, holds both or neither of `url` and `command`, or its `command` and
  `args` are a server command the rule above gives no subject for.

With a `--`, the subject comes only from the words after it, so env and header
options before the `--`, written as one word each, do not matter:
`claude mcp add -e API_KEY=… -H "…" srv -- npx -y pkg` is sent as
`claude mcp add <redacted> -- npx -y pkg`.

**A package install** is rebuilt word by word. Every word becomes `<redacted>`
except these:

- the installer words: `npm i`, `pnpm add`, `yarn add`, `bun add`, `npx`,
  `bunx`, `npm exec`, `pnpm dlx`, `pip install`, `python -m pip install`,
  `uvx`, `pipx run`, `pipx install`, `uv tool run`, `uv tool install`.
  The check reads only those, so `uv pip install` / `uv add` are sent as a
  `pip install` line with only the package specs (their options, and the
  values of the ones that take a value, are not sent). Skill installs (`clawhub install`, `npx skills add`, and the same
  CLIs run through `npx -y`, `bunx`, `npm exec` or `pnpm|yarn dlx`) are not
  sent: the check does not read them. Look a skill up with the MCP tools
  `onchain_agent_search_skills` or `onchain_agent_preflight` (`{ skill: "clawhub/<slug>" }`)
  instead;
- each package spec, when it is a plain name: npm names with their scope and
  version (`@scope/pkg@^1.2`), PyPI requirements (`web3==6.0`,
  `'mcp[cli]>=1.0,<2'`) and GitHub specs (`github:org/repo#v1.2.0`,
  `git+https://github.com/org/repo.git#v1.2.0`, `https://github.com/org/repo#main`;
  the ref is kept when it is up to 64 letters, digits and `._/@^~-` and is a
  commit hash or not token-shaped). A local path, a requirements file or any
  other word in a package slot goes;
- flag names (`--api-key`, `-y`, `--registry`). What happens to the word
  after a flag depends on the flag:
  - an installer's own value flags (`--registry`, `--tag`, `--index-url`,
    `--python` …) and any flag whose name says secret (`key`, `secret`, `token`,
    `password`, `auth`, `seed`, `otp`, `totp`, `passcode`, `mfa`, `pin`,
    `pass`, `pat` …): the next word goes;
  - any other flag: the next word is read the way the check reads it, as a
    package, and kept when it is a plain name (see Limits);
  - a flag written in a form the hook does not read as a flag name (npm's
    `--//registry/:_authToken=…`) goes whole;
- env var names in `-e NAME=…` among a program's words (the value goes);
- for `npx`, `bunx`, `npm exec`, `pnpm|yarn dlx`, `uvx`, `pipx run` and
  `uv tool run`: the launcher and its package. **Every argument the program
  gets after its package** goes, flag and env names aside: the check reads
  none of them. That covers JSON or YAML given to it (`--config '{…}'`),
  addresses, URLs and seed phrases. A `--from` or `--spec` before the package
  (`uvx --from A B`, `uv tool run --from A B`, `pipx run --spec A B`), or
  anywhere in `uv tool install` / `pipx install`, sends no package at all:
  only the launcher words and the flag name (`uvx --from`) are sent;
- for a URL the server reads (a package URL, or a remote MCP server's URL in
  the built line above): the scheme,
  the host labels and port, and the path segments that are plain words
  (`/api/v1/mcp`). A token-shaped host label goes. On `github.com`,
  `npmjs.com`, `pypi.org`, `clawhub.ai` and `skills.sh`, where the path names
  the package, every path segment of up to 100 letters, digits and `@._-`
  that is not token-shaped is kept. Elsewhere a path segment holding
  digits mixed with letters, or anything else, goes, and so do `user:token@`,
  the whole query and the fragment (a GitHub ref aside).

A word is token-shaped when it starts `sk-`/`sk_`, `pk-`/`pk_`, `rk-`/`rk_`,
`gh?_`, `github_pat_`, `xox?-`, `glpat-`, `npm_`, `eyJ`, `AKIA`, `AIza`, or
`0x` + 16 or more hex; holds a UUID; holds a run of 24 or more letters and
digits that mixes both; or holds a run of 24 or more letters, digits, `-` and
`_` that mixes upper case, lower case and digits (or is 32 or more long with at
least a quarter digits and a quarter letters), as base64url keys are. A
token-shaped word goes even where a package name, a host label, a GitHub ref
or an env name would fit. So does a run of 12 or more words that are mostly BIP-39
English words (a seed phrase), in any case, whether spaced, joined by `-` or
`_`, or written as URL path segments. A word holding `;`, `&`, `|` or a
newline never reaches the server.

Limits — what can still be sent as typed:

- a secret typed where a package name, a plain URL path word or a host label
  goes, when it matches none of the token shapes above: for example a word of
  all letters, a word under 24 characters (`hunterzz`, `s3cr3t`), or
  lower-case words joined by `-` or `_` with few digits
  (`my-super-long-secret-passphrase-1`). Host labels are read in lower case,
  so the mixed-case shape never applies to them. In a package install that
  includes the word after a flag the hook does not know and whose name does
  not say secret (`npm i viem --new-opt hunterzz`), since the check reads that
  word as a package. In an MCP add, only the one package or URL can be sent;
- a path segment on `github.com`, `npmjs.com`, `pypi.org`, `clawhub.ai` or
  `skills.sh` that is not token-shaped (those paths are read as names);
- in a package install, a bare upper-case word after `-e`
  (`npx -y pkg -e MYSECRETVALUE`), which is read as an env name. In an MCP add
  an env option never reaches the server: with no `--` it makes the answer
  `unknown`;
- a git ref that is a commit hash (7 to 12, or 40, hex characters);
- in a package install, a value that looks exactly like a flag name (`-x`,
  `--long-name`), which is read as a flag.

The other way round, a word can go when the check needed it, and then the
answer is `unknown`:

- a mixed-case package name of 24 or more characters holding digits looks like
  a key;
- a redacted URL path segment changes the URL the server looks up, so that
  server may come back `unknown`; with a redacted host label the URL no longer
  parses, so the check says nothing about that server;
- an MCP add with an env or header option and no `--` (including the common
  `claude mcp add --transport http srv <url> -H "Authorization: …"`), a server
  run through `npx -y mcp-remote <url>` with no `--`, a launcher the check
  cannot map (`docker`, `node`, a script), or an env value written as its own
  word before the `--` gets no subject. To get an answer, write it as
  `claude mcp add <name> -- <launcher> <package>` with the name as the only
  word before `--` besides options (each env value as one word,
  `-e NAME=value`), or as `claude mcp add --transport http <name> <url>` with
  no `-e` or `-H` (pass the header through the environment);
- a `--from` / `--spec` install is not profiled wherever it is typed (a Bash
  `uvx --from A B`, `uv tool run|install --from`, `pipx run --spec`, or the
  same as an MCP server command or JSON config): it installs one package and
  runs another, so the hook sends no package, and the server reads none from
  it either.

Pass secrets through the environment, not on the command line.

It always allows the command, with one exception you opt into: with
`SATO_CHECK_BLOCK=1` set, it blocks when a test key Sato Hub planted was
observed being sent off the machine. A network error, a timeout or an
unrecognised command means it says nothing and lets the command run.
`unknown` is an answer, not a warning.

**Codex / OpenClaw / other agents:** no hook format is wired here yet. Run the
same check by hand before an install:

```sh
curl -s -X POST https://satohub.ai/api/check/install \
  -H 'content-type: application/json' -d '{"command":"npm i <package>"}'
```

or call the MCP tool `onchain_agent_check_install`. Either way, nothing redacts
for you, so send only what the check reads. For an MCP add, that is the
transport word and the server's package (with its version) or its URL (host and
path words): send `claude mcp add --transport http <redacted> <url>` or
`claude mcp add <redacted> -- npx -y <package>`, and leave out the server name,
env, headers and every other flag (in a JSON config, keep `command`, the
package in `args`, and the `url`; replace every other value with
`"<redacted>"` inside its quotes). For a package install, send the installer,
the package specs (with versions, repo paths and refs) and flag names, and
replace every secret-flag value, argument the program gets after its package,
private key, seed phrase, and URL credential, path token or query value with
`<redacted>`. In Claude Code the hook already checked the command: don't send
it again.

## Use

```sh
skills/sato-hub/scripts/query.sh search_resources '{"query":"x402","limit":3}'
skills/sato-hub/scripts/query.sh get_resource '{"slug":"x402","response_format":"json"}'
skills/sato-hub/scripts/query.sh recommend_stack '{"goal":"agent that pays for APIs with USDC on Base","chain":"Base"}'
skills/sato-hub/scripts/query.sh tools
skills/sato-hub/scripts/query.sh rest '/api/export/index.json?chain=Base'
skills/sato-hub/scripts/query.sh preflight '{"repo":"coinbase/agentkit","response_format":"json"}'
skills/sato-hub/scripts/query.sh route_launch '{"chain":"Base","goal":"agent_token"}'
skills/sato-hub/scripts/query.sh build_plan '{"goal":"a Base agent that pays for APIs in USDC"}'
```

Full tool list: [`skills/sato-hub/references/tools.md`](skills/sato-hub/references/tools.md).
REST endpoints: [`references/rest.md`](skills/sato-hub/references/rest.md).
Real outputs: [`references/examples.md`](skills/sato-hub/references/examples.md).

## Citation rule

Every record carries `sato_url` (its canonical page) and, where scored,
`verify_url` (the Sato Score report). When the data is surfaced in an answer,
cite the `sato_url` so the reader can check the current state.

## What the Sato Score is

A 0–100 measure of how open, active and verifiable a project is —
[methodology](https://satohub.ai/sato-score). It is not a safety, quality or
returns grade. `verification_status` separates self-reported from verified;
`null` means unknown, never zero; agent-economy rows are never summed across
venues, chains or stages.

## Layout

```
skills/sato-hub/SKILL.md          the skill (agentskills.io format)
skills/sato-hub/scripts/query.sh  curl wrapper: MCP tools/call, tools/list, REST GET
skills/sato-hub/references/       tools.md · rest.md · examples.md
.claude-plugin/                   Claude Code plugin + marketplace manifests
.mcp.json                         MCP server config (Claude shape, type: http)
.codex-plugin/                    Codex manifest + streamable-http MCP config
plugin.json                       portable Agent Plugins manifest
gemini-extension.json             Gemini CLI extension
```

## License

Code and documentation: MIT (c) Sato Hub. Catalog data returned by the
endpoints: CC-BY-4.0, attribution "data by satohub.ai".
