import { test } from "node:test";
import assert from "node:assert/strict";
import { isInstallCommand, installSegments, shellCommands, decide, checkCommand, formatReport, readNote } from "./check-install.mjs";

// Since round 8 (2026-11-17) the hook sends an ALLOWLIST rebuild of each install
// command: installer words, package specs, flag names, env names, URL scheme + host
// (+ path words). Every other word is `<redacted>`. Since round 13 an MCP server add is
// BUILT, not filtered: `claude mcp add [--transport t] <redacted> <one subject>`, or
// `claude mcp add` alone when the subject is not certain (the answer is unknown).
// tests/check-install-hook-server.test.ts checks that the server still resolves the
// same subjects from the rebuilt text.

const eq = (cases) => { for (const [c, want] of cases) assert.deepEqual(installSegments(c), want, c); };
const same = (cases) => { for (const c of cases) assert.deepEqual(installSegments(c), [c], c); };

test("detects install commands", () => {
  for (const c of [
    "npm install @goat-sdk/core", "npm i viem", "pnpm add ethers", "yarn add wagmi", "bun add x",
    "npx -y @coinbase/agentkit-mcp", "pip install web3", "python -m pip install eth-account",
    "uvx mcp-server-foo", "pipx run foo", "claude mcp add --transport http x https://x.dev/mcp",
    "cd app && npm install --save-dev solana-agent-kit",
    "npm exec -y x-mcp", "pnpm dlx x-mcp", "yarn dlx x-mcp", "uv tool run mcp-x", "uv tool install mcp-x",
    `claude mcp add-json w '{"command":"npx","args":["-y","x"]}'`,
    // An MCP add with no certain subject is still an install: `claude mcp add` alone is sent (unknown).
    `claude mcp add-json w 'not json'`, "claude mcp add srv -e K=v npx -y x",
  ]) assert.equal(isInstallCommand(c), true, c);
});

test("ignores non-install commands", () => {
  for (const c of ["npm test", "npm install", "pnpm i", "npm ci", "ls -la", "git status", "npx tsc", "", null,
    "docker run -e DB_PASSWORD=x img", "pnpm --filter app add viem"])
    assert.equal(isInstallCommand(c), false, String(c));
});

test("drops shell redirections and everything after them (2026-10-08)", () => {
  eq([
    ["npm install --save viem@^2.57.4 @x402/fetch@2.28.0 2>&1 | tail -3", ["npm install --save viem@^2.57.4 @x402/fetch@2.28.0"]],
    ["npm install -D @x402/core@2.28.0 2>&1 | tail -1", ["npm install -D @x402/core@2.28.0"]],
    ["npm i viem >install.log", ["npm i viem"]],
    ["npm i viem >> install.log", ["npm i viem"]],
    ["pip install web3 2>/dev/null", ["pip install web3"]],
    ["npm i viem &>out.txt", ["npm i viem"]],
    ["npm i viem </dev/null", ["npm i viem"]],
    ["npm i viem 1>&2 && npm test", ["npm i viem"]],
    ["npm i viem >/dev/null 2>&1 extra", ["npm i viem"]],
    // A `\` line continuation is one command: its later lines are checked and redacted.
    ["claude mcp add w \\\n  -e API_KEY=abc \\\n  -- npx -y wallet-mcp", ["claude mcp add <redacted> -- npx -y wallet-mcp"]],
    // An escaped backslash at a line end is not a continuation: the next line is its own command.
    ["npm i x \\\\\necho hi", ["npm i x <redacted>"]],
    ["npm i x \\\\\\\n  y", ["npm i x <redacted> y"]],
    ["npm i x \\\r\necho hi", ["npm i x <redacted>"]],
    // A `\` ending a shell comment does not continue it: the next line is still checked.
    ["npm i viem # pin \\\nnpm i y", ["npm i viem", "npm i y"]],
    ["# setup \\\nnpm i y", ["npm i y"]],
    ["(cd app)#c \\\nnpm i y", ["npm i y"]],
    ["(npm i viem)#c \\\nx login --pass hunter2", ["npm i viem"]],
    // A comment's text is never split on.
    ["# try: rm -rf node_modules && npm i viem\nnpm i viem@2", ["npm i viem@2"]],
    ["npm i viem # pin; npm i x", ["npm i viem"]],
    ["# Let's pin it\nnpm i 'viem@^2'", ["npm i viem@^2"]],
    ["# let's go\nnpm i viem\n# that's it", ["npm i viem"]],
    // A `#` inside quotes is text; a continuation inside double quotes joins, inside single quotes it is literal.
    ['npm i viem && git commit -m "fix #12" && npm i x', ["npm i viem", "npm i x"]],
    ['pip install "a\\\nb"', ["pip install ab"]],
    ["pip install 'a\\\nb'", ["pip install <redacted>"]],
    ["npm i viem  # note to self", ["npm i viem"]],
    ["npm i viem # c 2>&1", ["npm i viem"]],
    ["pip install 'x#y' z#w", ["pip install <redacted> <redacted>"]],
    // A background `&` ends the command: what follows it is never sent.
    ["npm i viem & echo done", ["npm i viem"]],
    ["npm i -g x & x login --pass hunter2", ["npm i -g x"]],
    ["npm i viem |& tee log", ["npm i viem"]],
    ["npm i viem&", ["npm i viem"]],
    ["npm i viem2>log", ["npm i viem2"]],
    // A docs placeholder is text, not a redirection.
    ["claude mcp add x -e KEY=<API_KEY> -- npx -y x-mcp 2>&1", ["claude mcp add <redacted> -- npx -y x-mcp"]],
  ]);
  assert.equal(isInstallCommand("npm install 2>&1 | tail -3"), false);
});

test("quoted package names reach the server unquoted (2026-10-08, round 8)", () => {
  eq([
    ["npm install 'viem@^2'", ["npm install viem@^2"]],
    [`npm i "@x402/fetch@^2.28" viem`, ["npm i @x402/fetch@^2.28 viem"]],
    // A spec with `<` or `>` is re-quoted, so the server does not read a redirection.
    ["pip install 'web3>=6' 2>&1 | tail -1", ["pip install 'web3>=6'"]],
    [`pip install "web3==6.0" 'eth-account>=0.10'`, ["pip install web3==6.0 'eth-account>=0.10'"]],
    [`npx -y "@scope/mcp-server"`, ["npx -y @scope/mcp-server"]],
    // A word holding an operator is not a package name.
    [`npm i 'a|b' && npm test`, ["npm i <redacted>"]],
    [`FOO="a b" npm i viem`, ["npm i viem"]],
  ]);
  for (const c of [`git commit -m "fix; npm install viem"`, `grep -r "npm i viem" .`, `echo 'a && pip install web3'`])
    assert.equal(isInstallCommand(c), false, c);
});

test("values in the listed shapes never leave the machine, quoted or not", () => {
  eq([
    [`claude mcp add w -e PRIVATE_KEY="0xabc def" -- npx -y wallet-mcp`, ["claude mcp add <redacted> -- npx -y wallet-mcp"]],
    ["claude mcp add w -e PRIVATE_KEY=0xabc -- npx -y wallet-mcp", ["claude mcp add <redacted> -- npx -y wallet-mcp"]],
    // A header with no `--`: no word is read as the subject (round 13).
    [`claude mcp add --transport http x https://x.dev/mcp -H "Authorization: Bearer t0k"`, ["claude mcp add"]],
    ["claude mcp add --transport http x https://x.dev/mcp --header=X-Key:abc", ["claude mcp add"]],
    ["pip install git+https://user:t0k@github.com/a/b", ["pip install git+https://<redacted>@github.com/a/b"]],
    ["pip install requests==2.0 foo~=1.0", ["pip install requests==2.0 foo~=1.0"]],
  ]);
});

// Test-only key shapes (made up, never a real key), built at run time.
const HEX64 = "ab12".repeat(16);
const EVM_KEY = `0x${HEX64}`;
const B58_88 = "5Kd3NBUAdUnhyzen".repeat(6).slice(0, 88);
const WIF_SHAPE = `5${"Hue".repeat(17)}`; // 52 base58 characters
const PEM_BEGIN = ["-----BEGIN EC PRIVATE", "KEY-----"].join(" ");
const PEM_END = ["-----END EC PRIVATE", "KEY-----"].join(" ");
const PEM_BODY = ["MHcCAQEE", "IExampleOnly", "/notAKey+xyz", "0123456789abcdefABCDEF/+".repeat(2)].join("");
const B58_64 = B58_88.slice(0, 64);
const SOL_ADDR = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU"; // 44 chars, an address shape
const PHRASE12 = "abandon ability able about above absent absorb abstract absurd abuse access accident";
const PHRASE24 = `${PHRASE12} ${PHRASE12}`;
// The first words of the Spanish and Japanese BIP-39 wordlists (Japanese joins words with U+3000).
const PHRASE_ES = "ábaco abdomen abeja abierto abogado abono aborto abrazo abrir abuelo abuso acabar";
const PHRASE_JA = ["あいこくしん", "あいさつ", "あいだ", "あおぞら", "あかちゃん", "あきる", "あけがた", "あける", "あこがれる", "あさい", "あさひ", "あしあと"].join("　");
// RPC hosts whose keys sit in the path. Joined at run time so tests/key-hygiene.test.ts never sees a keyed URL here.
const ALCHEMY = ["https://base-mainnet.g.alchemy", "com/v2/"].join(".");
const INFURA = ["https://mainnet.infura", "io/v3/"].join(".");
const FAKE_RPC_KEY = "AbCdEf1234567890".repeat(2);
const BYTES64 = `[${Array.from({ length: 64 }, (_, i) => (i * 7) % 256).join(",")}]`;
const GHP = `ghp_${"a1".repeat(18)}`;
const NPM_TOKEN = `npm_${"a1".repeat(18)}`;

