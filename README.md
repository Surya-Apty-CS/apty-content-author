# Apty content author

Give it a written procedure and a test system. It builds the workflow in Apty Studio 5.x as a **draft**, checks every
step, plays the draft back, and tells you which steps are ready and which need you. It never publishes.

## What you need

- Node 22 or newer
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

Fill in `author.config.json`:

| Setting                                | Meaning                                                                      |
| -------------------------------------- | ---------------------------------------------------------------------------- |
| `ai.provider`, `ai.model`              | Which AI to use. `npm run author -- models` lists the models it offers       |
| `ai.apiKeyEnv`                         | The **name** of the environment variable that holds the key, never the key   |
| `studio.extensionPath`                 | Folder of the unpacked extension                                             |
| `studio.application`                   | The application's name, exactly as Studio shows it                           |
| `application.startUrl`, `allowedHosts` | Where to start, and every host the application uses. The run leaves no other |
| `application.testSystem`               | Set to `true` yourself, to confirm this is a test system                     |

Then check it all:

```bash
npm run author -- doctor
```

## Build a workflow

```bash
npm run author -- run procedure.docx
```

1. A panel opens in your browser. The AI turns the procedure into a plan, one step per line.
2. You read the plan, correct it, and approve it. Nothing happens in the application before that.
3. A browser opens. Sign in to the application and to Studio when asked. Passwords are never read or stored.
4. The tool does each step once: finds the control, captures it in Studio, checks it, and goes on.
5. It asks when it cannot be certain. **Stop the run** ends it at once, and `resume` goes on from the last saved step.
6. It previews the draft from a fresh start and writes a report. You review the draft in Studio and publish it.

A good procedure names each control as the screen shows it and gives a sample value for each field:

```text
1. Open Common > Master Data > Business Partners.
2. Click New.
3. In Name, type Example Bikes.
4. Click Save.
```

Write straight-line procedures. A branch ("if the partner exists…") is stopped in the plan: write one workflow per path.

## What the report says

| Result        | Meaning                                                                |
| ------------- | ---------------------------------------------------------------------- |
| **PASSED**    | Every check that applies passed, and the preview showed the step       |
| **REPAIRED**  | The same, after the tool replaced something, such as a poor selector   |
| **NEEDS YOU** | Something is wrong or could not be proven. The report says what it was |

Final buttons (Save, Submit, Delete, Approve and the like) are captured but **never pressed**. Their trigger is reported
as "not tested", so look at those steps in Studio.

## See what the tool can read

`inspect` changes nothing. You move through the application, and it lists each screen's controls with the selector it
would use:

```bash
npm run author -- inspect
```

- [How it works, and what it covers](docs/how-it-works.md)
- [What has been tested, and what has not](docs/tested.md)
