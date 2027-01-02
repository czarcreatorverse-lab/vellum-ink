# inkVellum

Pay-per-call AI inference on [Ink](https://inkonchain.com). An agent sends an OpenAI-style request, signs a USDC or USD₮0 payment, and gets the answer with a signed receipt. No account is needed, and paying per call takes no ETH. Prepaid credits and onchain credit lines are optional.

| Path | What it is |
| --- | --- |
| `apps/gateway` | OpenAI-compatible x402 v2 router (Hono) |
| `apps/web` | Site, yield calculator, receipt verifier, docs (Next.js 15) |
| `packages/mcp` | `@vellum-ink/mcp`: MCP server and SDK with spend limits |
| `packages/config` | Ink constants, models, pricing, receipt format |
| `contracts` | Tydro yield vault and credit pool (Foundry). **Unaudited, not deployed** |

## Run it (Windows PowerShell)

Needs Node 22+, and [Foundry](https://getfoundry.sh) for the contracts. Keep the repo in a short path such as `C:\dev\inkvellum`: Windows cannot launch the build tools from very long ones.

```powershell
npm install -g pnpm@12
pnpm install
Copy-Item .env.example .env
pnpm dev
```

The site is on http://localhost:3000 and the gateway on http://localhost:8787. Quotes work straight away. To serve paid calls, set `PAY_TO_ADDRESS`, a provider key, and either `INK_FACILITATOR_URL` or `SETTLER_PRIVATE_KEY`.

The gateway accepts connections from this computer only. When you host it, set `GATEWAY_HOST=0.0.0.0`.

```powershell
pnpm typecheck
pnpm --filter gateway test
pnpm test

cd contracts
forge test
forge test --match-path test/InkVellumCreditPool.t.sol -vvv
$env:INK_FORK_URL = "https://rpc-gel.inkonchain.com"; forge test --match-contract Fork
```

Ask the running gateway for a quote:

```powershell
'{"model":"deepseek-v4.1-flash","messages":[{"role":"user","content":"Hello"}],"max_tokens":100}' | curl.exe -i http://localhost:8787/v1/chat/completions -H "Content-Type: application/json" --data-binary "@-"
```

Look up a balance and a credit score:

```powershell
$agent = "0xYourAgentAddress"
Invoke-RestMethod "http://localhost:8787/v1/credits/$agent"
(Invoke-RestMethod "http://localhost:8787/v1/credit/agent/$agent").score | ConvertTo-Json -Depth 5
```

## How a call is paid

A prepaid balance is used first, if the caller signs for it. Otherwise:

1. Without a payment, the gateway answers `402` with the most the call can cost, and at least `MIN_CHARGE_USD` ($0.002) so that the network fee is covered.
2. The client signs that amount (EIP-3009) and retries.
3. The gateway locks the signature against reuse and verifies it, and only then calls a provider, failing over if needed.
4. It settles only after the provider succeeds, or for a stream, once the provider starts answering. Any failure before that releases the payment uncharged.
5. The receipt records exact tokens, cost, spread, amount charged and transaction hash.

Things to know:

- **The quote is the price.** An EIP-3009 signature is for a fixed amount, so the whole quote settles even if the answer is short. Receipts show both `metered_usdc` and `charged_usdc`. `max_tokens` covers the model's thinking as well as its answer, so setting it too low can leave a paid call with no answer. `reasoning_effort` controls how much it thinks.
- **Tiny calls can cost more to settle than they earn.** Each settlement is its own transaction, about 103,000 gas. With `SETTLER_PRIVATE_KEY` you pay that gas, so check it against your typical call price.
- **Streams settle before the first word.** Text that is already delivered cannot be taken back. If the provider then breaks off, the whole amount is added to the payer's prepaid balance.
- **The private model** (`inkvellum-private`) is listed only when `PRIVATE_BASE_URL` and `PRIVATE_MODEL` are both set, and the website follows. Its prices come from the settings and are not refreshed, so keep them in line with the provider's. The gateway does not check attestation.
- **OpenRouter gets a price limit** on every call: what the caller is charged, spread included. If only dearer providers are free, the call fails uncharged. A model whose listed price is one cheap provider's can have a `minPricing` in `packages/config/src/models.ts`, as Kimi K3.1 Pro does, so that more providers fit.
- **Only text input** is accepted, and unknown request fields are dropped, because either could cost more than was quoted.

## Prepaid credits

`POST /v1/credits/topup` with `{"amount_usd":"5"}` is an ordinary x402 payment that adds to the payer's balance, from $1 up to `PREPAID_MAX_USD` in total. Calls then deduct their metered cost, with no minimum and no settlement gas. To spend it, the wallet signs each request body in an `X-Credit-Authorization` header (`creditMessage` in `packages/config`); the MCP client does this itself.

You hold this money until it is spent, so decide on a refund policy before turning it on. There is no refund endpoint. Borrowed credit shares the balance but must never be refunded as cash; `credit_deposits.source` tells them apart.

## Credit

Two rails share one page, one MCP server and one credit score.

### Tydro delegation (live)

A sponsor with collateral on Tydro calls `approveDelegation` on its USDC debt token, and the agent borrows with `Pool.borrow`. None of our contracts are involved, and nothing needs to be set on the gateway.

- **The sponsor owes the debt**, at a variable rate, and can be liquidated if its health factor falls below 1. Our tools refuse to borrow past 1.5, but the agent's key can borrow up to the full allowance directly.
- **Few deposits count as collateral.** When this was written: kBTC, plus USDe and sUSDe in Tydro's efficiency mode. USDC and WETH had a loan-to-value of 0.
- **The allowance is used up.** Repaying does not refill it.
- **In the score**, a delegated loan counts once the agent itself has repaid it. Only loans held 7 days count as money at risk, because borrowing and repaying at once costs nothing.

`GET /v1/credit/tydro?delegator=0x…&agent=0x…` returns the allowance, health factor, debt and rate. To try borrowing without real money, see `packages/mcp/scripts/check-tydro.ts`.

### inkVellum pool (after its audit)

`InkVellumCreditPool` lends USDC that goes straight to `PAY_TO_ADDRESS`, and the gateway adds it to the agent's balance about a second later. The fee is 1% per 30 days, owed in full.

| Line | Limit | Backed by |
| --- | --- | --- |
| Starter | $5 | The owner's $5 bond |
| Starter, raised | $25 | The bond, then $20 of treasury reserve |
| Sponsor | $25 to $500 | One sponsor's locked stake, which earns 80% of the fees |
| Tydro | Half the collateral, up to $500 | The owner's vault shares; their yield can repay the loan |
| Seat | $50, then $100 | Staked $VLM is slashed, but **the treasury reserve pays** |

Lenders are repaid from that backing, so a default does not lower their share price. What can still go wrong:

- **The reserve can be farmed.** A wallet can spend 14 days earning a $25 line and then walk away with $20 of inference, and wallets are free to make. Fund the reserve only with what you can lose. With none, lines simply stay at $5.
- **$VLM has no price feed.** Seat stakes are deterrents. If the stake is worth less than the line, defaulting pays.
- **Tydro must be able to pay out.** If it is out of cash, liquidations and withdrawals wait. If it loses more than half its value, Tydro-backed loans could too.
- **Lenders can withdraw only what is not lent out.**
- **On time includes the 3-day grace period.** A 7-day loan can only be both held 7 days and repaid on time because of it.
- **Scores can be gamed.** Someone can sponsor or pay themselves from a second wallet. Treat a score as a record, not a guarantee.

`GET /v1/credit/agent/:address` returns the line, loans and score; `GET /v1/credit/pool` returns pool totals and open sponsor requests. Until a pool is deployed, both answer with `"mode": "tydro-delegation"` instead. The score is a pure function in `packages/config/src/score.ts`. Incoming x402 payments are counted from when an agent's first line opens.

## Vault

One share is one unit of principal. Interest is tracked per holder, leaves only through `harvestYield`, and pays a fee of at most 20%. The owner cannot reach deposits, pause, or upgrade. Withdrawals still depend on Tydro having liquidity and staying solvent.

Get an independent audit before deploying `contracts/script/Deploy.s.sol` or `DeployCredit.s.sol`. Lending may also need a licence where you or your users are.
