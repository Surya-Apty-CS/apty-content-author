# How it works

The AI reads, the code decides, and a person presses what is final and publishes.

```mermaid
flowchart LR
  P[Document or wish] --> R[AI: steps, one by one] --> E[Settle what is open]
  H[Your rules] --> R
  E --> O[Orchestrator]
  O --> F[Find the control]
  F --> G[Policy gate]
  G --> S[Capture in Studio]
  S --> C[Checks]
  C -->|poor selector| X[Repair]
  X --> C
  C -->|next step| F
  Y[What you type or press] -.-> O
  C --> V[Preview from a fresh start]
  V --> T[Report]
```

| Folder             | Task                                                                                                                                            |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/page`         | Runs inside every frame: reads controls, proposes selectors, looks them up as Apty's player does. `guard.ts` judges each press inside the event |
| `src/app`          | The target application: `screen.ts` reads it, `driver.ts` acts on it                                                                            |
| `src/studio`       | Drives the Studio window. Every name it relies on is in `markers.ts`                                                                            |
| `src/profiles`     | What is special about each application, as data                                                                                                 |
| `src/policy`       | What may be pressed                                                                                                                             |
| `src/documents`    | Reads the text out of documents                                                                                                                 |
| `src/checker`      | The checks on selector, trigger and saved draft                                                                                                 |
| `src/ai`           | The providers and the questions asked of them                                                                                                   |
| `src/orchestrator` | The order of things, corrections, repairs, preview and resuming. Every action goes through `RunState.perform` in `state.ts`                     |
| `src/core`         | Plan, run record, settings, and who has the application right now (`control.ts`)                                                                |
| `src/panel`        | The local page you work with. It only shows what the run tells it. `web` is what runs in the browser                                            |
| `src/report`       | The report, as data and as a page in the colours of the panel                                                                                   |

## Two loops

Code does the fast part: reading the screen, pointing, pressing, capturing and checking. It hears of changes from the page
itself and doesn't wait for a fixed time. The AI is asked only for the plan, for a control that no label settles, for the
way to a control that isn't on the screen, and for the meaning of what you type. An answer about a screen that has
changed in the meantime is thrown away.

## Reading while clicking

The AI writes the steps one after the other, and each one is used as soon as it is complete (`reading.ts`). Studio opens
in the meantime, so the first click does not wait for the end of a long document. Only Anthropic sends its answer bit by
bit. The other providers answer in one go, so for a long document `ai.timeoutSeconds` may have to be raised. Code
settles what a plan leaves open (`settle.ts`), and writes down each decision for the panel and the report:

| What is open                                          | What happens                                         |
| ----------------------------------------------------- | ---------------------------------------------------- |
| No sample value                                       | The AI's made-up one is used, or "Example", or today |
| A made-up value the application does not take         | The field is left as it is                           |
| A question, or a line with a choice ("If there are…") | The workflow goes straight on                        |
| A quote that is not exact                             | The step belongs to the line that is most like it    |
| A step the text does not ask for                      | It is left out                                       |
| Two steps with one name                               | The second one gets a number                         |

Each part passes the same gate as a whole plan before any of it is carried out (`assertReady`). If the reading breaks off,
the steps made so far are kept, and `resume` reads the text again and goes on after the last one it knows.

## A procedure or a wish

Both become the same plan. A procedure is followed word for word. The first plan of a wish is a guess at what the screens
will show, so it can grow on the way:

- If a control isn't on the screen, the tool may open a closed menu, tab or section that the plan or the AI names. The
  gate decides whether it may, and after three in a row it asks you.
- An empty mandatory field that no step fills in is a question to you. If its name can be that of a record, the new
  step is called "Fill in the mandatory field", because the names of the steps go to the AI and into the workflow.
- If you asked to see the steps first, you also see the list that came out of it before the preview, and can change it.

## Your rules

A rule is read by the AI once, when its words are new, and becomes a setting with the steps it is for: the kind of
control, the action, one label, or the first or last step. Rules about wording go along when a plan is made. Every line
is answered for: used, or not used and why, also when there are more than 60 or one is longer than 400 characters. A
line that asks for something forbidden is refused before the AI sees it.

A setting is worked out in this order, and the later one wins: what Studio does by itself, `steps` in the settings, the
rules for all steps, the rules for some steps, what was said about this very step. Until a control has been seen, its
kind is a guess, so the rules are applied again when it has been found. The rules are part of the plan, so a run that is
resumed keeps them.

## You and the tool share the application

- Your click or key press counts as taking over. The tool knows its own presses by counting them, stops, and goes on only
  when you say so. It then reads the screen again, and asks when it can't tell whether a step has been done.
- Every action waits at one gate for the go-ahead, so pausing works in every phase. Only the few moments in which Studio
  would be left half-way, such as a save, are finished first.
- A preview that something else ended says nothing about a step, good or bad. It is played again.
- After a repair, the preview is played again only until the repaired step has proved itself, so that nobody has to press
  the final buttons after it once more.
- While Studio waits for a pick, the page holds back a press that Studio does not take. If your click ends the picking,
  the tool's own click can't reach the application instead.
- What you type is turned into one of a few kinds of change: wording, sample value, another control, a setting, a new
  step, a branch, a step less. Rules and content must be named in your own words. There is no kind for publishing, for
  switching off a check or for pressing a final button.

## Finding a control

Labels decide first. One control with exactly the asked label, in the asked place, is used. A lookup button is known by
the label of the field it stands beside, because its own name is missing or the same everywhere. Two equal ones are a
question for you. A field
whose name is only text in the next cell of a table is known by that text, a filter by its column's heading. When no label fits, the AI picks from the list of controls on the screen, and its pick is used without
asking only if the labels support it too. What the application shows is passed to the AI as data, without the contents
of fields or records.

In a table, the words before a field can be the record of its row. A click on such a name means the record, unless the
plan names the kind of control, such as a tick box or a lookup button. When the row can as well be one of a form, or a bar of
buttons in a table that is there for the layout, you are asked.

## The checks

1. **Meaning**: the control is the one the procedure means
2. **Identity**: the saved selector finds that very element
3. **Only one**: it finds nothing else that is visible, in any frame
4. **Right place**: the frame, shadow root and screen are right, and no frame is named by something that changes
5. **Lasting**: it uses nothing that changes, such as counters, hover or animation classes. If there is nothing better than a
   position, the step passes with a remark, which the report shows at once
6. **Trigger**: a click on a button, link, menu entry, tab or row moves the guide on, a field does with **Next**, and a
   checkbox with its change. The event was seen to happen, or **Next** is used instead
7. **Saved**: the server stored what was asked
8. **Preview**: the step showed on the right element in a fresh session
9. **Balloon**: nothing covers it. If something does, another side is chosen and saved
10. **Screen before**: the selector finds nothing else on the screen before, where the balloon would show too early
11. **Look**: the highlight and the extra buttons show. What a button opens isn't tried, because that leaves the workflow

## Settings, messages and branches

Each setting is entered in Studio's own form. The saved draft is then compared with the plan, setting by setting. Studio
stores rules and content by ID, so for those the check shows that one is set, not which one. The name is matched exactly
when it is chosen, and two of the same name are a question to you.

Messages and branches belong to no control, so they are put in when all other steps stand: messages first, because a
branch can lead to one. Studio takes a picture of the application for each message, and that picture shows the last screen.

The preview plays one way through the workflow: the one the rules give at that moment. The report names the branches it
came through, what it passed over, and which way was not played. A step that was passed over is never reported as tested.
What starts by itself isn't tested either, because the preview is started by hand.

Studio starts a preview at an entry point, whether its rule holds or not. So entry points go in once the preview is done,
and the report says that they were not played.

To correct the name of a frame, the tool needs a part of Studio's selector editor that is shown only in a browser that
asked for it. It asks for that in its own browser while the editor is open, and takes it back afterwards.

## Situations it handles

| Situation                                                       | What happens                                                                                                                                                                                            |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frames in frames, framesets, frames of other sites              | Each frame is read; the frame path is part of the checks                                                                                                                                                |
| Open shadow roots, nested                                       | Read and captured through every level                                                                                                                                                                   |
| Closed shadow roots                                             | **NEEDS YOU**: Apty's player cannot reach into them                                                                                                                                                     |
| IDs that change on each visit                                   | Never used. The steady part is used where a profile knows it                                                                                                                                            |
| Addresses that do not change with the screen (LN)               | Screens are told apart by session code, title and content                                                                                                                                               |
| Menus that only exist while open or hovered                     | Captured while they are held open                                                                                                                                                                       |
| Long lists that draw only visible rows                          | Scrolled until the row is there, for 40 seconds at most. A control is looked for as long as new ones appear, and 8 seconds after the last new one. A question says when there is more to scroll through |
| Buttons without a name that look different under the pointer    | A person is asked about the button as it looks then, with a frame around it. One that changes while it is pressed is left to the person                                                                 |
| A record chosen in a lookup window of LN                        | Its arrow gives the record back to the form. The procedure rarely says so, so a step for it is added when the next step is on the form                                                                  |
| Windows on top of each other, with fields of one name           | The field that can be used now is taken, not the one behind the window                                                                                                                                  |
| A form that is filled in by the server after a field is left    | Waited for, 5 seconds at most for each request                                                                                                                                                          |
| A message of the application that is in the way                 | Its text is in the question to you. It can name a record, so the AI and the run's log don't get it                                                                                                      |
| A record that says more than its name in the text               | Used only after a question, and only when no record in the list says exactly that                                                                                                                       |
| An application that is slow                                     | Waited for up to `timing.findSeconds`, and not given up while it shows that it is loading                                                                                                               |
| Hidden copies of a screen                                       | Told apart from the visible one                                                                                                                                                                         |
| Two controls with one name, or a grid filter named like a field | Told apart by section, path and kind; otherwise asked                                                                                                                                                   |
| Unexpected dialogs and new tabs                                 | Reported, and never confirmed for you                                                                                                                                                                   |
| The application open in two tabs                                | You are asked before the other one is closed                                                                                                                                                            |
| A portal that opens without the application                     | You are asked to open it. The way back for the preview is remembered if the portal has one                                                                                                              |
| A rule or content that is not in Studio                         | You are asked: make it now, do without it, or stop                                                                                                                                                      |
| A preview ended by another window or tab                        | Played again from the start, twice at most                                                                                                                                                              |
| Screens that are only drawn, with no elements                   | **NEEDS YOU**: there is nothing a selector could name                                                                                                                                                   |
| A frame that a portal names anew on each visit                  | Named by what lasts, on Studio's own screen, for every step in it                                                                                                                                       |
| A step in a frame that Studio's preview calls missing too soon  | The preview is started again, and nothing in the step is changed                                                                                                                                        |
| Apty missing a press in the preview                             | Each balloon is left up for a second first, as a reader would (`timing.readSeconds`). If a press is missed all the same, the preview is played again and no step is changed                             |
| Studio dropping the first pick, or a session that ends          | Tried again, or you are asked to sign in                                                                                                                                                                |
| Studio taking no other pick for a while in some nested frames   | The tool waits, and saves and checks in that time (`timing.pickHoldSeconds`)                                                                                                                            |

## Safety

- Final actions are recognised by label in many languages and by command code, and not pressed. The label is read again
  right before every action, also when resuming and in the preview.
- Where a label leaves it open, you are asked: buttons without a name, doubtful menu entries, in LN also buttons such as Continue, Select or Print, buttons that only say OK, Yes,
  Apply or the like, and switches and lists whose new value names a final action.
- The page itself judges each press inside the event, before the application hears of it. If the control changed or
  something else is in its place, the press is held back. A frame created in that very instant can still take it, which
  is reported.
- One exception, off by default: with `allowSave: "once"`, you can allow one press of a plain Save. The permission is for
  that button at that moment, is used up before the press, and stays used up when the run is resumed.
- If steps come after a final button, the person is asked to press it. The tool watches the button, but `leaveToPerson` has
  no way to press it. In that time, what the person does in the application is not taken for a take-over. If the button is
  gone before anybody was asked, the question is whether it was pressed.
- Without `--check`, nobody approves the steps beforehand. What protects the test system then is all of the above and below:
  each step must be asked for by the text, final buttons are left to the person, doubtful ones are asked about, and
  nothing is done outside of the allowed addresses.
- Requests that would publish are blocked in the browser, on top of never pressing Publish.
- A workflow that this run did not make is never changed. Each save that a press of this tool brings about is looked at
  on its way to the server, also the one with which Studio begins a preview. If somebody has opened another workflow in
  the meantime, it is held back, and the run ends there. If somebody pressed Save in Studio before the tool did for the
  first time, you are asked whether the workflow is the one of this run. Steps that somebody added to its draft in the
  meantime are only taken out after you say so.
- The run stays on the allowed hosts and on systems marked as test systems. That goes for each frame, too: nothing is
  done in a frame of a host that nobody allowed. A person is asked about each new host of the application, once. A frame
  without an address counts to the page around it only if the browser lets that page reach into it.
- What a file marks as hidden is not read: words, rows, sheets, slides and text boxes, and copies that it keeps for older
  programs. Letters that are only hard to see are read, such as white or tiny ones, those of a layer that a PDF does not
  show, and parts of a web page that a style sheet hides. On the
  first page of the panel you see the text before it goes to the AI. A document named on the command line goes there at once.
- The AI gets the document or wish, your rules, what you type, and the labels, kinds and sections of controls. It gets
  no field values, no records, no choices of a list, no title of a page and no pictures. The panel's live picture goes
  from the browser to the panel on your computer and is not saved.
- What stands before a field in a table can be its name or the record of its row. If the table can be a list, those words
  are used on your computer only. A table without any headings looks like a form, and there they count as the name.
- The words of a control that can belong to a record stay on your computer, too: a name in a list that shares a word
  with its row, for example "Edit Jane Example" (not with another row, such as one that names a group), a tooltip that
  repeats what stands in its field, and the title of a group inside a row. There are two limits. A link or button
  outside every list is a control like any other, and the AI gets its words, even when they are the name of a record.
  And a table without headings above its columns can as well be a form. There, a name that stands beside a control or in
  its label counts as the name of the control.
- The key and the procedure go only to the provider's own address or the one in `ai.baseUrl`, only encrypted, and never along
  to another one.
- The report, the run record and the log of what the AI was asked hide sample values, passwords and tokens. Values of one or
  two characters stay, because hiding every "1" would make the report unreadable. So do those in the lines of your text that
  the report quotes, such as one that no step was made of. `procedure.txt`
  and `plan.json` hold your text as you wrote it.

## Large pages and long workflows

- A frame is read again only when something in it has changed, or after a second. Within one reading, everything is
  worked out once and shared, so the time grows with the size of the page and not with its square.
- The panel is told only what has changed, and a panel that has stopped reading is not sent more.
- The browser's cache is off while the tool runs, because every request passes the check that blocks publishing.

## One run, one person, one computer

Each run has its own browser window, Studio and panel, and a person signs in by hand. Runs are folders on that computer.
Several runs side by side each need their own `browser.profileDir`, and the same run must not be resumed twice at once.
To offer it to a team from a server, these parts are missing: accounts, a queue, one isolated browser for each run, a
way to sign in to it from afar, and a shared store for runs and keys.

## Left out on purpose

- **Pictures for the AI.** They would show field contents and records, and no check could rely on what the AI sees in them.
- **Voice.** Typing covers the same corrections.

## Changing the code

- `npm run check` looks at types and style and runs all tests. GitHub does the same for each change, runs the unit tests
  on the oldest and the newest Node, and looks for known problems in the packages. The tests need Chromium, but no key
  and no Studio.
- `npm run build` has to come before the tests in `test/browser` and `test/e2e`, because they use what was built.
- The panel's colours, sizes and fonts are variables in `src/panel/web/styles/tokens.css`, each with its light and its dark
  value. The report uses the same file. The fonts, Inter and DM Sans, come with the tool, so the panel loads nothing from the
  internet.
- `ledger.jsonl` in the folder of a run says what happened, line by line, and why something was tried again
  (`"type":"retry"`).

## Adding or correcting an application

Profiles are data. Change one without touching code under `profiles` in the settings, by its name: `infor-ln`,
`infor-m3`, `infor-csi`, `infor-onramp`, `infor-fsm`, `infor-hrt`, `infor-csd`, `infor-portal`, `athena`, `salesforce`,
`workday`, `dynamics-365`, `servicenow`, `oracle-fusion`, or `generic`. Settings can add to `finalCodes` and `codes`,
which say what is never pressed, but can't take anything away from them. See `src/profiles/types.ts` for what each entry
means.