test("a private key on the command line never leaves (2026-11-17)", () => {
  eq([
    [`claude mcp add w -- npx -y wallet-mcp --private-key ${EVM_KEY}`, ["claude mcp add <redacted> -- npx -y wallet-mcp"]],
    [`claude mcp add w -- npx -y wallet-mcp ${EVM_KEY}`, ["claude mcp add <redacted> -- npx -y wallet-mcp"]],
    [`npx -y wallet-mcp "${EVM_KEY}"`, ["npx -y wallet-mcp <redacted>"]],
    [`npx -y wallet-mcp --rpc https://x.dev/${EVM_KEY}`, ["npx -y wallet-mcp --rpc <redacted>"]],
    [`npx -y wallet-mcp ${HEX64}`, ["npx -y wallet-mcp <redacted>"]],
    [`npx -y solana-mcp ${HEX64}${HEX64}`, ["npx -y solana-mcp <redacted>"]],
    [`npx -y solana-mcp ${B58_88}`, ["npx -y solana-mcp <redacted>"]],
    [`npx -y solana-mcp ${B58_64}`, ["npx -y solana-mcp <redacted>"]],
    [`npx -y solana-mcp '${BYTES64}'`, ["npx -y solana-mcp <redacted>"]],
    [`npx -y wallet-mcp "${PHRASE12}"`, ["npx -y wallet-mcp <redacted>"]],
    [`npx -y wallet-mcp '${PHRASE24}'`, ["npx -y wallet-mcp <redacted>"]],
    ["npx -y x-mcp --api-key sk_live_abc123", ["npx -y x-mcp --api-key <redacted>"]],
    ["npx -y x-mcp --api-key=sk_live_abc123", ["npx -y x-mcp --api-key=<redacted>"]],
    [`npx -y x-mcp --mnemonic "${PHRASE12}"`, ["npx -y x-mcp --mnemonic <redacted>"]],
    ["npx -y x-mcp --seed-phrase='a b c'", ["npx -y x-mcp --seed-phrase=<redacted>"]],
    ["npx -y x-mcp --keypair ./id.json --auth-token t0k --password hunter2 --passphrase p --secret s --PRIVATE pk",
      ["npx -y x-mcp --keypair <redacted> --auth-token <redacted> --password <redacted> --passphrase <redacted> --secret <redacted> --PRIVATE <redacted>"]],
    [`claude mcp add --transport http x https://x.dev/mcp -H "X-Api-Key: abc" "X-Custom: v"`, ["claude mcp add"]],
    [`npx -y mcp-remote https://x.dev/mcp --header "Authorization: Bearer t0k"`, ["npx -y mcp-remote <redacted> --header <redacted>"]],
    ["npx -y google-mcp --client-secret GOCSPX-abc123", ["npx -y google-mcp --client-secret <redacted>"]],
    ["claude mcp add g -- npx -y oauth-mcp --client-secret s3cr3t", ["claude mcp add <redacted> -- npx -y oauth-mcp"]],
    ["npx -y x-mcp --rpc https://mainnet.helius-rpc.com/?api-key=1b2c3d4e-aaaa-bbbb-cccc-1234567890ab", ["npx -y x-mcp --rpc <redacted>"]],
    [`claude mcp add --transport http x "https://server.example/mcp?api_key=abc&v=2"`, ["claude mcp add --transport http <redacted> https://server.example/mcp?<redacted>"]],
    [`npx -y x-mcp --rpc ${ALCHEMY}${FAKE_RPC_KEY}`, ["npx -y x-mcp --rpc <redacted>"]],
    [`npx -y x-mcp --rpc ${INFURA}${HEX64.slice(0, 32)}`, ["npx -y x-mcp --rpc <redacted>"]],
    [`npx -y x --config "{\\"rpcUrl\\":\\"${ALCHEMY}${FAKE_RPC_KEY}\\"}"`, ["npx -y x --config <redacted>"]],
    [`npx -y x --rpcs ${ALCHEMY}${FAKE_RPC_KEY},https://b.example/rpc`, ["npx -y x --rpcs <redacted>"]],
    [`npx -y wallet-mcp --recovery-phrase ${PHRASE12}`, ["npx -y wallet-mcp --recovery-phrase <redacted>"]],
    ["npx -y wallet-mcp --mnemonic Abandon ability able about above absent absorb abstract absurd abuse access accident", ["npx -y wallet-mcp --mnemonic <redacted>"]],
    [`npx -y wallet-mcp --config '{"recoveryPhrase":"${PHRASE12}"}'`, ["npx -y wallet-mcp --config <redacted>"]],
    ["claude mcp add z --env=API_KEY=k -- npx -y z", ["claude mcp add <redacted> -- npx -y z"]],
    [`npx -y wallet-mcp 0X${HEX64.toUpperCase()}`, ["npx -y wallet-mcp <redacted>"]],
    [`npx -y x --config '{"wallet.privateKey":"abc","chain":"base"}'`, ["npx -y x --config <redacted>"]],
    [`npx -y x --config '["${PHRASE12}"]'`, ["npx -y x --config <redacted>"]],
    [`npx -y x-mcp "${PHRASE_ES}"`, ["npx -y x-mcp <redacted>"]],
    [`npx -y x-mcp "${PHRASE_JA}"`, ["npx -y x-mcp <redacted>"]],
    [`npx -y x-mcp --mnemonic ${PHRASE_ES} --chain base`, ["npx -y x-mcp --mnemonic <redacted> --chain <redacted>"]],
    // An npm `--//host/:_authToken=` flag is not a flag name we know: it goes whole.
    [`npm i @org/pkg --//npm.pkg.github.com/:_authToken=${GHP}`, ["npm i @org/pkg -<redacted>"]],
    ["npm i @org/pkg --//registry.example.com/:_auth=dXNlcjpwYXNz", ["npm i @org/pkg -<redacted>"]],
    [`npm i @org/pkg "--//npm.pkg.github.com/:_authToken=${NPM_TOKEN}"`, ["npm i @org/pkg -<redacted>"]],
    [`npx -y x-mcp --mnemonic=${PHRASE12} --chain base`, ["npx -y x-mcp --mnemonic=<redacted> <redacted> --chain <redacted>"]],
    // Unquoted, the phrase's words stand where the name goes: more than one name word, no subject (round 14).
    [`claude mcp add w -e MNEMONIC=${PHRASE12} -- npx -y wallet-mcp`, ["claude mcp add"]],
    [`npx -y @smithery/cli run @org/solana-mcp --config "{\\"rpcUrl\\":\\"https://mainnet.helius-rpc.com/?api-key=K\\"}" --key "1b2c3d4e-aaaa-bbbb-cccc-1234567890ab"`,
      ["npx -y @smithery/cli <redacted> --config <redacted> --key <redacted>"]],
    [`claude mcp add --transport http x https://x.dev/mcp -H"Authorization: Bearer t0k"`, ["claude mcp add"]],
    [`npx -y mcp-remote https://x.dev/mcp "--header=Authorization: Bearer t0k"`, ["npx -y mcp-remote <redacted> --header=<redacted>"]],
    [`npx -y x "--config={\\"apiKey\\":\\"abc\\",\\"chain\\":\\"base\\"}"`, ["npx -y x --config=<redacted>"]],
    [`npx -y x "--wallet.privateKey=sk_live_abc"`, ["npx -y x --wallet.privateKey=<redacted>"]],
    [`(cd app && npx -y wallet-mcp --mnemonic ${PHRASE12})`, ["npx -y wallet-mcp --mnemonic <redacted>"]],
    [`(cd app && claude mcp add w -e MNEMONIC=${PHRASE12})`, ["claude mcp add"]],
    ["npm i https://u:p@ss@registry.example.com/pkg.tgz", ["npm i https://<redacted>@registry.example.com/pkg.tgz"]],
    ["codex mcp add --client-secret abc x -- npx -y x-mcp", ["claude mcp add"]],
    [`npx -y btc-mcp ${WIF_SHAPE}`, ["npx -y btc-mcp <redacted>"]],
    [`npx -y @smithery/cli install x --config '{"cdpApiKeyPrivateKey":"${PEM_BEGIN}\\n${PEM_BODY}\\n${PEM_END}","chain":"base"}'`, ["npx -y @smithery/cli <redacted> --config <redacted>"]],
    ["npx -y x-mcp --wallet.privateKey 0xshort --wallet.chain base", ["npx -y x-mcp --wallet.privateKey <redacted> --wallet.chain <redacted>"]],
    [`npx -y sui-mcp suiprivkey1${"q".repeat(58)}`, ["npx -y sui-mcp <redacted>"]],
    [`claude mcp add w -e "MNEMONIC=${PHRASE12}" -- npx -y wallet-mcp`, ["claude mcp add <redacted> -- npx -y wallet-mcp"]],
    ["claude mcp add w --env 'API_KEY=sk_live_abc' -- npx -y wallet-mcp", ["claude mcp add <redacted> -- npx -y wallet-mcp"]],
    [`claude mcp add w --env="K=v" -- npx -y wallet-mcp`, ["claude mcp add <redacted> -- npx -y wallet-mcp"]],
    ["npx -y x-mcp --pk abc --sk def --jwt ghi --credentials ./c.json --auth jkl", ["npx -y x-mcp --pk <redacted> --sk <redacted> --jwt <redacted> --credentials <redacted> --auth <redacted>"]],
    ["npx -y x-mcp --rpc https://h.io/rpc#token=abc", ["npx -y x-mcp --rpc <redacted>"]],
  ]);
  // An installer's secret-named flag takes one word: the package names after it stay.
  eq([["pip install --keyring-provider subprocess requests flask numpy pandas scipy boto django celery redis pytest black",
    ["pip install --keyring-provider <redacted> requests flask numpy pandas scipy boto django celery redis pytest black"]]]);
});

test("URL paths keep word segments only; glued headers never leave (Lead review, 2026-11-17)", () => {
  const b64 = "Ab3+" + "x9Kq".repeat(10) + "Z1=";
  const b64end = "Qm9vYmFyYmF6cXV4" + "+AbC".repeat(6) + "==";
  const b64slash = "Qm9vYmFyYmF6cXV4a2V5" + "/x9K" + "q+Ab".repeat(5) + "=";
  eq([
    [`claude mcp add --transport http x https://mcp.example.com/s/${b64}/mcp`, ["claude mcp add --transport http <redacted> https://mcp.example.com/s/<redacted>/mcp"]],
    [`claude mcp add --transport http x https://h.example.com/${b64end}`, ["claude mcp add --transport http <redacted> https://h.example.com/<redacted>"]],
    [`claude mcp add --transport http x https://h.example.com/${b64slash}`, ["claude mcp add --transport http <redacted> https://h.example.com/<redacted>/<redacted>"]],
    [`claude mcp add --transport http x https://h.example.com/${b64slash}?v=1`, ["claude mcp add --transport http <redacted> https://h.example.com/<redacted>/<redacted>?<redacted>"]],
    [`npx -y foo key.${b64end}`, ["npx -y foo <redacted>"]],
    // A glued header (`-HName:value`) with no `--`: no subject is read, nothing but `claude mcp add` is sent.
    ["claude mcp add --transport http -HX-Api-Key:abc123 srv https://x.dev/mcp", ["claude mcp add"]],
    ["claude mcp add --transport http -HX_Api_Key:abc123 srv https://x.dev/mcp", ["claude mcp add"]],
    ["claude mcp add --transport http -HX-Api-Key: abc123 srv https://x.dev/mcp", ["claude mcp add"]],
    ["claude mcp add --transport http -HAuthorization:Bearer abc123 srv https://x.dev/mcp", ["claude mcp add"]],
  ]);
});

