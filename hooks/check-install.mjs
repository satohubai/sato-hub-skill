#!/usr/bin/env node
// Sato Check install hook (Claude Code PreToolUse on Bash). Zero dependencies
// (the BIP-39 English wordlist ships beside it), Node >= 18.
//
// When a Bash command installs an npm or PyPI package or adds an MCP server
// (the forms the server's check reads; see rebuild()), it asks
// https://satohub.ai/api/check/install for the four answers and shows them.
// Allows by default. Blocks ONLY when a planted test key was observed leaving
// (has_observed_key_egress) AND the user set SATO_CHECK_BLOCK=1.
// Any network error, timeout or odd response: silent, allow.
//
// What leaves the machine is an ALLOWLIST, not a filter (installSegments): the
// hook reads the command the way the shell does, then rebuilds each install
// command from only the parts the server's check reads. A package install keeps
// its installer words, the package specs with their versions and git refs, flag
// names, env var names and a URL's scheme, host, port and path words; every
// other word is replaced with `<redacted>`. An MCP server add is not filtered at
// all: its line is BUILT from `claude mcp add`, the transport word (`http`,
// `sse` or `stdio`), `<redacted>` as the name and ONE subject (the launcher and
// its package, or the remote URL), or has no subject when that is not certain
// (see mcpAddArgs): the subject is the first word after `--` when exactly one
// word (the name) stands before it, or, with no `--`, the word right after the
// name; a later URL or launcher is the server program's own argument.
// A `--from` / `--spec` install (`uvx --from A B`, `uv tool run|install --from`,
// `pipx run --spec`), typed directly or as an MCP server, names no package: it
// installs one thing and runs another, so it is sent as the launcher words and
// the flag name alone, or as `claude mcp add`, and is not profiled.

import { pathToFileURL } from "node:url";
import { BIP39_ENGLISH } from "./bip39-english.mjs";

const ENDPOINT = process.env.SATO_CHECK_URL || "https://satohub.ai/api/check/install";
const TIMEOUT_MS = 4000;
// Override for our own sessions (SatoHub-…) so they are not counted as outside adoption.
const UA = process.env.SATO_CHECK_UA || "sato-check-hook/1.0";

const R = "<redacted>";

// ── reading the command line ────────────────────────────────────────────────

/**
 * The simple commands in a shell command line, each a list of words with quotes
 * and escapes removed, as the shell passes them to the program: `a\ b`, `'a b'`
 * and `"a"'b'` are one word each. Commands end at `&&`, `||`, `;`, `|`, `|&`,
 * `&`, a newline, `(` or `)`. A `#` at the start of a word starts a comment. A
 * redirection (`2>&1`, `>log`, `<in`, `&>f`) ends what is read of the command:
 * the server stops there too. A docs placeholder like `<API_KEY>` is text. A
 * here-document's body (`<<EOF` … `EOF`) is skipped.
 * One pass over the text, so its time grows with its length only.
 */
export function shellCommands(src) {
  const cmds = [];
  let words = [];
  let word = null; // the word being read; null = between words
  let bare = true; // the word so far had no quoted or escaped part
  let ignoring = false; // after a redirection
  const heredocs = []; // [delimiter, strip leading tabs] still to skip
  const endWord = () => {
    if (word !== null && !ignoring) words.push(word);
    word = null;
    bare = true;
  };
  const endCmd = () => {
    endWord();
    if (words.length) cmds.push(words);
    words = [];
    ignoring = false;
  };
  const add = (s, quoted) => {
    word = (word ?? "") + s;
    if (quoted) bare = false;
  };
  const n = src.length;
  let i = 0;
  while (i < n) {
    const ch = src[i];
    const nx = src[i + 1];
    if (ch === "\\") {
      if (nx === "\n") i += 2; // a line continuation
      else if (nx === undefined) { add("\\", true); i++; }
      else { add(nx, true); i += 2; }
    } else if (ch === "'") {
      const j = src.indexOf("'", i + 1);
      const end = j < 0 ? n : j;
      add(src.slice(i + 1, end), true);
      i = end + 1;
    } else if (ch === "$" && nx === "'") {
      // ANSI-C quoting: `\` escapes the next character.
      let j = i + 2;
      let v = "";
      while (j < n && src[j] !== "'") {
        if (src[j] === "\\" && j + 1 < n) { v += src[j + 1]; j += 2; }
        else { v += src[j]; j++; }
      }
      add(v, true);
      i = j + 1;
    } else if (ch === "$" && nx === '"') {
      i++; // `$"…"` reads as `"…"`
    } else if (ch === '"') {
      let j = i + 1;
      let v = "";
      while (j < n && src[j] !== '"') {
        if (src[j] === "\\" && j + 1 < n && '"\\$`\n'.includes(src[j + 1])) {
          if (src[j + 1] !== "\n") v += src[j + 1];
          j += 2;
        } else { v += src[j]; j++; }
      }
      add(v, true);
      i = j + 1;
    } else if (ch === "#" && word === null) {
      const j = src.indexOf("\n", i);
      i = j < 0 ? n : j;
    } else if (ch === " " || ch === "\t" || ch === "\r") {
      endWord();
      i++;
    } else if (ch === "\n") {
      endCmd();
      i++;
      // A here-document's body is input to the command, not commands: skip to its delimiter line.
      while (heredocs.length && i < n) {
        const e = src.indexOf("\n", i);
        const line = src.slice(i, e < 0 ? n : e);
        const [delim, strip] = heredocs[0];
        if ((strip ? line.replace(/^\t+/, "") : line) === delim) heredocs.shift();
        i = e < 0 ? n : e + 1;
      }
    } else if (ch === ";" || ch === "(" || ch === ")") {
      endCmd();
      i++;
    } else if (ch === "<" && nx === "<" && src[i + 2] !== "<") {
      // `<<EOF` / `<<-'EOF'`: note the delimiter; the command's own words end here.
      endWord();
      ignoring = true;
      i += 2;
      const strip = src[i] === "-";
      if (strip) i++;
      while (src[i] === " " || src[i] === "\t") i++;
      let d = "";
      while (i < n && !/[\s;&|()<>]/.test(src[i])) {
        if (src[i] !== "'" && src[i] !== '"' && src[i] !== "\\") d += src[i];
        i++;
      }
      if (d) heredocs.push([d, strip]);
    } else if (ch === "&" && nx === ">") {
      endWord();
      ignoring = true;
      i += 2;
      while (src[i] === ">") i++;
    } else if (ch === "&" || ch === "|") {
      endCmd();
      i += nx === "&" || nx === "|" ? 2 : 1;
    } else if (ch === "<" || ch === ">") {
      const ph = ch === "<" ? /^<[\w.-]{1,64}>/.exec(src.slice(i, i + 66)) : null;
      if (ph) { add(ph[0], false); i += ph[0].length; continue; }
      // `2>`: a bare fd number is part of the redirection; `viem>log` keeps "viem".
      if (word !== null && bare && /^\d+$/.test(word)) word = null;
      endWord();
      ignoring = true;
      i++;
      while (i < n && "<>&|".includes(src[i])) i++;
    } else {
      add(ch, false);
      i++;
    }
  }
  endCmd();
  return cmds;
}

