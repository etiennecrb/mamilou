# Security

Mamilou keeps a family's conversations, notes, documents and calendar, holds the keys to the services it calls, and runs a model's commands in a sandbox. Reports of a weakness are welcome.

## Reporting a vulnerability

Report it privately, never in a public issue: through GitHub's private vulnerability reporting, under this repository's **Security** tab.

Say what you found, how to reproduce it, and what it lets someone do. You get an answer as soon as the maintainer can give one. Please wait for a fix before you speak of it in public. Mamilou is free and kept by one person: there is no bug bounty.

## In scope

- A person who reads or changes what is another's: their conversations, notes, documents, schedules or sign-ins, or what a shared conversation should not see.
- Getting round Cloudflare Access's signed token or a trusted proxy's header, or passing as another person.
- A conversation's command that leaves its sandbox: another conversation's files, the sandbox's own controls (the Sprite's API, or Docker's socket), the app's keys or the network.
- Model output, a page or a tool's result that runs as script in the page, or makes a tool call go without the card or the guard its mode asks for.
- A key, a token or a sealed value that leaks to the model, a page or the log.
- A connector's address that reaches a private host, or a fetch that follows a redirect.
- The code in this repository.

## Out of scope

- Denial of service, load and rate limits.
- A model that says something wrong, or follows a page's instructions, without crossing one of the boundaries above.
- Bugs in Fly.io, Cloudflare, Google, Exa, a model provider, Cliquet or a vendored library (Basecoat, htmx, idiomorph, PDF.js, Lucide) themselves: report them to their makers.
- A deployment's own setup, such as its Access policy, its network or its secrets.
- Reports from automated scanners with no proof of an effect, and social engineering.
