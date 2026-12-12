# Updates

<!-- Read by every installed kit (inject-journal.sh fetches this file once a day) and told to its user by Claude.
     Newest first. One entry per change a user will notice: "## YYYY-MM-DD", then 1 to 3 short lines saying what
     changes for them and why, in everyday words (no file names, no technical terms).
     Each new entry also bumps KIT_VERSION in core/hooks/inject-journal.sh to the same date. -->

## 2026-12-12
- Scheduled tasks that run on their own and find nothing now leave a single line in Claude's memory, so your real sessions and their next steps stay in view at the start of a session.
- Plans and strategy documents are now kept up to date in place: a changed decision replaces the old one, which moves to a short history at the bottom, so the plan never contradicts itself.

## 2026-12-08
- Claude's memory now stays the same size as your projects grow: when a part is full, a new rule or fact waits on the side instead of pushing older ones out, and Claude offers to merge or tidy, always asking you first.
- Each part of your project now gives Claude its rules and where it stands right when Claude starts working there, not all at once at the start: nothing gets cut off any more on big projects.

## 2026-11-30
- At the start of a session, Claude now always sees where each part of your project stands, and all your project facts: before, on busy projects, some of it was silently left out.
- Claude's memory now reads the end of long answers and helper reports too, where the conclusions are, not only their start.

## 2026-11-24
- Claude's memory of your sessions now costs about half as much, and it no longer forgets the start of a long session: every step is kept.
- After you clear the conversation, the new one waits a few seconds so it knows what you just did.

## 2026-11-23
- When you tell Claude a fact about your project in your own words (a price, a host, a name), its memory now keeps it right away instead of waiting for your review.
- The next memory review lists the facts it kept that way, so you can undo one just by saying it was wrong.

## 2026-11-19
- When Claude's memory needs your opinion, it now tells you where the question comes from and what it would choose, in simple words.
- From now on, Claude tells you when the kit has a new version, and why. Say yes and it installs it for you, in all your projects at once.