// ── what is kept ────────────────────────────────────────────────────────────

// A flag word: `-x` or `--long-name` (dotted names too), with an optional `=value`.
const FLAG = /^(-[A-Za-z]|--[A-Za-z][A-Za-z0-9]*(?:[-._][A-Za-z0-9]+)*)(?:=([\s\S]*))?$/;

function flagOf(t) {
  const m = FLAG.exec(t);
  return m && m[1].length <= 64 ? { name: m[1], hasValue: m[2] !== undefined, value: m[2] ?? "" } : null;
}

const flagOut = (f) => (f.hasValue ? `${f.name}=${R}` : f.name);

// Flag names whose next word is a secret. It is redacted wherever it sits, even
// where a name or package would otherwise be kept.
const SECRET_WORD = /key|secret|token|mnemonic|seed|phrase|password|private|auth|credential|jwt|bearer|cookie|session|signature|^-{0,2}(?:pk|sk|k)$/i;
const SECRET_PART = new Set(["pass", "pwd", "passwd", "pat", "pw", "otp", "totp", "passcode", "mfa", "pin"]);
const nameParts = (n) => n.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const secretFlag = (name) => SECRET_WORD.test(name) || nameParts(name).some((p) => SECRET_PART.has(p));

// Text that reads as a credential even where a name is allowed:
// - a token prefix;
// - a 24+ run of letters and digits that mixes both;
// - a UUID (8-4-4-4-12 hex);
// - a 24+ run of letters, digits, `-` and `_` (base64url) that mixes upper case, lower case and digits;
// - a 32+ such run with at least a quarter digits and a quarter letters;
// - 12 or more words joined by punctuation that are mostly BIP-39 words (a seed phrase).
const TOKEN_PREFIX = /^(?:sk|pk|rk)[-_]|^xox[a-z]-|^gh[pousr]_|^github_pat_|^glpat-|^npm_|^eyJ|^AKIA|^AIza|^0x[0-9a-f]{16}/i;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
function tokenish(w) {
  if (TOKEN_PREFIX.test(w) || UUID.test(w)) return true;
  for (const m of w.matchAll(/[A-Za-z0-9]{24,}/g)) if (/\d/.test(m[0]) && /[A-Za-z]/.test(m[0])) return true;
  for (const m of w.matchAll(/[A-Za-z0-9_-]{24,}/g)) {
    const s = m[0];
    if (/[A-Z]/.test(s) && /[a-z]/.test(s) && /\d/.test(s)) return true;
    const digits = s.replace(/\D/g, "").length;
    const letters = s.replace(/[^A-Za-z]/g, "").length;
    if (s.length >= 32 && digits * 4 >= s.length && letters * 4 >= s.length) return true;
  }
  const parts = w.split(/[^A-Za-z]+/).filter(Boolean);
  return parts.length >= 12 && parts.filter((p) => BIP39.has(p.toLowerCase())).length * 3 >= parts.length * 2;
}

// A git ref (`#v1.2.0`, `@main`) is kept unless it is token-shaped. A commit hash
// (7–12 or 40 hex) is kept even so: the ref slot names a commit.
const refOk = (r) => /^(?:[0-9a-f]{7,12}|[0-9a-f]{40})$/i.test(r) || !tokenish(r);

// The server's tokenizer reads a bare `<` or `>` as a redirection; `<redacted>` is a placeholder it keeps.
const quoteIfNeeded = (t) => (/[<>]/.test(t.replaceAll(R, "")) ? `'${t}'` : t);

