# What has been tested

Run everything with `npm run check`. GitHub runs the same tests for each change.

There are four states, and they are kept apart here: **tested on copies**, **tried on a build of the real Studio**, **seen
on the real system**, and **not tested**.

## Tested on copies

These tests run automatically in a real Chromium. The applications are small copies made for the tests, and **Studio is a
stand-in** (`test/fixtures/studio-extension`) written from what Studio's source shows, and corrected after the runs on the
real one. It is made worse than Studio on purpose: it picks poor selectors, names frames by IDs that change, drops the first
pick, and takes no other pick for a while in frames within frames of another site.

**Applications**

- Infor LN: portal, frames, menu tree, session tabs, form and grid, through to preview
- Infor LN again, with the page structure that was seen on a real LN and made-up data: fields named only by the text
  beside them, lookup buttons without a name, tabs, filters, greyed-out menu entries, a lookup window, a message, and one
  workflow through all of it without a question
- athena: framesets, a frame of another site, a form in a shadow root
- Lightning: nested shadow roots, changing IDs, a hidden copy of the form
- Equal labels, a closed shadow root, no fitting label

**Building and checking**

- From a procedure file to a report, and from a wish to a report, each with the built program and its panel, without a press
  in between and with a look at the steps first
- Clicking the first steps while the rest of the text is still being read; a reading that breaks off, and the rest of it
  when the run is resumed
- A person pressing Save in the middle, in the first pass and in the preview; a person who does not want to press it
- Taking a record in a list, and not the tick box, dropdown or lookup button beside its name
- A list inside a table that is there for the layout, or inside a record: its own record is taken, and not the whole area
  around it. The row of a form and a bar of buttons are asked about.
- Names in lists that say little about themselves: in a box for the look, inside another record, with the headings or the
  first column in a table of their own, in a picture or a hidden column, or repeated in a tooltip or in the title of a
  group. None of them goes to the AI.
- Labels with characters that nobody sees, such as a soft hyphen in "Delete"
- Made-up values, also one that the application refuses; lookup buttons known only by the field beside them; a record in a
  list, named with and without saying that it is one, below a record with a longer name, and in a list that draws or fetches
  its rows only while it is scrolled, draws them in blocks, or uses the same ones again
- A wish: opening what is in the way, asking for a mandatory field nobody mentioned, showing the list before the preview
  if asked to
- An application that belongs to another account: the tool waits while a person switches, and does not take the tab that
  Studio opened for another application
- Signing in to Studio in the tab that it opens for that, and Studio's balloon over the next control inside of a frame
- A portal with a part that never answers, from the capture or the click on; a loading sign that is only made transparent
- Studio that cannot save: it is said at once, and the draft is saved when Apty can be reached again
- "Select" about a field with a lookup button; a "menu" that can be a tab as well, which is asked about
- A portal that gives every application the same address: a person opens the right one, and the preview gets back to it
- Stopping and resuming, a name that is taken, a blocked publish request
- Stopping in the middle of a correction: it is carried out when the run is resumed, and what was seen before it no
  longer counts
- Going on after a stop on a page that has the same field in two sections: a person is asked, and the wrong one is left alone
- A step that is said to be about another control: it does not pass on the old one, also when the run is stopped at the
  question about the right one, and the preview captures the right one once it is there
- A step that a person took out before a stop: it does not come back, and its results do not go to another step
- A final button that the person presses before being asked, while the draft is being saved or the text is being read
- Resuming in the middle of a step, beside a workflow that took the name, and with a step that somebody else added to the
  draft
- A step that cannot be carried out in the preview, which must not count as passed
- A preview that is played again after a repair, only as far as it has to be
- A selector that only fails in the preview, one that also fits the screen before, and a server that stores something else
- A page that is too busy to answer for a moment, and every menu of Studio, and the button of a rule, gone right before
  the press
- Frames that have another name on the next visit, noticed at once or only in the preview, and frames whose balloon comes
  too late for Studio; a preview that Studio ends itself in the moment the tool wants to end it
- A press in the preview that Apty misses: it is played again, and the step after it is not blamed
- Studio in a wide and in a narrow window
- A balloon that lies behind something, a second tab of the application, a preview ended by another tab
- Every setting of a step: entered, read back from the server, and seen in the preview
- Messages and branches: put in at their places, played with the rule holding and not holding, and into another
  workflow; entry points put in after the preview, also when a run is resumed; a stop between a message and a branch;
  rules and content that are not in Studio, or shown in grey
- One allowed press of Save: asked for, pressed once, not offered again after resuming, and not offered at all by default
- `doctor --live`: finds everything in the stand-in, names what is missing in a changed one, and leaves nothing behind
- Ctrl+C and closing the terminal window in the middle of a run, in a real terminal: through npm with bash, which passes
  Ctrl+C on once more, and with the output going through `tee`
- Ctrl+C in `doctor --live` and `inspect`, asked or not; text pasted while nothing is asked is not taken for an answer

**Working together**

