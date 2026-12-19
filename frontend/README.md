# Earforge Angular WebUI

Shared Angular application for browser and desktop builds (card `007-angular-webui`).

## Development

```powershell
npm install
npm test -- --watch=false
```

## Builds

Both builds emit offline static bundles without requiring Node.js at runtime:

- **Browser** (served by FastAPI at `/app/`):
  ```powershell
  npm run build:browser
  ```
- **Desktop** (swaps in the desktop platform adapter for `008-desktop`):
  ```powershell
  npm run build:desktop
  ```

## Formatting

```powershell
npx prettier --write src
```
