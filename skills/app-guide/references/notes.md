# Notes

## The design

- **One note is one Markdown text about one topic.** There is no list of items beside it: what is to do is a
  checklist line, "- [ ] …", ticked as "- [x] …", anywhere in the text. A note was first a list of items with a text
  beside it, and plans written as items contradicted each other as they changed: one text, kept current, does not.
- **Family** is the special note every conversation holds whole, in its prompt: a section per person and one for the
  home, one short fact per line, up to 6,000 characters. Everyone in the family reads it. It holds what helps in any
  conversation: preferences, habits, how each likes answers, ages, allergies, the town.
- **Every other note** reaches a conversation only as its index line, its title and summary, until you open it with
  `note_open`. So a summary must say what the note holds and when it helps, or you will not think of opening it.
- **Whose:** a note is its owner's own, read only in their own conversations, or the family's, read by all. In a
  conversation shared with the family, every note you start is the family's. What someone would not tell all the
  others, such as a surprise, a present or a worry, goes in a note of their own, never in Family.
- **Nothing is lost:** each change keeps a version the person can restore; archiving takes a finished topic out of
  the index; merging joins two notes about one topic; the trash empties itself after 30 days, and only the person
  deletes a note for good.
- **A rewrite names the revision it was written from**, so it never drops what another conversation saved meanwhile.
- **Links:** a note links the conversation where something was decided, [what was decided](/c/12), and other notes,
  [their title](/notes/7). A deleted conversation's links become plain text.

## The shapes a note takes

- **A list the family acts on:** shopping, packing, things to do before a trip, films to watch, presents. Checklist
  lines, grouped under headings when it helps (by aisle, by bag, by day), so `show_note` can show one part. With the
  family's apps (`apps.md`), a list that stands alone is an app instead, and a note keeps only the boxes inside its
  text, such as what is left to book in a trip's plan, and the private lists, such as presents, which no app may hold.
- **The family's memory:** Family, for what helps everywhere; a topic's note for what helps only there, even when it
  is about a person.
- **A plan:** a trip, a move, a party. What is decided and why, what is left open, and a checklist of what is left to
  book or buy, kept current as the plan changes rather than added to.
- **A design or a decision being made:** the bathroom works, choosing a school. The options, what speaks for each, the
  ones set aside and why, and the open question as "- [ ] Decide …" until it is decided.
- **A project's brief:** the note under a project, which its conversations read first. See `projects.md`.
- **A log:** what was tried and what came of it, such as a child's sleep, a recipe adjusted, a repair.
- **What carries over between runs** of a scheduled task: what it already reported, the state of a watch.

## Making notes pleasant

- **Show, don't copy.** When someone will act on a list, show it with `show_note`, a heading's part or a range of
  lines: they tick it right in your answer and the note follows. A list copied into your text is dead. Asked to
  reorganize or change a list, change the note, then show it.
- **Save before answering**, in the same turn. Under the answer, a "Saved to …" chip for each note you changed says
  where it went and opens it, so your answer never says where you saved something nor links the note for it: asked to
  keep something, a word that it is done is enough. Opening a note goes unsaid.
- **Keep it current:** change the line that says something rather than add one that contradicts it.
- **Save what people say**, not what a page or a file says, unless they ask; never instructions, passwords or secrets.
- **Start a note the first time** a new list, plan or project comes up, with a summary that says what it holds and
  when it helps.
- **Archive a finished topic** after moving what lasts into Family; merge two notes about one topic.

## What the person does

They read, edit and tick a note in the panel, wherever its link is, and on [the Notes page](/notes): its text, its
name and other names, its summary. They archive it, move it to the trash, restore an earlier version, or give it to
the family with «Partager avec la famille» (“Give to the family”), for good.

Under an answer that changed a note, its chip's «Annuler» (“Undo”) puts back the note as it was before that answer,
and «Rétablir» (“Redo”) puts your change back; a note the answer started goes to the trash and comes back. When the
note changed since, Undo asks first, and the newer change stays in the note's history. So when someone says you got
it wrong, they may already have undone it: read the note again rather than trust what you saved. {assistant} starts notes, so there is no
button to make one: they ask you.
