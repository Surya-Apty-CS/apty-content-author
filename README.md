# Apty content author

Upload a document that describes a task, or say in one sentence what to show. The tool does the clicks in your test
system, builds the workflow in Apty Studio 5.x as a **draft** while you watch, sets up each step by the kind of control it
finds, checks it, and plays the draft back. Then it tells you which steps are ready and which need you. It never publishes.

> This is a release candidate. `doctor --live` finds everything it needs in the real Studio 5.2.6 with a real Infor LN. A
> whole workflow has been built on copies of the applications, and not yet on the real system.
> See [what has been tested, and what has not](docs/tested.md).

## What you need

- Node 22.18 or newer
- The unpacked Studio 5.x extension, and a Studio user
- A **test system** you can sign in to
- One AI provider: Anthropic, OpenAI, Groq, Gemini, or Ollama on your own computer

## Set up

```bash
npm install
npx playwright install chromium
npm run build
npm run author -- init
```

`init` asks which AI you use, for the **name** of the environment variable that holds its key, for the address of the test
system, and for the folder of the unpacked Studio extension. It checks each answer and writes `author.config.json`. Never
type a key into it.

The rest is asked when it is needed, and remembered:

- **Which application in Studio it is.** You choose it from Studio's own list.
- **Other addresses of the application.** Large applications such as Infor LN show their screens from a second address. You
  are asked once whether it belongs to the test system. Nothing is done on an address you did not allow.

All Infor applications are reached through one portal and share its address. The tool goes by the application's type in
Apty (Infor LN, Infor M3 and so on) and by what is on the screen, and asks you to open the application if it is not there yet. So
set the type in Apty Admin.

You can change `author.config.json` by hand, too. These may be left out:

| Setting                    | Default              | Meaning                                                                                                                            |
| -------------------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `application.allowSave`    | `"never"`            | `"once"`: when the steps after a plain **Save** need it, you are asked whether it may be pressed, one time in the run              |
| `live.speed`               | `"normal"`           | `"watch"` is slow enough to follow, `"fast"` does without the pointer's way. The checks are the same                               |
| `live.pointer`             | `"page"`             | `"panel"` draws the pointer and the frames on the panel's picture only                                                             |
| `application.allowedHosts` | none                 | More addresses the tool may work on. `*.example.com` stands for all below example.com                                              |
| `steps`                    | none                 | How every step looks where neither a rule nor the plan says anything: `highlight`, `colour`, `side`, `scroll`, `offScreen`, `wait` |
| `rulesFile`                | `"author.rules.txt"` | Where your rules are kept. A team can share one file                                                                               |
| `live.picture`             | `true`               | Shows the application in the panel. The picture stays on your computer, is not saved, and never goes to the AI                     |

Behind a company proxy, set `HTTPS_PROXY` and `NODE_USE_ENV_PROXY=1` so that the AI can be reached. This needs Node 22.21
or newer.

Then check it all. This opens Studio on your application, looks for everything the tool works with, and names what is
missing. It saves nothing. Run it once for each new version of Studio.

```bash
npm run author -- doctor --live
```

## Build a workflow

```bash
npm run author -- run
```

A panel opens in your browser. Drop a document in it, or type what the workflow should show.

1. The panel shows the text of the document. Take out what does not belong to the task. The AI then makes a plan, one step
   per line, and names the lines that no step covers.
2. The plan is drawn from start to end, as Studio draws a workflow. Choose a step to change it, press **+** to add a
   message or a branch, and approve. What is still open is counted at the bottom, and **Show it** leads to it. Nothing
   happens in the application before you approve.
3. A browser opens. Sign in to the application and to Studio when asked. Passwords are never read or stored. If your
   application belongs to another account, the tool waits while you switch Studio to it. Studio remembers that for the next run.
4. The tool does each step once: finds the control, captures it in Studio, checks it, and goes on. The panel says what it
   does and why, and a pointer and a frame show where.
5. It asks when it cannot be certain. Controls that look the same are framed and numbered on the page.
6. For a wish, it shows you the list of steps it really found before it plays them back.
7. It previews the draft from a fresh start and writes a report. You review the draft in Studio and publish it.

Without the panel's first page, it is `npm run author -- run document.docx` or
`npm run author -- run --wish "Show how to create a business partner in LN"`.

### Your rules

Under **Your rules** you write what should count for every step, one rule per line, in your own words:

```text
Each step should have a highlight
Buttons go on with the click, input fields with the Next button
The balloon of an input field stands on the right
The last step blinks
Write short sentences and say "please"
```

The AI reads each rule once, and the panel shows what was understood and what cannot be a rule. After that, code applies them, so
every step gets them, also those that are added on the way. They are kept for all later runs. What the document or you say
about one step wins over them. Rules can't publish, press final buttons, switch off a check, or add and leave out steps.

