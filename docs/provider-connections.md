# Provider connection cards

## Connection choice

The GitHub provider connects to GitHub Copilot through Core. It does not use
GitHub Models, whose catalog and inference service retired on July 30, 2026.
Desktop no longer offers a refresh against that retired service or forwards
the Copilot token there. Account-specific Copilot model discovery needs a
matching Core discovery contract; until then, model IDs can be entered in the
picker. [GitHub's retirement notice](https://docs.github.com/en/github-models)
distinguishes the two services.

The picker lists every Copilot model Core accepts, Core's default first,
through the same generator as every other provider's rows. Core has no
capability rows for them, so no context window or effort dial is shown.

OpenAI and xAI cards separate **Account · OAuth** from **API key**. Selecting a
card edits the connection choice; **Use account / Use API key** explicitly
activates it. The current connection remains visible independently of the
draft. Adding a key or signing in is not an implicit method switch.

Desktop persists non-secret choices in `provider-auth.json` under its own
userData directory. Keys remain in encrypted OS storage; OAuth tokens remain
in Core's auth store. Selection does not log out or delete either credential.
The selected method is validated by Core and passed to newly created and
cold-resumed agents. Already-live agents retain their connection. Explicit
modes fail closed when credentials are missing; there is no automatic switch
to a different billing route.

Cards keep descriptions to one line. The API key row shows only its saved
state; the credential slot and storage detail remain in tooltips. Repeated
connection instructions are removed. Models shows the picker count only,
with model names, search and refresh in the existing picker popup.
The key prompt names the provider once, uses a generic masked input and one
focus border, and keeps its description on one line. It does not expose the
environment-variable slot in the visible description or placeholder.

Both Desktop and Core must include the authentication-selection contract.
Older Core builds display an update requirement rather than pretending that
an unsupported method was applied. Model discovery follows the effective
connection, not the mere existence of an OAuth token.

## Provider balance and local usage are different

The API section shows a manual balance/allowance refresh where supported.
Opening a card or replacing a credential does not request billing data.
Changing credentials invalidates an old result. Requests run only in main,
read one fixed encrypted credential slot, reject redirects, enforce a timeout
and body-size limit, and never return upstream error text or keys to renderer.

| Provider | API result shown | Official reference |
| --- | --- | --- |
| DeepSeek | Account funds, currency retained | [User balance](https://api-docs.deepseek.com/api/get-user-balance/) |
| Kimi global | Available account balance in USD | [Check balance](https://platform.kimi.ai/docs/api/balance) |
| OpenRouter | Remaining key allowance, **not** account credits | [Current API key](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-api-key) |
| Venice AI | The key's USD balance, DIEM when there is some, bundled plan credits when the plan has them, each apart | [API key rate limits](https://docs.venice.ai/api-reference/endpoint/api_keys/rate_limits) |
| abliteration.ai | Credits left in USD: total credits less finalized usage | [Credit balance](https://docs.abliteration.ai/api-reference/credits/get-the-credit-balance-for-the-api-keys-organization) |
| Other configured APIs | Explicit unavailable state and fixed billing-console link when known | Per-provider references in `shared/providerBalance.ts` |

OpenRouter account credits require management credentials; an uncapped key is
not a zero balance. Account-only sign-ins, coding-plan quotas and cash credits
are not interchangeable. Venice and abliteration.ai read the endpoints Core's
`/usage` reads (`llm/provider-usage-client.ts`), with the provider's own saved
key only (`VENICE_API_KEY`, `ABLIT_KEY`), never the Custom endpoint's.

Recorded local spend comes from the device's usage ledger, with missing costs
and attribution shown as partial. It includes recorded OAuth and API usage,
not an API-key-specific invoice, account balance, or complete cross-device
history. New explicitly known subtotals remain monotonic when later turns
have unknown costs. Unknown legacy data is not backfilled with guessed prices.

The optional monthly USD warning is stored per provider in Desktop settings.
It uses this device's local calendar month and recorded subtotal. It displays
an advisory in the card and never stops tasks or enforces a provider budget.

### DeepSeek models

Choose **DeepSeek V4.1 Flash-1214** (`deepseek-flash`) for text and images.
Saved chats using `deepseek-v4-flash` or `deepseek-v4-flash-vision-exp` use the same release.
**DeepSeek V4 Pro** (`deepseek-v4-pro`) accepts text. Both offer Low, High and Max effort.
High is the default. The [API limits](https://api-docs.deepseek.com/api/list-models/)
are 1,048,576 tokens of context and 393,216 tokens of output. Core requests 64,000 by default.

Open **Session context** to see the output limit, usage and [token prices](https://api-docs.deepseek.com/quick_start/pricing/).
Peak rates apply on weekdays from 01:00 to 04:00 and 06:00 to 10:00 UTC.
All other hours and Chinese public holidays cost half. Core uses peak rates for budgets.
The panel shows Core's billed estimate when it matches the token counts.
The “peak” label means only the budget amount is available.

## Verification

Provider cards animate their measured content height over 300 ms on both
expansion and collapse. Async content and width changes resize smoothly,
and reversing direction continues from the current height. Closed content
is immediately inert and removed after collapse; focus returns to the card
header when needed. Reduced-motion preferences disable the transition.

Native provider-card tests exercise explicit activation, pending/error states,
missing credentials, correct model catalogs, retained credentials, keyboard
input, four themes and narrow layouts. Native spend-panel tests cover manual
refresh, currency, stale results, usage updates and warning persistence inputs.
The native motion test samples animation frames, async layout changes, rapid
reversal, collapsed keyboard exclusion and reduced-motion behavior without
repeating provider requests or modifying credentials.
Core and main-process tests verify authentication precedence, session env
routing, fixed balance hosts, IPC validation and isolated key lookup.

Build/test success is not installation. Do not close unrelated AgenC instances
or restart a daemon with active work as part of this UI change.

## Venice AI and abliteration.ai

Both are Core's native providers (`venice`, `abliteration` in
`llm/registry/provider-info.ts`), each with its own card, key and model list.
Venice used to be a preset over the Custom endpoint; no preset is left.

- Keys: `VENICE_API_KEY`; `ABLIT_KEY`, the name abliteration.ai documents and
  Core reports, saved by the card. Sessions get every key name Core reads, in
  Core's order (`ABLIT_KEY`, then `ABLITERATION_API_KEY`), with
  `VENICE_BASE_URL` or `ABLITERATION_BASE_URL` only beside a key from the same
  launch environment (`PROVIDER_ENV_GROUPS`). Core clears an allowlisted name
  the client leaves out, so without these groups a saved key never reached a
  session.
- Models: Core's offline rows, generated with
  `scripts/generate-reviewed-models.mjs <core>/runtime --refresh-manifest venice abliteration`.
  With a key, main reads the provider's own list on its fixed host
  (`keyed-model-discovery.ts`: no redirect, no cookie, a bounded body, fixed
  error words) and keeps the ids by Core's rule: Venice's online text models
  with function calling, minus the ones Core found never deliver tool calls;
  abliteration.ai's models the key's project may use, ready, text out, with
  tools. Core refuses every other id, so a list is authoritative, and one with
  no usable model keeps Core's rows, as Core does.
- Data retention follows Core's table: per model for Venice (private models
  keep nothing, anonymized ones run on third-party hosts), never stored for
  abliteration.ai. Both can be checked for sub-agents.
- Paid jobs never run on either (`NOT_FOR_PAID_JOBS` in
  `main/market/paidJobModel.ts`), and not when another provider's address, such
  as the Custom endpoint of the old preset, is one of theirs. The person's own
  chats and jobs use them like any other provider. Where nobody named a
  provider, both come last in `PROVIDER_ENV_GROUPS`, so a key for one of them
  moves nothing off the provider it runs on.

A person on the old preset has their key in `OPENAI_COMPATIBLE_API_KEY` and the
Custom endpoint's server set to `https://api.venice.ai/api/v1`. Nothing moves by
itself: the Custom endpoint keeps its key and server, chats on it keep working,
and the default provider stays where it is. The Venice AI card offers "Use that
key", which copies (never moves) that key to `VENICE_API_KEY` in main, and only
when the key goes to Venice today: the Custom endpoint's server is exactly
Venice's endpoint (trailing slashes aside), no launch variable moves the Custom
endpoint (`OPENAI_COMPATIBLE_BASE_URL`, `OPENAI_BASE_URL`, `OPENAI_API_BASE`) or
Venice (`VENICE_BASE_URL`), and Venice AI has no key yet, saved or launched
(`veniceKeyAdoption.ts`). The key never crosses to the renderer. A Custom
endpoint key is never sent to Venice otherwise. Picking a model on the Venice AI
card then makes native Venice the default.

## OpenRouter models

The pickers list every model OpenRouter's live listing returns, read in the
main process with the person's key (`main/openrouter-model-discovery.ts`):
fixed host, no redirects, an 8 MB body limit, a 10 second deadline and fixed
error sentences. Desktop leaves out only a model that declares no text
output. A current listing replaces the bundled rows, so an id OpenRouter
stopped listing leaves the picker, as Core then refuses it. The last good
listing per key is kept, and the bundled rows answer only when no listing was
ever read.

Each row carries Core's tags in Core's order (`commands/model-capability-tags.ts`):
vision, thinking, tools or no tools, free, and the retirement date. A row no
AgenC chat can run on stays listed with its reason and cannot be picked:
no tools (every turn sends tools, and Core asks OpenRouter to honour every
request parameter, so it refuses the model), batch only (served only through
OpenRouter's batch API), and, while Zero data retention is on, no zdr (no
zero-retention endpoint serves it; Core's own picker refuses it too). The
zero-retention list is OpenRouter's public one, read without the key and kept
for ten minutes, as Core does. Turning the switch reads the listing again,
so the marks follow it.

Models Core gives no tool use, such as Grok 4.20 Multi-Agent and NVIDIA's
Nemotron 3 Ultra, are not offered. Their rows stay (`noTools`), so a saved
choice is caught and a chat already on one is told why.

## Ollama Cloud

Ollama Cloud is a native Cloud provider (`ollama-cloud`), with the standard
Add key / Update key flow. `OLLAMA_API_KEY` uses the existing encrypted key
store and per-session credential forwarding. Local Ollama remains a separate
keyless provider; no local server or shared Custom endpoint is involved.

Main pins credentialed discovery to `https://ollama.com/v1/models`, rejects
redirects, limits the response body and reports failures without reflecting
server bodies or secrets. Successful listings are authoritative, including
an empty listing; refresh can add new IDs and remove retired ones. Core owns
the inference contract and model capability metadata. Regenerate the Desktop
snapshot with `node scripts/generate-ollama-cloud-models.mjs <core>/runtime`.

Verified on 2026-09-11: all 20 catalog IDs and native `/api/show` metadata;
Electron key storage, discovery, DeepSeek V4.1 Flash streaming and image input,
image tool-result relay followed by file creation, and GPT OSS 20B inference.
Direct short probes returned answers for 19 of 20 models. Nemotron 3 Ultra
timed out at Ollama in both tested modes; listing a model is not a latency or
account-quota guarantee. Usage and billing are linked to the Ollama account;
Desktop does not invent a balance for an undocumented balance API.

Reviewed model rows now come from Core's catalog using
`scripts/generate-reviewed-models.mjs <core-runtime-source> [--refresh-manifest] <provider...>`.
The manifest records exact reviewed IDs. Generation requires the pinned Core checkout. A pin change requires a full
regeneration; focused refreshes may preserve other rows only from the same pin. The checked-in
metadata carries exact known limits, separate default output reservations and
upper limits, supported efforts, and adapter-compatible vision flags. OpenRouter effort controls are generated only when the source Core wire
contract accepts them through its reasoning envelope.

This refresh adds Sonnet 5.5 and Haiku 4.5, all reviewed OpenRouter tool models,
current Groq models, Copilot
GPT-6 Astra/Sol/Luna and Claude Opus 5.5, and native Qwen, Z.AI, Mistral, OpenAI, Gemini and NVIDIA rows. OpenAI platform
additions do not automatically gain ChatGPT subscription access. The shared Cerebras picker
omits Gemma 4 31B after its retirement from shared inference; explicit dedicated
IDs retain their metadata. Qwen Token Plan and Z.AI Coding Plan keep their
separate verified allowlists.

The 2026-11-20 refresh (Core `fix/w21-model-lists`) takes Core's lists checked
against the providers that day: OpenRouter's 326 current tool models (300 before;
the ids OpenRouter stopped listing leave the picker and Core refuses them with a
date), NVIDIA NIM's served tool models with contracts (Nemotron 3.5 Super VL, Core's
new NIM default, Kimi K3.1 Pro, Mistral Large 4, Step 5 Preview, Muse Glimmer,
Nemotron 3.5 Bolt), OpenAI o3 with its contract, and Ollama Cloud's current models
(Inkling 2 Small, Kimi K3.1 Pro, MiMo V2.6 Flash and Pro) with the six it retired
marked unavailable. The manifest refresh keeps only rows with tool use, as
generation requires.

The Qwen PAYG fallback now includes 66 reviewed international chat/tool IDs,
including explicitly documented Alibaba-hosted models. Beijing-only direct IDs
are excluded from the international picker. Z.AI includes 11 standard API rows;
rounded limits without an exact published value remain unknown. MiniMax includes
all eight documented PAYG models, exact output upper limits and M3's priority
tier. The plan-only M3.1 preview is excluded from the PAYG picker.
The 11 Mistral rows include the documented `mistral-large-latest`, `zai-glm-5-3`
and `zai-glm-5-2` routes even when an account's model listing omits them. Their
exact token limits remain unknown because the official cards use rounded values.
Mistral Medium remains the default.

The source and protocol pins include the companion Core catalog, wire and
budget fixes. Merge the Core model stack before this Desktop PR. Each later pin
update must regenerate all reviewed rows from that exact checkout and rerun the
protocol drift and picker tests.