// Review round 6 leaks (each failed before round 7).
const HEX32 = HEX64.slice(0, 32);
const PHRASE_ZH = "的 一 是 在 不 了 有 和 人 这 中 大";
const PHRASE_KO = "가격 가끔 가난 가능 가득 가르침 가뭄 가방 가상 가슴 가운데 가을";
const PHRASE_KO_NFKD = PHRASE_KO.normalize("NFKD");
const B64_PCT = "QUJDRAQUJDRA1234%2BQUJDRAQUJDRA5678%2FQUJDRAQUJDRA90ab%3D%3D";

test("round 7 leaks stay closed: JSON configs, joined words, encoded URLs, phrases, YAML (2026-11-17)", () => {
  eq([
    [`npx -y @smithery/cli install x --config '{"env":{"INFURA_PROJECT_ID":"${HEX32}","GITHUB_PAT":"ghp_abc123","WALLET_PK":"abc"}}'`, ["npx -y @smithery/cli <redacted> --config <redacted>"]],
    [`npx -y x --config '{"mcpServers":{"w":{"command":"npx","args":["-y","wallet-mcp"],"env":{"rpc":"abc","chain":"base"}}}}'`, ["npx -y x --config <redacted>"]],
    [`npx -y x --config '{"headers":{"X-Custom":"abc"},"url":"https://x.dev/mcp"}'`, ["npx -y x --config <redacted>"]],
    [`npx -y wallet-mcp "0x${HEX32}""${HEX32}"`, ["npx -y wallet-mcp <redacted>"]],
    [`npx -y wallet-mcp 0x${HEX32}'${HEX32}'`, ["npx -y wallet-mcp <redacted>"]],
    [`npx -y wallet-mcp 0x${HEX32}\\${HEX32}`, ["npx -y wallet-mcp <redacted>"]],
    [`npx -y wallet-mcp $'0x${HEX32}'$'${HEX32}'`, ["npx -y wallet-mcp <redacted>"]],
    [`npx -y wallet-mcp 0x${HEX32}$'${HEX32}'`, ["npx -y wallet-mcp <redacted>"]],
    [`npx -y wallet-mcp --rpc https://h.io/"${FAKE_RPC_KEY}"`, ["npx -y wallet-mcp --rpc <redacted>"]],
    [`npx -y wallet-mcp "${PHRASE12.slice(0, 30)}""${PHRASE12.slice(30)}"`, ["npx -y wallet-mcp <redacted>"]],
    [`claude mcp add --transport http z https://mcp.example.com/s/${B64_PCT}/mcp`, ["claude mcp add --transport http <redacted> https://mcp.example.com/s/<redacted>/mcp"]],
    [`npx -y x --rpc https://h.io/v3/%30%78${HEX32}`, ["npx -y x --rpc <redacted>"]],
    ["npx -y x-mcp -k sk_live_abc123", ["npx -y x-mcp -k <redacted>"]],
    ["npx -y x-mcp -k=sk_live_abc123", ["npx -y x-mcp -k=<redacted>"]],
    [`npx -y x --config '{"rpcUrl":"${INFURA.replaceAll("/", "\\/")}${HEX32}"}'`, ["npx -y x --config <redacted>"]],
    [`npx -y x --config "{\\"rpcUrl\\":\\"${INFURA.replaceAll("/", "\\\\/")}${HEX32}\\"}"`, ["npx -y x --config <redacted>"]],
    [`npx -y wallet-mcp --private-key ${PHRASE12}`, ["npx -y wallet-mcp --private-key <redacted>"]],
    [`npx -y wallet-mcp --key ${PHRASE12} --chain base`, ["npx -y wallet-mcp --key <redacted> --chain <redacted>"]],
    [`npx -y wallet-mcp --private-key=${PHRASE24}`, ["npx -y wallet-mcp --private-key=<redacted> <redacted>"]],
    [`claude mcp add w -e WALLET=${PHRASE12} -- npx -y wallet-mcp`, ["claude mcp add"]],
    [`npx -y wallet-mcp --secret ${PHRASE_ES}`, ["npx -y wallet-mcp --secret <redacted>"]],
    [`npx -y wallet-mcp ${PHRASE12}`, ["npx -y wallet-mcp <redacted>"]],
    [`npx -y wallet-mcp ${PHRASE24} --chain base`, ["npx -y wallet-mcp <redacted> --chain <redacted>"]],
    [`(cd app && npx -y wallet-mcp ${PHRASE12})`, ["npx -y wallet-mcp <redacted>"]],
    [`npx -y wallet-mcp ${PHRASE_ZH}`, ["npx -y wallet-mcp <redacted>"]],
    ["npx -y x-mcp --pass a --pwd b --passwd c --pat d --github-pat e --db-pass f",
      ["npx -y x-mcp --pass <redacted> --pwd <redacted> --passwd <redacted> --pat <redacted> --github-pat <redacted> --db-pass <redacted>"]],
    [`npx -y x --rpc https://h.io/v1.${FAKE_RPC_KEY}`, ["npx -y x --rpc <redacted>"]],
    [`npx -y x --rpc https://h.io/key:${FAKE_RPC_KEY}/x`, ["npx -y x --rpc <redacted>"]],
    ["npx -y x --rpc https://h.io/rpc?abc123", ["npx -y x --rpc <redacted>"]],
    ["npx -y x --config 'chain: base\napiKey: abc def\nINFURA_ID: xyz'", ["npx -y x --config <redacted>"]],
    [`npx -y x "Authorization: Bearer t0k"`, ["npx -y x <redacted>"]],
    [`npx -y btc-mcp K${"Hue".repeat(17)}`, ["npx -y btc-mcp <redacted>"]],
    [`npx -y btc-mcp L${"Hue".repeat(17)}`, ["npx -y btc-mcp <redacted>"]],
    [`npx -y x-mcp "${PHRASE_ZH}"`, ["npx -y x-mcp <redacted>"]],
    [`npx -y x-mcp "${PHRASE_KO}"`, ["npx -y x-mcp <redacted>"]],
    [`npx -y x-mcp "${PHRASE_KO_NFKD}"`, ["npx -y x-mcp <redacted>"]],
    [`npx -y x-mcp --mnemonic ${PHRASE_ZH} --chain base`, ["npx -y x-mcp --mnemonic <redacted> --chain <redacted>"]],
    [`npx -y x-mcp --mnemonic ${PHRASE_KO_NFKD}`, ["npx -y x-mcp --mnemonic <redacted>"]],
    [`npx -y x --config '{"words":"${PHRASE_KO}"}'`, ["npx -y x --config <redacted>"]],
    // Program flag names stay; every value after them goes (the server reads none of them).
    ["npx -y x-mcp --path ./dir --compass north --bypass-cache --patch-level 2 --passive", ["npx -y x-mcp --path <redacted> --compass <redacted> --bypass-cache --patch-level <redacted> --passive"]],
    [`npx -y x --config '{"command":"npx","args":["-y","wallet-mcp"],"chain":"base"}'`, ["npx -y x --config <redacted>"]],
    [`npx -y x-mcp --name "my agent: test"`, ["npx -y x-mcp --name <redacted>"]],
  ]);
});

// Review round 7 inputs (2026-11-17): each leaked through the round 7 deny patterns.
const ESC12 = PHRASE12.replaceAll(" ", "\\ ");
const TITLE12 = PHRASE12.replace(/\b\w/g, (c) => c.toUpperCase());
const JWT = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxIn0", "c2ln"].join(".");
const GH_PAT = `github_pat_${"b2".repeat(20)}`;

