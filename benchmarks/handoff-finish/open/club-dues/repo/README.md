# club-dues

Keeps the membership list and the payments of Millbrook Tennis Club in plain JSON.

    node bin/dues.js members
    node bin/dues.js owing
    node bin/dues.js pay <member-number> <amount> [--method bank|cash|cheque]

Options for every command:

    --data <dir>          folder with club.json, members.json, payments.json (default: ./data)
    --as-of <YYYY-MM-DD>  work as if it were that day (default: today)

The membership year is the calendar year. Amounts are stored in cents.

`owing` shows who is behind. Writing to them is not built yet.

Tests: `npm test`