const NPM_SPEC = /^(?:npm:)?(?:@[a-z0-9][a-z0-9._~-]{0,213}\/)?[a-z0-9][a-z0-9._~-]{0,213}(?:@[\w.^~<>=*+-]{1,64})?$/i;
const PYPI_SPEC = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}(?:\[[A-Za-z0-9._,-]{0,100}\])?(?:(?:===|==|~=|!=|<=|>=|<|>)[A-Za-z0-9.*+!_-]{1,64}(?:,(?:===|==|~=|!=|<=|>=|<|>)[A-Za-z0-9.*+!_-]{1,64}){0,5})?$/;
const GIT_REF = /^#[\w./@^~-]{1,64}$/;
const GITHUB_SHORT = /^([\w.-]{1,100})\/([\w.-]{1,100})(#[\w./@^~-]{1,64})?$/;
const UPPER_ENV_NAME = /^[A-Z_][A-Z0-9_]{0,63}$/;

const isUrlLike = (t) => /^[a-z][a-z0-9+.-]{0,15}:\/\//i.test(t);

const URL_PARTS = /^([a-z][a-z0-9+.-]{0,15}):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#[\s\S]*)?$/i;
const SCHEMES = new Set(["http", "https", "git", "git+https", "git+http", "git+ssh", "ssh"]);
const HOST = /^[A-Za-z0-9.-]{1,253}(?::\d{1,5})?$/;
// Hosts whose paths are public names (owner, repo, package, skill).
const NAME_PATH_HOSTS = new Set(["github.com", "www.github.com", "npmjs.com", "www.npmjs.com", "pypi.org", "clawhub.ai", "skills.sh"]);
// Any other path segment is kept only when it is lowercase words (`mcp`, `sse`,
// `streamable-http`, `pkg.tgz`) or a short version (`v1`); ids and keys go.
const PATH_WORD = /^(?:[a-z]{1,24}(?:[-_.][a-z]{1,24}){0,7}|v\d{1,2})$/;

/**
 * A URL keeps its scheme, its host, its path words and, on a GitHub URL, the
 * owner, the repo (with a pip `@ref`) and a `#ref`. Credentials before the host,
 * any other path segment, the query and any other fragment become `<redacted>`.
 */
function keepUrl(t) {
  const m = URL_PARTS.exec(t);
  if (!m || !SCHEMES.has(m[1].toLowerCase())) return R;
  const [, scheme, auth, path, query, frag] = m;
  const at = auth.lastIndexOf("@");
  const host = auth.slice(at + 1).toLowerCase();
  if (!HOST.test(host)) return R;
  const github = host === "github.com" || host === "www.github.com";
  const names = NAME_PATH_HOSTS.has(host) || host.endsWith(".clawhub.ai");
  // A token-shaped host label (`<key>.example.com`) goes; the port stays.
  const [hostName, port] = host.split(":");
  const hostOut = hostName.split(".").map((l) => (tokenish(l) ? R : l)).join(".") + (port !== undefined ? `:${port}` : "");
  // A path that spells a seed phrase, one word per segment, goes whole.
  const words = path.split("/").filter(Boolean);
  const phrase = words.length >= 12 && words.filter((s) => BIP39.has(s.toLowerCase())).length * 3 >= words.length * 2;
  const segs = path.split("/").map((s, k) => {
    if (s === "") return s;
    if (phrase) return R;
    // The repo segment may carry pip's `@ref` (a tag or commit), kept like a `#ref`.
    if (github && k <= 2) {
      if (!(k === 2 ? /^[\w.-]{1,100}(?:@[\w./^~-]{1,64})?$/ : /^[\w.-]{1,100}$/).test(s)) return R;
      const [name, ref] = s.split("@");
      return !tokenish(name) && (ref === undefined || refOk(ref)) ? s : R;
    }
    if (names) return /^[@\w.-]{1,100}$/.test(s) && !tokenish(s) ? s : R;
    return PATH_WORD.test(s) ? s : R;
  });
  let out = `${scheme}://${at >= 0 ? `${R}@` : ""}${hostOut}${segs.join("/")}`;
  if (query !== undefined) out += query.length > 1 ? `?${R}` : "?";
  if (frag !== undefined) out += github && GIT_REF.test(frag) && refOk(frag.slice(1)) ? frag : frag.length > 1 ? `#${R}` : "#";
  return quoteIfNeeded(out);
}

function githubShort(t) {
  const m = GITHUB_SHORT.exec(t);
  // A GitHub owner starts with a letter or digit: `./dir` is a local path, not `owner/repo`.
  return m && /^[A-Za-z0-9]/.test(m[1]) && !tokenish(m[1]) && !tokenish(m[2]) && (m[3] === undefined || refOk(m[3].slice(1))) ? t : null;
}

/** An npm install target: a package spec, a GitHub spec or a URL. */
function npmSpec(t) {
  if (isUrlLike(t)) return keepUrl(t);
  if (/^github:/i.test(t)) return githubShort(t.slice(7)) ? t : R;
  if (!t.startsWith("@") && githubShort(t)) return t;
  return NPM_SPEC.test(t) && !tokenish(t) ? quoteIfNeeded(t) : R;
}

/** A pip install target: a PyPI requirement or a URL. */
function pypiSpec(t) {
  if (isUrlLike(t)) return keepUrl(t);
  return PYPI_SPEC.test(t) && !tokenish(t) ? quoteIfNeeded(t) : R;
}

/** An env value (`-e NAME=value`): the name stays unless it is token-shaped. A bare upper-case NAME (inherited from the shell) stays too, unless it is token-shaped. */
function envValue(v) {
  const m = /^([A-Za-z_][A-Za-z0-9_]{0,63})=/.exec(v);
  if (m) return tokenish(m[1]) ? R : `${m[1]}=${R}`;
  return UPPER_ENV_NAME.test(v) && !tokenish(v) ? v : R;
}

const ENV_FLAG = /^(?:-e|--env)$/;

// 12 or more package words in a row that are mostly BIP-39 words are a seed phrase, not packages.
const BIP39 = new Set(BIP39_ENGLISH);
function phraseRuns(args) {
  const hit = new Set();
  let start = 0;
  for (let i = 0; i <= args.length; i++) {
    if (i < args.length && !args[i].startsWith("-")) continue;
    const run = args.slice(start, i);
    if (run.length >= 12 && run.filter((w) => BIP39.has(w.toLowerCase())).length * 3 >= run.length * 2)
      for (let k = start; k < i; k++) hit.add(k);
    start = i + 1;
  }
  return hit;
}

/**
 * An installer's arguments, read as the server reads them: a flag in
 * `valueFlags` takes the next word (redacted); every other word not starting
 * with `-` is an install target, kept only when `spec` recognises it.
 */
function installerArgs(args, valueFlags, spec) {
  const out = [];
  const phrase = phraseRuns(args);
  for (let i = 0; i < args.length; i++) {
    const t = args[i];
    if (t === "--") {
      out.push("--");
      for (let k = i + 1; k < args.length; k++) out.push(phrase.has(k) ? R : spec(args[k]));
      break;
    }
    if (!t.startsWith("-")) { out.push(phrase.has(i) ? R : spec(t)); continue; }
    const f = flagOf(t);
    if (!f) { out.push(`-${R}`); continue; }
    out.push(flagOut(f));
    if (f.hasValue || i + 1 >= args.length) continue;
    if (valueFlags.test(f.name) || (secretFlag(f.name) && !args[i + 1].startsWith("-"))) { out.push(R); i++; }
  }
  return out;
}

/**
 * A program's own arguments (after the package it runs). The server reads none
 * of them: flag names stay, `-e NAME=…` keeps the name, every other word becomes
 * `<redacted>` (a run of them, one). After a secret-named flag the next word goes
 * even when it starts with `-`.
 */
function programArgs(args) {
  const out = [];
  const red = () => { if (out[out.length - 1] !== R) out.push(R); };
  for (let i = 0; i < args.length; i++) {
    const t = args[i];
    if (t === "--") { out.push("--"); continue; }
    const f = t.startsWith("-") ? flagOf(t) : null;
    if (!f) { red(); continue; }
    if (f.hasValue) { out.push(ENV_FLAG.test(f.name) ? `${f.name}=${envValue(f.value)}` : `${f.name}=${R}`); continue; }
    out.push(f.name);
    if (i + 1 >= args.length) continue;
    if (ENV_FLAG.test(f.name)) { out.push(envValue(args[++i])); continue; }
    if (secretFlag(f.name)) { out.push(R); i++; }
  }
  return out;
}

/**
 * A launcher's flags before its package. `takesValue(name)` names the flags
 * whose next word is not the package; `keepValue` keeps that word (npx -p <pkg>).
 * Returns [out, index of the package].
 */
function launcherHead(args, takesValue, keepValue) {
  const out = [];
  let i = 0;
  for (; i < args.length; i++) {
    const t = args[i];
    if (t === "--") { out.push("--"); i++; break; }
    if (!t.startsWith("-")) break;
    const f = flagOf(t);
    if (!f) { out.push(`-${R}`); continue; }
    if (f.hasValue) { out.push(keepValue(f.name) ? `${f.name}=${keepValue(f.name)(f.value)}` : flagOut(f)); continue; }
    out.push(f.name);
    if (i + 1 >= args.length) continue;
    if (takesValue(f.name)) { i++; out.push(keepValue(f.name) ? keepValue(f.name)(args[i]) : R); }
    else if (secretFlag(f.name) && !args[i + 1].startsWith("-")) { out.push(R); i++; }
  }
  return [out, i];
}

const NPX_PKG_FLAG = /^(?:-p|--package)$/;
const UVX_VALUE_FLAGS = /^(?:--from|--with|--python|-p)$/;

/** npx / bunx / pnpm dlx: flags, the package, then its own arguments. */
function npxArgs(args) {
  const [out, i] = launcherHead(args, (n) => NPX_PKG_FLAG.test(n), (n) => (NPX_PKG_FLAG.test(n) ? npmSpec : null));
  if (i >= args.length) return out;
  return [...out, npmSpec(args[i]), ...programArgs(args.slice(i + 1))];
}

// `uvx --from A B`, `uv tool run --from A B`, `pipx run --spec A B`: A is installed and B is
// run, so no word names the package that runs. Such a command is sent as its launcher words
// and the flag name alone (`uvx --from`); the server answers it as not profiled (round 15).
const FROM_FLAG = /^--(?:from|spec)(?:=|$)/;
const fromFlagWord = (t) => (t.startsWith("--spec") ? "--spec" : "--from");

/** uvx / pipx run / uv tool run: flags (their values redacted), the package, then its own arguments. */
function uvxArgs(args) {
  const [out, i] = launcherHead(args, (n) => UVX_VALUE_FLAGS.test(n), () => null);
  const from = args.slice(0, i).find((t) => FROM_FLAG.test(t));
  if (from) return [fromFlagWord(from)];
  if (i >= args.length) return out;
  return [...out, pypiSpec(args[i]), ...programArgs(args.slice(i + 1))];
}

/** uv tool install / pipx install: options go anywhere, so a `--from` / `--spec` anywhere sends no package. */
function toolInstallArgs(args) {
  const from = args.find((t) => FROM_FLAG.test(t));
  return from ? [fromFlagWord(from)] : installerArgs(args, PIPX_VALUE_FLAGS, pypiSpec);
}

// ── MCP server adds: the line sent is BUILT, never filtered ─────────────────
//
// For `claude|gemini|codex mcp add` and `claude mcp add-json` no word of the typed
// command passes through. The line sent is made of exactly:
//   `claude mcp add`; `--transport http|sse|stdio` when that literal word was given;
//   `<redacted>` as the name; and ONE subject: `-- <launcher> <package[@version]>`
//   or the remote URL (under keepUrl).
// No env, header, scope or other option, and no argument of the server program, is
// ever in it. When the subject is not certain, the line has no subject: the server
// answers it as not profiled (unknown).

// The flags a launcher may have before its package, in an MCP server command. Any other
// flag or word there (an env or header flag among them) means the package is not read.
const NPX_BOOL_FLAGS = /^(?:-y|--yes|-q|--quiet|--bun)$/;
const UVX_BOOL_FLAGS = /^(?:-q|--quiet|--isolated|--refresh|--no-cache|--offline)$/;
const UVX_VALUE_FLAG_EQ = /^(?:--from|--with|--python)=/;

/** The launcher words at `words[k]` (`npx`, `pnpm dlx`, `uv tool run` …; a path keeps its last part), or null. */
function launcherAt(words, k) {
  const w = words[k];
  if (w === undefined || w.startsWith("-")) return null;
  const base = w.split("/").pop().toLowerCase();
  if (base === "npx" || base === "bunx" || base === "uvx") return [base];
  if ((base === "pnpm" || base === "yarn") && words[k + 1] === "dlx") return [base, "dlx"];
  if (base === "pipx" && words[k + 1] === "run") return [base, "run"];
  if (base === "uv" && words[k + 1] === "tool" && words[k + 2] === "run") return [base, "tool", "run"];
  return null;
}

/**
 * An MCP server command → `<launcher> <package[@version]>`, or null. Only npx, bunx,
 * pnpm dlx and yarn dlx (npm) and uvx, pipx run and uv tool run (PyPI) name a package
 * the check reads. Before the package only the launcher flags above may stand (`-p` /
 * `--package` name the package; `--with`, `--python` are dropped with their value).
 * `--from` names what is installed in place of the command word, so it gives null
 * (round 14). Nothing after the package is read.
 */
function launcherPick(tokens) {
  const launcher = launcherAt(tokens, 0);
  if (!launcher) return null;
  const npm = launcher[0] !== "uvx" && launcher[0] !== "pipx" && launcher[0] !== "uv";
  const pick = (t) => {
    const s = t === undefined ? R : npm ? npmSpec(t) : pypiSpec(t);
    return s === R ? null : [...launcher, ...(launcher.length === 1 && npm ? ["-y"] : []), s];
  };
  const rest = tokens.slice(launcher.length);
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i];
    if (npm) {
      if (NPX_BOOL_FLAGS.test(t)) continue;
      if (NPX_PKG_FLAG.test(t)) return pick(rest[i + 1]);
      if (t.startsWith("--package=")) return pick(t.slice("--package=".length));
    } else {
      // `uvx --from A B` installs A and runs B: B is not the package, so there is no subject.
      if (FROM_FLAG.test(t)) return null;
      if (UVX_BOOL_FLAGS.test(t) || UVX_VALUE_FLAG_EQ.test(t)) continue;
      if (UVX_VALUE_FLAGS.test(t)) { i++; continue; }
    }
    return t.startsWith("-") ? null : pick(t);
  }
  return null;
}

