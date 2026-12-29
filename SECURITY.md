# Security policy

Measure Map reads Power BI and Excel files on your own computer. Those files often hold confidential data, so security reports are taken seriously.

## What it defends against

| Threat | Defence |
| --- | --- |
| A website you visit calling the app | The API answers only a caller on this computer, at a localhost address, from its own page (`Host`, `Origin` and `Sec-Fetch-Site` are checked) |
| A file that points somewhere else | Paths in a project zip or a report are checked by name. Network paths are never looked at, because Windows would send your sign-in to that server |
| Losing the original file | A file opened in place is never copied, changed or deleted. The app deletes only inside its own data folder |
| Formulas hidden in the data | The Excel export writes text that starts with `=` as text |
| A weak link in the packages | Dependabot, CodeQL, OpenSSF Scorecard, and actions pinned to exact commits |

**What it does not defend against:** other programs running under your account, and anyone who can open the `data/` folder. It holds what was read from your files in plain text. A small file can also still unpack to a very large one and fill the memory or disk.

## Reporting a vulnerability

Please **do not open a public issue**. Use GitHub's private vulnerability reporting instead: **Security** tab > **Report a vulnerability** on this repository.

Include what you found, how to reproduce it, and the impact you expect. Please don't include a real Power BI file or anybody's data. You will get a first reply **within 7 days**.

## Supported versions

Only the latest commit on `main` and on `dev` receives security fixes.
