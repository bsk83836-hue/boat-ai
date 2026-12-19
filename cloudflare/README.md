# BOAT AI Gemini Review Worker (staging)

This Worker is a **staged backend only**. It is not deployed and is not wired into the GitHub Pages PWA.
The production files `index.html`, `sw.js`, `data/analysis.json`, and `data/history/` remain untouched.

## Security design

- Gemini API key is read only from the Cloudflare Worker secret `GEMINI_API_KEY`; never put it in browser code or Git.
- Every review requires a valid Cloudflare Turnstile token. Configure the Turnstile widget for hostname `bsk83836-hue.github.io`.
- Worker checks the exact PWA origin, accepts only JSON POST requests to `/review`, and limits the body to 24 KB.
- A Cloudflare Rate Limiting binding is set to 5 requests per 60 seconds per source IP. Cloudflare documents this as approximate and location-local, not a strict global quota.
- Race input is allowlisted; odds, payout, stakes, and betting slips are not forwarded to Gemini.
- Gemini output is rejected unless every factual section cites known fact IDs and every decimal claim matches a cited source value or its one-decimal rounding.
- The health route returns status only; it never reveals secret presence or values.

## Cloudflare setup (when ready)

1. In Cloudflare, create a Turnstile widget for hostname `bsk83836-hue.github.io`. Keep its **sitekey** for the future PWA integration and its **secret key** for the Worker.
2. Create a Worker named `boat-ai-gemini-review` and deploy this folder using Wrangler, or paste `worker.mjs` into the dashboard editor.
3. Set the non-secret variable `ALLOWED_ORIGIN` to `https://bsk83836-hue.github.io` and `GEMINI_MODEL` to `gemini-3.5-flash-lite`.
4. Add secrets named `GEMINI_API_KEY` and `TURNSTILE_SECRET_KEY` under Worker Settings → Variables and Secrets. Enter each value directly in Cloudflare; never send either key in ChatGPT.
5. Configure the rate limit binding from `wrangler.toml` (5 requests / 60 seconds). Do not expose the Worker to the PWA until the Turnstile sitekey is integrated and the Worker passes its health and review tests.

## Routes

- `GET /health`: status-only health check; browser Origin must match the configured PWA origin.
- `POST /review`: requires JSON `{ "turnstileToken": "...", "race": {...}, "prediction": {...} }`.

## Local tests

Run `node --test tests/test_worker.mjs` from the repository root. The tests do not call Gemini or require secrets.