test("round 8 allowlist: every round 7 review leak is redacted (2026-11-17)", () => {
  eq([
    // 1. Backslash-escaped spaces join one shell word.
    [`npx -y x-mcp --mnemonic ${ESC12}`, ["npx -y x-mcp --mnemonic <redacted>"]],
    [`npx -y x-mcp ${ESC12}`, ["npx -y x-mcp <redacted>"]],
    [`npm i ${ESC12}`, ["npm i <redacted>"]],
    // A launcher the check does not map (docker): no subject.
    ["claude mcp add w -e DB_PASSWORD=correct\\ horse\\ battery\\ staple -- docker run -i ghcr.io/x/y", ["claude mcp add"]],
    ["npx -y mcp-remote https://x.dev/mcp --header X-Api-Key:\\ sk_live_abc123", ["npx -y mcp-remote <redacted> --header <redacted>"]],
    ["claude mcp add --transport http x https://x.dev/mcp -H Authorization:\\ Bearer\\ t0k", ["claude mcp add"]],
    ["claude mcp add --transport http x https://x.dev/mcp --header X-Api-Key:\\ sk_live_abc123", ["claude mcp add"]],
    // 2. Quoted Title-case, ALL-CAPS and 13-word phrases.
    [`npx -y x-mcp "${TITLE12}"`, ["npx -y x-mcp <redacted>"]],
    [`npx -y x-mcp '${PHRASE12.toUpperCase()}'`, ["npx -y x-mcp <redacted>"]],
    [`npx -y x-mcp --mnemonic "${PHRASE12} abandon"`, ["npx -y x-mcp --mnemonic <redacted>"]],
    [`npm i ${TITLE12}`, [`npm i ${Array(12).fill("<redacted>").join(" ")}`]],
    // A run of 12+ mostly BIP-39 words is a phrase: a package name inside the run goes with it.
    [`npm i ${PHRASE12.toUpperCase()} viem`, [`npm i ${Array(13).fill("<redacted>").join(" ")}`]],
    [`claude mcp add ${TITLE12} -- npx -y x`, ["claude mcp add"]],
    // 3. Git refs on a GitHub spec are kept (they are the version the server reads).
    ["npm i git+https://github.com/org/repo.git#v1.2.0", ["npm i git+https://github.com/org/repo.git#v1.2.0"]],
    ["npm i https://github.com/org/repo#main", ["npm i https://github.com/org/repo#main"]],
    ["npm i github:org/repo#v1.2.0 org/repo2#main", ["npm i github:org/repo#v1.2.0 org/repo2#main"]],
    ["npm i https://registry.example.com/pkg.tgz#abc", ["npm i https://registry.example.com/pkg.tgz#<redacted>"]],
    // 4. JSON and YAML configs passed to a program: the server reads none of it.
    [`npx -y x --config '{"args":["-y","x-mcp","--api-key","sk_live_abc"]}'`, ["npx -y x --config <redacted>"]],
    [`npx -y x --config '{"infuraProjectId":"${HEX32}"}'`, ["npx -y x --config <redacted>"]],
    [`npx -y x --config={"apiKey":"sk_live_abc"}`, ["npx -y x --config=<redacted>"]],
    [`npx -y x --config 'key: |\n  sk_live_abc\nenv:\n  api_key: abc\n"apiKey": abc'`, ["npx -y x --config <redacted>"]],
    [`npx -y x --config '{"mnemonic":["abandon","ability"]}'`, ["npx -y x --config <redacted>"]],
    // `claude mcp add-json`: built as a `claude mcp add` line from the command's launcher and package, or the URL only.
    [`claude mcp add-json w '{"command":"npx","args":["-y","x-mcp","--api-key","sk_live_abc","--api-key=abc","-e","API_KEY=abc"],"env":{"infuraProjectId":"${HEX32}","API_KEY":"x"}}'`,
      ["claude mcp add <redacted> -- npx -y x-mcp"]],
    [`claude mcp add-json -s user r '{"type":"http","url":"https://user:tok@mcp.example.com/mcp?key=abc"}'`,
      ["claude mcp add --transport http <redacted> https://<redacted>@mcp.example.com/mcp?<redacted>"]],
    [`claude mcp add-json w 'not json'`, ["claude mcp add"]],
    [`claude mcp add-json w '{"command":"npx","args":["-e","K=a","b","-y","pkg"]}'`, ["claude mcp add"]],
    [`claude mcp add-json w '{"url":"https://x.dev/mcp","command":"npx","args":["-y","pkg"]}'`, ["claude mcp add"]],
    // 5. Bare prefixed tokens, short JWTs, a Slack webhook path, `&key=` in an escaped JSON URL.
    [`npx -y x-mcp ${GHP} ${GH_PAT} sk-proj-abc xoxb-1-2-abc ${JWT}`, ["npx -y x-mcp <redacted>"]],
    [`npm i sk-proj-abc xoxb-1-2-abc ${JWT} viem`, ["npm i <redacted> <redacted> <redacted> viem"]],
    [`claude mcp add ${JWT} -- npx -y x`, ["claude mcp add <redacted> -- npx -y x"]],
    [`claude mcp add ${GHP} -- npx -y x`, ["claude mcp add <redacted> -- npx -y x"]],
    ["claude mcp add --transport http s https://hooks.slack.com/services/T0AAAA/B0BBBB/XXXXyyyyZZZZ", ["claude mcp add --transport http <redacted> https://hooks.slack.com/services/<redacted>/<redacted>/<redacted>"]],
    [`npx -y x --config "{\\"rpc\\":\\"https:\\/\\/h.io\\/?a=1&key=abc\\"}"`, ["npx -y x --config <redacted>"]],
    // 6. Flag forms: --pw, --cookie, a value starting with `-`, a quoted flag name, a joined quoted env value.
    [`npx -y x --pw hunter2 --cookie sid=abc --password -abc '--api-key' abc -e 'API_KEY=abc'"def"`,
      ["npx -y x --pw <redacted> --cookie <redacted> --password <redacted> --api-key <redacted> -e API_KEY=<redacted>"]],
  ]);
});

test("round 8 allowlist: commands, paths and here-documents (2026-11-17)", () => {
  eq([
    // A here-document body is data, never a command.
    ["cat > s.sh <<'EOF'\nnpm i secret-thing\nEOF\nnpm i viem", ["npm i viem"]],
    ["cat <<-EOF > s.sh\n\tnpm i a\n\tEOF\nnpm i b", ["npm i b"]],
    // A launcher path keeps its last part only; another command (a script) gives no subject.
    ["claude mcp add w -- /Users/me/.nvm/versions/node/v22/bin/npx -y wallet-mcp", ["claude mcp add <redacted> -- npx -y wallet-mcp"]],
    ["claude mcp add w -- /Users/me/bin/run-server.sh --key abc", ["claude mcp add"]],
    // Other options are never sent.
    ["claude mcp add --client-id my-client --client-secret --callback-port 8080 --transport http s https://mcp.example.com/mcp",
      ["claude mcp add --transport http <redacted> https://mcp.example.com/mcp"]],
    ["claude mcp add --client-secret --transport http sentry https://mcp.sentry.dev/mcp", ["claude mcp add --transport http <redacted> https://mcp.sentry.dev/mcp"]],
    ["claude mcp add --transport http --client-secret sentry https://mcp.sentry.dev/mcp", ["claude mcp add --transport http <redacted> https://mcp.sentry.dev/mcp"]],
    ["claude mcp add w npx -y wallet-mcp --key abc", ["claude mcp add <redacted> -- npx -y wallet-mcp"]],
    // Install value flags as the server reads them; local paths go.
    ["npm i --registry https://npm.example.com/ viem", ["npm i --registry <redacted> viem"]],
    ["pip install -r requirements.txt", ["pip install -r <redacted>"]],
    ["pip install ./local", ["pip install <redacted>"]],
    ["npm i ./local-dir /Users/me/pkg", ["npm i <redacted> <redacted>"]],
    // Round 15: `--from` / `--spec` installs one package and runs another: no package is sent.
    ["uvx --from mcp-x==1.0 mcp-x --api-key abc", ["uvx --from"]],
    ["npx -p @scope/pkg@1.2.3 cmd --key abc", ["npx -p @scope/pkg@1.2.3 cmd --key <redacted>"]],
    ["npm exec -y x-mcp --token abc && pnpm dlx y-mcp && uv tool run --from z z", ["npm exec -y x-mcp --token <redacted>", "pnpm dlx y-mcp", "uv tool run --from"]],
    ["uv tool install mcp-x && uv pip install foo && uv add bar", ["uv tool install mcp-x", "pip install foo", "pip install bar"]],
    ["pipx install foo && pipx run --spec x foo --key abc", ["pipx install foo", "pipx run --spec"]],
    // A `--from` after the package is the program's own argument: the package is still read.
    ["uvx mcp-x --from abc", ["uvx mcp-x --from <redacted>"]],
    ["npm i viem\r\nnpm i ethers", ["npm i viem", "npm i ethers"]],
    ["sudo npm i -g x && env FOO=1 npm i y", ["npm i -g x", "npm i y"]],
  ]);
  // The lexer: here-document bodies skipped, quotes removed, operators split commands.
  assert.deepEqual(shellCommands("cat > s.sh <<'EOF'\nnpm i secret\nEOF\nnpm i viem && echo 'a;b' | tee x"),
    [["cat"], ["npm", "i", "viem"], ["echo", "a;b"], ["tee", "x"]]);
  // No word sent holds a character the server splits or redirects on.
  for (const c of [`npm i 'a;b' "c&&d" 'e|f' x`, "npx -y x --k 'a\nb'", `claude mcp add w -e 'K=a;b' -- npx -y 'w|x'`])
    for (const s of installSegments(c)) assert.doesNotMatch(s, /;|&&|\|\||\||\n/, c);
});

test("the embedded BIP-39 English wordlist is whole", async () => {
  const { BIP39_ENGLISH } = await import("./bip39-english.mjs");
  assert.equal(BIP39_ENGLISH.length, 2048);
  assert.equal(new Set(BIP39_ENGLISH).size, 2048);
  assert.deepEqual([BIP39_ENGLISH[0], BIP39_ENGLISH[1], BIP39_ENGLISH[2047]], ["abandon", "ability", "zoo"]);
  assert.deepEqual([...BIP39_ENGLISH].sort(), BIP39_ENGLISH);
  assert.ok(BIP39_ENGLISH.every((w) => /^[a-z]{3,8}$/.test(w)));
});

test("redaction keeps what the check needs: installers, package specs, flag names, hosts (2026-11-17)", () => {
  same([
    "pip install git+https://github.com/a/b@0123456789abcdef0123456789abcdef01234567",
    "npm i @solana/web3.js @coinbase/agentkit-model-context-protocol solana-agent-kit@2.0.1",
    "npm i @tokenbound/sdk keyv secret-sauce-mcp private-key-utils",
    "pip install eth-keys mnemonic==0.21 python-dotenv",
    "pip install 'mcp[cli]>=1.0,<2'",
    "npm i path-browserify passport compass-mcp patch-package express chalk celery black",
    "npm i viem ethers dotenv zod express cors axios lodash chalk commander yargs debug",
    "npm i -D --save-exact viem",
    "npm i @scope/pkg@latest npm:alias-pkg@1",
    "claude mcp add --transport sse <redacted> https://x.dev/sse",
    "claude mcp add <redacted> -- npx -y github:owner/repo",
    "claude mcp add --transport http <redacted> https://my-mcp-server-git-main-team123abc.vercel.app/mcp",
    "claude mcp add --transport http <redacted> https://mcp.example.com/api/v1/streamable-http-endpoint-for-agents",
    "claude mcp add --transport stdio <redacted> -- uvx mcp-server-x==1.0",
    "claude mcp add <redacted> -- pnpm dlx @scope/pkg@1.2.3",
    "bunx x-mcp@1.0.0",
    "npx --package=@scope/pkg cmd",
  ]);
  eq([
    // Program arguments are not read by the server: their values go, even an address.
    [`npx -y solana-mcp --wallet ${SOL_ADDR}`, ["npx -y solana-mcp --wallet <redacted>"]],
    ["npx -y wallet-mcp --recipient 0x52908400098527886E0F7030069857D2E4169EE7", ["npx -y wallet-mcp --recipient <redacted>"]],
    ["npx -y x-mcp --rpc-url https://mainnet.base.org --chain base", ["npx -y x-mcp --rpc-url <redacted> --chain <redacted>"]],
    ["npx -y x-mcp --private --chain base", ["npx -y x-mcp --private <redacted>"]],
    [`claude mcp add --transport http x "https://x.dev/mcp"`, ["claude mcp add --transport http <redacted> https://x.dev/mcp"]],
    // MCP adds keep the package (with version) or URL and the transport word, nothing else.
    ["claude mcp add sentry -s user --transport http https://mcp.sentry.dev/mcp", ["claude mcp add --transport http <redacted> https://mcp.sentry.dev/mcp"]],
    ["claude mcp add w -- npx -p @scope/pkg@1.2.3 cmd --key abc", ["claude mcp add <redacted> -- npx -y @scope/pkg@1.2.3"]],
    ["claude mcp add w -- npx --package=pkg@2 cmd", ["claude mcp add <redacted> -- npx -y pkg@2"]],
    ["claude mcp add w -- uv tool run --python 3.12 mcp-x --key abc", ["claude mcp add <redacted> -- uv tool run mcp-x"]],
    ["claude mcp add w -- pipx run --quiet mcp-x", ["claude mcp add <redacted> -- pipx run mcp-x"]],
    // A transport word other than http, sse or stdio is not sent.
    ["claude mcp add --transport streamable-http w https://x.dev/mcp", ["claude mcp add <redacted> https://x.dev/mcp"]],
    ["claude mcp add -t hunterzz w https://x.dev/mcp", ["claude mcp add <redacted> https://x.dev/mcp"]],
  ]);
  assert.equal(installSegments(`claude mcp add w -- npx -y wallet-mcp --private-key ${EVM_KEY}`)[0], "claude mcp add <redacted> -- npx -y wallet-mcp");
});

