<div align="center">

# Measure Map

**See where every number in a Power BI report comes from.**

Open a Power BI file on your own laptop, follow any visual back to its source,<br>
see what a change would break, and check the numbers against Excel.

[![CI](https://github.com/njagan04/measure-map/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/njagan04/measure-map/actions/workflows/ci.yml)
[![CodeQL](https://github.com/njagan04/measure-map/actions/workflows/codeql.yml/badge.svg?branch=main)](https://github.com/njagan04/measure-map/actions/workflows/codeql.yml)
[![Python 3.12 | 3.13](https://img.shields.io/badge/python-3.12%20%7C%203.13-1F5FBF)](https://www.python.org/)
![Windows](https://img.shields.io/badge/runs%20on-Windows-1F5FBF)
![Nothing leaves your laptop](https://img.shields.io/badge/data-stays%20on%20your%20laptop-1F5FBF)

<img src=".github/assets/lineage.png" alt="The lineage of a visual: the columns it reads on the left, the measures in the middle, the visual on the right, and the DAX in a pane beside it" width="860">

[Run it](#run-it) · [What it does](#what-it-does) · [Files it reads](#files-it-reads) · [Your data](#your-data) · [Limits](#limits) · [Changelog](CHANGELOG.md)

</div>

## What it does

<table>
<tr>
<td width="50%" valign="top">

**🔎 Follow any number to its source**<br>
Click a visual to see the measures, columns, tables and Power Query sources it is built from, with the DAX beside it. The report page is drawn from the file, so you find a visual where you know it.

</td>
<td width="50%" valign="top">

**💥 Know what a change breaks**<br>
Pick a measure, column or table and see every visual and measure that uses it, grouped by page. What may be affected through a relationship is listed apart.

</td>
</tr>
<tr>
<td valign="top">

**🩺 Find what needs attention**<br>
Broken references, unused measures and columns, risky relationships, hard-coded years and more, listed next to a map of the model.

</td>
<td valign="top">

**⚖️ Reconcile with Excel**<br>
Compare the data exported from a visual with a finance workbook, or any two tables. Every row is a match, a different value or missing on one side, and the likely causes are ranked.

</td>
</tr>
</table>

It uses no AI and no cloud service: every answer comes from the file and from fixed rules.

## Run it

You need Windows and [Python](https://www.python.org/) 3.12 or 3.13.

```powershell
git clone https://github.com/njagan04/measure-map
cd measure-map
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
```

Then double-click `Measure Map.cmd`. It opens in your browser; choose **Open** to pick a Power BI file.
Close the black window to stop it. Always start it with this file: the address does not work without the key it adds.

## Files it reads

| File | What you get |
| --- | --- |
| `.pbix` | The model, the report and the number of rows in each table |
| `.pbit` | The model and the report |
| `.bim` | The model; there are no report pages in it |
| `.pbip` | The model and the report of the project next to it. Page and report filters, folders and descriptions may be missing |
| `.xlsx`, `.xlsm`, `.csv`, `.tsv` | Data to reconcile |

**Large files:** a 670 MB `.pbix` opened in 2 to 3 seconds on a 16 GB laptop. If the quick way of reading fails, the
whole model is unpacked instead: 8 to 15 seconds, 1.2 GB of memory and 1.6 GB of temporary disk space, which is freed
afterwards. Files over 1 GB have not been tested yet.

## Your data

- Files are opened in place. They are never copied, changed or deleted
- What was read from a Power BI file is kept in `%LOCALAPPDATA%\Measure Map`, so it opens at once next time: names, formulas and layout, and the values its filters name, but no table rows. Removing a file from the list deletes it. Set `MEASURE_MAP_DATA_DIR` to keep it somewhere else
- Excel and CSV files are read again for every comparison, and nothing of them is kept
- The app answers only its own page on the same computer. More in [SECURITY.md](SECURITY.md)

## Limits

- It cannot calculate a measure, because that needs the Power BI engine. The numbers in a drawn visual are placeholders. To reconcile a visual, export its data from Power BI and pick that file
- A report connected to a published dataset has no model inside. Open the dataset's own `.pbix`
- Dependencies are read from the DAX text, so they are marked as inferred
- Power Query steps that are not loaded into the model (staging queries) are not followed

## Development

Changes go to the `dev` branch; `main` holds releases. How to run the checks: [CONTRIBUTING.md](CONTRIBUTING.md).

| Folder | What is in it |
| --- | --- |
| `app/main.py`, `app/web.py` | What the page can ask for, and the small local server in front of it |
| `app/ui` | The page: plain HTML, CSS and JavaScript, no build step |
| `app/connectors` | Readers for Power BI files; `.pbix` files are read with [pbixray](https://pypi.org/project/pbixray/) |
| `app/sources` | The reader for Excel and CSV files |
| `app/engine` | Lineage, impact, things to check, DAX and Power Query parsing, reconciliation |
| `scripts/bench.py` | Times opening, lineage and reconciling |
| `samples`, `fixtures` | Made-up data for the tests. Never add a real Power BI file |
