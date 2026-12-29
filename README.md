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
Apty (Infor LN, Infor M3 and so on) and by what is on the screen, and asks you to open the application if it is not
there yet. So set the type in Apty Admin.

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

Then check Studio. This opens it on your application, looks for what the tool works with there, and names what is missing. It
saves nothing, so it cannot look at the preview, which needs a saved draft. Run it once for each new version of Studio, and
begin with a short workflow then. `npm run author -- doctor` checks the settings, the AI and the browser alone.

```bash
npm run author -- doctor --live
```

## Build a workflow

```bash
npm run author -- run
```

A panel opens in your browser. Drop a document in it, or type what the workflow should show.

1. The panel shows the text of the document. Take out what does not belong to the task, and press **Build the workflow**.
   That is your go-ahead: from here the tool clicks in your test system without asking you to approve a plan first.
2. Studio opens on your application while the AI is still reading. With Anthropic, the first click comes before the end of a
   long document. The other providers answer in one go. Sign in to both when asked. Passwords are never read or
   stored. If your application belongs to another account, the tool waits while you switch Studio to it. Studio remembers
   that for the next run.
3. The tool does each step once, as soon as it has been read: finds the control, captures it in Studio, sets it up by its
   kind and your rules, checks it, and goes on. The panel says what it does and why, and a pointer and a frame show where.
4. At a final button such as **Save and Exit** it is your turn. The tool captures the button and frames it, but never
   presses it. Press it yourself, and the work goes on by itself.
5. It asks when it cannot be certain. Controls that look the same are framed and numbered on the page.
6. It previews the draft from a fresh start and writes a report. You review the draft in Studio and publish it.

What the text leaves open does not hold the work up. Missing sample values are made up, a line such as "If there are
more contacts" is passed over, and so is a line that no step was made of. Notes, headings and single words aside, the
report lists each of these under **What the text left open**.

To look through the steps before anything is clicked, switch on **Show me the steps before the work begins**, or start
with `--check`. The steps are then drawn as Studio draws a workflow, and you can change them, add a message or a branch,
and approve.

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

The AI reads each rule once, and the panel shows what was understood and what cannot be a rule. After that, code applies
them, so every step gets them, also those that are added on the way. They are kept for all later runs. What the document
or you say about one step wins over them. Rules can't publish, press final buttons, switch off a check, or add and leave
out steps.

### While it works

| You                                                        | What happens                                                                                                                         |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Click or type in the application                           | It stops at once. Press **Continue** when it should go on. It reads the screen again first                                           |
| Press **Pause**, or F8 in the panel                        | It stops before its next action. F8 again goes on. On a Mac it is fn+F8, and fn+F9 to stop                                           |
| Press **Stop**, F9 in the panel, or Ctrl+C in the terminal | It ends the run after what is under way, such as a save. `resume` goes on from the last saved step. Ctrl+C once more ends it at once |
| Type what should be different                              | It changes the step, in Studio too if it is saved already, and checks it again                                                       |
| Change the speed                                           | It counts from the next action on                                                                                                    |

Corrections are written as you would say them: _use "Partner name" as the wording, not "Name"_, _the value should be
Example Bikes_, _that is the wrong Settings, take the one in the menu_, _add a step that opens Addresses_, _leave this
out_, _make step 2 blink_, _wait 20 seconds for step 4_, _after step 3, end the workflow if the rule "User is new"
holds_. A correction can't publish, switch off a check, press a final button, or lead to another address. The answer to
that is no.

### The document

| Kind         | Files                                                                           |
| ------------ | ------------------------------------------------------------------------------- |
| Text         | Word (`.docx`, `.docm`), PDF, OpenDocument, rich text, web page, Markdown, text |
| Spreadsheet  | Excel (`.xlsx`, `.xlsm`), OpenDocument, CSV. One row is usually one step        |
| Presentation | PowerPoint (`.pptx`), OpenDocument                                              |

Pictures are not read. A scanned PDF has no text in it, so the tool says so and asks for the text. Save old `.doc`, `.xls`
and `.ppt` files in the new format first. What a file marks as hidden is left out: words, rows, sheets, slides and text boxes.
Letters that are only hard to see, because they are white or tiny, are read. Look through the text in the panel when a
document comes from outside.

A good procedure names each control as the screen shows it and gives a sample value for each field:

```text
1. Open Common > Master Data > Business Partners.
2. Click New.
3. In Name, type Example Bikes.
4. Click Save.
```

A button without a name is known by its field: "click the magnifying glass next to Address". A menu that is not named in
the text, but has to be open first, gets a step of its own on the way. So does a mandatory field, after asking you.

Where the text has no value, a made-up one is typed in. If the application does not take it, the field is left as it is,
and the report says so. In fields that only take certain values, use the ones your test system knows.

A branch ("if the partner exists…") is not followed. The workflow goes straight on, and the report names the line. To have
one, type it while the tool works, with the name of a rule that is in Studio already.

A wish is quicker to write, but its first plan is a guess, so it grows on the way.

### How a step looks and behaves

Your rules and the document can say these things, and you can change them while the run works.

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

| Result        | Meaning                                                                                      |
| ------------- | -------------------------------------------------------------------------------------------- |
| **Passed**    | No check failed, and the preview showed the step. A remark marked with **!** is worth a look |
| **Repaired**  | The same, after the tool replaced something, such as a poor selector                         |
| **Needs you** | Something is wrong or could not be proven. The report says what                              |

`report.html` and `report.json` hold no sample values, apart from those of one or two characters and those in lines they
quote under **What the text left open**. Look there before you pass a run on. In the same folder, `procedure.txt` and
`plan.json` hold what you gave as you wrote it, so leave those two out when you pass a run on.

Final buttons (Save, Submit, Delete, Approve and the like) are captured but **not pressed** by the tool. If steps come after
one, you are asked to press it, once while the steps are made and once more for the preview. The second press makes a second
record. If you don't want that, choose **Go on without it**: the preview then ends there, and the report says which steps
it did not reach. The one exception is a plain Save with `allowSave: "once"` and your yes at that moment.

## See what the tool can read

`inspect` changes nothing. You move through the application, and it lists each screen's controls with the selector it
would use:

```bash
npm run author -- inspect
```

## More

- [How it works, and what it covers](docs/how-it-works.md)
- [Pilot guide: what to try first, and what to report](docs/pilot.md)
- [What has been tested, and what has not](docs/tested.md)