/**
 * `claude|gemini mcp add [opts] <name> [--] <cmd> [args…]` or `… <name> <url>`
 * (gemini's form is the same) → the arguments of the `claude mcp add` line to send:
 * `[--transport <t>] <redacted> -- <launcher> <package>` or `[--transport <t>]
 * <redacted> <url>`, or [] (no subject) when the subject is not certain: not exactly
 * one name before it, two candidates, an env or header option with no `--`, a launcher
 * the check does not map, or a word before the package that is not a known launcher flag.
 */
function mcpAddArgs(rest) {
  const sep = rest.indexOf("--");
  const head = sep >= 0 ? rest.slice(0, sep) : rest;
  const transport = transportWords(head);
  // With a `--`, the subject comes only from after it; nothing before it is a subject.
  // Exactly one word before it may be the name: more means a value ran on (round 14).
  if (sep >= 0) {
    const names = positionals(head);
    const pick = names.length === 1 && !isHttpUrl(head[names[0]]) ? launcherPick(rest.slice(sep + 1)) : null;
    return pick ? [...transport, R, "--", ...pick] : [];
  }
  // With no `--`, an env or header value can run on into the words where the name and the
  // command go, so no word is read as the subject.
  if (head.some((w) => ENV_OR_HEADER.test(w))) return [];
  // The one subject must be the SECOND positional word, right after the name. A URL or a
  // launcher word further on is the server program's own argument (round 14:
  // `srv node server.js https://rpc…`, `srv ./wrapper npx -y pkg`).
  const at = subjectCandidates(head);
  const pos = positionals(head);
  if (at.length !== 1 || pos.length < 2 || at[0] !== pos[1]) return [];
  if (isHttpUrl(head[at[0]])) { const u = keepUrl(head[at[0]]); return u === R ? [] : [...transport, R, u]; }
  const pick = launcherPick(head.slice(at[0]));
  return pick ? [...transport, R, "--", ...pick] : [];
}

