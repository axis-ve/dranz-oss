# Garden log

A command-line notebook for watering and harvests, kept in a plain text file.

```
node bin/garden.js water north 12
node bin/garden.js harvest south tomatoes 450 --note "first ones"
node bin/garden.js list --bed south
node bin/garden.js summary
node bin/garden.js import notes.csv      # not written yet
```

`--date 2026-05-03` records something for another day; without it, today.
The log is `garden.log` in the current folder, or wherever `GARDEN_LOG` points.

## The log

One entry per line, meant to be readable without this program.

```
2026-05-03 water bed=north litres=12
2026-05-04 harvest bed=south crop=tomatoes grams=450 note="first ones"
```

`samples/notes-2025.csv` is a few rows of last year's notebook.
