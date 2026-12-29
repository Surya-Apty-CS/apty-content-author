# Pilot guide

For the first people in the team who build real workflows with the tool. Set it up as the [README](../README.md) says.

## What to expect

You give it a document. It opens Studio and the application, presses its way through both, fills in the settings of each
step and plays the result once. You get a **draft** and a report. You read it, correct it and publish it yourself.

It will ask you things, above all in LN. A question means that it does not know, and that is better than a wrong step.
**Save**, **Delete**, **Post** and the like are yours to press.

## Before you start

- A **test system**, and a user who may open every screen of the procedure. A message such as "not authorized" stops the
  tool as it would stop you.
- Records the procedure names: the partner, the order, the item. Codes differ from one system to the next, so choose
  records by their name.
- One task for each document. If a document holds several, split it.
- A clear OK that the text may go to the AI provider in your settings. Screens, values of fields and records never go there.

## In this order

Go on to the next line only when the one before went well.

| Try                                                                       | It shows                                               |
| ------------------------------------------------------------------------- | ------------------------------------------------------ |
| `npm run author -- doctor --live`                                         | Studio and the application are found                   |
| `npm run author -- inspect` with a form open that has lookups and a list  | Whether fields, lookup buttons and columns have a name |
| A procedure of 3 to 5 steps that only opens screens, with `--speed watch` | The clicks in the application and in Studio            |
| One with a lookup: press the magnifying glass, choose a record            | Choosing a record, and taking it over into the form    |
| One with a tab, a line of a list and an entry of the **Actions** menu     | Entries that are greyed out until a line is chosen     |
| One that prints a report on the screen                                    | The questions before buttons that carry something out  |
| One with **Save** in the middle                                           | Your press, and that the tool goes on after it         |
| The long ones                                                             | How many steps are ready without you                   |

`inspect` writes one line for each control. `ok` is good. `""` means that it found no name, `MAY CHANGE` that the selector
may not last, and `NO SELECTOR` or `OUT OF REACH` that no step can be made for it.

In Infor M3 and any other application, begin with `inspect`, because nobody has tried those on a real system yet. If many
controls have no name there, stop and send us the list. It shows what is on the screen, also names of customers and
records, so take those out first.

**Save, Release, Print** and the like are done for real in the test system when you press them, once while the steps are
made and once more in the preview. So a procedure that creates an order creates two. Choose **Go on without it** at the
second one if that is not wanted.

## Look at each draft

1. Read the report from the top. **NEEDS YOU** comes first.
2. Play the workflow in Studio once by yourself, with another record than the one in the document.
3. Look at steps with the remark "depends on the position", mostly rows of a list. The balloon stands on the row that was
   used in the test. The text has to say which record to choose.
4. Compare the steps with the document. Lines without a step are named in the report.

## Tell us

For each try, note:

- the application and the kind of task, without names of customers or records
- how many steps the document has, how many were ready, and how many needed you
- how long it took, and how long you take by hand
- each question that you found needless, and each step that was wrong although the report called it ready. The last kind
  matters most.

`runs/<date>/report.json` has the numbers. The report and the log leave out sample values, but labels of your screens are
in them, so keep them inside the company.

## It is good enough when

- no step that the report calls ready is wrong
- nothing was saved, sent or published that nobody pressed
- 8 of 10 steps are ready without a correction, in five different procedures
- a workflow takes less than half the time it takes by hand