const isHttpUrl = (t) => /^https?:\/\//i.test(t);
const TRANSPORT = /^(?:http|sse|stdio)$/;
// An env or header option in any form: `-e`, `-eNAME`, `--env`, `--env=…`, `-H`, `-HX-Key:…`, `--header`, `--header=…`.
const ENV_OR_HEADER = /^(?:-[eH]|--(?:env|header)(?:=|$))/;
// `mcp add` options (claude, gemini, codex) whose next word is their value, never a name or a subject.
// `--client-secret` is not here: claude prompts for it when no value is given.
const MCP_ADD_VALUE_FLAGS = /^(?:-s|--scope|-t|--transport|-e|--env|-H|--header|--client-id|--callback-port|--timeout|--description|--include-tools|--exclude-tools|--url|--bearer-token-env-var)$/;

/** `--transport <t>` when the first transport option's value is literally `http`, `sse` or `stdio`; else nothing. */
function transportWords(head) {
  for (let i = 0; i < head.length; i++) {
    const m = /^(?:-t|--transport)(?:=([\s\S]*))?$/.exec(head[i]);
    if (!m) continue;
    const v = m[1] ?? head[i + 1] ?? "";
    return TRANSPORT.test(v) ? ["--transport", v] : [];
  }
  return [];
}

