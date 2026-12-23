---
description: Add someone and send them the message that gets them in, set what each person may spend, remove someone, and change the administrator.
icon: lucide/users
---

# Your family

Let each person in, then send them a message that says what to do on their side.

## Add someone

=== "Tailscale"

    1. On the [Users page](https://login.tailscale.com/admin/users), choose **Invite external users**, then **Copy invite link**. It works for one person, for 30 days.
    2. Add the address they sign in to Tailscale with, and run `docker compose up -d`. You are always let in.

        ```ini title=".env"
        FAMILY=sam@example.com,noa@example.com
        ```

    3. Send them this:

        ```text title="A message for your family"
        We have our own AI assistant at home now. Its name is Mamilou.

        1. Open this link, and join with your Google, Apple, Microsoft or GitHub account: [your invite link]
        2. Install the Tailscale app, and sign in with the same account: https://tailscale.com/download
        3. Your phone asks to add a VPN. Say yes: only what goes to our home uses it. Keep it on.
        4. Open Mamilou, and say hello: [Mamilou's address]

        If it doesn't open one day, look at the Tailscale app first: it must be on.

        This page shows how to put it on your home screen, and get notifications:
        https://mamilou.dev/docs/join/

        What you write there is yours, until you share it. But Mamilou adds what helps everyone, like an allergy, to notes we all read.
        ```

=== "Cloudflare Access"

    1. In the [Cloudflare dashboard](https://dash.cloudflare.com), under **Zero Trust > Access controls > Policies**, add their email address to your policy.
    2. Send them this:

        ```text title="A message for your family"
        We have our own AI assistant at home now. Its name is Mamilou.

        1. Open this address: [Mamilou's address]
        2. Type your email address, this one and no other: [their address]
        3. You receive a code by email. Type it, and say hello.

        About once a month, the same page asks for your address and a new code. That is normal.

        This page shows how to put it on your home screen, and get notifications:
        https://mamilou.dev/docs/join/

        What you write there is yours, until you share it. But Mamilou adds what helps everyone, like an allergy, to notes we all read.
        ```

If it doesn't work for them, [here is why](troubleshooting.md#someone-cant-get-in).

## Limits

**Settings > You > Family usage and limits** shows what the AI and the voices have cost this month, and who spent it. You set there:

| Limit | What happens |
| --- | --- |
| **Monthly budget** | You are notified at 80% and at 100%. Nobody is stopped |
| **Monthly family cap** | Mamilou stops answering everyone until next month, or until you raise it |
| **Each person's monthly cap** | The same, for one person |
| **Warning in a conversation** | A long conversation says what it costs, from $2 unless you change it |
| **Ceiling of a conversation** | It stops there, at $10 unless you change it |

**Making apps**, on the same page, says who may ask for new ones.

Mamilou's amounts are estimates, so set a limit at your provider too: [Mistral](https://docs.mistral.ai/admin/billing-usage/limits), [Anthropic](https://platform.claude.com/docs/en/api/rate-limits), [OpenAI](https://developers.openai.com/api/docs/guides/spend-limits), [Fireworks](https://docs.fireworks.ai/guides/quotas_usage/rate-limits).

## Children

Mamilou has no filter and no children's mode: a child gets the same assistant as you. That can suit a teenager, not a young child alone. Some providers [don't accept anyone under 18](models.md#providers). You can't read a child's conversations in Mamilou, so agree on what to do when something there worries them.

## A lost phone

=== "Tailscale"

    On the [Machines page](https://login.tailscale.com/admin/machines), open the **⋯** menu of the phone and choose **Remove**.

=== "Cloudflare Access"

    Under **Zero Trust > Team & Resources > Users**, tick the person, then choose **Action > Revoke**, and **Revoke sessions**. A new code lets them in again, so make sure that the phone can't read their email either.

Notifications may still reach the phone until it is erased.

## When someone leaves

Removing a person deletes what they alone could see: private conversations, notes, projects, their scheduled tasks, and every app they own, shared or not. What they shared stays, except their apps.

1. While they can still sign in, they share what the family needs. [Copy the apps](advanced.md#keep-an-app-of-someone-who-leaves) that the family uses.
2. With Tailscale, take them out of `FAMILY` and of your tailnet, then run `docker compose up -d`: Mamilou refuses to remove someone who is still in `FAMILY`. With Cloudflare Access, take them out of the policy, and revoke their sessions too, as for a lost phone.
3. In **Family usage and limits**, under **Remove a person**, choose **Remove…** beside their name. You see what goes and what stays before you confirm.

Older [backups](backup.md) still hold their things. The [trust model](trust-model.md#when-someone-leaves) has the full list of what goes and what stays.

## Change the administrator

Write the new address in `OWNER_EMAIL`, then run `docker compose up -d`. Everything of yours goes to it, private conversations and notes included. That is what you want when your own address changes.

If someone else takes over, they get all of it too: delete first what they shouldn't read. Only your own apps stay yours, if they already use the family's apps. With Tailscale, write your own address in `FAMILY`, to stay in.