- Pausing in every phase, with nothing pressed until it goes on
- Taking over between steps and in the moment Studio waits for a pick: nothing is pressed in the application, no wrong
  element is kept, and the run goes on afterwards
- An answer of the AI about a screen that has changed meanwhile
- A page that pretends a person pressed something, and a message about a person that gets lost
- Buttons without a name that show another picture under the pointer, and ones that become another button when the
  pointer comes, when they are pressed, or when a field is left
- A field that does not keep the cursor, one that is drawn again after each key, also with the text cut or for the next
  record, one that lets only digits through, and one with a button inside
- Records whose name holds another one, joined by a sign, a dash or an icon: these are asked about. Pictures with
  letters, badges and icons beside a name do not count as a part of it
- Long lists beside a clock or with a running time in each row, a button that counts the seconds, and lists that fetch
  more rows at their end or fill them when they come into view
- Buttons that are there only while the pointer is on their row, and a pointer that keeps still while a person is at work
- A sample value with a line break, a list that fits several records, a dialog while a person is at work, and a part of
  the page from a host that is not allowed
- Typed corrections of the wording, a sample value, the control and settings, and a branch added on the way, before and
  after saving; typing "skip" to a question; and requests to publish or to switch off a safety rule, which are refused
- The panel with the keyboard alone, on a small window, and from one open point of a long plan to the next
- Something typed when the run has just ended: it is answered, not dropped

**The AI providers**

- All five, against a local server that answers in their form
- An answer that takes too long, one that breaks off in the middle, an answer that does not fit, an answer from
  something else, a redirect, a server that is down, and stopping while waiting

**Documents, rules and the setup**

- Word with numbered lists and tables, a PDF that a browser printed, Excel with dates, formulas and joined cells,
  PowerPoint, OpenDocument, rich text, CSV and web pages; 13 files made by LibreOffice and three other programs were
  read by hand as well, but none from Microsoft Office itself
- Hidden words, rows, sheets, slides and text boxes, text that a file holds twice in different words, emojis, files that
  unpack to far more than they seem, and files with the wrong ending
- Rules for all steps, for a kind of control, for one label and for the last step, in a run from start to end; rules that
  cannot be carried out, and rules that ask for something forbidden
- The guided setup with wrong answers and a pasted key; choosing the application from Studio's list; allowing a second address

**Files and the panel**

- Damaged Word and PDF files, text in other encodings, broken settings and plan files, a run record that ends in half a line
- Texts on the panel against their background and names for screen readers, by hand with axe, in light and dark. One thing
  is left as it is in Apty: white on orange, on the main button in light mode, has a contrast of 3.1 and not 4.5
- Letters outside English that arrive in two parts, a panel that stops reading, and a plan that is half edited when the page
  is loaded again

## Tried on a build of the real Studio

By hand, not by `npm run check`: Studio 5.2.6, built from its source, in a real Chromium, with a made-up server and the
copies of the applications. Each run went from an empty Studio to the end of the preview, without a question unless the
table says so, and nothing was published.

| What                                                                                                                                                                                                                                        | Result                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `doctor --live` on the LN copy                                                                                                                                                                                                              | 100 of 100 found                                                                                                                                                                                                                                                                   |
| The built program from a Word file, a PDF and an Excel file: upload, rules, plan, 6 or 7 steps in the LN copy, report                                                                                                                       | All played, about 140 seconds each                                                                                                                                                                                                                                                 |
| 5 steps in the LN copy with rules, ending in a field; one address allowed, no application named                                                                                                                                             | All played, 113 seconds; the two questions came as meant                                                                                                                                                                                                                           |
| The built program from a Word file of 19 lines, with a rule for highlights: 25 steps with lookups, lists, a closed menu and two times **Save and Exit** in the middle, pressed by a stand-in person                                         | All ready twice, 430 and 486 seconds, no retry. The first click came while the text was still being read. The highlight was on every step. In the second run, the portal's frame got a lasting name in 21 steps, and the repeated preview ended after step 5 without another press |
| The built program from a PDF of 11 pages: 63 steps in the LN copy with four roles, dropdown menus, lookups and ten presses of **Save** or **Save and Exit** by a stand-in person, who also gave two mandatory values the text does not name | 60 ready and played from start to end, 15 minutes. The other 3 were asked about and left out, because the text does not match the screens there                                                                                                                                    |
| Signing in to Studio by hand, then `doctor --live`, and a run of 3 steps                                                                                                                                                                    | 100 of 100 found; all played, 80 seconds                                                                                                                                                                                                                                           |
| Apty going away in the middle of a run and coming back                                                                                                                                                                                      | Said within 10 seconds, saved after "Try again", all played                                                                                                                                                                                                                        |
| 13 steps in the LN copy, with a record of a list named in three ways, three runs at the same time                                                                                                                                           | All played, 224 to 244 seconds                                                                                                                                                                                                                                                     |
| 9 steps in the second LN copy, with the page structure of a real LN: a lookup window with a filter, taking the record over, a tab, a line of a list, an entry of the **Actions** menu that is grey until then, a field                      | All 10 played in five runs, 158 to 222 seconds. The tool added the step that takes the record over                                                                                                                                                                                 |
| 7 steps in the LN copy: portal, frame within a frame, menu tree, form                                                                                                                                                                       | All played, 140 seconds                                                                                                                                                                                                                                                            |
| 4 steps on a page without frames                                                                                                                                                                                                            | All played, 45 seconds                                                                                                                                                                                                                                                             |
| A message, an extra button, colour, side, distance, a branch and an entry point                                                                                                                                                             | Played both ways, 58 seconds                                                                                                                                                                                                                                                       |

