# Prismforge Tech Academy
Deploy the two folders separately.
- backend/: Node web service (see backend/README.md). Set FRONTEND_URL to the frontend's address, with no trailing slash.
- frontend/: static site. Put your backend address in config.js before deploying.
Local test: in frontend/ run `npx serve -l 5173 --no-clean-urls`.
