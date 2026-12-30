# Changelog

Notable changes to Measure Map, newest first. Versions follow [semantic versioning](https://semver.org/); the format follows [Keep a Changelog](https://keepachangelog.com/).

## [Unreleased]

The first version as a local app, built on [bi-investigation-platform](https://github.com/KeerthanMuniRaja/bi-investigation-platform).

### Added
- Power BI files are opened where they are, without a copy or a size limit. The original is never changed or deleted.
- Lines have the colour of the table they come from; pointing at a table, a field or a page lights up its path.
- In a lineage the visuals are grouped by page; one page is open at a time, which also makes scrolling faster. The Query pane shows only the DAX.
- Large reports open faster: only the parts of the file that are needed get unpacked.
- Comparing files is 2.5 to 5 times faster: a workbook is no longer read three times, and ordinary numbers are read directly.
- Buttons on a report page work: they open a bookmark, another page or the page before. Esc brings the saved report back.
- Slicers are drawn by type (dropdown, list, buttons, range), in the same style as cards; the value they were saved with is in the tooltip.
- Text boxes keep their own colours and sizes, and divider lines are drawn as lines.
- Impact lists the visuals and measures that rely on a relationship, under "May be affected".

### Changed
- Three views, Report, Model and Compare, replace the website. The app starts with a double-click on `Measure Map.cmd` and no longer needs Node.js.
- The app answers only its own page on the same computer, with a key that is new on every start.
- Removing a file from the list also removes what was saved about it.

### Fixed
- Lineage now includes what a visual uses without showing it: a measure in its title, a colour rule, a field parameter or the sort order.
- **Security:** a report or a website can no longer make the app look at a network path, which would send the Windows sign-in to that server.
- A column used in a relationship is no longer called safe to delete.
- Row counts are shown for `.pbix` tables.
- A cell holding only a currency, such as `GBP`, no longer crashes the Excel reader.

### Removed
- Hosting, sign-in, cloud storage, and the live Power BI and Tableau connections.
- The database, export, templates and investigations.
