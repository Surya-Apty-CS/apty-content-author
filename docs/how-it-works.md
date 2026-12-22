# How it works

The AI proposes, the code decides, and a person approves and publishes.

```mermaid
flowchart LR
  P[Procedure] --> R[AI: plan] --> A{You approve}
  A --> O[Orchestrator]
  O --> F[Find the control]
  F --> G[Policy gate]
  G --> S[Capture in Studio]
  S --> C[Checks]
  C -->|poor selector| X[Repair]
  X --> C
  C --> V[Preview from a fresh start]
  V --> T[Report]
```

| Folder             | Task                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------------ |
| `src/page`         | Runs inside every frame: reads controls, proposes selectors, looks them up as Apty's player does |
| `src/app`          | Drives the target application                                                                    |
| `src/studio`       | Drives the Studio window. Every name it relies on is in `markers.ts`                             |
| `src/profiles`     | What is special about each application, as data                                                  |
| `src/policy`       | What may be pressed                                                                              |
| `src/checker`      | The checks on selector, trigger and saved draft                                                  |
| `src/ai`           | The providers and the two questions asked of them                                                |
| `src/orchestrator` | The order of things, repairs, preview and resuming                                               |

## Finding a control

Labels decide first. One control with exactly the asked label, in the asked place, is used. Two equal ones are a question
for you. When no label fits, the AI picks from the list of controls on the screen, and its pick is used without asking only
if the labels support it too. What the application shows is passed to the AI as data, without the contents of fields or records.

## The checks

1. **Meaning**: the control is the one the procedure means
2. **Identity**: the saved selector finds that very element
3. **Only one**: it finds nothing else that is visible, in any frame
4. **Right place**: the frame, shadow root and screen are right
5. **Lasting**: it uses nothing that changes, such as counters, hover or animation classes, or positions
6. **Trigger**: the event that moves the guide on was seen to happen
7. **Saved**: the server stored what was asked
8. **Preview**: the step showed on the right element in a fresh session

## Situations it handles

| Situation                                                       | What happens                                                 |
| --------------------------------------------------------------- | ------------------------------------------------------------ |
| Frames in frames, framesets, frames of other sites              | Each frame is read; the frame path is part of the checks     |
| Open shadow roots, nested                                       | Read and captured through every level                        |
| Closed shadow roots                                             | **NEEDS YOU**: Apty's player cannot reach into them          |
| IDs that change on each visit                                   | Never used. The steady part is used where a profile knows it |
| Addresses that do not change with the screen (LN)               | Screens are told apart by session code, title and content    |
| Menus that only exist while open or hovered                     | Captured while they are held open                            |
| Long lists that draw only visible rows                          | Scrolled until the row is there                              |
| Hidden copies of a screen                                       | Told apart from the visible one                              |
| Two controls with one name, or a grid filter named like a field | Told apart by section, path and kind; otherwise asked        |
| Unexpected dialogs and new tabs                                 | Reported, and never confirmed for you                        |
| Studio dropping the first pick, or a session that ends          | Tried again, or you are asked to sign in                     |

## Safety

- Final actions are recognised by label in many languages and by command code, and never pressed. The label is read again
  right before every action, also when resuming and in the preview. Buttons without a name and doubtful menu entries are asked about.
- The page itself judges each press inside the event, before the application hears of it. If the control changed or
  something else is in its place, the press is held back. A frame created in that very instant can still take it, which is reported.
- Requests that would publish are blocked in the browser, on top of never pressing Publish.
- The run stays on the allowed hosts and on systems marked as test systems.
- Run records hide sample values, passwords and tokens. `procedure.txt` and `plan.json` hold your text as you wrote it.

## Adding or correcting an application

Profiles are data. Change one without touching code under `profiles` in the settings, by its name: `infor-ln`,
`infor-m3`, `infor-csi`, `infor-onramp`, `infor-fsm`, `infor-hrt`, `infor-csd`, `infor-portal`, `athena`, `salesforce`,
`workday`, `dynamics-365`, `servicenow`, `oracle-fusion`, or `generic`. See `src/profiles/types.ts` for what each entry means.
