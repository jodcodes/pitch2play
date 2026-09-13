# Pitch2play agent guidance

- Run `npm test` and `npm run lint` for code changes.
- Tests must mock IMAP and Spotify; do not use live accounts for verification.
- Never commit `.env`, email credentials, Spotify secrets, or refresh tokens.
- Do not run authentication, playlist creation, or `trash-move` against live services unless explicitly requested; prefer `trash-move --dry-run`.
