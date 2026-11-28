# Basedchad

Basedchad is a non-custodial, natural-language DeFi assistant and tokenized stock treasury platform for official Coinbase Tokenized Stocks and other allowlisted assets on Base (Chain ID `8453`). Users can request swaps, liquidity operations, Aave and Morpho actions, stock gifting, portfolio information, and market research through chat, as well as create and manage automated on-chain stock treasuries. Transactions are prepared for review and signed in the user's wallet.

## Features

- **Tokenized Stock Treasuries (`/treasury`)**: Create non-custodial stock treasuries on Base Mainnet, inspect on-chain stock balances and valuations, and deploy dedicated `CommunityPaymentProcessor` contracts to route protocol revenue into stock accumulation.
- Multi-route swap planning across 1inch, KyberSwap, Odos, Aerodrome Slipstream, Aerodrome V2, and 0x when the relevant providers are available.
- Liquidity management for Aerodrome V2, Slipstream, and Uniswap V3 positions.
- Aave V3 actions for USDC and WETH supply, borrow, repay, and withdraw flows.
- Morpho Blue supply, borrow, repay, withdraw, and account actions for its configured Base markets.
- Official tokenized stock gifting to any Base wallet address or Basename, with optional memo and preset balance percentages in the in-chat gift card.
- Wallet and balance checks, DeFi position lookup, token registry lookup, transaction history, and Basescan links.
- Tavily web search, live pool discovery, and external MCP tools for market data, protocol TVL, date, and weather.
- Draggable feedback widget with email, optional X handle, and message submission from the chat page.
- FastAPI/Uvicorn ASGI server with Jinja templates, HTTP endpoints, and WebSocket chat.

## Supported Assets

The database-backed token registry includes 219+ official Coinbase Tokenized Stocks on Base (including AAPLc, NVDAc, METAc, GOOGLc, TSLAc, AMZNc, MSFTc, MSTRc, COINc, CRCLc, INTCc, SNDKc, SPCXc, ABNBc, AMDc, DISc, PLTRc, HOODc, NFLXc, and all other official B20 tokenized stocks fetched from the Coinbase Tokenized Stocks API), along with Coinbase wraps (cbBTC, cbETH, cbLTC, cbADA, cbDOGE, cbXRP, cbMEGA, cbHYPE, cbZEC), WBTC, WETH, native ETH, USDC, and USDT. Swaps support all listed assets. LP quote tokens are USDC, USDT, WETH, cbBTC, and WBTC. Aave supports USDC and WETH (with V4 Equities Hub for Mag-7 stocks), while Morpho uses its configured isolated markets.

## Architecture

- Frontend: Jinja templates, vanilla JavaScript, Privy SDK, Ethers.js v6, and responsive CSS with dark/light themes.
- Backend: FastAPI application in `main.py`, with page, treasury, auth, chat, and action routers.
- Agent: LangGraph and LangChain orchestration with an OpenRouter-backed model, deterministic protocol tools, and MCP tools.
- Protocol services: Base RPC and transaction-building helpers under `services/`.
- Persistence: SQLAlchemy stores completed trade history and the token registry in `stocks.db`; agent memory is process-local and is not persisted in SQLite.

## Stock Treasuries & Community Payment Processors

Basedchad includes a dedicated mobile-friendly Treasury interface at `/treasury`:
- **Configured Treasury Contract**: `0x6CEAf2639473634c0a70F76122a4E7725c470e77` on Base Mainnet (Chain ID `8453`).
- **Create Treasury**: Connected users can invoke `createTreasury()` on the configured contract. The transaction receipt is parsed for the `TreasuryCreated` event to identify the new treasury ID.
- **Treasury Dashboard**: Discovers treasuries for the connected wallet by enumerating `[0, nextTreasuryId - 1]` and verifying against `treasuryCreator` / `treasuryAdmin`. Displays active stock, held token balances, buy percentages, slippage tolerances, configured input tokens, and total portfolio valuation. If a stock balance exists without a configured price feed, the value is honestly reported as unavailable with an explanatory note rather than a misleading zero.
- **Deploying CommunityPaymentProcessor**: Treasury owners can deploy and register a `CommunityPaymentProcessor` contract via an interactive setup wizard:
  1. *Payment Token & Revenue Recipient*: Collects and validates the payment token and revenue recipient.
  2. *Input Token Alignment*: The contract requires `treasuryInputToken(treasuryId)` to match the processor's payment token. If unconfigured or mismatched, the wizard guides the user to call `setTreasuryInputToken()` first.
  3. *Browser-side Deployment*: Uses Foundry-compiled artifacts (`CommunityPaymentProcessor.json`) and the user's connected wallet (via `ethers.ContractFactory`) to deploy the processor with `(paymentToken, stockTreasury, treasuryId, revenueRecipient)`.
  4. *Registration*: Calls `setTreasuryPaymentProcessor(treasuryId, deployedProcessorAddress)` to authorize the processor.
