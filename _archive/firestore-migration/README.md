# Archived Firestore → MySQL migration scripts

These scripts are **historical only**. They are not imported by the live Next.js app.

- Live auth/data path: MySQL + `nanotophea_session` cookies (`lib/auth`, `lib/db/mysql`, repositories).
- Firebase client/admin packages are **not** in `package.json`.
- `lib/firebase/` was removed from the active tree; imports here (`../lib/firebase/admin`) are intentionally broken and must not be restored into the runtime.

Do not reintroduce Firebase SDKs into the application.