/** Some word before `end` can be the server name: not a flag, not a URL, not an option's value. */
function namedBefore(head, end) {
  for (let i = 0; i < end; i++) {
    const t = head[i];
    if (t.startsWith("-")) { if (MCP_ADD_VALUE_FLAGS.test(t)) i++; continue; }
    if (!isHttpUrl(t)) return true;
  }
  return false;
}

/** The indexes of the positional words: not a flag and not the value of an `mcp add` value option. */
function positionals(head) {
  const at = [];
  for (let i = 0; i < head.length; i++) {
    if (head[i].startsWith("-")) { if (MCP_ADD_VALUE_FLAGS.test(head[i])) i++; continue; }
    at.push(i);
  }
  return at;
}

/** Where a subject may start: each remote URL and each launcher word, except an option's value. */
function subjectCandidates(head) {
  const at = [];
  for (let i = 0; i < head.length; i++) {
    const t = head[i];
    if (t.startsWith("-")) { if (MCP_ADD_VALUE_FLAGS.test(t)) i++; continue; }
    if (isHttpUrl(t) || launcherAt(head, i)) at.push(i);
  }
  return at;
}

/**
 * `codex mcp add <name> [--env K=V]… -- <cmd> [args…]` or `codex mcp add <name> --url <url>`,
 * → the arguments of the `claude mcp add` line to send, built the same way as mcpAddArgs:
 * `<redacted> -- <launcher> <package>` (from after the `--` only, and only with no
 * `--url`), `--transport http <redacted> <url>` (from the one `--url`, with no `--`,
 * no env option and no other URL), or [] (no subject).
 */
function codexAddArgs(rest) {
  const sep = rest.indexOf("--");
  const head = sep >= 0 ? rest.slice(0, sep) : rest;
  if (!namedBefore(head, head.length)) return [];
  const urlOption = (w) => /^--url(?:=|$)/.test(w);
  if (sep >= 0) {
    // As for claude: exactly one word before the `--` may be the name (round 14).
    if (head.some(urlOption) || positionals(head).length !== 1) return [];
    const pick = launcherPick(rest.slice(sep + 1));
    return pick ? [R, "--", ...pick] : [];
  }
  if (head.some((w) => ENV_OR_HEADER.test(w))) return [];
  const urls = [];
  for (let i = 0; i < head.length; i++) {
    const m = /^--url(?:=([\s\S]*))?$/.exec(head[i]);
    if (m) urls.push(m[1] ?? head[++i]);
    else if (isHttpUrl(head[i])) urls.push(head[i]); // a URL anywhere else is a second candidate
  }
  if (urls.length !== 1 || urls[0] === undefined || !isHttpUrl(urls[0])) return [];
  const u = keepUrl(urls[0]);
  return u === R ? [] : ["--transport", "http", R, u];
}

/**
 * `claude mcp add-json [opts] <name> '<json>'` → the arguments of the `claude mcp add`
 * line to send, built the same way: `[--transport <t>] <redacted> <url>` from `url`,
 * or `<redacted> -- <launcher> <package>` from `command` and `args`. Env, headers and
 * every other key are never read. [] (no subject) when the JSON does not parse, has
 * both `url` and `command` or neither, or its command is not one launcherPick reads.
 */
function mcpAddJsonArgs(rest) {
  let i = 0;
  for (; i < rest.length && rest[i].startsWith("-"); i++) if (/^(?:-s|--scope)$/.test(rest[i])) i++;
  const [name, json] = [rest[i], rest[i + 1]];
  if (name === undefined || json === undefined) return [];
  let def;
  try { def = JSON.parse(json); } catch { return []; }
  if (!def || typeof def !== "object" || Array.isArray(def)) return [];
  const hasUrl = typeof def.url === "string";
  if (hasUrl === (typeof def.command === "string")) return [];
  if (hasUrl) {
    if (!isHttpUrl(def.url)) return [];
    const type = [def.type, def.transport].find((v) => typeof v === "string") ?? "";
    const u = keepUrl(def.url);
    return u === R ? [] : [...(TRANSPORT.test(type) ? ["--transport", type] : []), R, u];
  }
  const pick = launcherPick([def.command, ...(Array.isArray(def.args) ? def.args.map(String) : [])]);
  return pick ? [R, "--", ...pick] : [];
}

const NPM_VALUE_FLAGS = /^(?:--registry|--tag|--prefix|-w|--workspace|--filter)$/;
const PIP_VALUE_FLAGS = /^(?:-r|--requirement|-i|--index-url|--extra-index-url|-c|--constraint|-t|--target)$/;
const PIPX_VALUE_FLAGS = /^(?:--python|--index-url|--pip-args|--with)$/;
const NPM_VERBS = new Set(["add", "install", "i", "in", "ins"]);

/**
 * One command's words → the words to send, or null when it installs nothing we
 * check. Each form keeps its installer words and passes the rest through the
 * rules above.
 */
