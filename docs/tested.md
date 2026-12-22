# What has been tested

Run everything with `npm run check`.

## Tested automatically, in a real Chromium

The applications are small copies made for the tests, and **Studio is a stand-in** (`test/fixtures/studio-extension`)
written from what Studio's source shows. It is made worse than Studio on purpose: it picks poor selectors and drops the first pick.

- Infor LN: portal, frames, menu tree, session tabs, form and grid, through to preview
- athena: framesets, a frame of another site, a form in a shadow root
- Lightning: nested shadow roots, changing IDs, a hidden copy of the form
- Equal labels, a closed shadow root, no fitting label
- Stopping and resuming, a name that is taken, a blocked publish request
- A selector that only fails in the preview, and a server that stores something else
- The built program from procedure file to report, and the panel
- The five AI providers, against a local server that answers in their form

## Not tested yet

- **The real Studio 5.x and a real LN.** Start here, with a short procedure that has no Save.
- A real AI provider
- Infor FSM, HR Talent and CSD, athena, Salesforce, Workday, Dynamics, ServiceNow and Oracle: their profiles come from
  general knowledge, not from a live system. Run `inspect` on them first.

## What to watch in the first real run

1. `doctor` is green, and `inspect` lists the LN menu and form with `ok`.
2. Studio attaches to the application tab, and captured steps appear in its list.
3. The report shows the same selectors after signing out and in again.
4. Whether **New** in LN leaves an empty record behind. If so, end the test by closing without saving.
5. `blockedPublishes` in `report.json` is 0.
