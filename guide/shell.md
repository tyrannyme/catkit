# The command line: flags, files, output and exit codes

```sh
catkit pack create "Market" --style @style.md
export CATKIT_PACK=Market CATKIT_AGENT=builder
catkit model plan --models @plan.json
catkit module save market_parts --code @market_parts.py
catkit model build Crate --code @crate.py --note "First build"
catkit model refine Crate --note "Wider bands" --edits @edits.json
catkit review start Crate
catkit review submit REVIEW --verdicts '[{"model":"Crate","verdict":"ready"}]'
```

- Use files for code and JSON: `--code @crate.py` reads the file, and `--input FILE` gives the whole
  input as JSON (`-` reads it from stdin), with words and flags for what it leaves out. Quotes inside a shell argument go wrong, most of all in
  PowerShell, where `"@crate.py"` also needs its quotes.
- `catkit model build --help` shows one command, with the shape of every JSON value and an example.
  `catkit tools WORDS` searches commands, Blender helpers, skills and these pages.
- A flag that takes a list takes its words: `--models Crate Shelf`, `--position 3.6 2.9 6.6`.
- `CATKIT_PACK` saves `--pack` each time. `CATKIT_AGENT` is who you are: set it to one name for all
  your calls, so that your claims are yours.
- Piped output is one JSON value, errors too, as `{"error":{"code","message","next"}}`. A terminal gets
  text; `--json` and `--text` choose. `--help` is always text, and `guide` is unless you add `--json`.
- `images` are files to open. CatKit clears them after a day: `--images FOLDER` also copies them to
  a folder of yours.
- A command waits until its work is done, however long. The job's ID is on stderr from the start,
  and work on several items says how far it is there: `2 of 7: Daymark`. If the command is cut off, the
  job goes on: `catkit job wait ID` picks it up, and `catkit job show ID` says how it stands right
  now. With `--no-wait` a command prints the ID and ends.

| Exit code | Meaning                                                                                   |
| --------- | ----------------------------------------------------------------------------------------- |
| 0         | Done                                                                                      |
| 1         | It failed: the message says why                                                           |
| 2         | Wrong usage                                                                               |
| 3         | Not found, or the name fits more than one                                                 |
| 4         | It needs the person, such as a paid approval                                              |
| 5         | Something is missing: run `catkit doctor`                                                 |
| 6         | Someone else has it claimed, or changed it since                                          |
| 7         | Still running when `--wait` ran out                                                       |
| 8         | It ran and saved, but not all is well: checks or a review said no, or some of many failed |
