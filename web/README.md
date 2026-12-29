# Measure Map web app

Next.js, React and TypeScript. All data comes from the Python API in `../app`;
see the [main README](../README.md) for setup.

```bash
npm run dev        # API on :8000 and web app on :3000
npm run dev:web    # only the web app
npm run lint
npm run build
npm run typecheck  # after a build: it needs the generated route types
```

- `app/`: routes. `lib/routes.ts` holds the address scheme
- `components/`: screens
- `lib/lineage/explorer.js`: the lineage graph (SVG), wrapped by `components/lineage/LineageCanvas.tsx`
