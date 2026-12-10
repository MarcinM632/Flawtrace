# Development

The application in `agent-ui` has no runtime dependencies: plain Node.js 22 or newer.

## Tests

```bash
cd agent-ui
npm test
```

The full suite takes a few minutes. It starts real local servers (the cloud gateway, workspace processes, fake Jira, GitHub, Stripe and other APIs) and makes no calls to outside services. To run one file:

```bash
node --test --import ./test/hermetic.js test/onboarding.test.js
```

## Type checking

The server code is JavaScript with types written as JSDoc comments, checked by TypeScript without a build step. Every file of the server is checked (`server.js`, `lib`, `routes`, `cloud`, `mcp`); the settings are in `agent-ui/tsconfig.json`.

The browser UI (`public/js`) is checked too, with looser rules (`agent-ui/tsconfig.public.json`): every script is loaded into one page, so the check finds a call to a function that no script defines, or one that is defined inside another function and so cannot be reached. Element properties are not checked there (`agent-ui/types/public-dom.d.ts`).

TypeScript is not a dependency of the application. Install it next to the code once, without saving it in `package.json`:

```bash
cd agent-ui
npm install --no-save --no-package-lock typescript@6 @types/node@22
npm run typecheck
```

`npm run typecheck` checks both the server and the browser UI. CI runs the same check, and a type error fails the build.

How to fix a type error:
- Write the type in JSDoc, for example `/** @param {{ url?: string }} [opts] */` above a function, or `/** @type {any[]} */` above a variable. Use `any` where a precise type would take more than a line; the point is to catch wrong names, wrong arguments and missing exports, not to type everything.
- Do not change what the code does to satisfy the checker. A type error that is a real bug is fixed with a test that shows it.

Code that runs inside the page through Playwright (`page.evaluate`) is type checked too. State it keeps on `window` is allowed by `agent-ui/types/browser-globals.d.ts`.
