# Security policy

Hookbox guards a webhook inbox and can replay requests to other servers, so security bugs matter even for a personal tool.

## Reporting a vulnerability

**Please don't open a public issue.** Report it privately through GitHub instead: go to the repository's **Security** tab and choose **Report a vulnerability**.

Include what you found, how to reproduce it and what an attacker could do with it. I'll reply within a week. This is a one-person project, so a fix may take longer than that, but I'll keep you updated and credit you in the release notes unless you'd rather not be named.

## Supported versions

Only the latest release and `main` get fixes. If you self-host, update with the steps in the README's **Updating** section.

## In scope

Problems in this repository's code, for example:

- getting into the dashboard or `/api/*` without the admin token, or forging the session cookie
- making a relay send a replay somewhere other than its `--target`
- reading or deleting another endpoint's events without being signed in
- anything that leaks `ADMIN_TOKEN`

## Out of scope

- **Anyone can send to a webhook URL.** That is what a webhook URL is for, and the random slug is the only thing that keeps it private. Rotate the endpoint (delete it and create a new one) if a URL leaks.
- **An instance with no `ADMIN_TOKEN`** answers 503 everywhere except on `localhost`. That is the documented behaviour.
- **Cloudflare's free-plan limits**, such as running out of daily requests.
- **Problems in Cloudflare, Wrangler or `cloudflared` themselves.** Report those to their maintainers.
