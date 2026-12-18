# Snag Kit

**Press P, circle a glitch, and keep the frame that explains it.** Snag Kit captures visual feedback inside web apps and games. Each report can include the original screenshot, your marks, frame timings, console errors and app state.

![Snag Kit running in the Harbor demo. A yellow circle and arrow point out the gap under a sailboat at low tide.](docs/harbor.png)

[中文部署与接入](docs/deployment.md) · [Protocol v1 (中文)](docs/protocol.md) · [Agent guide (中文)](docs/agent.md) · [MIT](LICENSE)

## Try it in two minutes

Use Node.js 24 and npm. You can run the demo without a Cloudflare account.

```sh
git clone https://github.com/stv1024/snag-kit.git
cd snag-kit
npm ci
npm run demo
```

Open the printed URL. Press **P**, draw a ring around the boat, and describe the gap under the hull. Save with **Ctrl+Enter**. Visit `/__snag/` on the same origin to compare the clean and marked images, reply, and close the report. The demo starts a local Worker and temporary R2 storage. Stopping the server discards the demo data.

## Deploy your own backend

Each deployment has a Cloudflare Worker, a private R2 bucket and one shared reviewer token. You control the data. One deployment can host multiple projects. Use separate deployments for separate trust domains.

1. Enable R2 on your Cloudflare account. Copy `wrangler.example.jsonc` to `wrangler.jsonc`. Pick a Worker name and a bucket name. The commands below use the sample bucket name.
2. In the repository root, run the following commands. When prompted, enter a new random token from a password manager. Keep it for the CLI and inbox.

```sh
npx wrangler login
npx wrangler r2 bucket create snag-kit-data
npm run deploy
npx wrangler secret put SNAG_TOKEN
```

3. Open `https://<your-worker>.<your-subdomain>.workers.dev/snag/` and sign in. The API base is the same origin followed by `/snag/api/v1`.
4. To accept anonymous feedback, edit `vars.PUBLIC_PROJECTS` and redeploy. The default `{}` permits only trusted submissions. Use `{ "my-app": {} }` to enable a project, or `{ "my-app": { "nick": true } }` to require a nickname.

Store `SNAG_API` and `SNAG_TOKEN` in the environment of your **CLI and Vite server**. Alternatively, put the complete API URL in `~/.snag/api` and the token in `~/.snag/token`, each on one line. Restrict the token file to your user account. Restart the dev server after changing settings.

## Add it to a Vite app

Run this in your application directory. The public release archive installs the `snag-kit` package without SSH credentials.

```sh
npm install -D https://github.com/stv1024/snag-kit/releases/download/v0.2.0/snag-kit-0.2.0.tgz
```

Add `"snag": { "project": "my-app" }` at the top level of the app's `package.json`. Use the same project slug in the client.

### Vite plugin

```js
// vite.config.js
import { defineConfig } from 'vite';
import { snag } from 'snag-kit/vite';

export default defineConfig({ plugins: [snag()] });
```

```js
// Run once after the document body exists.
import { Snag } from 'snag-kit/client';

const feedback = new Snag({
  project: 'my-app',
  dev: import.meta.env.DEV,
  lang: 'en', // 'zh' is also available
  context: () => ({ app: { view: location.pathname } }),
});
```

For WebGL, pass the renderer's `canvas`, call `feedback.drawn()` after rendering, and pause simulation updates while `feedback.frozen` is true. See [the Harbor demo](demo/index.html) and [client options](client/index.js).

| Mode | Destination | Authentication |
| --- | --- | --- |
| Development | `/__snag/api/v1` on the local Vite server | The proxy adds the token and Git metadata. |
| Production | `SNAG_API` at build time, then `~/.snag/api`, then same-origin `/snag/api/v1` | Anonymous. Set `api` on the client to override the destination. |
| CLI | `SNAG_API` or `~/.snag/api` | The token stays in Node.js. |

Only the API URL belongs in the browser bundle. Never put a token in a `VITE_` variable. Keep the trusted dev proxy on loopback and do not tunnel it. The inbox at `/__snag/` can access every project. Use a dedicated origin for the hosted inbox, which stores its token in browser local storage.

## Follow up

From the app directory, a developer or coding agent can inspect a report, download both screenshots and record the result.

```sh
npx snag
npx snag show 1
npx snag reply 1 "Reproduced at low tide."
npx snag done 1 "Adjusted the hull position and verified both tides."
```

Reports can contain private URLs, form contents, logs, local paths and screenshots. Review the captured fields before enabling feedback, tell users what you collect, and keep sensitive data out of the capture area. Treat player text and links as untrusted input. The author ID filters a player's history and does not prove identity.

## Development

`npm test` runs local API and configuration tests with temporary storage. To run a persistent local backend, copy `wrangler.example.jsonc` to `wrangler.jsonc` and `.dev.vars.example` to `.dev.vars`, then run `npm run dev`. The example client settings are in `.env.example`. Export these settings in the app shell. Keep the sample token local.

The CLI and inbox currently use Chinese. The capture UI supports English and Chinese. The package has `private: true` to prevent accidental npm registry publication. Source and release archives are distributed on GitHub under the [MIT license](LICENSE).
