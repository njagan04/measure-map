# Contributing

Issues and pull requests are welcome. For a large change, please open an issue first so we can agree on the design.

## Development

Set the app up as in the [README](README.md), then:

```powershell
.venv\Scripts\activate
pip install -r requirements-dev.txt
ruff check .
ruff format --check .
python -m pytest
```

After a change in `app/ui`, reload the page. After a change in the Python code, start the app again. For a change to speed, `python scripts/bench.py` times it before and after.

Open pull requests against `dev`, not `main`: `main` holds what is released. Keep them small and focused, with a clear commit message saying what changed and why. Add a line to `CHANGELOG.md` when users will notice the change.

## Rules

| Rule | What it means |
| --- | --- |
| Nothing leaves the laptop | No cloud service, no telemetry. The app answers only its own page on the same computer |
| The user's file is theirs | A file opened in place is never copied, changed or deleted |
| Files are not trusted | A path or name read from a file is checked by name before the file system is asked |
| Say what is not known | When the app can't read or trace something it says so, instead of showing an empty result |
| No real data here | Tests use the made-up files in `samples/` and `fixtures/`. Never commit a real Power BI file |

## Security

Please report vulnerabilities through GitHub's private vulnerability reporting (Security tab > Report a vulnerability), not in public issues. See [SECURITY.md](SECURITY.md).
