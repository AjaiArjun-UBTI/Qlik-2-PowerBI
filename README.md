# Qlik Metadata Explorer

React + TypeScript + Vite workspace for a website that connects to Qlik, extracts metadata, and presents it visually.

## Scope

The application is intended to surface:

- tables and fields
- relationships and lineage
- master measures and dimensions
- sheets and report details
- visuals and their bindings

## Installed Packages

- `react-router-dom` for page navigation
- `@tanstack/react-query` for server-state fetching and caching
- `@tanstack/react-table` for metadata tables
- `reactflow` for relationship and lineage graphs
- `axios` for backend and Qlik API calls
- `zod` for payload validation
- `lucide-react` for UI icons
- `clsx` for conditional styling

## Scripts

- `npm run dev` starts the local Vite dev server
- `npm run dev:full` starts the backend and frontend together
- `npm run build` creates a production build
- `npm run lint` runs ESLint
- `npm run preview` previews the production build locally

## AI DAX Translation

The backend translates Qlik measures to DAX through GitHub Models.

Set these environment variables before starting the backend to enable AI translation:

- `GITHUB_MODELS_TOKEN` for a GitHub personal access token with `models:read`
- `GITHUB_MODELS_MODEL` for the GitHub Models model ID, for example `openai/gpt-4.1`
- `GITHUB_MODELS_BASE_URL` optional, defaults to `https://models.github.ai`
- `GITHUB_MODELS_API_VERSION` optional, defaults to `2026-03-10`
- `DAX_TRANSLATION_TIMEOUT_MS` optional request timeout in milliseconds, defaults to `20000`

You can place these values in a local `.env` file. A starter template is included in `.env.example`.

The backend calls the GitHub Models inference endpoint `POST /inference/chat/completions`. If AI is not configured, the UI shows `AI Off`. If the model request fails, the UI shows `AI Failed` instead of silently using a rule-based fallback.

## Suggested Next Steps

1. Add an API layer for Qlik authentication and metadata extraction.
2. Build pages for app summary, tables, relationships, measures, sheets, and visuals.
3. Add a normalized metadata schema between Qlik extraction and the React UI.