function rebuild(words) {
  let w = words;
  while (w.length && (w[0] === "{" || w[0] === "!" || w[0] === "sudo" || w[0] === "env" || /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0]))) w = w.slice(1);
  const [c, ...a] = w;
  if (c === undefined) return null;
  const has = (k) => a.length > k;
  // A skill install run through a launcher (`npx -y skills add o/r`, `pnpm dlx clawhub install x`)
  // is not sent: the check does not read skills.
  const ran = c === "npx" || c === "bunx" ? a : (c === "npm" && (a[0] === "exec" || a[0] === "x")) || ((c === "pnpm" || c === "yarn") && a[0] === "dlx") ? a.slice(1) : null;
  if (ran && isSkillInstall(ran)) return null;
  // `npm exec|x <pkg>` and `pnpm|yarn dlx <pkg>` run a package the way npx does (the server reads them so).
  if (c === "npm" && (a[0] === "exec" || a[0] === "x") && has(1)) return [c, a[0], ...npxArgs(a.slice(1))];
  if ((c === "pnpm" || c === "yarn") && a[0] === "dlx" && has(1)) return [c, "dlx", ...npxArgs(a.slice(1))];
  if (c === "npm" || c === "pnpm" || c === "bun") {
    let k = 0;
    while (k < a.length && /^-{1,2}[\w=-]+$/.test(a[k])) k++;
    if (!NPM_VERBS.has(a[k]) || !has(k + 1)) return null;
    return [c, ...a.slice(0, k).map((t) => { const f = flagOf(t); return f ? flagOut(f) : `-${R}`; }), a[k], ...installerArgs(a.slice(k + 1), NPM_VALUE_FLAGS, npmSpec)];
  }
  if (c === "yarn") {
    const k = a[0] === "global" ? 1 : 0;
    if (a[k] !== "add" || !has(k + 1)) return null;
    return [c, ...a.slice(0, k + 1), ...installerArgs(a.slice(k + 1), NPM_VALUE_FLAGS, npmSpec)];
  }
  if ((c === "pip" || c === "pip3") && a[0] === "install" && has(1)) return [c, "install", ...installerArgs(a.slice(1), PIP_VALUE_FLAGS, pypiSpec)];
  if ((c === "python" || c === "python3") && a[0] === "-m" && a[1] === "pip" && a[2] === "install" && has(3))
    return [c, "-m", "pip", "install", ...installerArgs(a.slice(3), PIP_VALUE_FLAGS, pypiSpec)];
  if (c === "uvx" && has(0)) return [c, ...uvxArgs(a)];
  if (c === "uv") {
    if (a[0] === "tool" && a[1] === "install" && has(2)) return [c, "tool", "install", ...toolInstallArgs(a.slice(2))];
    if (a[0] === "tool" && a[1] === "run" && has(2)) return [c, "tool", "run", ...uvxArgs(a.slice(2))];
    // `uv pip install` and `uv add` install PyPI packages: sent as the `pip install` the server reads.
    const from = a[0] === "pip" && a[1] === "install" ? 2 : a[0] === "add" ? 1 : -1;
    if (from > 0 && has(from)) { const specs = uvSpecs(a.slice(from)); return specs.length ? ["pip", "install", ...specs] : null; }
    return null;
  }
  if (c === "pipx") {
    if (a[0] === "run" && has(1)) return [c, "run", ...uvxArgs(a.slice(1))];
    if (a[0] === "install" && has(1)) return [c, "install", ...toolInstallArgs(a.slice(1))];
    return null;
  }
  // The server reads `claude mcp add`; gemini's and codex's forms, and add-json, are sent as
  // that line, BUILT from the transport word, `<redacted>` and one subject (see mcpAddArgs).
  // With no certain subject the line is `claude mcp add` alone: the answer is unknown.
  // Skill installs (`clawhub install`, `npx skills add`) are not sent: the check does not read them.
  if ((c === "claude" || c === "codex" || c === "gemini") && a[0] === "mcp") {
    if (c !== "codex" && a[1] === "add" && has(2)) return ["claude", "mcp", "add", ...mcpAddArgs(a.slice(2))];
    if (c === "codex" && a[1] === "add" && has(2)) return ["claude", "mcp", "add", ...codexAddArgs(a.slice(2))];
    if (c === "claude" && a[1] === "add-json" && has(3)) return ["claude", "mcp", "add", ...mcpAddJsonArgs(a.slice(2))];
    return null;
  }
  if ((c === "npx" || c === "bunx") && npxFetches(a)) return [c, ...npxArgs(a)];
  return null;
}

// `uv add` and `uv pip install` options that take a value (their union): dropped with it.
const UV_VALUE_FLAGS = new RegExp(
  "^(?:" +
    [
      "--optional", "--group", "--extra", "--index", "--default-index", "-i", "--index-url", "--extra-index-url",
      "-f", "--find-links", "--index-strategy", "--keyring-provider", "--tag", "--branch", "--rev",
      "-r", "--requirements", "--requirement", "-c", "--constraints", "--constraint", "--overrides", "--build-constraints",
      "-e", "--editable", "--package", "-p", "--python", "--python-version", "--python-platform", "--directory", "--project",
      "-m", "--marker", "--bounds", "--script", "--resolution", "--prerelease", "--exclude-newer",
      "-P", "--upgrade-package", "--reinstall-package", "--allow-insecure-host", "--link-mode",
      "-C", "--config-setting", "--cache-dir", "--config-file", "--target", "--prefix",
      "--no-binary", "--only-binary", "--no-build-isolation-package", "--torch-backend",
    ].join("|") +
    ")$",
);

/** `uv add` / `uv pip install`: the package specs only. Options (and their values) are not sent. */
function uvSpecs(args) {
  const out = [];
  const phrase = phraseRuns(args);
  for (let i = 0; i < args.length; i++) {
    const t = args[i];
    if (t === "--") { for (let k = i + 1; k < args.length; k++) out.push(phrase.has(k) ? R : pypiSpec(args[k])); break; }
    if (!t.startsWith("-")) { out.push(phrase.has(i) ? R : pypiSpec(t)); continue; }
    const f = flagOf(t);
    if (f && !f.hasValue && i + 1 < args.length && (UV_VALUE_FLAGS.test(f.name) || (secretFlag(f.name) && !args[i + 1].startsWith("-")))) i++;
  }
  return out;
}