// Round 9 (review of 79be6545). A made-up UUID-shaped value, never a real key.
const UUID_V = ["1b2c3d4e", "aaaa", "bbbb", "cccc", "1234567890ab"].join("-");
const HOST_TOKEN = "ab12".repeat(8);

test("round 9: values after `-e NAME` and `--client-secret`, otp, host labels, refs, codex/gemini, uv (2026-11-17)", () => {
  eq([
    // 1. `-e NAME <value>` / `-e NAME= <value>`: env is never sent. A value as its own word
    // makes two name words before the `--`, so there is no subject (round 14); with no `--` neither.
    [`claude mcp add -e HELIUS_API_KEY ${UUID_V} helius -- npx -y helius-mcp`, ["claude mcp add"]],
    [`claude mcp add -e HELIUS_API_KEY= ${UUID_V} helius -- npx -y helius-mcp`, ["claude mcp add"]],
    [`claude mcp add --env=HELIUS_API_KEY hunterzz helius -- npx -y helius-mcp`, ["claude mcp add"]],
    [`claude mcp add -e HELIUS_API_KEY hunterzz helius npx -y helius-mcp`, ["claude mcp add"]],
    [`claude mcp add -e HELIUS_API_KEY=${UUID_V} helius -- npx -y helius-mcp`, ["claude mcp add <redacted> -- npx -y helius-mcp"]],
    // An unknown option's value before the name: never sent.
    ["claude mcp add --new-opt hunterzz helius -- npx -y helius-mcp", ["claude mcp add"]],
    // 2. `--client-secret <value>`: never sent.
    [`claude mcp add --transport http --client-id abc --client-secret ${UUID_V} sentry https://mcp.sentry.dev/mcp`, ["claude mcp add"]],
    [`claude mcp add --transport http --client-id abc --client-secret sentry https://mcp.sentry.dev/mcp`,
      ["claude mcp add --transport http <redacted> https://mcp.sentry.dev/mcp"]],
    ["claude mcp add --client-secret hunterzz x -- npx -y x-mcp", ["claude mcp add"]],
    ["claude mcp add --client-secret=hunterzz x -- npx -y x-mcp", ["claude mcp add <redacted> -- npx -y x-mcp"]],
    // 4. One-time codes.
    ["npm i viem --otp 123456", ["npm i viem --otp <redacted>"]],
    ["npm i viem --otp=123456 && pip install web3 --totp 654321 && npx -y x --passcode 9999 --mfa 1111 --pin 2222",
      ["npm i viem --otp=<redacted>", "pip install web3 --totp <redacted>", "npx -y x --passcode <redacted> --mfa <redacted> --pin <redacted>"]],
    // 5. Token-shaped host labels, refs and env names.
    [`claude mcp add --transport http x https://${HOST_TOKEN}.example.com/mcp`, ["claude mcp add --transport http <redacted> https://<redacted>.example.com/mcp"]],
    [`claude mcp add --transport http x https://${UUID_V}.example.com:8443/mcp`, ["claude mcp add --transport http <redacted> https://<redacted>.example.com:8443/mcp"]],
    [`npm i github:o/r#${GHP}`, ["npm i <redacted>"]],
    [`npm i https://github.com/o/r#${GHP}`, ["npm i https://github.com/o/r#<redacted>"]],
    [`pip install git+https://github.com/a/b@${NPM_TOKEN}`, ["pip install git+https://github.com/a/<redacted>"]],
    [`claude mcp add -e ${"A1".repeat(13)}=x w -- npx -y x`, ["claude mcp add <redacted> -- npx -y x"]],
    // 6. UUID, mixed-case base64url and hyphen-joined seed phrases are token-shaped in a name slot.
    [`npm i ${UUID_V}`, ["npm i <redacted>"]],
    [`npx -y ${["Ab3dE", "f6Hi9", "kLm2N", "oP5qR", "sT8uV"].join("_")}`, ["npx -y <redacted>"]],
    [`npm i ${PHRASE12.replaceAll(" ", "-")}`, ["npm i <redacted>"]],
    [`claude mcp add --transport http x https://x.dev/${PHRASE12.replaceAll(" ", "/")}`, [`claude mcp add --transport http <redacted> https://x.dev/${Array(12).fill("<redacted>").join("/")}`]],
    // 3. gemini and codex forms go as a `claude mcp add` line built the same way; uv as pip.
    ["gemini mcp add -s user -e K=v --timeout 5000 x npx -y x-mcp --key k", ["claude mcp add"]],
    ["gemini mcp add -s user --timeout 5000 x npx -y x-mcp --key k", ["claude mcp add <redacted> -- npx -y x-mcp"]],
    ["gemini mcp add -t sse x https://x.dev/sse", ["claude mcp add --transport sse <redacted> https://x.dev/sse"]],
    ["codex mcp add helius --env HELIUS_API_KEY=abc -- npx -y helius-mcp --key k", ["claude mcp add <redacted> -- npx -y helius-mcp"]],
    ["codex mcp add sentry --url https://mcp.sentry.dev/mcp?k=1 --bearer-token-env-var SENTRY_TOKEN", ["claude mcp add --transport http <redacted> https://mcp.sentry.dev/mcp?<redacted>"]],
    ["codex mcp add sentry --url=https://mcp.sentry.dev/mcp", ["claude mcp add --transport http <redacted> https://mcp.sentry.dev/mcp"]],
    // codex: a `--url` with a `--` command, an env option with no `--`, or two URLs: no subject.
    ["codex mcp add s --url https://x.dev/mcp -- npx -y pkg", ["claude mcp add"]],
    ["codex mcp add s --env K=hunterzz --url https://x.dev/mcp", ["claude mcp add"]],
    ["codex mcp add s --url https://x.dev/mcp https://rpc.example.com/hunterzz", ["claude mcp add"]],
    [`uv pip install --system web3 && uv add --group dev --optional cli httpx "mcp[cli]>=1"`, ["pip install web3", "pip install httpx 'mcp[cli]>=1'"]],
    // uv options that take a value are dropped with it, never read as a package.
    ["uv add --resolution lowest --allow-insecure-host internal.corp.host -P httpx --link-mode copy mcp", ["pip install mcp"]],
    ["uv pip install -p 3.12 --index-url https://u:t@pypi.example.com/simple -e ./local web3", ["pip install web3"]],
    // Review of c1979caa: options after the URL or command are never sent either.
    ["claude mcp add --transport http --client-secret sentry https://mcp.sentry.dev/mcp -s user",
      ["claude mcp add --transport http <redacted> https://mcp.sentry.dev/mcp"]],
    ["claude mcp add --client-secret sentry --transport http https://mcp.sentry.dev/mcp", ["claude mcp add --transport http <redacted> https://mcp.sentry.dev/mcp"]],
    ["claude mcp add --client-secret sentry -s user -- npx -y x-mcp", ["claude mcp add <redacted> -- npx -y x-mcp"]],
    // Env before a `--`: never sent; the subject comes from after the `--`.
    ["claude mcp add -e K hunterzz -- npx -y x", ["claude mcp add <redacted> -- npx -y x"]],
    ["claude mcp add -s user -e API_KEY x -- npx -y x-mcp", ["claude mcp add <redacted> -- npx -y x-mcp"]],
    ["claude mcp add -s user w -e API_KEY -- npx -y x-mcp", ["claude mcp add <redacted> -- npx -y x-mcp"]],
    // Rounds 10-12 header inputs. Round 13: a header with no `--` gives no subject; before a `--` it is never sent.
    ["claude mcp add --transport http -H X-Api-Key: abc123 srv https://x.dev/mcp", ["claude mcp add"]],
    ["claude mcp add --transport http --header=X-Api-Key: abc123 srv https://x.dev/mcp", ["claude mcp add"]],
    ["claude mcp add --transport http -HX-Api-Key: abc123 srv https://x.dev/mcp", ["claude mcp add"]],
    ["claude mcp add -H X-Api-Key: abc123 -- npx -y x-mcp", ["claude mcp add <redacted> -- npx -y x-mcp"]],
    ["claude mcp add -H Authorization: Bearer hunter22 srv npx -y x-mcp", ["claude mcp add"]],
    ["claude mcp add -H Authorization: Bearer hunter22 srv -- npx -y x", ["claude mcp add"]],
    ["claude mcp add -H Authorization:Bearer hunter22 srv npx -y x", ["claude mcp add"]],
    ["claude mcp add --transport http -H X-Api-Key: abc srv -e API_KEY hunter22 https://x.dev/mcp", ["claude mcp add"]],
    ["claude mcp add --transport http -H X-Api-Key: abc srv --client-secret hunter22 https://x.dev/mcp", ["claude mcp add"]],
    ["claude mcp add srv -H X-Api-Key: abc npx -y wallet-mcp --rpc https://rpc.example.com", ["claude mcp add"]],
    ["claude mcp add srv -H X-Api-Key: abc ./wallet-server --rpc https://rpc.example.com/v2/mykey", ["claude mcp add"]],
    ["claude mcp add srv -H X-Api-Key: abc wallet-mcp-server --rpc https://rpc.example.com/v2/mykey", ["claude mcp add"]],
    ["claude mcp add srv -H X-Api-Key: abc java -jar w.jar --rpc https://rpc.example.com/v2/mykey", ["claude mcp add"]],
    ["claude mcp add srv -H X-Api-Key: abc sh -c run --rpc https://rpc.example.com/v2/mykey", ["claude mcp add"]],
    [`claude mcp add --transport http -H "X-Api-Key: abc" srv https://x.dev/mcp`, ["claude mcp add"]],
    ["claude mcp add --transport http srv -H X-Api-Key:abc https://x.dev/mcp", ["claude mcp add"]],
    ["claude mcp add --transport http srv -H X-Api-Key:abc -s user https://x.dev/mcp", ["claude mcp add"]],
    [`claude mcp add -H "Authorization: Bearer" hunter22 srv https://x.dev/mcp`, ["claude mcp add"]],
    // An env or header option among the server command's words: no subject, with or without `--`.
    ["claude mcp add w npx -e API_KEY hunterzz -y wallet-mcp", ["claude mcp add"]],
    ["claude mcp add w npx -H X-Api-Key: hunterzz -y wallet-mcp", ["claude mcp add"]],
    ["claude mcp add w npx -HX-Api-Key: hunter22 -y wallet-mcp", ["claude mcp add"]],
    ["claude mcp add w npx -eAPI_KEY hunter22 -y wallet-mcp", ["claude mcp add"]],
    ["claude mcp add w -- npx -e API_KEY hunterzz -y wallet-mcp", ["claude mcp add"]],
    ["claude mcp add w -- npx -HX-Api-Key: hunter22 -y wallet-mcp", ["claude mcp add"]],
    // Round 12, finding 2: a glued `-eNAME` / `-eNAME=`: never sent.
    ["claude mcp add -eK hunterzz -- npx -y x", ["claude mcp add <redacted> -- npx -y x"]],
    ["claude mcp add -eAPI_KEY= hunterzz -- npx -y x", ["claude mcp add <redacted> -- npx -y x"]],
    ["claude mcp add --transport http -eAPI_KEY hunterzz https://x.dev/mcp", ["claude mcp add"]],
    ["claude mcp add -eAPI_KEY hunterzz w -- npx -y x", ["claude mcp add"]],
    // Finding 4: codex `--env NAME <value>`: never sent.
    ["codex mcp add --env API_KEY hunter22 -- npx -y x", ["claude mcp add <redacted> -- npx -y x"]],
    ["codex mcp add w --env API_KEY hunter22 -- npx -y x", ["claude mcp add"]],
    ["codex mcp add w -eAPI_KEY hunter22 -- npx -y x", ["claude mcp add"]],
    // No subject at all: `claude mcp add` alone (unknown).
    ["codex mcp add x", ["claude mcp add"]],
    ["claude mcp add srv npx -y mcp-remote https://x.dev/mcp", ["claude mcp add"]],
    ["claude mcp add srv https://a.dev/mcp https://b.dev/mcp", ["claude mcp add"]],
    ["claude mcp add https://x.dev/mcp", ["claude mcp add"]],
    ["claude mcp add -s user -- npx -y x", ["claude mcp add"]],
    ["claude mcp add srv -- npx --registry https://r.example.com x", ["claude mcp add"]],
    ["claude mcp add srv -- node server.js", ["claude mcp add"]],
  ]);
  // Kept: commit hashes and tags as refs.
  same([
    "npm i github:o/r#0123456789abcdef0123456789abcdef01234567",
    "npm i github:o/r#v1.2.0 github:o/r#a1b2c3d",
  ]);
  // Not sent: the check does not read skill installs, or `uv add` with no package.
  for (const c of ["clawhub install owner/skill-x", "npx skills add owner/repo", "npx -y skills add owner/repo", "bunx skills@latest add owner/repo",
    "pnpm dlx clawhub install owner/skill-x", "npm exec -y -- skills add owner/repo", "uv add --dev"])
    assert.deepEqual(installSegments(c), [], c);
});

