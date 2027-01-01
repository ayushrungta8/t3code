# Private Android push

Sends one machine's agent notifications straight to one Android Preview phone through FCM.
No relay, database or account is involved, and it works with a stock server release.

Build the sender (from the repo root) and run it next to the T3 server:

```bash
node_modules/.pnpm/esbuild@*/node_modules/esbuild/bin/esbuild scripts/private-push/publisher.ts \
  --bundle --platform=node --format=esm --target=node24 --outfile=<dir>/publisher.mjs
node <dir>/publisher.mjs
```

`PRIVATE_PUSH_DIR` (default `~/.local/state/t3-private-android/push`) holds
`firebase-service-account.json` and `secret`, both mode 600. Expose port 38460 to the phone over
a private network, then build the app with `T3CODE_PRIVATE_PUSH_URL=https://<host>:<port>/register`
and `T3CODE_PRIVATE_PUSH_SECRET`. The app registers itself when opened.
