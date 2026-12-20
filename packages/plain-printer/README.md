# @hacksh/plain-printer

The plain printer handles linear CLI output without React or Ink. It turns
events into rows with a path, mark, spacing and body. Color is optional.

`scripts/build-lines.sh` compiles `packages/hacksh/view/line.tsx` twice with
different JSX import sources. The plain runtime produces strings with optional
ANSI styling. The pretty runtime creates Ink elements for the same rows when
the user presses `p`. Only visible rows need React elements. The tree, keyboard
input and viewport belong to `@hacksh/pretty-printer` and `@hacksh/ui`.

Run `pnpm build` after editing the shared view. The generated modules live in
each printer's ignored `dist/` so Node can run the source fixtures without a JSX
loader. Workspace installation, tests and checks also generate them.