In nested frames of another site, Studio takes about 10 seconds before it takes the next pick. That is most of the time in LN:
in the two long runs, building took 12 and 15 seconds per step, and the preview 2 to 3.

## How fast it is on the copies

Measured one after another on a small computer, with no AI call in the steps. The real Studio, server and LN will be slower.

| What                                                 | Aim          | On the copies              |
| ---------------------------------------------------- | ------------ | -------------------------- |
| Noticing a change of the screen                      | 0.25 seconds | Within the aim, tested     |
| First line in the panel after the start              | 1 second     | At once                    |
| Pausing, or giving way to a person                   | 0.3 seconds  | Within the aim, tested     |
| A step with a clear label, without saving, `normal`  | 5 seconds    | 1.1 to 3.6 seconds         |
| A step with an AI answer                             | 10 seconds   | **Not measured**           |
| Saving and checking what was stored                  | none         | 1.1 to 2.7 seconds         |
| Four steps from opening Studio to the end of preview | none         | 16 seconds, 13 with `fast` |

Large pages and long workflows, from opening Studio to the end of the preview:

| What                                          | On the copies |
| --------------------------------------------- | ------------- |
| 5 steps on a small page                       | 12 seconds    |
| 5 steps on a page with 10,000 elements        | 18 seconds    |
| 20 steps on a small page                      | 35 seconds    |
| Reading a page with 20,000 elements once      | 0.2 seconds   |
| Memory of the tool itself, with 5 or 20 steps | about 200 MB  |

The first step is the slow one, because Studio has to begin capturing. `report.html` shows the same figures for each run.

## Not tested

- **A whole run with the real server and a real LN**, from the document to the end of the preview. Start here, with a
  short procedure that has no Save.
- A real AI provider: how good its plans, choices and readings of rules and corrections are, and how long they take. The
  tests use answers written for them.
- The question about the application's own preset for balloons
- **Settings, messages and branches with the real server.** `doctor --live` opens each of these forms, so run it before
  anything else.
- **Infor M3 and the other Infor products.** What was learned from LN about labels in tables, windows and waiting works in
  every application, but no page of M3 was at hand to check its profile. Run `inspect` there first.
- Infor FSM, HR Talent and CSD, athena, Salesforce, Workday, Dynamics, ServiceNow and Oracle: their profiles come from
  general knowledge, not from a live system. Run `inspect` on them first.
- Choosing a record in LN by its place: the balloon stands on the row that was used, which can hold another record for the
  next user. The report says "depends on the position" there. Check that the text of the step names the right record.
- Windows

## Seen on the real system

With Studio 5.2.6 on a Mac and a real Infor LN, `doctor --live` recognised the application and its type and found **99
of 99** things, with every form opened and nothing saved. Studio opens in the tool's browser, the tool notices that the
person has signed in, and it reads the list of applications.

With 1.0.0-rc.6 and the staging server, a person signed in, allowed the second address of LN, and `doctor --live` found
**100 of 100** things.

No whole run has got through there yet. The first ended before its first click, because of that second address. The next one,
with a PDF, read it, made 49 steps and captured the first control. It then stood still at the click until it was stopped.
A part of the portal that never answers does just that to rc.6, also with the build of the real Studio. Whether it was the
cause there is not known. Since rc.7 such a part is left out, and the panel says what is waited for.

## The first real run

Go on only when a point is fine.

1. `doctor --live` names the right type for the application, such as `INFOR_LN`, and finds everything. If it names
   something, that version of Studio differs. Its names are in `src/studio/markers.ts`.
2. `inspect` lists the LN menu and form with `ok`.
3. Run a short procedure without Save, with `--speed watch`. Studio attaches to the application tab, and captured steps
   appear in its list.
4. In that procedure, give one step a blinking highlight and an extra button, and add a message and a branch. Compare
   each with what Studio shows.
5. Click into the application in the middle of a step. The tool stops, and Studio's list holds no extra step.
6. Type a correction to a step that is saved already, and look at it in Studio.
7. Sign out and in again and resume. The report shows the same selectors.
8. Check whether **New** in LN leaves an empty record behind. If so, end the test by closing without saving.
9. `blockedPublishes` in `report.json` is 0, and Studio shows the workflow as a draft.
10. Only then try a wish, and after that `allowSave: "once"`.