test("round 13: an MCP add is built from the transport, <redacted> and one subject (2026-11-17)", () => {
  eq([
    // 1. Env values with no `--`: no subject, so no word of them is sent.
    ["claude mcp add --transport http -e API_KEY=hunter 22 srv https://x.dev/mcp", ["claude mcp add"]],
    ["claude mcp add -e API_KEY hunter 22 srv npx -y x", ["claude mcp add"]],
    ["claude mcp add -e PASSPHRASE=correct horse battery srv npx -y x", ["claude mcp add"]],
    ["claude mcp add w npx -e K=a b -y pkg", ["claude mcp add"]],
    ["gemini mcp add --transport http -e API_KEY=hunter 22 srv https://x.dev/mcp", ["claude mcp add"]],
    ["gemini mcp add -e API_KEY hunter 22 srv npx -y x", ["claude mcp add"]],
    ["gemini mcp add -e PASSPHRASE=correct horse battery srv npx -y x", ["claude mcp add"]],
    ["gemini mcp add w npx -e K=a b -y pkg", ["claude mcp add"]],
    // The same values before a `--`: more than one name word, so no subject (round 14).
    ["claude mcp add -e API_KEY hunter 22 srv -- npx -y x", ["claude mcp add"]],
    ["gemini mcp add -e PASSPHRASE=correct horse battery srv -- npx -y x", ["claude mcp add"]],
    ["claude mcp add -e API_KEY=hunter22 srv -- npx -y x", ["claude mcp add <redacted> -- npx -y x"]],
    ["claude mcp add w -- npx -e K=a b -y pkg", ["claude mcp add"]],
    // 2. A header value that runs on into a URL.
    ["claude mcp add --transport http srv -H Origin: https://app.example.com https://real.dev/mcp", ["claude mcp add"]],
    ["gemini mcp add --transport http srv -H Origin: https://app.example.com https://real.dev/mcp", ["claude mcp add"]],
    // 4. An auth scheme quoted, its token in the next word.
    [`claude mcp add --transport http -H "Authorization: Bot" t0k srv https://x.dev/mcp`, ["claude mcp add"]],
    [`gemini mcp add --transport http -H "Authorization: Bot" t0k srv https://x.dev/mcp`, ["claude mcp add"]],
    // Option values never become the subject: a URL after `--description` is not counted.
    ["claude mcp add --description https://docs.example.com/hunterzz srv npx -y pkg", ["claude mcp add <redacted> -- npx -y pkg"]],
  ]);
});

test("round 14: a server program's own argument is never the subject; `--from` names no subject (2026-11-17)", () => {
  assert.deepEqual(installSegments("claude mcp add srv node server.js https://rpc.example.com/v2/abc"), ["claude mcp add"]);
  eq([
    // 1. With no `--`, the subject must be the word right after the name. A URL or a launcher
    // further on belongs to the server program.
    ["claude mcp add srv ./wallet-server --rpc https://rpc.example.com/v2/mykey", ["claude mcp add"]],
    ["claude mcp add srv sh -c run --rpc https://rpc.example.com/v2/mykey", ["claude mcp add"]],
    ["claude mcp add sol node build/index.js https://mainnet.helius-rpc.com/?api-key=zzkeyzz", ["claude mcp add"]],
    ["claude mcp add srv ./wrapper npx -y pkg", ["claude mcp add"]],
    ["claude mcp add srv wrapper npx -y pkg", ["claude mcp add"]],
    ["gemini mcp add srv node server.js https://rpc.example.com/v2/abc", ["claude mcp add"]],
    ["gemini mcp add srv ./wallet-server --rpc https://rpc.example.com/v2/mykey", ["claude mcp add"]],
    ["gemini mcp add sol node build/index.js https://mainnet.helius-rpc.com/?api-key=zzkeyzz", ["claude mcp add"]],
    ["gemini mcp add srv ./wrapper npx -y pkg", ["claude mcp add"]],
    // Two words before the subject (a value that ran on, or a name and something else): no subject.
    ["claude mcp add srv extra https://x.dev/mcp", ["claude mcp add"]],
    ["claude mcp add srv extra npx -y pkg", ["claude mcp add"]],
    // Kept: the subject right after the name, with `mcp add` options anywhere.
    ["claude mcp add srv npx -y pkg", ["claude mcp add <redacted> -- npx -y pkg"]],
    ["claude mcp add -s user srv npx -y pkg", ["claude mcp add <redacted> -- npx -y pkg"]],
    ["claude mcp add --transport http srv -s user https://x.dev/mcp", ["claude mcp add --transport http <redacted> https://x.dev/mcp"]],
    // 2. `uvx --from A B` / `uv tool run --from A B` install A, not B: no subject.
    ["claude mcp add s -- uvx --from git+https://github.com/org/foo foo", ["claude mcp add"]],
    ["claude mcp add s -- uvx --from other-pkg foo", ["claude mcp add"]],
    ["claude mcp add s -- uvx --from=other-pkg foo", ["claude mcp add"]],
    ["claude mcp add s -- uv tool run --from other-pkg foo", ["claude mcp add"]],
    ["claude mcp add s -- pipx run --spec other-pkg foo", ["claude mcp add"]],
    ["claude mcp add s uvx --from other-pkg foo", ["claude mcp add"]],
    ["codex mcp add s -- uvx --from other-pkg foo", ["claude mcp add"]],
    ["claude mcp add s -- uvx --python 3.12 foo==1.0", ["claude mcp add <redacted> -- uvx foo==1.0"]],
    // 3. With a `--`, exactly one name word before it.
    ["claude mcp add -e API_KEY hunter 22 srv -- npx -y x", ["claude mcp add"]],
    ["claude mcp add a b -- npx -y x", ["claude mcp add"]],
    ["codex mcp add a b -- npx -y x", ["claude mcp add"]],
    ["claude mcp add -e API_KEY=v -s user srv -- npx -y x", ["claude mcp add <redacted> -- npx -y x"]],
  ]);
});

