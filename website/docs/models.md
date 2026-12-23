---
description: Bring your own keys. Compare the model providers on privacy, children and price, and write the MODELS line.
icon: lucide/sparkles
---

# Models and costs

Bring your own keys, from one provider or several. You pay them directly, and Mamilou adds nothing.

## Providers

From their own pages, on 21 December 2026. Terms change, and this is not legal advice.

| Provider | Trains on what you send? | Keeps it? | Children |
| --- | --- | --- | --- |
| **Mistral** | [A switch decides](https://help.mistral.ai/en/articles/455207-can-i-opt-out-of-my-input-or-output-data-being-used-for-training) | [30 days](https://help.mistral.ai/en/articles/347612-can-i-activate-zero-data-retention-zdr) | [Yes, if a parent agrees](https://legal.mistral.ai/terms/commercial-terms-of-service/) |
| **Anthropic** | [No](https://www.anthropic.com/legal/commercial-terms) | [No, with exceptions](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention) | [Only with safeguards](https://support.claude.com/en/articles/9307344-responsible-use-of-anthropic-s-models-guidelines-for-organizations-serving-minors) |
| **OpenAI** | [No, unless you opt in](https://developers.openai.com/api/docs/guides/your-data) | Up to 30 days | [Only with safeguards](https://developers.openai.com/api/docs/guides/safety-checks/under-18-api-guidance) |
| **Fireworks** | [No, unless you opt in](https://docs.fireworks.ai/guides/security_compliance/data_handling) | No, for open models | [Yes, if a parent supervises](https://fireworks.ai/terms-of-service) |
| **Google Gemini** | [Only on what is free](https://ai.google.dev/gemini-api/terms) | See its terms | [No, 18 and over](https://ai.google.dev/gemini-api/terms) |
| **OpenRouter** | [It depends](https://openrouter.ai/docs/guides/routing/provider-selection) | It depends | [No, 18 and over](https://openrouter.ai/terms) |

- **"Only with safeguards"** means filters and checks that Mamilou doesn't have.
- **Mistral:** the switch is **Admin Panel > Privacy > Anonymous improvement data**. A new account also needs credit under **Billing**, or its key is refused.
- **Anthropic:** it keeps for 30 days what goes to its most powerful models. Its terms say that the API is "not for consumer use", without saying what that means for a family.
- **OpenAI:** no personal data about a child under 13, or under 16 in some countries, unless it agreed to keep nothing. Keep a young child's name and allergies out of the Family note.

Models that run at home aren't supported yet.

## The MODELS line

It is JSON, on one line of `.env`, between single quotes:

```json title="The same thing, on several lines"
{
  "default": "everyday",
  "light": "quick",
  "models": {
    "everyday": { "model": "mistral/mistral-large-latest", "thinking": "low" },
    "quick": { "model": "mistral/mistral-small-latest", "thinking": "off" }
  }
}
```

`models`
:   One entry for each model, under a name that your family will read, so say what it is for. `model` is the provider, a slash, and the model's own name. The providers are `anthropic`, `openai`, `mistral`, `fireworks`, `google` and `openrouter`, and [some others](#another-provider).

`default`
:   The entry that answers, unless someone picks another in the message box.

`light`
:   The entry for small jobs, such as the title of a conversation.

`guard`
:   The entry that judges the tools you leave [on Auto](connectors.md#what-each-tool-may-do). Left out, it is the `default` one, and so is `light`.

`thinking`
:   `off`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`. Left out, it is `max`. A model without that level takes the nearest one it has. It is for conversations: the jobs of `light` and `guard` always think as little as the model allows.

This one adds a third model, for the harder questions:

=== "Mistral"

    ```ini title=".env"
    MODELS='{"default":"everyday","light":"quick","models":{"everyday":{"model":"mistral/mistral-large-latest","thinking":"low"},"thorough":{"model":"mistral/mistral-large-latest","thinking":"high"},"quick":{"model":"mistral/mistral-small-latest","thinking":"off"}}}'
    ```

=== "Anthropic"

    ```ini title=".env"
    MODELS='{"default":"everyday","light":"quick","models":{"everyday":{"model":"anthropic/claude-sonnet-5-5","thinking":"low"},"thorough":{"model":"anthropic/claude-opus-5-5","thinking":"high"},"quick":{"model":"anthropic/claude-haiku-5-5","thinking":"off"}}}'
    ```

=== "OpenAI"

    ```ini title=".env"
    MODELS='{"default":"everyday","light":"quick","models":{"everyday":{"model":"openai/gpt-6.1-terra","thinking":"low"},"thorough":{"model":"openai/gpt-6.2-sol","thinking":"high"},"quick":{"model":"openai/gpt-6-luna","thinking":"off"}}}'
    ```

=== "Fireworks"

    ```ini title=".env"
    MODELS='{"default":"everyday","light":"quick","models":{"everyday":{"model":"fireworks/accounts/fireworks/routers/deepseek-flash-latest","thinking":"low"},"thorough":{"model":"fireworks/accounts/fireworks/routers/kimi-latest","thinking":"high"},"quick":{"model":"fireworks/accounts/fireworks/routers/glm-flash-latest","thinking":"off"}}}'
    ```

Entries can come from several providers, each with its key in `.env`. Each provider then receives what its own model reads:

- **The model that answers**: the whole conversation, and what Mamilou reads to answer.
- **`light`**: the first message of each conversation, the steps Mamilou takes in it with the start of what each one found, the start of each document or a picture of it, and what your projects and connectors are for.
- **`guard`**: what the person wrote, and what would be sent to the tool.

The [trust model](trust-model.md#notifications-and-outside-services) has the exact list.

`docker compose up -d` applies a change. A conversation follows its entry by name: change its model, and the conversation goes on with the new one. Take the entry out, and it goes on with `default`.

This prints the names Mamilou knows, for `mistral` here:

```bash
docker exec mamilou-app node -e 'import("@earendil-works/pi-ai/providers/all").then((m) => console.log(m.builtinModels().getModels("mistral").map((x) => x.id).join("\n")))'
```

A newer model comes with [an update](update.md) of Mamilou.

## What it costs

We measured real conversations with Mistral Large. The other lines are the same words at each model's price on 22 December 2026. A model that writes more, or thinks longer, costs more.

| Model | A first question | One more, right after | A whole app |
| --- | --- | --- | --- |
| **Mistral Large** (measured) | 2 cents | 0.2 cents | 23 cents |
| Mistral Small | 0.5 cents | less than 0.1 cents | 5 cents |
| Claude Haiku 5.5 | 0.3 cents | less than 0.1 cents | 3 cents |
| Claude Sonnet 5.5 | 6 cents | 0.4 cents | 56 cents |
| Claude Opus 5.5 | 12 cents | 0.9 cents | $1.13 |
| GPT-6 Luna | 0.3 cents | less than 0.1 cents | 3 cents |
| GPT-6.1 Terra | 3 cents | 0.2 cents | 28 cents |
| DeepSeek Flash, on Fireworks | 0.9 cents | less than 0.1 cents | 7 cents |

In US dollars. **Ten conversations a day with Mistral Large, with five more questions in each, cost about $9 a month.** Long conversations, long documents and a task that runs every day cost more. [Set the limits](family.md#limits).

Some subscriptions include API credit that Mamilou can use: [Claude Max, Ultra and Team](https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans), [ChatGPT Pro and Business](https://help.openai.com/en/articles/20001626-api-credits-benefit-for-eligible-chatgpt-subscriptions).

## Another provider

Mamilou knows about forty providers, such as `deepseek`, `groq` or `xai`. We haven't tried most of them. This lists them all:

```bash
docker exec mamilou-app node -e 'import("@earendil-works/pi-ai/providers/all").then((m) => console.log(m.builtinModels().getProviders().map((x) => x.id).join("\n")))'
```

Put one in `MODELS` and start Mamilou. It stops, and [its log](troubleshooting.md#a-container-restarts) names the key that is missing, such as `GROQ_API_KEY`. Write it in `.env`, and pass it on to the app with this file, which Docker Compose adds to `compose.yaml`:

```yaml title="compose.override.yaml"
services:
  app-tailscale: # or app-cloudflare
    environment:
      GROQ_API_KEY: ${GROQ_API_KEY}
```