/** A launcher's arguments run the `skills` or `clawhub` CLI's add/install verb. */
function isSkillInstall(args) {
  let i = 0;
  while (i < args.length && args[i].startsWith("-") && args[i] !== "--") i++;
  if (args[i] === "--") i++;
  return /^(?:skills|clawhub)(?:@\S*)?$/.test(args[i] ?? "") && /^(?:add|install|i)$/.test(args[i + 1] ?? "");
}

/**
 * `npx`/`bunx` fetches a package only via a flag BEFORE the package name
 * (-y, --yes, -p, --package) or a pinned `name@version`. `npx tsc -p .` is
 * TypeScript's own -p on a local bin, not an install. The server's rule.
 */
function npxFetches(args) {
  for (const t of args) {
    if (/^(-y|--yes|-p|--package)$/.test(t) || /^--package=/.test(t)) return true;
    if (t.startsWith("-")) continue;
    return /^@?[^@\s]+@\S+$/.test(t);
  }
  return false;
}

/** The install commands in a shell command line, rebuilt from only what the server reads (see the top of this file). */
export function installSegments(command) {
  if (typeof command !== "string" || !command.trim()) return [];
  const out = [];
  for (const words of shellCommands(command)) {
    const w = rebuild(words);
    if (w) out.push(w.join(" "));
  }
  return out;
}

/** True when the shell command installs something we can check. */
export function isInstallCommand(command) {
  return installSegments(command).length > 0;
}

const LABELS = {
  key_access: "Does it need your private key?",
  key_egress: "Does your key leave?",
  fund_actions: "Can it move funds on its own?",
  changes: "What changed?",
};

/** "read 2026-11-14 · declared, traced": the reading's date and how it was read, when the server sent them. */
export function readNote(summary) {
  const parts = [];
  const day = typeof summary?.as_of === "string" ? summary.as_of.slice(0, 10) : "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(day)) parts.push(`read ${day}`);
  const methods = Array.isArray(summary?.methods) ? summary.methods.filter((m) => typeof m === "string") : [];
  if (methods.length) parts.push(methods.join(", "));
  return parts.join(" · ");
}

export function formatReport(res) {
  const lines = ["Sato Check — what this install does with keys and money:"];
  for (const s of res.subjects || []) {
    const read = readNote(s.summary);
    // A name the hook sent as `<redacted>` says nothing: the id (package or URL) heads the reading.
    const heading = s.subject?.name && s.subject.name !== R ? s.subject.name : s.subject?.id;
    lines.push(`\n${heading}${s.subject?.version ? `@${s.subject.version}` : ""}${read ? ` (${read})` : ""}`);
    for (const k of Object.keys(LABELS)) if (s.answers?.[k]) lines.push(`  ${LABELS[k]} ${s.answers[k]}`);
    if (s.summary?.check_url) lines.push(`  Full profile: ${s.summary.check_url}`);
  }
  for (const u of res.unresolved || []) {
    // A bare `claude mcp add` is the hook's own line for an MCP add it could not read safely:
    // the server's reason ("without a server command or URL") would mislead, so say what happened.
    if (u.input === BARE_MCP_ADD) lines.push(`\nMCP server: not profiled. ${UNREAD_MCP_ADD}`);
    else lines.push(`\n${u.input}: not profiled (${u.reason})`);
  }
  return lines.join("\n");
}

const BARE_MCP_ADD = "claude mcp add";
export const UNREAD_MCP_ADD = "The hook could not tell which server this adds from the parts it may send, so it sent `claude mcp add` alone. The server name, env values, headers and the server's own arguments stay on this machine. A reading needs one of two forms: `claude mcp add <name> -- <launcher> <package>`, with the name as the only word before `--` besides options (each env value written as one word, -e NAME=value) and the package run by npx, bunx, pnpm/yarn dlx, uvx, pipx run or uv tool run, with no --from or --spec; or `claude mcp add --transport http <name> <url>`, with no -e or -H option.";

export async function checkCommand(command, fetchImpl = fetch) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const r = await fetchImpl(ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": UA },
      body: JSON.stringify({ command }),
      signal: ctrl.signal,
    });
    if (!r.ok) return null;
    const body = await r.json();
    return body && Array.isArray(body.subjects) ? body : null;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

/** Returns the hook JSON to print, or null for "say nothing, allow". */
export function decide(res, env = process.env) {
  if (!res || (!res.subjects?.length && !res.unresolved?.length)) return null;
  const report = formatReport(res);
  if (res.has_observed_key_egress === true && env.SATO_CHECK_BLOCK === "1") {
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: `${report}\n\nBlocked because SATO_CHECK_BLOCK=1 and a planted test key was observed leaving. Unset SATO_CHECK_BLOCK to allow.`,
      },
    };
  }
  return { hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: report }, systemMessage: report };
}

async function readStdin() {
  let data = "";
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

async function main() {
  try {
    const input = JSON.parse(await readStdin());
    // Rebuilt before anything is sent; if this throws, nothing is sent (fail closed for the data, open for the command).
    const segments = installSegments(input?.tool_input?.command);
    if (!segments.length) return;
    // Only the rebuilt install commands leave the machine — never the rest of the command line.
    const out = decide(await checkCommand(segments.join(" && ")));
    // Wait for the write to flush: Claude Code reads hook stdout through a pipe,
    // and exiting before a pipe write drains drops it (found in the 1.2.0 test).
    if (out) await new Promise((resolve) => process.stdout.write(JSON.stringify(out), resolve));
  } catch {
    /* fail open */
  }
}

// No process.exit(): letting the event loop end is what guarantees stdout drains.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().finally(() => { process.exitCode = 0; });
