# Security policy

Measure Map reads Power BI and Excel files on your own computer. Those files often hold confidential data, so security reports are taken seriously.

## What it defends against

| Threat | Defence |
| --- | --- |
| A website you visit calling the app | It listens on `127.0.0.1` only, checks the address it was called by (`Host`), and every call needs a key that is new on each start |
| Another program on this computer taking over its address | The app doesn't share its port |
| A file that points somewhere else | A path in a report is only compared by name with what is in the project folder. Network paths are never looked at, because Windows would send your sign-in to that server |
| Losing the original file | A file opened in place is never copied, changed or deleted. The app writes and deletes only inside its own data folder |
| Code hidden in a name | Names from a file are shown as text, never as HTML |
| A weak link in the packages | Dependabot, CodeQL, OpenSSF Scorecard, and actions pinned to exact commits |

**What it does not defend against:** other programs running under your account, and anyone who can open the app's data folder (`%LOCALAPPDATA%\Measure Map`). It holds what was read from your Power BI files in plain text. A small file can also still unpack to a very large one and fill the memory or disk.

## Reporting a vulnerability

Please **do not open a public issue**. Use GitHub's private vulnerability reporting instead: **Security** tab > **Report a vulnerability** on this repository.

Include what you found, how to reproduce it, and the impact you expect. Please don't include a real Power BI file or anybody's data. You will get a first reply **within 7 days**.

## Supported versions

Only the latest commit on `main` and on `dev` receives security fixes.