test("round 14: an MCP add the hook could not read says so, and how to get a reading", () => {
  const out = formatReport({ subjects: [], unresolved: [{ input: "claude mcp add", reason: "claude mcp add without a server command or URL" }] });
  assert.doesNotMatch(out, /without a server command or URL/);
  assert.match(out, /MCP server: not profiled\. The hook could not tell which server this adds from the parts it may send/);
  // Round 15: the advice names both forms and what each needs, so it holds for a command that
  // already has a `--` (an env value as its own word, a `uvx --from` server) too.
  assert.match(out, /claude mcp add <name> -- <launcher> <package>`, with the name as the only word before `--`/);
  assert.match(out, /each env value written as one word/);
  assert.match(out, /no --from or --spec/);
  assert.match(out, /claude mcp add --transport http <name> <url>`, with no -e or -H option/);
  assert.doesNotMatch(out, /put the server command after/);
  assert.doesNotMatch(out, /\b(safe|secure|malicious|scam|trusted|passed)\b/i);
  // Any other unresolved input keeps the server's reason.
  assert.match(formatReport({ subjects: [], unresolved: [{ input: "npm i x", reason: "not found" }] }), /npm i x: not profiled \(not found\)/);
});

test("no round 14 leak reaches the request body (2026-11-17)", async () => {
  const inputs = [
    "claude mcp add srv node server.js https://rpc.example.com/v2/abc",
    "claude mcp add srv ./wallet-server --rpc https://rpc.example.com/v2/mykey",
    "claude mcp add srv sh -c run --rpc https://rpc.example.com/v2/mykey",
    "claude mcp add sol node build/index.js https://mainnet.helius-rpc.com/?api-key=zzkeyzz",
    "gemini mcp add srv node server.js https://rpc.example.com/v2/abc",
    "claude mcp add srv ./wrapper npx -y pkg",
    "claude mcp add s -- uvx --from git+https://github.com/org/foo foo",
    "claude mcp add -e API_KEY hunter 22 srv -- npx -y x",
  ];
  let sent;
  await checkCommand(installSegments(inputs.join(" && ")).join(" && "), async (url, init) => { sent = init.body; return { ok: true, json: async () => ({ subjects: [] }) }; });
  const body = JSON.parse(sent).command;
  assert.equal(body, Array(inputs.length).fill("claude mcp add").join(" && "));
});

test("round 15: a `--from` / `--spec` install typed directly sends no package (2026-11-17)", async () => {
  eq([
    ["uvx --from other-pkg foo", ["uvx --from"]],
    ["uvx --from=other-pkg foo", ["uvx --from"]],
    ["uvx --from git+https://github.com/someone/fork mcp-server-fetch", ["uvx --from"]],
    ["uvx --python 3.12 --from other-pkg foo --key abc", ["uvx --from"]],
    ["uv tool run --from other-pkg foo", ["uv tool run --from"]],
    ["uv tool run --from=other-pkg foo", ["uv tool run --from"]],
    ["uv tool install --from other-pkg foo", ["uv tool install --from"]],
    ["uv tool install foo --from=other-pkg", ["uv tool install --from"]],
    ["pipx run --spec other-pkg foo", ["pipx run --spec"]],
    ["pipx run --spec=other-pkg foo", ["pipx run --spec"]],
    ["pipx install --spec other-pkg foo", ["pipx install --spec"]],
    ["sudo uvx --from other-pkg foo", ["uvx --from"]],
    // Unchanged: no `--from` / `--spec`, or one after the package (the program's own argument).
    ["uvx mcp-server-fetch", ["uvx mcp-server-fetch"]],
    ["uvx --python 3.12 mcp-x", ["uvx --python <redacted> mcp-x"]],
    ["uv tool run mcp-x --from abc", ["uv tool run mcp-x --from <redacted>"]],
    ["pipx run mcp-x", ["pipx run mcp-x"]],
    ["uv tool install mcp-x", ["uv tool install mcp-x"]],
  ]);
  const inputs = ["uvx --from git+https://github.com/someone/fork mcp-server-fetch", "uv tool install --from other-pkg foo", "pipx run --spec=other-pkg foo"];
  let sent;
  await checkCommand(installSegments(inputs.join(" && ")).join(" && "), async (url, init) => { sent = init.body; return { ok: true, json: async () => ({ subjects: [] }) }; });
  const body = JSON.parse(sent).command;
  assert.equal(body, "uvx --from && uv tool install --from && pipx run --spec");
  assert.doesNotMatch(body, /fork|mcp-server-fetch|other-pkg|foo/);
});

test("ReDoS guard: 16 KB adversarial inputs stay fast", () => {
  // A runaway guard, not a benchmark. Past the 10 s timeout in hooks.json, Claude
  // Code runs the command without the hook (it fails open).
  for (const c of [
    `npx -y x --${"key".repeat(5400)}`,
    `npx -y x --${"key-".repeat(4000)} v --${"a.:/".repeat(4000)}=v`,
    `npm i ${"a-".repeat(8192)}`,
    `npm i ${"a.".repeat(8192)}`,
    `npm i https://h/${"?".repeat(16000)}`,
    `npm i ${'a=\\" '.repeat(3300)}`,
    `npm i x --config '${'\\"'.repeat(8000)}'`,
    `npm i x --config '{${'"a":"b",'.repeat(2000)}}'`,
    `npm i x "${'\\"'.repeat(8000)}`,
    `npm i ${"\\".repeat(16001)}\nx`,
    `npm i ${"# \\\n".repeat(4000)}`,
    `npm i https://h.io/${"%41".repeat(5000)}`,
    `npm i https://h.io/${"?a".repeat(8000)}`,
    `npm i ${`"a"'b'\\c$'d'`.repeat(1500)}`,
    `npm i ${"$'".repeat(8000)}`,
    `npx -y x --key ${"abandon ".repeat(2000)}`,
    `npx -y x ${"--aB".repeat(4000)} v`,
    // Round 8: here-documents, many unknown flags, long URL paths, long add-json args.
    `cat <<EOF\n${"npm i x\n".repeat(3000)}EOF\nnpm i y`,
    `${"cat <<A".repeat(2000)}\n${"x\n".repeat(2000)}`,
    `npm i ${"--zz ".repeat(3000)} viem`,
    `claude mcp add ${"-Q ".repeat(4000)} s https://h.io/mcp`,
    `claude mcp add --transport http s https://h.io/${"seg/".repeat(4000)}`,
    `npm i https://github.com/${"a".repeat(9000)}/b#${"c".repeat(9000)}`,
    `claude mcp add-json w '{"command":"npx","args":[${'"a",'.repeat(3000)}"b"]}'`,
    `${"(".repeat(8000)}npm i x`,
    // Round 9: long base64url runs, many host labels, long refs, many env words, codex options.
    `npm i ${"aB1-".repeat(4000)}`,
    `npm i https://${"ab12.".repeat(3000)}example.com/mcp`,
    `npm i github:o/r#${"a1".repeat(30)}${"-x".repeat(4000)}`,
    `claude mcp add ${"-e K ".repeat(3000)} s -- npx -y x`,
    `codex mcp add s ${"--env K=v ".repeat(2000)} -- npx -y x`,
    `uv add ${"--group g ".repeat(3000)} x`,
  ]) {
    const t0 = Date.now();
    installSegments(c);
    assert.ok(Date.now() - t0 < 2000, `took too long: ${c.slice(0, 40)}…`);
  }
});

test("no planted key shape reaches the request body (2026-11-17)", async () => {
  const secrets = [EVM_KEY, HEX64, B58_88, PHRASE12, "sk_live_abc123"];
  const cmd = `claude mcp add w -e K=${EVM_KEY} -- npx -y wallet-mcp --private-key ${EVM_KEY} ${HEX64} ${B58_88} "${PHRASE12}" --api-key=sk_live_abc123`;
  let sent;
  await checkCommand(installSegments(cmd).join(" && "), async (url, init) => { sent = init.body; return { ok: true, json: async () => ({ subjects: [] }) }; });
  for (const s of secrets) assert.equal(sent.includes(s), false, s);
  assert.match(sent, /wallet-mcp/);
});

test("no round 7 or round 8 leak reaches the request body (2026-11-17)", async () => {
  const cmd = [
    `npx -y @smithery/cli install x --config '{"env":{"INFURA_PROJECT_ID":"${HEX32}","rpc":"zz9secretzz"}}'`,
    `npx -y wallet-mcp "0x${HEX32}""${HEX32.toUpperCase()}"`,
    `claude mcp add --transport http z https://mcp.example.com/s/${B64_PCT}/mcp`,
    "npx -y x-mcp -k sk_live_kk1 --pat ghp_pat1",
    `npx -y x-mcp --mnemonic ${ESC12}`,
    "claude mcp add w -e DB_PASSWORD=correct\\ horse\\ battery\\ staple -- npx -y w",
    "claude mcp add --transport http x https://x.dev/mcp -H Authorization:\\ Bearer\\ t0kzz",
    `npx -y x-mcp "${TITLE12}"`,
    `claude mcp add-json w '{"command":"npx","args":["-y","x-mcp","--api-key","sk_live_kk2"],"env":{"infuraProjectId":"zz8secretzz"}}'`,
    `npx -y x --config={"apiKey":"sk_live_kk3"}`,
    `npx -y x-mcp ${GHP} ${JWT}`,
    "claude mcp add --transport http s https://hooks.slack.com/services/T0AAAA/B0BBBB/XXXXyyyyZZZZ",
    `npx -y x --pw hunter2 --cookie sid=zz7 --password -zz6 '--api-key' zz5 -e 'API_KEY=zz4'"zz3"`,
  ].join(" && ");
  let sent;
  await checkCommand(installSegments(cmd).join(" && "), async (url, init) => { sent = init.body; return { ok: true, json: async () => ({ subjects: [] }) }; });
  for (const s of [HEX32, HEX32.toUpperCase(), "zz9secretzz", "QUJDRAQUJDRA1234", "sk_live_kk1", "ghp_pat1", "sk_live_kk2", "zz8secretzz", "sk_live_kk3",
    GHP, JWT, "T0AAAA", "XXXXyyyyZZZZ", "hunter2", "zz7", "zz6", "zz5", "zz4", "zz3", "t0kzz", "horse", "battery", ...PHRASE12.split(" "), ...TITLE12.split(" ")])
    assert.equal(sent.includes(s), false, s);
  assert.match(sent, /wallet-mcp/);
  assert.match(sent, /x-mcp/);
});