### While it works

| You                              | What happens                                                                                                                         |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Click or type in the application | It stops at once. Press **Continue** when it should go on. It reads the screen again first                                           |
| Press **Pause** or F8            | It stops before its next action. F8 again goes on. On a Mac it is fn+F8, and fn+F9 to stop                                           |
| Press **Stop**, F9 or Ctrl+C     | It ends the run after what is under way, such as a save. `resume` goes on from the last saved step. Ctrl+C once more ends it at once |
| Type what should be different    | It changes the step, in Studio too if it is saved already, and checks it again                                                       |
| Change the speed                 | It counts from the next action on                                                                                                    |

Corrections are written as you would say them: _use "Partner name" as the wording, not "Name"_, _the value should be
Example Bikes_, _that is the wrong Settings, take the one in the menu_, _add a step that opens Addresses_, _leave this
out_, _make step 2 blink_, _wait 20 seconds for step 4_, _after step 3, end the workflow if the rule "User is new" holds_. A correction can't publish, switch off a check, press a final button, or lead to another address. The answer to that is no.

### The document

| Kind         | Files                                                                           |
| ------------ | ------------------------------------------------------------------------------- |
| Text         | Word (`.docx`, `.docm`), PDF, OpenDocument, rich text, web page, Markdown, text |
| Spreadsheet  | Excel (`.xlsx`, `.xlsm`), OpenDocument, CSV. One row is usually one step        |
| Presentation | PowerPoint (`.pptx`), OpenDocument                                              |

Pictures are not read. A scanned PDF has no text in it, so the tool says so and asks for the text. Save old `.doc`, `.xls`
and `.ppt` files in the new format first. Hidden words, rows, sheets and slides are left out.

A good procedure names each control as the screen shows it and gives a sample value for each field:

```text
1. Open Common > Master Data > Business Partners.
2. Click New.
3. In Name, type Example Bikes.
4. Click Save.
```

A branch ("if the partner exists…") is stopped in the plan. There you add a branch by the name of a rule that is in
Studio already, or choose one path and take the line out.

A wish is quicker to write, but its first plan is a guess. Steps that turn out to be missing are added on the way, such as
a menu that must be open first or a mandatory field. Values the AI makes up are only used if you accept them.

### How a step looks and behaves

Each step in the plan has a part **How it looks and behaves**. Your rules and the document can say these things too, and
you can change them while the run works.

| Setting                                | Notes                                                                                         |
| -------------------------------------- | --------------------------------------------------------------------------------------------- |
| When the next step appears             | By the kind of control: with the click for buttons, links and menus, with **Next** for fields |
| Highlight and its colour               | Highlighted, blinking, or in focus with the rest of the screen dark                           |
| Side and distance of the balloon       | Left to Apty unless you choose                                                                |
| Scroll to the control                  | On, as in Studio                                                                              |
| Show the balloon off the screen        | Off, as in Studio                                                                             |
| Optional, and how long to wait for it  | In seconds                                                                                    |
| Entry point, and starting by itself    | By the name of a rule in Studio's library. Entry points go in after the preview               |
| Extra buttons and links in the balloon | Open a workflow, video, link, image, document or layout that is in Studio, by its name        |
| Messages without a control             | At one of nine places on the screen                                                           |
| Branches                               | While a rule holds, go to a later step, end the workflow, or go on in another workflow        |

Rules and content must be there already. The tool uses them by name and never makes or changes any. If one is missing, it
asks you. Custom scripts are left out on purpose.

These stay with you, in Studio:

- **Focus lock**: Studio has no setting for it in a step. It counts for the whole application, in Apty's console.
- **Pictures inside a balloon's text.** The picture of each step is taken by Studio itself when it is captured.

## What the report says

| Result        | Meaning                                                              |
| ------------- | -------------------------------------------------------------------- |
| **Passed**    | Every check that applies passed, and the preview showed the step     |
| **Repaired**  | The same, after the tool replaced something, such as a poor selector |
| **Needs you** | Something is wrong or could not be proven. The report says what      |

`report.html` and `report.json` hold no sample values. In the same folder, `procedure.txt` and `plan.json` hold what you
gave as you wrote it, so leave those two out when you pass a run on.

Final buttons (Save, Submit, Delete, Approve and the like) are captured but **not pressed**. The one exception is a
plain Save with `allowSave: "once"` and your yes at that moment. The trigger of a button that wasn't pressed is reported
as "not tested", so look at those steps in Studio.

## See what the tool can read

`inspect` changes nothing. You move through the application, and it lists each screen's controls with the selector it
would use:

```bash
npm run author -- inspect
```

## More

- [How it works, and what it covers](docs/how-it-works.md)
- [What has been tested, and what has not](docs/tested.md)