- All state-changing transactions are signed directly in the user's wallet. The server never holds private keys.

### Building Contract Artifacts

Solidity contracts are compiled with Foundry:
```bash
forge build
```
Compiled JSON artifacts in `out/` provide the contract ABI and bytecode. The application also bundles production artifacts in `static/contracts/` and serves them via `GET /api/treasury/contracts`.

## Requirements

- Python 3.10 or later
- An EVM browser wallet on Base Mainnet (Coinbase Wallet, MetaMask, OKX, Rainbow, Rabby, etc.) connected via Privy
- Git

## Setup

```bash
git clone https://github.com/001grindpa/stock-talk.git
cd stock-talk
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
```

Configure the values in `.env`:

| Variable | Purpose | Required |
| --- | --- | --- |
| `OPENAI_API_KEY` | OpenRouter API key used by the agent model layer | Yes |
| `GROQ_API_KEY` | Legacy Groq access key | No |
| `GROQ_MODEL` | Legacy Groq model selection | No |
| `BASE_RPC_URL` | Base JSON-RPC endpoint used for onchain reads | No; defaults to `https://mainnet.base.org` |
| `STOCKTALK_SECRET_KEY` | Signed wallet-session key | Yes for persistent sessions |
| `TAVILY_API_KEY` | Web search / market research | No |
| `ONEINCH_API_KEY` | 1inch quote support | No |
| `ZEROX_API_KEY` | 0x quote support | No |
| `DEMO_ALLOW_MOCK` | Enables demo/mock mode in the UI | No |
| `FEEDBACK_TO` | Email address that receives feedback | No; defaults to `stocktalkdapp@gmail.com` |
| `RESEND_API_KEY` | Resend API key for feedback delivery | No; enables Resend delivery |
| `SMTP_HOST` | SMTP server host for feedback delivery | No; required when Resend is not configured |
| `SMTP_PORT` | SMTP server port | No; defaults to `587` |
| `SMTP_USER` | SMTP username | No; required when Resend is not configured |
| `SMTP_PASSWORD` | SMTP password or provider app password | No; required when Resend is not configured |
| `SMTP_FROM` | Sender address for feedback email | No; defaults to the SMTP user or Resend's onboarding address |

The app reads these values from the environment when it starts, so they should be set in `.env` before launching. `OPENAI_API_KEY` is used with OpenRouter for the primary agent model. Groq settings are used only by the model fallback path.

## Running the app

```bash
python mcp/external.py
```

In another terminal, start the ASGI app:

```bash
uvicorn main:app --reload --port 5000
```

The MCP service listens on `http://127.0.0.1:8000/mcp` and is loaded by the agent during startup. Open `http://127.0.0.1:5000/` in the browser. The chat UI is available at `/app`.

## API Surface

- `GET /api/tokens` returns the supported token registry.
- `POST /api/chat` accepts a message, optional wallet address, optional balances, and a `thread_id`; it is the HTTP fallback for WebSocket chat and returns `{ "message", "action" }`.
- `WS /ws/chat` accepts the same request fields and streams status events followed by the same final `{ "message", "action" }` payload.
- `POST /api/gift/build` builds an unsigned official stock gift transfer for a wallet or Basename, including optional `to`, `symbol`, `amount`, and `memo` values.
- `POST /api/trades` records or updates a completed trade by transaction hash.
- `GET /api/trades?wallet=0x...` returns up to 50 trades for a wallet.
- `POST /api/feedback` accepts `email`, an optional `handle`, and a `message`, then delivers the feedback through Resend or SMTP.

## Feedback

The chat page includes a draggable feedback button. Feedback requires a valid email address and a message between 10 and 2,000 characters; an X handle is optional. Submissions are limited to five messages per IP address per hour.

Configure either `RESEND_API_KEY` or the SMTP variables before using the feature. Resend is preferred when `RESEND_API_KEY` is set; otherwise the app requires `SMTP_HOST`, `SMTP_USER`, and `SMTP_PASSWORD`. Gmail SMTP requires an app password rather than the account login password.

## Example Prompts

```text
swap $2 USD for AAPL
gift 0.01 AMZN to name.base.eth
add LP to Aerodrome AAPL/USDC
mint Uniswap V3 position for NVDA/USDC
supply 5 USDC to Aave
supply 0.1 WETH as Morpho collateral
borrow 5 USDC from Morpho
check my balances on Base
what is the current price of Ethereum?
```

## Security

Basedchad never requests or stores private keys or seed phrases. The server prepares transaction data and the connected wallet reviews and signs it. The application is intended for eligible non-US users interacting with Coinbase Tokenized Stocks on Base and is not financial, investment, or legal advice.

## License

MIT. See [LICENSE](LICENSE).