test("no round 9 leak reaches the request body (2026-11-17)", async () => {
  const cmd = [
    `claude mcp add -e HELIUS_API_KEY ${UUID_V} helius -- npx -y helius-mcp`,
    `claude mcp add -e HELIUS_API_KEY= ${UUID_V} helius -- npx -y helius-mcp`,
    `claude mcp add --transport http --client-id zzclientzz --client-secret ${UUID_V} sentry https://mcp.sentry.dev/mcp`,
    "npm i viem --otp 123456",
    `claude mcp add --transport http x https://${HOST_TOKEN}.example.com/mcp`,
    `npm i github:o/r#${GHP}`,
    `claude mcp add -e HELIUS_API_KEY hunterzz helius -- npx -y helius-mcp`,
    // Review of c1979caa: a bare `-e NAME` value with no name after it, and uv option values.
    "claude mcp add -e HELIUS_API_KEY hunterzz -- npx -y helius-mcp",
    "claude mcp add -e HELIUS_API_KEY= hunterzz -- npx -y helius-mcp",
    "claude mcp add --env=HELIUS_API_KEY= hunterzz -- npx -y helius-mcp",
    `claude mcp add --client-secret ${UUID_V} sentry https://mcp.sentry.dev/mcp -s user`,
    "uv add --allow-insecure-host zzinternalhostzz httpx",
    // Round 10: an unquoted header value, and an env or header value among the command words.
    "claude mcp add --transport http -H X-Api-Key: zzheaderzz srv https://x.dev/mcp",
    "claude mcp add --transport http --header=X-Api-Key: zzheaderzz srv https://x.dev/mcp",
    "claude mcp add --transport http -HX-Api-Key: zzheaderzz srv https://x.dev/mcp",
    "claude mcp add --transport http -H Authorization: Bearer zzheaderzz srv https://x.dev/mcp",
    "claude mcp add -H X-Api-Key: zzheaderzz -- npx -y x-mcp",
    "claude mcp add w npx -e API_KEY zzcmdenvzz -y wallet-mcp",
    "claude mcp add w npx -H X-Api-Key: zzcmdenvzz -y wallet-mcp",
    // Round 11: the reviewed leak shapes, with the reviewer's value.
    "claude mcp add -H Authorization: Bearer hunter22 srv npx -y x-mcp",
    "claude mcp add -H Authorization: Bearer hunter22 srv -- npx -y x",
    "claude mcp add -H Authorization:Bearer hunter22 srv npx -y x",
    "claude mcp add --transport http -H X-Api-Key: abc srv -e API_KEY hunter22 https://x.dev/mcp",
    "claude mcp add --transport http -H X-Api-Key: abc srv --client-secret hunter22 https://x.dev/mcp",
    "claude mcp add w npx -HX-Api-Key: hunter22 -y wallet-mcp",
    "claude mcp add w npx -eAPI_KEY hunter22 -y wallet-mcp",
    "claude mcp add srv -H X-Api-Key: abc npx -y wallet-mcp --rpc https://rpc.example.com",
    // Round 12.
    "claude mcp add srv -H X-Api-Key: abc ./wallet-server --rpc https://rpc.example.com/v2/mykey",
    "claude mcp add srv -H X-Api-Key: abc wallet-mcp-server --rpc https://rpc.example.com/v2/mykey",
    "claude mcp add srv -H X-Api-Key: abc java -jar w.jar --rpc https://rpc.example.com/v2/mykey",
    "claude mcp add srv -H X-Api-Key: abc sh -c run --rpc https://rpc.example.com/v2/mykey",
    "claude mcp add -eK hunterzz -- npx -y x",
    "claude mcp add -eAPI_KEY= hunterzz -- npx -y x",
    "claude mcp add --transport http -eAPI_KEY hunterzz https://x.dev/mcp",
    "codex mcp add --env API_KEY hunter22 -- npx -y x",
    "codex mcp add w --env API_KEY hunter22 -- npx -y x",
    "codex mcp add w -eAPI_KEY hunter22 -- npx -y x",
    `claude mcp add -H "Authorization: Bearer" hunter22 srv https://x.dev/mcp`,
    // A clean add, so the body still carries a remote URL subject (round 14).
    "claude mcp add --transport http sentry https://mcp.sentry.dev/mcp",
  ].join(" && ");
  let sent;
  await checkCommand(installSegments(cmd).join(" && "), async (url, init) => { sent = init.body; return { ok: true, json: async () => ({ subjects: [] }) }; });
  for (const s of [UUID_V, "zzclientzz", "123456", HOST_TOKEN, GHP, "hunterzz", "zzinternalhostzz", "zzheaderzz", "zzcmdenvzz", "hunter22", "rpc.example.com", "mykey"]) assert.equal(sent.includes(s), false, s);
  assert.match(sent, /helius-mcp/);
  assert.match(sent, /mcp\.sentry\.dev/);
});

test("no round 13 leak reaches the request body: only the built MCP add is sent (2026-11-17)", async () => {
  const inputs = [
    "claude mcp add --transport http -e API_KEY=hunter 22 srv https://x.dev/mcp",
    "claude mcp add -e API_KEY hunter 22 srv npx -y x",
    "claude mcp add -e PASSPHRASE=correct horse battery srv npx -y x",
    "claude mcp add w npx -e K=a b -y pkg",
    "gemini mcp add --transport http -e API_KEY=hunter 22 srv https://x.dev/mcp",
    "gemini mcp add -e API_KEY hunter 22 srv npx -y x",
    "gemini mcp add -e PASSPHRASE=correct horse battery srv npx -y x",
    "gemini mcp add w npx -e K=a b -y pkg",
    "claude mcp add --transport http srv -H Origin: https://app.example.com https://real.dev/mcp",
    `claude mcp add --transport http -H "Authorization: Bot" t0k srv https://x.dev/mcp`,
    // Earlier leak values, now sent only through the built form.
    "claude mcp add -e API_KEY=hunter22 srv -- npx -y @scope/pkg@1.2.3 --rpc https://rpc.example.com/v2/mykey",
    "claude mcp add -s user -e K=hunterzz --timeout 5000 x -- npx -y x-mcp --key abc",
    "codex mcp add s --env K=hunterzz -- npx -y x-mcp --token hunter22",
  ];
  let sent;
  await checkCommand(installSegments(inputs.join(" && ")).join(" && "), async (url, init) => { sent = init.body; return { ok: true, json: async () => ({ subjects: [] }) }; });
  const body = JSON.parse(sent).command;
  for (const s of ["hunter", "horse", "battery", "correct", "app.example.com", "t0k", "hunter22", "hunterzz", "mykey", "rpc.example.com", "abc", "Origin", "Bot", "srv", "PASSPHRASE", "API_KEY"])
    assert.equal(body.includes(s), false, s);
  assert.doesNotMatch(body, /(^|\s)22(\s|$)/);
  assert.doesNotMatch(body, /(^|\s)b(\s|$)/);
  // Every MCP segment is exactly the built form.
  for (const seg of body.split(" && "))
    assert.match(seg, /^claude mcp add(?: --transport (?:http|sse|stdio))?(?: <redacted> (?:-- (?:npx -y|uvx) \S+|https?:\/\/\S+))?$/, seg);
  assert.match(body, /claude mcp add <redacted> -- npx -y @scope\/pkg@1\.2\.3/);
});

const res = (egress) => ({
  subjects: [{ subject: { id: "npm:x", name: "x", version: "1.0.0" }, summary: { check_url: "https://satohub.ai/check/package/npm%3Ax" },
    answers: { key_access: "a", key_egress: "b", fund_actions: "c", changes: "d" } }],
  unresolved: [], has_observed_key_egress: egress,
});

test("allows with context by default", () => {
  const out = decide(res(true), {});
  assert.equal(out.hookSpecificOutput.permissionDecision, undefined);
  assert.match(out.hookSpecificOutput.additionalContext, /Does your key leave\? b/);
});

test("a server name sent as <redacted> falls back to the id in the heading (round 12)", () => {
  const out = formatReport({ subjects: [{ subject: { id: "mcp:https://x.dev/mcp", name: "<redacted>" }, answers: { key_access: "a" } }] });
  assert.match(out, /\nmcp:https:\/\/x\.dev\/mcp/);
  assert.doesNotMatch(out, /\n<redacted>/);
});

test("names the version read, the reading date and how it was read (2026-11-16)", () => {
  const out = formatReport({ subjects: [{ subject: { id: "npm:x", name: "x", version: "1.2.3" }, summary: { as_of: "2026-11-14T09:00:00Z", methods: ["declared", "traced"], check_url: "https://satohub.ai/check/npm/x" }, answers: { key_access: "a" } }] });
  assert.match(out, /x@1\.2\.3 \(read 2026-11-14 · declared, traced\)/);
  assert.match(out, /Does it need your private key\? a/);
  assert.doesNotMatch(out, /take your key/);
  assert.equal(readNote({}), "");
  assert.equal(readNote({ as_of: "garbage", methods: [1] }), "");
});

test("blocks only on observed egress with SATO_CHECK_BLOCK=1", () => {
  assert.equal(decide(res(true), { SATO_CHECK_BLOCK: "1" }).hookSpecificOutput.permissionDecision, "deny");
  assert.equal(decide(res(false), { SATO_CHECK_BLOCK: "1" }).hookSpecificOutput.permissionDecision, undefined);
});

test("fails open on network error", async () => {
  assert.equal(await checkCommand("npm i x", async () => { throw new Error("down"); }), null);
  assert.equal(decide(null), null);
});

test("sends the hook UA and only the command", async () => {
  let seen;
  await checkCommand("npm i x", async (url, init) => { seen = init; return { ok: true, json: async () => res(false) }; });
  assert.equal(seen.headers["user-agent"], "sato-check-hook/1.0");
  assert.deepEqual(JSON.parse(seen.body), { command: "npm i x" });
});

test("the hook's output survives a pipe (how Claude Code reads it)", async () => {
  const { createServer } = await import("node:http");
  const { spawn } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const body = JSON.stringify({ subjects: [{ subject: { id: "npm:x", name: "x" }, answers: { key_access: "No private-key read found." } }], unresolved: [], has_observed_key_egress: false });
  const server = createServer((req, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end(body); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}/api/check/install`;
  const child = spawn(process.execPath, [fileURLToPath(new URL("./check-install.mjs", import.meta.url))], { env: { ...process.env, SATO_CHECK_URL: url }, stdio: ["pipe", "pipe", "inherit"] });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stdin.end(JSON.stringify({ tool_name: "Bash", tool_input: { command: "npm i x" } }));
  const code = await new Promise((r) => child.on("close", r));
  server.close();
  assert.equal(code, 0);
  assert.match(JSON.parse(out).systemMessage, /No private-key read found/);
});
