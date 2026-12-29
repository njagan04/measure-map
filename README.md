# Measure Map

Understand a Power BI file, and check its numbers against Excel. Measure Map
runs on your own laptop: it reads the file where it is, and nothing is sent
anywhere.

**Measure map**
- **Lineage**: follow any visual, measure or column back to the Power Query source
- **Impact**: what a change to a column, measure, table or relationship breaks, and what it may affect
- **Measures**: the DAX, a plain-English explanation, and where each one is used
- **Health check**: broken references, unused fields, risky relationships and similar problems

**Reconciliation**
- Compare the data exported from a visual with an Excel or CSV tab, or any two tabs
- Every row is marked as a match, a different value, or missing on one side
- The likely causes of a difference are ranked, for example filters, timing, units or rounding
- Save the setup as a template to run it again next month, and export the result to Excel

## Run it

You need [Python](https://www.python.org/) 3.12 or 3.13 and [Node.js](https://nodejs.org/) 20.9 or newer.

```powershell
git clone https://github.com/njagan04/measure-map
cd measure-map
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
cd web
npm install
npm run dev
```

Open http://localhost:3000 and choose **browse** to open a Power BI file.
Next time, activate `.venv` again and run `npm run dev` in `web`.

## Files it reads

| File | What you get |
| --- | --- |
| `.pbix` | Everything, including the rows stored in the model |
| `.pbit`, `.bim` | The model without stored rows (`.bim` has no report pages) |
| PBIP folder or zip | The model and report without stored rows |
| `.xlsx`, `.xlsm`, `.csv`, `.tsv` | Data to reconcile |

**Large files:** a 670 MB `.pbix` opened in 8 to 15 seconds on a 16 GB laptop.
Reading used 1.2 GB of memory and 1.6 GB of temporary disk space, which is
freed afterwards. Files over 1 GB have not been tested yet.

## Your data

- **browse** and **+** open a Power BI file in place. It is never copied, changed or deleted
- Dropping a file on the page saves a copy in `data/`, as do the Excel and CSV files you add
- `data/` also holds what was read from each file and your results. Set `MEASURE_MAP_DATA_DIR` to keep it somewhere else
- The API only answers its own page on the same computer

## Limits

- It cannot calculate a measure, because that needs the Power BI engine. To reconcile a visual, export its data from Power BI and add that file
- A report connected to a published dataset has no model inside. Open the dataset's own `.pbix`
- Dependencies are read from the DAX text, so they are marked as inferred

## Development

```powershell
pip install -r requirements-dev.txt
python -m pytest
```

For the web app, run `npm run lint`, `npm run build` and `npm run typecheck` in `web`.

| Folder | What is in it |
| --- | --- |
| `app/connectors` | Readers for Power BI files and exported files |
| `app/engine` | Lineage, impact, health check, DAX and Power Query parsing, reconciliation |
| `app/services`, `app/store`, `app/api` | Workflow, the local SQLite store, the API (docs at http://localhost:8000/docs) |
| `web` | The Next.js web app |
| `samples`, `fixtures` | Made-up data for the tests. Never add a real Power BI file |

## Credit

Measure Map is built on [bi-investigation-platform](https://github.com/KeerthanMuniRaja/bi-investigation-platform)
by [KeerthanMuniRaja](https://github.com/KeerthanMuniRaja), used with permission. The Power BI
readers, the lineage and reconciliation engines and the web app started there.
Files are read with [pbixray](https://pypi.org/project/pbixray/).
