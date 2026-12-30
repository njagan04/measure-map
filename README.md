# Measure Map

Understand a Power BI file, and check its numbers against Excel. Measure Map
runs on your own laptop: it reads the file where it is, and nothing is sent
anywhere.

- **Report**: the report page, drawn from the file. Click a visual to see everything it is built from, back to the Power Query source, with the DAX behind it
- **Model**: the tables and their relationships, and a list of things to check, such as broken references, unused fields and risky relationships
- **Compare**: two tables from Excel or CSV files, such as the data exported from a visual and a finance workbook. Every row is marked as a match, a different value, or missing on one side, and the likely causes are ranked

For a measure, column or table you also see what a change to it may break.

## Run it

You need Windows and [Python](https://www.python.org/) 3.12 or 3.13.

```powershell
git clone https://github.com/njagan04/measure-map
cd measure-map
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
```

Then double-click `Measure Map.cmd`. It opens Measure Map in your browser; choose **Open** to pick a Power BI file.
Close the black window to stop it. Always start it with this file: the address does not work without the key it adds.

## Files it reads

| File | What you get |
| --- | --- |
| `.pbix` | The model, the report and the number of rows in each table |
| `.pbit` | The model and the report |
| `.bim` | The model; there are no report pages in it |
| `.pbip` | The model and the report of the project next to it. Page and report filters, folders and descriptions may be missing |
| `.xlsx`, `.xlsm`, `.csv`, `.tsv` | Data to compare |

**Large files:** a 670 MB `.pbix` opened in 2 to 3 seconds on a 16 GB laptop. If the quick way of reading fails, the
whole model is unpacked instead: 8 to 15 seconds, 1.2 GB of memory and 1.6 GB of temporary disk space, which is freed
afterwards. Files over 1 GB have not been tested yet.

## Your data

- Files are opened in place. They are never copied, changed or deleted
- What was read from a Power BI file is kept in `%LOCALAPPDATA%\Measure Map`, so it opens at once next time: names, formulas and layout, and the values its filters name, but no table rows. Removing a file from the list deletes it. Set `MEASURE_MAP_DATA_DIR` to keep it somewhere else
- Excel and CSV files are read again for every comparison, and nothing of them is kept
- The app answers only its own page on the same computer

## Limits

- It cannot calculate a measure, because that needs the Power BI engine. The numbers in a drawn visual are placeholders. To compare a visual, export its data from Power BI and pick that file
- A report connected to a published dataset has no model inside. Open the dataset's own `.pbix`
- Dependencies are read from the DAX text, so they are marked as inferred
- Power Query steps that are not loaded into the model (staging queries) are not followed

## Development

Changes go to the `dev` branch; `main` holds releases. How to run the checks: [CONTRIBUTING.md](CONTRIBUTING.md).

| Folder | What is in it |
| --- | --- |
| `app/main.py`, `app/web.py` | What the page can ask for, and the small local server in front of it |
| `app/ui` | The page: plain HTML, CSS and JavaScript, no build step |
| `app/connectors` | Readers for Power BI files |
| `app/sources` | The reader for Excel and CSV files |
| `app/engine` | Lineage, impact, things to check, DAX and Power Query parsing, comparison |
| `scripts/bench.py` | Times opening, lineage and comparing |
| `samples`, `fixtures` | Made-up data for the tests. Never add a real Power BI file |

## Credit

Measure Map is built on [bi-investigation-platform](https://github.com/KeerthanMuniRaja/bi-investigation-platform)
by [KeerthanMuniRaja](https://github.com/KeerthanMuniRaja), used with permission. The Power BI
readers and the lineage and comparison engines started there.
Files are read with [pbixray](https://pypi.org/project/pbixray/).
