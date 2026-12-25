# Filters

The filters feature: [rule sets](../GLOSSARY.md) of filters per account folder, edited
in the browser, tried with a dry run, and run by the worker. Product scope:
[`../REQUIREMENTS.md`](../REQUIREMENTS.md) — *Filters UI*.

## Behaviour

- **Run filters**, per account, is **off by default**. Until the user turns it on, the worker runs
  nothing for that account: no trigger fires and *Run now* is refused. Editing, enabling a rule
  set and dry runs work either way.
- A **rule set** belongs to one account and one folder, and has a **trigger**:
  - `automatic` — runs when something concerning it happens in the folder: new mail or a mark,
    done by Mailroom itself (the web, an agent or another rule set's run) or found on the server.
    [*Automatic rule sets*](#automatic-rule-sets);
  - `scheduled` — runs every `interval_minutes`;
  - `manual` — runs only on *Run now*.

  The web calls `automatic` *Automatic*, with a line on when it runs and, off INBOX, that other
  apps' and the server's changes are found within 5 minutes. A rule set's detail says whether
  *Automatic* would miss marks other apps set that it reads (`automatic_misses_marks`: its marker,
  or a criterion, disabled filters' included, reads a mark, on a folder but INBOX that the mail
  index does not keep, of an account whose server is not known to offer CONDSTORE, no
  HIGHESTMODSEQ having been read of any of its folders): there only its new mail is seen, which
  the web's line on the trigger then says. A `scheduled` rule set with filters, none of whose
  criteria reads a message's age (`older_than`, `older_than_days`, `older_than_age`, anywhere in
  it, disabled filters included), and that would miss no mark, is offered a switch to
  *Automatic*: its matches change only when its mail does, so it needs no schedule. The web only
  offers it; the user's click switches it, and *Keep the schedule* stops the offer for that rule
  set (`schedule_kept`).

  An `automatic` rule set turned on (on the web, by `rule_set_enable` or by an API token), or
  switched to `automatic` from another trigger while enabled (on the web, or by an agent turning a
  disabled one on with it), is run once at once, as a *Run now* by that user or agent (cause
  `user` or `agent`; on each account whose Run filters is on, for all accounts; once when one
  change does both): *Automatic* wakes for what changes from then on, and the mail already in its
  folder, arrived while it was off say, would otherwise wait for that. Turning on a `scheduled`
  or `manual` one queues nothing. The account's folder check is queued ahead of that run, so its
  first look at the folder (below), which wakes the folder's rule sets as mail arriving, finds the
  run waiting and joins it: one run, not two back to back.

  Any enabled rule set can also be run now. **Only marked** restricts a rule set to the messages
  with its **marker**, which it clears once its filters acted (the filter engine's
  `marked_only`): `handled`, [**Handled**](#handled) as the account keeps it when the rule set
  runs, or `starred`, the star (`\Flagged`) whatever that is; `none`, the default, is every
  message. Handled is taken only where the account's server can keep its mark: elsewhere the web
  greys it out with the reason, and the API and MCP refuse it (`handled_unsupported`), checked
  when a rule set is created with it or changed to it, and so are a filter's `mark_handled` and
  `unmark_handled` actions, when a filter is added with one or its spec changed to one; the
  Handled criteria are always taken (there they match nothing). Ticking *Only marked* in the web
  picks Handled; the API and MCP take the marker as given (`star`, its former name, as `starred`).
- A **rule set for all accounts** (`account_id` `all`) belongs to no one account: it runs on
  **INBOX only** (another folder is refused, `all_accounts_inbox_only`) of **each account whose
  *Run filters* is on**, as that account's own rule sets do, with no exemption: a run per account,
  each recorded with its `account_id`, held by that account's one-run-at-a-time lock, kept in its
  own history (100 runs per rule set and account) and, when scheduled, on its own schedule; an
  `automatic` one watches each such account's INBOX. Each account's run stands alone: one that
  fails leaves the others to run. Actions by **role** work on every account (`trash` without a
  folder, `junk`); a `move_to` or `trash` naming a folder fails `mailbox_missing` on an account
  without that folder, recorded in that account's run and its audit trail, and no folder is ever
  created. Handled is each account's own: where a server cannot keep its mark, the marker
  matches nothing there. To sort actions are refused for it (`to_sort_unsupported`). Listed apart from every account's own
  (`GET /accounts/all/rule-sets`). A dry run and *Run now* take an account (`account_id`): a dry
  run of one needs it (`account_required`); *Run now* without it queues a run on each account
  whose *Run filters* is on, and is refused when none is; it answers the list of runs it
  queued, where a rule set of one account's *Run now* answers its one run. Naming another
  account than a rule set's own is refused (`wrong_account`). The web's Filters page lists them in
  an *All accounts* section after the accounts'; their editor keeps the folder at INBOX, greys out
  *Move to another account*, and takes a `move_to` folder as a typed path, and a
  `trash` folder either by role (each account's own) or as a typed path, a path saying that an
  account without it fails the move and that no folder is created. Its dry run asks which account to try on; *Run now* runs on each
  account whose *Run filters* is on; the run history names each run's account.
- A **rule set on chosen folders** is one for all accounts given `sources` in place of its folder:
  a list of folders, each `{"account_id", "folder"}`, of any of the user's accounts, up to 50, each
  once (INBOX in capitals). Its `folder` is empty and its `sources` list them (null for any other
  rule set); only one created under `all` takes them (`sources_need_all_accounts`), only it takes
  new ones (`not_on_chosen_folders`), and it takes no `folder` (`on_chosen_folders`). Each folder
  runs on its own, as each account of a rule set for all accounts does: a run per folder, recorded
  with its account and `folder`, under that account's lock, with its own history (100 runs per
  folder), its own schedule and its own waiting run, and only while its account's *Run filters*
  is on. An `automatic` one is woken by what happens in each of its folders: in a chosen INBOX at
  once (the account's INBOX watch), elsewhere by the 5-minute status check, as any rule set on
  that folder. Its filters' folders are each account's, as for all accounts: a `move_to` to a
  folder an account lacks fails there, and a `move_to_account` may not move to one of its
  folders' accounts (`move_target_same_account`). Handled, as a marker or an action, is checked
  on each account of its folders. A dry run takes the account and folder (`account_id`,
  `folder`, a segment per parameter) when it has several (`folder_required`; one not among them,
  `folder_not_chosen`; a folder without its account, `account_required`); *Run now* runs on those
  they name, every folder whose account's *Run filters* is on by default (`run_filters_off` when
  none is), and answers the list of runs it queued. A run of a folder taken off the list meanwhile
  fails `folder_not_chosen`. An account removed takes its folders off the list (with its last one, the rule set is turned off: `no_chosen_folders`). Listed with the
  rule sets for all accounts, and on MCP as `sources` of `rule_set_create` and
  `rule_set_update`, with `account_id` and `folder` on `dry_run` and `run_now`. On the web, a
  new rule set for all accounts *Sorts* either *Every account's inbox* or *Folders I choose*,
  picked when it is made and kept after: the folders are listed with their accounts, each
  removable, and more added by picking an account and one of its folders. The list and its page
  name its folders (up to three, else how many); its dry run asks which folder to try, *Run now*
  says how many folders it runs on, and the run history names each run's folder and account. Its
  page shows no list of the rule sets sharing its folder; an account's rule set counts those on
  chosen folders that chose its folder among the rule sets there.
- A rule set holds **ordered filters**, each a filter spec (criteria plus actions), stored as
  the [filter engine](../GLOSSARY.md) serialises it and validated with its `load_filter`, its JSON
  Schema, and every `pattern` compiled as a regular expression (with `regex`, which the engine
  matches with). A rule set holds at most 100 filters. Every action of the engine is
  allowed, `delete` (*Delete for good*) too: a filter is the one place Mailroom removes mail
  permanently, because the user wrote it, saw its dry run and enabled it (on a server with
  UIDPLUS, which expunges exactly those messages; elsewhere the action fails `unsupported`).
  **What a criterion reads**: the first of each address field, the subject as the reader sees it
  (whitespace collapsed), and as the body every inline plain-text part, else the HTML's visible
  text (no tags, styles or images; links as `[text](url)`, marked like the
  message view's text when the text names another host; the first 2 million characters).
  Attached messages and named files are not the body. `older_than_days` counts calendar days
  back from today in the user's home time zone (UTC until they set one), in a run and a dry run alike.
  `older_than_age` is to the minute: `amount` `minutes` or `hours` before the run, against the
  message's Date (none, no match); IMAP searches whole days, so the server's search only narrows
  the candidates and the age is checked on the fetched headers. The schedule sets how soon after
  that age a message is acted on.
  The `*_is` address criteria compare the whole address, ignoring case; the `*_contains` criteria
  ignore case too. `body_contains` alone is the server's search of the whole body; combined with
  a criterion that needs the message fetched (a pattern, `subject_is`, an `*_is` address, or a
  negated one), it reads it as above. `from_domain` matches a From address at that domain, in any
  case and with a Unicode domain matching its `xn--` form; its subdomains only with
  `incl_subdomains`. A plain ASCII domain is narrowed by the server's search for `@domain`, so a
  From that writes it in look-alike Unicode characters (fullwidth letters) is not matched.
  `list_is` matches the List-Id's identifier, in any case. `in_thread` names a thread the app
  keeps (a muted one, say): it matches a message whose Message-ID, In-Reply-To or References
  holds one of the thread's Message-IDs, or on Gmail one of its Gmail thread; never by subject.
  Its spec holds only the app's name for the thread, whose ids are looked up when the filter is
  loaded: a thread the app does not know matches nothing. It is the app's own, for its hidden
  mute rule sets: left out of the schema the editor and agents are offered (`GET /filters/schema`,
  `filter_schema`), and a filter a user writes that names it anywhere is refused. These three read every candidate
  message, as a pattern does. Every header criterion reads only the first 256 KiB of the header
  block, cut at a whole field: a From, Subject, Date or any other field beyond it reads as absent.
  The Message-ID, In-Reply-To, References and List-Id read are the first of each field there,
  malformed ids left out, at most 100 References ids (the first and the newest).
  **Moves are the mail client's moves**: `move_to` and `trash` need a folder of the account
  (`mailbox_missing` otherwise), never move into Drafts or Sent (`invalid_argument`), and without
  MOVE copy then expunge exactly the copied messages; a move into the folder the rule set runs on
  is skipped. A filter never matches a message marked deleted (`\Deleted`), so an original that
  a move copied but could not remove is not copied again; and a run whose move copied messages
  it could not remove turns its rule set off, with the error `copied_not_removed` in its history
  and its `disabled_reason`, until the user has checked both folders and enables it again. `trash` without a folder needs
  the account's special-use Trash (`unsupported` without one); `junk` moves to the account's
  Junk folder, found by its role (special-use `\Junk`, else a well-known name; `unsupported`
  without one). `move_to_account` names another account's id and a folder there: in the run it
  only takes the matched messages, which later filters of the run then no longer match, and once
  the run is done with its folder it moves them as the mail client [moves to another
  account](mail-client.md#moving-to-another-account), each copied, confirmed by its Message-ID, then moved to its own account's Trash; the
  run's report says per message whether it moved or the error that stopped it, and the filter
  counts as not executed when any failed ([*Moves to another account*](#moves-to-another-account)).
  Filters run
  in order; a disabled filter is skipped, by dry runs too. A disabled rule set never runs (no
  trigger fires, *Run now* is refused) but can still be dry-run; a new rule set starts disabled.
- **Dry run** evaluates the rule set against the folder's real mail and reports, per filter, the
  messages it matches (uid, from, subject, date) and what it would do, changing nothing (the folder
  is selected read-only). Each filter is evaluated against the folder as it is, without the
  earlier filters applied, so a dry run may over-report: a message an earlier filter would move
  can show up under a later one too. It looks at the folder's newest 500 messages, for 30 s at
  most, on one of the user's two API connections to the account: past that, the pool cuts that
  user's connections to the account in use, and the dry run fails `dry_run_timeout`. A user runs
  one dry run at a time; another one meanwhile is refused.
- **Patterns are matched under a timeout**: the filter engine stops a match that takes longer than its
  match timeout (1 s on one message), and the run — dry or not — fails with the error code
  `match_timeout` in its history.
- **Run history**: every run — automatic, scheduled, run now or dry — records its trigger
  (`manual` for run now and dry runs), its **cause** (`arrival`: mail arriving; `mark`; `rule_set`:
  another rule set's run, [`woken_by`](#automatic-rule-sets); `schedule`; `user` or `agent`: who
  asked for a run now or dry run, the web or MCP and API tokens), start and end, the report (what
  each filter matched and did) and any error. The API and MCP answer the cause with the waking
  rule set's id and name (`woken_by_rule_set`, while its run is kept and the caller may see it),
  `depth` and `chain_stopped`; the web names it (*After “Lists”, step 2*, *Stopped after 5
  steps*). Runs from before the cause was kept have it from their trigger and depth, a run now or
  dry run none. A real run also writes to the user's audit trail: a record per message a
  filter acted on, as the report lists it, the subject only as its hash
  ([`nonfunctional-requirements.md`](nonfunctional-requirements.md) — *Audit trail*).
- **Match counts**: each filter carries `matches_30d`, the messages it acted on in real runs over
  the last 30 days (UTC days, today included; a report's total, not only the 200 it lists), and
  `updated_at`, the date of the user's last edit of its name, spec or switch (a reorder or a
  folder rename leaves it). An edit keeps the count, which then may predate the filter as it
  reads now: the date of the edit is shown beside it. Dry runs never count. Storage:
  [`nonfunctional-requirements.md`](nonfunctional-requirements.md) — *Storage*. The web's filter
  list shows each as *N matches in 30 days* (or *No matches in 30 days*) and *edited* with the
  date, in the user's time zone.
- **One run at a time per account.** The worker never runs two runs on the same account at once;
  a run waits for the one in progress. Dry runs, which change nothing, are not held back.
- **The worker** checks *Run filters* and the rule set's *enabled* again when a run starts; a run
  refused then is recorded with its error. A run's mailbox failure is recorded as
  `<code>: <message>`, mailroom-core's code and fixed message (the app's `password_missing` and
  `secrets_key_missing` aside). An `automatic` rule set also runs each time the worker
  (re)connects to its folder, to catch mail that arrived meanwhile, so it runs once at worker
  start. A failed run keeps the report of the filters that finished. A run's report keeps the
  first 200 matches per filter, with the total. A run cut short by the worker stopping is closed
  as `interrupted` when the worker starts again.

### Automatic rule sets

One entry point wakes them, `wake_rule_sets` (`mailroom.worker.tasks`), given an account's folder
and what happened there: mail arrived, marks were set on messages already there, or cleared
(`mailroom.filters.wake`). It queues a run of each `automatic` rule set on the folder, enabled and
with the account's *Run filters* on, that the change concerns:

- **Mail arriving** concerns every one, those limited to marked messages included.
- **A mark set** concerns a rule set when its marker is that mark, or a criterion of one of its
  enabled filters asks for it.
- **A mark cleared** concerns a rule set when such a criterion asks for its absence; never by the
  marker.

A criterion under `not` asks for the opposite. A change that can only end a match concerns nothing
(marking read, for `is_unread`), nor does any mark concern a rule set without enabled filters, or
a muted threads' one. The marks are read (`\Seen`), the star, answered, the To sort keyword and
Handled; Handled is what the account the change happened on keeps it as, for a rule set for all
accounts too, so there a star may be both.

A run so queued is a run as any other: it looks at the whole folder, and one already waiting is
not queued again. Mail arriving queues it at once. **A mark waits 10 seconds**, so that it can be
undone: one wait per rule set and account, which a further mark keeps as it is (never later),
mail arriving ends with a run at once, and a run already waiting makes unneeded. Undone within
the wait, a mark leaves a run that finds nothing to do.

What calls it:

- **The app's own actions**, once the server confirmed them (`mailroom.filters.changes`), from
  the web or an agent alike, in bulk too (one wake per folder): a move, archive, report as spam
  or trash is mail arriving in its destination (another account's for a move to it, and the
  Trash its originals went to); a flag change or Handled set or cleared is a mark there; a folder
  marked read is a mark; a send delivered is mail arriving in Sent, once filed there, and a mark
  (`\Answered`) on what it answers. A change refused, failed or whose outcome is unknown (a
  timeout) wakes nothing: the next sync finds what happened. Neither the mail index nor a
  connection to the server is needed: a folder's path is the rule set's segments joined by one
  character (any delimiter). On Gmail a mark on a message is one in the folders of all its
  labels, INBOX included: on All Mail's messages, those their rows on the index carry; on another
  folder's (INBOX's too), whose UIDs the index cannot place, any label's folder. Handled set where
  it is kept as a label is mail arriving in that label's folder. A draft saved or removed, a snoozed message
  brought back (it is [no new mail](mail-client.md#snooze)) and a vacation reply wake nothing. A
  wake that fails is logged (`rule_set_wake_failed`, its type only) and the action stands.
- **A filter run**, real ones only (*Run now*, scheduled and automatic; never a dry run), whatever
  became of it: the folders its moves put mail in, another account's included, and the marks its
  finished filters left on messages still in its folder (its marker, cleared, included). Never its
  own rule set: what a run did to its folder does not run it again.
- **What the server shows**, done by another client or by the server's own sorting: the mail
  index's sync (each turn, IDLE, a refresh) wakes for the new mail it stores and for the flags
  that really changed on its rows (set or cleared, old and new compared); on Gmail, All Mail's
  new mail is also mail arriving in its labels' folders, a label added is mail arriving in that
  label's folder, and the label kept as Handled is that mark. A snoozed message brought back and
  a filter's copy from another account (the ledger's; on Gmail, a snoozed message's label added
  back, by its Message-ID) wake nothing. A first sync or a rebuild (a UIDVALIDITY changed) tells
  no mail apart as new: once done, it wakes the folder's rule sets (on Gmail's All Mail, its
  labels' folders') once, as mail arriving, for what came before it. The folders of `automatic`
  rule sets the index does not keep (all of them without the mail client; on Gmail with All Mail
  indexed, all but INBOX and the user's labels', such as Sent, Important or Starred) get a
  **status check** every 5 minutes and whenever the IDLE watch on INBOX hears of a change: one
  STATUS each (UIDNEXT, and HIGHESTMODSEQ where the server has CONDSTORE), no SELECT. New UIDs
  are mail arriving; a HIGHESTMODSEQ that moved is a mark of unknown kind (new mail moves it too),
  which concerns a rule set whose marker or a criterion reads any mark. On a server without
  CONDSTORE a mark is seen only in INBOX, when its watch hears a FETCH of flags. A folder's first
  check (no record of it: just made automatic or enabled, or on a first deploy), or one after its
  UIDVALIDITY changed, wakes its rule sets as mail arriving: what came since it was last checked
  is unknown. Either way, what Mailroom did itself is told apart (below):
  the web's and an agent's woke what they concern already and wake nothing again; a run's wake at
  its depth, never its own rule set nor one it woke already; the rest at depth 0. A wake that fails
  is logged and never fails the sync or the check.

  **How soon.** Only INBOX is watched over IDLE (on Gmail with All Mail indexed, All Mail stands
  for it): a change there wakes its rule sets within seconds, through the sync or the status
  check. A change in any other folder is found by the index's turn or the status check, **up to 5
  minutes** later, but in the folder a browser is viewing, whose watch syncs it at once
  ([Freshness](mail-client.md#index)).

  On Gmail, a watch on All Mail queues its sync on any FETCH it hears, whatever it carries
  (FLAGS, MODSEQ or X-GM-LABELS), as on EXISTS and EXPUNGE. Whether Gmail announces a label added
  or removed over IDLE at all is untested (no real account to try it on), so it is not relied on:
  one it does not announce is found by the next turn, Gmail moving the message's mod-sequence
  when its labels change (up to 5 minutes).

**Chains.** A run woken by another's actions records it (`woken_by`) and its place in the chain
(`depth`, 0 for anything else); a waiting run another asks for takes the deeper place. A run at
depth 5 wakes nothing: it records `chain_stopped` when its actions concerned a rule set, logged
as `run_chain_stopped` (ids only): two rule sets moving mail back and forth stop, also when IDLE,
the sync or the status check sees each move, since a run's changes found there keep its depth.

**The app's own changes.** What woke rule sets above is also kept 15 minutes as Mailroom's own
(`own_change`, one row per folder, ids only): the messages that arrived, by UID where the server
said (COPYUID), else by their Message-ID's SHA-256, and how many; the marks set and cleared, on
which UIDs; whether messages left the folder; and for a run, its id, its rule set and its depth.
Kept only while the account has a runnable `automatic` rule set; it goes with the user or the
account. What the sync finds is told apart against it: an arrival by its UID, else its
Message-ID, else as one of a row's arrivals not found yet (used up once found); a mark by its
name on its UID (or on every message, for a folder marked read); on Gmail's All Mail, the rows of
its labels' folders count too. A status check's mark of unknown kind is the app's when the folder
has a row with marks, messages leaving it or arriving, since the last check. Limits: the record cannot tell
an arrival or a mark from another client's of the same kind in the same folder within those 15
minutes when neither carries a UID or Message-ID it holds (such a change then wakes at the run's
depth, or not at all for the web's own); past 15 minutes, an echo not yet seen wakes at depth 0.

**Notifications wait for filters.** New mail pushed to the user's devices
([`mail-client.md`](mail-client.md#push-notifications)) waits for the runs its arrival woke and
those they woke in turn, to the end of the chain (10 minutes at most), and is then pushed from
the folder it ended in, if the user's notifications cover it and it is still unread: a rule set
that files mail away or marks it read keeps it quiet.

`automatic` was called `new_mail`: the API and MCP still take that name for it, and answer
`automatic`, as the export does. A past run keeps the trigger it recorded.

### Handled

**Handled** marks a message as dealt with: the filters may sort it. Each account keeps it as

- `star`, the star (`\Flagged`), the default, for a new account too: with *Run filters* on, a
  rule set for all accounts that uses Handled then reaches its starred mail, whatever the user's
  other accounts keep Handled as, and nothing warns of it;
- `keyword:<name>`, an IMAP keyword, `$MailroomHandled` unless another is named: an atom of 64
  characters at most that does not mean something else (`$Forwarded`, `$Junk`…), on a server that
  keeps keywords (never Gmail);
- `label:<name>`, a Gmail label, `Handled` unless another is named: created when first used, left
  out of the folder pickers, and none of Gmail's own (`INBOX`, `[Gmail]/…`). One there already in
  another case is taken as it is spelt. It [follows a rename](#folders-renamed-or-deleted) of its
  folder.

**The user's list** orders one mark of each kind, a name for the keyword and the label
(`$MailroomHandled`, then `Handled`, then the star, unless the user ordered it otherwise). An
account that **follows the list** keeps the first of them its server can keep, a label as Gmail
spells it there. A new account follows it: the star until its server is first asked, when the
web asks the servers' keywords or opens its Handled form (it runs no filters until the user turns
them on); every account added before the list keeps the mark it had, as its own choice. The list is ordered in *Settings › Accounts* (*Handled marks*), or with
`PUT /accounts/handled-order`: `invalid_argument` unless it is one mark of each kind. Saving it
asks the server of each account following it, which keeps its mark where it cannot be asked; the
form first lists (`POST /accounts/handled-order/plan`) the accounts whose mark changes, those that
could not be asked, and the rule sets whose meaning changes, which the save names as below.

An account's own mark is chosen on its settings page (*Settings › Accounts*, then the account),
which offers *Follow your list*, saying what it gives the account, and only the marks the
account's server can keep (greyed out with the reason, all of them when the server could not be
asked); or with `PUT /accounts/{id}/handled`, `mark` null to follow the list again:
`invalid_argument` for a mark that is none of these, `handled_unsupported` where the server cannot
keep it (it is asked), the mailbox failures when it cannot be asked. A change **leaves the marks
already made as they are**, and changes what some rule sets mean: the account's, and those for all
accounts, limited to Handled or with a filter that matches or sets it. The form lists them before
it is saved, and the save names them (`rule_sets`): `409` `handled_rule_sets` when one is missing,
and the form shows them anew. Agents cannot change it.

A rule set's `handled` marker, the criteria `is_handled` / `is_not_handled` and the actions
`mark_handled` / `unmark_handled` are the account's mark when the rule set runs; `starred`,
`is_starred`, `star`… stay the star. A run cannot clear Handled in the folder of the label it is
kept as (it fails `invalid_argument` before acting).

**Tags.** The criteria `has_tag` / `lacks_tag` and the actions `add_tag` / `remove_tag` name one
of the user's [tags](tags.md) by its keyword (`{"tag": "next_trip"}`), which the editor shows by
name: a keyword off Gmail, the tag's label on Gmail, `unsupported` on a server that keeps neither.
A tag a filter names cannot be deleted (`tag_in_use`).

**Handled replaced To sort** (the keyword `$MailroomSort`), and no rule set acts on different mail
for it. An account whose rule sets (its own or, whichever *Run filters* says, those for all
accounts) used the `to_sort` marker or had a filter with one of the To sort criteria or actions
below, or whose index held a message with the keyword started as
`keyword:$MailroomSort`, on a server without keywords too, where Handled goes on matching nothing
until it is changed; every other account started as the star. `to_sort` markers became `handled`;
`star` markers `handled` where every account they can run on started as the star, else `starred`.
A filter's `is_to_sort`, `is_not_to_sort`, `has_flag` with `TO_SORT`, `mark_to_sort` and
`unmark_to_sort` still mean that keyword whatever the account keeps; the web shows them in a filter
that has them and offers them in no other, and the actions are refused (`to_sort_unsupported`)
where no keywords are kept and in a rule set for all accounts.

### Muted threads

A **muted thread**'s new messages in INBOX arrive marked read; nothing is moved
(`mailroom.filters.mute`). Muting rides on the account's filter runs, with no exemption: it acts
only while the account's *Run filters* is on, and the mute's answer says whether it is
(`run_filters`), so the web can say that muting does nothing until it is turned on.

- **Muting** (`POST /api/v1/mail/messages/{ref}/mute`, [`mail-client.md`](mail-client.md)) reads
  the message's References, In-Reply-To and Message-ID (the first of each field, in the first
  256 KiB of those fields) and on Gmail its thread id (`X-GM-THRID`, where the server has
  `X-GM-EXT-1`); never the subject, and never marking it read. A message with none of them is
  refused, `400` `nothing_to_mute`. A thread already muted on the account that shares one of
  them, or the Gmail thread, takes the others instead of a new one; muted threads the message
  bridges become the oldest of them. Unmuting removes it. Agents do the same with MCP's
  `thread_mute`, `muted_threads_list` and `thread_unmute` (`mail_organize`,
  [`mcp.md`](mcp.md)), over the same service. Both are audit records (`mute`, `unmute`, with the
  `muted_thread_id`; a mute's the message's folder and UID, and the ids of the threads it
  `merged`), by the agent and its app when over MCP.
- **The system rule set.** The account's first muted thread makes its one hidden rule set of
  kind `mute`: on `INBOX`, `automatic`, enabled, with one filter, `in_thread` `muted` and
  `is_unread` → `mark_as_read`. Its last muted thread removes it. A run resolves `muted` to the
  account's muted threads (their Message-IDs and Gmail threads), and each message it matched
  then joins the thread it cites one of or shares the Gmail thread of, by its Message-ID, so a
  later reply citing only that message is found: by the same run when it comes after it (an
  unread message citing one the run matched), else by the next. A run reads INBOX's newest 500
  messages only, as each new mail starts one. A thread keeps 200 ids at most: the first, then the
  newest. The run is a run as any other: its history, its audit
  records (the filter named *Muted threads*) and the worker's checks; Run filters off, nothing
  runs.
- **Hidden.** User rule sets are of kind `user`. A `mute` one is left out of every listing, and
  every route and MCP tool that names a rule set or filter answers it as one that does not exist
  (`404`): it is changed only by muting and unmuting. Removing the account or the user removes
  its muted threads and the rule set.
- **In the web** ([mail client](mail-client.md#slice-a-read)): *Mute conversation* on a message,
  and the Filters page's list of each account's muted conversations to unmute, each saying when
  Run filters is off that muting has no effect until it is on.

### Moves to another account

A filter's `move_to_account` moves mail to a folder of **another of the user's accounts**
(`mailroom.filters.transfers`).

- **The target is checked** when the filter is added or its spec changed, when the filter is turned
  on, and when its rule set is turned on: an account that is not the user's is refused, `400`
  `move_target_not_found`; the rule set's own account, or any target in a rule set for all accounts
  (which also runs on the target), `400` `move_target_same_account`. MCP's `filter_add` and
  `filter_update` refuse them alike. A run checks again when it moves: the user's, not the account
  it runs on, able to log in; a refusal then fails each message (`invalid_argument`, `auth_failed`),
  which stays where it is. Each message is at most the user's move limit, as the mail client's *Move
  to another account* (`move_max_mb`, 50 MB at most; `too_large` over it). A message over it, or
  without a Message-ID (its copy could not be confirmed, `unsupported`), is refused on its own,
  with its reason in the run's report, while the others move; the mail client's move refuses the
  whole folder instead.
- **Last in a `seq`**: nothing that moves or deletes (`delete`, `trash`, `junk`, `move_to`,
  another `move_to_account`) may follow a `move_to_account` in a `seq`, at any depth, as the
  messages are taken by then: such a spec is refused when the filter is saved (`400`
  `invalid_spec`, MCP's `filter_add` and `filter_update` alike) and fails a run that loads it.
- **Audit**: a real run records each message as it went, `move_to_account` with its result
  (`ok`, or the code that stopped it, a refusal included), its `destination_account` and
  `destination`, how it left (`removed`), `copied` when it failed after its copy, and the
  `reason` of a message refused on its own; and each copy
  under the target account (`source_account`, `source_folder`). The run's report keeps 200
  messages per move, with `messages_total`.
- **Left in both**: a run whose move copied a message but could not remove the original turns
  its rule set off (as a `move_to` that copied without removing does), with `disabled_reason`
  `in_both_accounts`, so no trigger copies it again until the user has checked both accounts
  and turns it on.
- **The loop guard** is the app's ledger of the copies those moves made (`transfer_ledger`: account,
  folder, UIDVALIDITY, UID), written as each chunk of copies is confirmed, before its originals are
  removed. Every run on a folder, dry runs included, leaves the copies listed there alone, reading
  the ledger again before each filter, so the target account's own filters never move a copy on or
  back (A to B and B to A, or the target's `automatic` rule sets), a run that started while the
  copies were made included. A copy stays listed 90 days; its folder's entries go once its
  UIDVALIDITY changes, follow its rename, and go with its account and user; a leading INBOX is one
  folder in any case. A ledger the database cannot write leaves that chunk's originals where they
  were (in both accounts, so the rule set is turned off) and stops the moves left (`unsupported`).
  A [snoozed](mail-client.md#snooze) message brought back joins the ledger too, so no run takes
  it for new mail.
- **In the web**, a folder (a rule set's, an action's) is chosen behind a button naming the
  choice, which opens the account's folders searchable, as the mail client's move picker does
  (full screen on a phone), so a long list never makes the form tall; an optional one lists the
  account's default first. Where the folders cannot be listed, the path is typed instead.
- **In the web**, the filter editor's *Move to another account* picks the account among the
  user's others (greyed out with none, and in a rule set for all accounts), then a folder of
  that account, listed once it is chosen; choosing another account clears the folder, and a
  `move_to` folder is not carried over to it. A target no longer the user's shows as a removed
  account. The filter's summary names the account.
- **Removing the target account** turns off every rule set of the user's with a filter moving
  to it, with `disabled_reason` `move_target_removed`; turning it on is refused
  (`move_target_not_found`) until that filter is changed, disabled or removed.
- **`disabled_reason`**, on every rule set (`<code>: <message>`, else null), says why the app
  turned it off: `copied_not_removed`, `in_both_accounts`, `move_target_removed` or
  `no_chosen_folders` (a rule set on chosen folders whose every folder's account was removed:
  turning it on is refused with that code until it has a folder again); turning the
  rule set on clears it. The web shows it, while the rule set is off, on the Filters page and
  the rule set's page: "Mailroom turned it off." and what to do, worded per code (the server's
  message for a code it does not know).

### Folders renamed or deleted

A rule set names a folder by its own `folder`, a filter by the `folder` of a `move_to` or
`trash` action anywhere in its spec (in a `seq` at any depth); either names the folder and every
folder under it. A `move_to_account` names a folder of its target account, from a rule set of
any of the user's accounts. Segments compare exactly, but for a leading `INBOX`, in any case
(`mailroom.filters.folders`). When the user renames or moves a folder in the mail client
([`mail-client.md`](mail-client.md) — *Folder management*):

- **A rename** points every such rule set and filter action of the account, and every
  `move_to_account` to it, at the new path, in one transaction, **enabled rule sets included**: they keep acting on the same folder, so this
  is no edit of what runs, and it is made even where an edit needs the rule set disabled first
  (the MCP write tools). A run going on meanwhile may fail `mailbox_missing`. When the database step fails, the
  folder is renamed and the rule sets still name the old path: the answer says so
  (`rule_sets_updated: false`) and the user points them again.
- **A rule set for all accounts** is not rewritten by a rename on one account, whose others may
  keep the old path: the answer lists those naming it (`all_accounts_rule_sets`, also in the audit
  record), and their moves there fail on that account until the user changes them. **A rule set
  on chosen folders** follows its folder of that account (one already chosen at the new path is
  kept once), and its filters' moves are left and listed as those of a rule set for all accounts.
- **The label an account keeps [Handled](#handled) as** follows the rename of its folder, or of
  one holding it, in the same transaction, so rule sets keep their meaning; a rename to a path
  that label cannot have, and a delete of either folder, are refused first (`folder_is_handled`).
  The account keeps that label as its own choice from then on, no longer following the list. A
  rename made in another mail client is not followed.
- **A delete** is refused while any rule set or filter action of the account, or of a rule set
  for all accounts, a chosen folder of a rule set on them, or a `move_to_account` to it, names the folder or one under it (`folder_in_use`, naming them), so that no rule set is left on a folder that
  is gone. A rule set created between that check and the delete, or a folder deleted by another
  mail client, leaves a rule set naming a missing folder: its runs fail `mailbox_missing`.

### Filter drafts

A **draft** is a filter spec the filter editor starts from; drafting saves nothing, and the spec
is checked as any other when the user adds the filter. A draft's action is `no_op`: the user
picks what it does.

- **From a message** (`GET /api/v1/mail/messages/{ref}/filter-draft`, read as the message view
  reads it, never marking it read): `criteria`, narrowest first, are the List-Id's `list_is` when
  the message has one, the sender's exact address (`from_is`), and the sender's domain
  (`from_domain`) unless it is a public mail provider's; `spec` uses the first, and `name` is the
  list's name or identifier, else the sender's name or address, on one line (200 characters at
  most). Never the subject. A message with neither a List-Id nor a From address is refused, `400`
  `nothing_to_filter`. A stale ref and the mailbox failures answer as `GET /messages/{ref}`
  ([`mail-client.md`](mail-client.md)).
- **From a search** (`POST /api/v1/filters/draft-from-search`, the body `POST /mail/search`
  takes): `from` gives `from_contains`, `to` `to_contains`, `subject` `subject_contains`,
  `unread` and `flagged` `is_unread`/`is_read` and `is_starred`/`is_unstarred`, all of them under
  one `and`. The filter criteria compare the address, where the search compares the display name
  too. `dropped` names the fields set that no criterion matches as the search does: `text`
  (headers or body), `since` and `before` (the search's arrival date, the filter's date criteria
  the Date header), `has_attachment` and `gmail_query`. The search's `account`, `folder` and
  `subfolders` are its scope, not criteria: the rule set gives the filter its folder; its
  `quick_view`'s filter counts among the criteria. A `from`
  naming a public mail provider's whole domain (below) is dropped too, as `from`. A search
  with no field a criterion matches is refused, `400` `nothing_to_filter` with `dropped`.
- **Public mail providers.** A filter on a whole domain anyone can sign up at would catch
  strangers and friends alike, so drafts never offer one and saving one is refused, `400`
  `public_provider_domain`, by the REST routes and MCP's `filter_add` and `filter_update` alike,
  anywhere in the criterion (under `not`, `and` or `or` too): a `from_domain` on it, and a
  `from_contains` or `from_matches` whose value is the domain or one under it, with or without a
  leading `@` (a pattern read as plain text: anchors, a leading `.*` and the backslashes before
  `.`, `@` and `-` left out). An address at the provider (`maria@gmail.com`) is no domain and is
  kept. An edit whose spec is the filter's stored one (both normalised) is not checked, so a
  filter saved before the rule keeps being renamed and switched; a changed spec is. The list is the app's own
  (`mailroom.filters.providers`), compared in IDNA form with subdomains: single-domain providers
  (`gmail.com`, `googlemail.com`, `icloud.com`, `me.com`, `mac.com`, `proton.me`,
  `protonmail.com`, `web.de`, `libero.it`, `virgilio.it`, `aol.com`, `mail.ru`, `fastmail.com`,
  `zoho.com` and the like) and the per-country families `hotmail`, `live`, `outlook`, `yahoo`,
  `gmx` and `yandex` under any one- or two-label suffix (`hotmail.it`, `yahoo.co.uk`). With
  `incl_subdomains`, a country's shared second level that holds them (`co.uk`, `com.br`) is
  refused too.
- **In the web**, *Filter messages like this* (beside Print, in a row's context menu and the
  command palette), Unsubscribe's *Filter instead* and the search form's *Create filter
  from this search* open `/filters/new`, which keeps the message's ref and account or the search
  in its URL as the mail screen does. It shows the filter editor started from the draft, a
  message's `criteria` to match on instead, and the search's `dropped` fields named as left out.
  The filter goes into a rule set of the account's `INBOX`, one it has (each saying whether it is
  enabled, an enabled one acting on new mail at once) or a new one, made `automatic` and disabled
  as any new rule set; a search over all accounts asks which. Adding the filter opens its rule
  set; a rule set made when adding the filter then failed is the one the next try adds to.
  A [suggestion](#suggestions)'s *Create filter* opens `/filters/new?suggestion=<id>` the same
  way, on a rule set of the suggestion's folder (`folder_path`), and marks it accepted once the
  filter is added; back goes to the Filters page.
- **Finding a rule set** <a id="finding-a-rule-set"></a>: a search above the Filters page's
  sections keeps, live, the rule sets in which every word typed occurs, case and accents aside:
  in the name, the account (or *All accounts*), the folder, the trigger in the user's language
  (*every 15 minutes*, *manual*), the mark and the switch, or in a filter: its name, each
  criterion's and action's name and values (an address, words of a subject, a move's folder, the
  other account's name). It reads the list each section already loads, which gives every rule set
  its filters in brief (`{"name", "enabled", "spec"}`). How many it finds is said politely, none
  shown as such; a rule set found by its filters names them (*Found in …*); sections with nothing
  found, the muted conversations and the add buttons are left out meanwhile. `/` focuses it,
  Escape clears it. With two accounts or more, links above the sections jump to each one's
  heading, with how many rule sets it holds (or the search found there). A rule set's page lists
  the rule sets on its folder, itself marked, oldest first (an account's INBOX taking the rule
  sets for all accounts too): the order the automatic ones run in when woken together, so they
  are not numbered. Each links to its page, shown when there is another; on a phone, a button (*2 of 3 on INBOX*) opens them as a menu in a sheet. The
  command palette finds a rule set by its account, folder and trigger too.
- **After a report of spam** the mail screen offers to add the sender to the rule set's one spam
  filter, `from_is_any` → `junk` ([mail client](mail-client.md#web-client)), added only on the
  user's word, and turns its rule set or Run filters on only by a button of their own.
  `from_is_any` holds 1 to 2,000 addresses, each matched exactly in any case; up to 100 are
  searched for by the server (an OR of them), a longer list reads every candidate. Its page lists
  the addresses, each removable, more added from one box (several at once, none twice) and a long
  list searchable.

### Suggestions

Filters proposed from the user's own triage ([`REQUIREMENTS.md`](../REQUIREMENTS.md) — *Filter
suggestions*). **Learning never acts**: a suggestion does nothing until the user accepts it, and
accepting one adds a filter (or changes one) only as the filter editor or an agent's `filter_add`
would: no rule set and no *Run filters* is turned on by it.

- **Signals.** With the user's **Learn from my triage** on (the default), each message their own
  triage acted on is noted as a **triage signal**: a move to a folder of the same account (the
  toolbar's, a drag's, *Archive*'s, a bulk move's), a trash, a report of spam, and a flag change
  setting the star or Handled. A signal keeps the account, the folder acted from, what was done
  (`move` with the destination's path, `trash`, `junk`, `star`, `handled`), the sender's address
  (lower case), its domain, the List-Id (read from the mail index by the message's `Message-ID`,
  when it holds the message), the `Message-ID` and when. A move into Junk is noted as `junk`.
  Never the subject, the body or a display name. Only an action that went through (`ok`) is noted; never a filter's, never a move to
  another account, never a mark read (opening a message marks it read the same way), never a
  delete. An agent's action (MCP or an API token) is noted only with **Learn from agents' actions**
  on (off by default); both switches are in Settings, *General*, *Filter suggestions*. Turning
  learning off notes nothing from then on; **Forget what was learned** deletes the user's signals
  and open suggestions (dismissals stay: they are the user's word). Signals are kept for the
  instance's `audit_retention_days`.
- **Taken back.** A move of a message back to the folder a signal took it from, within a day, or
  an unstar or a Handled cleared, within 30 days, marks that signal **undone**: it counts against
  what it noted.
- **Keys.** A suggestion matches mail by its List-Id (`list_is`), else its sender (`from_is`, or
  `from_is_any` for several), else its sender's domain (`from_domain`, offered only when two
  senders or more of it were treated alike, and never a [public mail
  provider's](#filter-drafts)). Never the subject or the body.
- **When one is proposed.** Signals of the last 30 days are grouped by account, folder acted from,
  key and action (with its destination). A group is proposed when it holds at least **3**
  messages, on at least **2** different days (UTC), and its **consistency** is at least **80%**:
  its messages over those plus the ones that disagree, which are its undone signals, the key's
  messages in that folder treated otherwise, and, from the mail index, the key's messages that
  arrived in the folder over those 30 days, more than a day ago, and are still there (for a move,
  trash or junk) or still lack the mark (for the star or Handled). A group is left out when a
  filter of a rule set on its folder (an account's own, or one for all accounts on INBOX), on or
  off, already names its key (`list_is`, `from_is`, `from_is_any` or `from_domain`), and when the
  user dismissed it. The narrowest key wins: a sender whose mail all came through one list is
  proposed as the list.
- **Merged.** Senders proposed for the same account, folder and action become one suggestion,
  `from_is_any` of their addresses; and when a filter on that folder already does that action on a
  `from_is_any` list, the suggestion is to **add them to that filter** instead.
- **Filter health.** Suggestions about the filters themselves: **turn off** an enabled filter of
  an enabled rule set that is 90 days old or more (since its last edit) and acted on nothing in
  real runs over the last 90 days, while its rule set did run (only where the audit trail is kept
  90 days or more); and **review** a filter whose moves the user took back (moved
  the message out of the filter's destination again, within 7 days) 3 times or more in 30 days.
- **Kept.** The worker computes a user's suggestions again shortly after each new signal (one job
  per user at a time) and every night; a suggestion keeps its id while it still qualifies (one of
  senders also as senders join or leave it, so it is not offered again), and one that no longer
  does goes, unless it was accepted. At most 20 are open per user, the best
  supported first, besides those about the filters themselves. Each carries its plain-words parts (key, action, destination, counts, first and
  last day), the messages it rests on (at most 20: when, sender, folder and, where the index still
  holds the message, its ref), and how many messages of the folder it would match now, counted
  on the mail index.
- **Shown.** On the web, a *Suggestions* section at the top of the Filters page, its count beside
  *Filters* in the navigation, each suggestion said in plain words (*You moved 7 messages from
  news@shop.example to Receipts in 3 weeks; 1 stayed in the inbox*) with its rule, its evidence and
  the count it would match now. When the worker makes a new suggestion while the user has the mail
  screen open, a toast offers it once, in one of the user's tabs (*Always move mail from
  news@shop.example to Receipts?*, with *Create filter*; one about a filter, with *Review*, which
  opens the Filters page's *Suggestions*); ignored, it stays on the Filters page. The command palette has *Review filter
  suggestions*.
- **Accepting.** A new filter opens the [filter editor](#filter-drafts) as a draft does, its action
  set, the rule set to pick (one on the folder, or a new *Automatic* one, disabled); adding it marks
  the suggestion accepted with the filter's id. *Add to filter* adds the senders to that filter;
  *Turn off filter* turns the filter off; a *review* suggestion opens the filter. Accepting never
  turns a rule set or *Run filters* on. Over MCP the filter goes into a disabled rule set only (an
  existing one, or a new disabled *Automatic* one on the folder), and *add to filter* and *turn
  off* only on a disabled rule set (`rule_set_enabled`).
- **Dismissing** remembers the suggestion's keys and action, so it is not proposed again;
  **Never for this sender** (*list*, *domain*, *these senders*) remembers the key for every action.

### Export

`GET /me/export/rule-sets` downloads every rule set the caller may list (a token's within its
reach) with its filters, oldest first, as `mailroom-rule-sets-<day>.json`, the hidden mute ones left
out. It holds no id of the instance's: `{"format": "mailroom-rule-sets", "version": 2,
"exported_at", "rule_sets": [{"name", "account", "folder", "sources", "trigger", "interval_minutes",
"marker", "enabled", "filters": [{"name", "enabled", "spec"}]}]}`. An `account` is `{"login",
"name"}` (what an agent may know of one too, so no server), `"all"`, or null for one that is gone;
`sources`, null but for a rule set on chosen folders, lists its folders as `{"account", "folder"}`; a spec is the
stored one but for a `move_to_account`'s `account`, named the same way. Two unnamed accounts with
the same login are not told apart. `version` is raised when a reader of the last would misread the
next (2: `sources`, a rule set on chosen folders reading as one for all accounts to a reader of 1).
Only an export: nothing reads it back.

### Import

Another mail client's filters come in as one rule set of an account: a **Sieve** script (Roundcube,
Fastmail, Proton, Nextcloud Mail and most servers keep filters so; RFC 5228 with `fileinto`,
`imap4flags`, `body`, `regex`) or **Thunderbird**'s `msgFilterRules.dat` (an IMAP account's, in the
profile under `ImapMail`). Code: `backend/mailroom/filters/imports/`.

- **Preview first.** `POST /accounts/{id}/filters/import-draft` (`{"format": "sieve" |
  "thunderbird", "text"}`, at most 256 KB) reads the text and stores nothing: `{"filters": [{"name",
  "enabled", "spec", "left_out", "missing_folders"}], "skipped": [{"name", "code", "reason"}]}`.
  Each spec is checked as an added filter's is, a refusal (`public_provider_domain`…) skipping it
  with its code; a rule using what no filter can say is skipped with `unsupported` and what it is
  (`a size test`, `a move to a local folder`), one doing nothing a filter does with `no_action`;
  past 100 filters, the rest with `too_many_filters`. A script giving more than 500 rules is
  refused (`import_unreadable`).
  `missing_folders` names the folders a filter moves to that the account does not list.
- **Then create.** `POST /accounts/{id}/filters/import` (the same and `"name"`) creates the draft's
  filters, in order, as one rule set on the account's INBOX, `automatic` and **disabled**, at once:
  the user checks it, dry runs it and turns it on. `nothing_to_import` when no filter could be read;
  `import_unreadable` (`400`, the parser's complaint) for a text that is not the format named.
- **Sieve.** Each `if`/`elsif`/`else` branch is a filter, an `elsif` holding only where the tests
  before it did not, nested `if`s joined with theirs; actions outside any `if` are a filter of their
  own. A test no filter can say leaves out its branch and the branches after it. A `stop` keeps
  the filters after it off the mail its branch took (nothing to do after a move, which takes the
  mail away; after a `stop` outside any test, nothing follows). Roundcube's `# rule:[name]` names
  them (an `elsif`: `<name>, otherwise`, then `(2)`…), else `Sieve rule <n>`; its disabled rule
  (`if false # …`) comes in disabled, and stops nothing. Tests: `address`, `header`, `envelope`
  on From, To, Cc, Bcc, Subject and List-Id with `:is`, `:contains`, `:matches` (a case-blind
  wildcard pattern) and `:regex` (one that does not compile alone is left out), and for
  `address` and `envelope` `:domain` and `:localpart`; a `header` test on From but `:is` reads the
  sender's name too (`from_matches_name`); `envelope` is read as the From and To headers, so mail
  reaching an alias by the envelope alone is missed. A List-Id test is `list_is`, `:contains` only
  with a whole identifier. `body` with `:contains`, `:regex`, or `:matches` open at both ends (the
  body is searched anywhere). `allof`, `anyof`, `not`, `true`, `false`. Comparisons are
  case-blind: a case-sensitive comparator (`i;octet`), `:user`/`:detail`, `exists`, `size`, dates
  and variables are left out. Actions: `fileinto` (`move_to`, the name taken as the account lists
  it, in any case, else split on its delimiter; `:copy` left out), `discard` (`trash`),
  `addflag`/`setflag` `\Seen`, `\Flagged`, `\Answered`; `keep` and `require` are nothing to do;
  any other (`redirect`, `vacation`, `reject`) is `left_out`, the filter keeping the rest.
- **Thunderbird.** Each filter is one, `enabled="no"` coming in disabled, as one Thunderbird runs
  only by hand (its `type` without new mail or periodic runs); its condition's terms are
  joined all by `AND` or all by `OR`, as Thunderbird writes them. Terms: From, To, Cc, Bcc, To or Cc,
  All addresses (From or any recipient), Subject, Body (contains and doesn't contain only), a
  `"List-Id"` header (is, or contains a whole identifier), with contains, doesn't contain, is,
  isn't, begins with, ends with (case-blind; From but is reads the sender's name too); age in days
  greater or less than
  (`older_than_days`). Actions: Move to folder on an IMAP account (`move_to`, the URI's path after
  the server: a move to a local folder is not one), Mark read, Mark unread, Mark flagged (`star`),
  Delete (`trash`), a junk score of 100 (`junk`); Stop execution is nothing to do; any other
  (Forward, Reply, Copy to folder, tags) is `left_out`.

The web app's **Import filters**, beside an account's **Add a rule set**, picks the format, a file
or pasted text, shows the preview (each filter worded, what it leaves out, missing folders, the
rules not imported with why) and creates the rule set under the name given, then opens it.

## Data model

Schema `app`; every row belongs to the user who owns the account.

| Table | Columns |
| --- | --- |
| `rule_set` | `id`, `user_id`, `account_id` (null: all accounts, a `user` rule set only), `folder` (`text[]`, path segments; empty on chosen folders), `name`, `trigger` (`automatic` \| `scheduled` \| `manual`), `interval_minutes` (`scheduled` only), `mark` (its marker: `none` \| `starred` \| `handled`), `enabled`, `disabled_reason` (why the app turned it off, or null), `kind` (`user` \| `mute`, one `mute` per account at most), timestamps |
| `rule_set_folder` | `id`, `rule_set_id`, `account_id`, `folder` (`text[]`), each `(rule_set_id, account_id, folder)` once: the folders of a rule set on chosen folders |
| `filter` | `id`, `rule_set_id`, `position`, `name`, `enabled`, `spec` (`jsonb`, a filter spec), timestamps |
| `transfer_ledger` | `user_id`, `account_id`, `folder` (as the server names it), `uid_validity`, `uid` (the key), `message_id_hash` (a snoozed message's, else null), `created_at`: a copy a `move_to_account` made, or a snoozed message brought back |
| `muted_thread` | `id`, `user_id`, `account_id`, `message_ids` (`jsonb`, at most 200), `gm_thrid` (Gmail's thread id, or null), `created_at` |
| `filter_run` | `id`, `rule_set_id`, `account_id` (the account it ran on), `folder` (the folder of a rule set on chosen folders it ran on, else null), `trigger`, `created_at`, `started_at` (null while queued), `finished_at`, `dry_run`, `result` (`jsonb`, the filter engine's run report), `error`, `cause` (`arrival` \| `mark` \| `rule_set` \| `schedule` \| `user` \| `agent`; null for an older run now or dry run), `woken_by` (the run whose actions woke it; null once that is gone), `depth`, `chain_stopped` |
| `own_change` | `user_id`, `account_id`, `folder`, `run_id`, `rule_set_id`, `depth` (null but for a run's), `uid_validity`, `uids`, `message_ids` (SHA-256), `arrivals`, `marked`, `cleared`, `marked_uids` (null: every message), `left`, `created_at`, `expires_at`: a change of Mailroom's own, [kept 15 minutes](#automatic-rule-sets) |
| `rule_folder_status` | `user_id`, `account_id`, `folder` (the key), `uid_validity`, `uid_next`, `highest_modseq`, `checked_at`: what the last [status check](#automatic-rule-sets) of a folder off the index read |
| `triage_signal` | `id`, `user_id`, `account_id`, `at`, `folder` (acted from, as the server names it), `action` (`move` \| `trash` \| `junk` \| `star` \| `handled`), `destination` (a move's folder, else null), `sender`, `domain`, `list_id`, `message_id`, `actor` (`user` \| `agent`), `undone`: a [triage signal](#suggestions) |
| `filter_suggestion` | `id`, `user_id`, `account_id` (null: for all accounts), `folder`, `kind` (`new` \| `extend` \| `disable` \| `review`), `filter_id` (the filter an `extend`, `disable` or `review` is about, or an accepted one's), `keys` (`jsonb`, `[{"kind", "value"}]`), `action`, `destination`, `spec` (`jsonb`), `fingerprint` (unique per user), `agree`, `disagree`, `evidence` (`jsonb`), `matching_now`, `first_at`, `last_at`, `status` (`open` \| `accepted`), `offered_at`, timestamps |
| `suggestion_dismissal` | `user_id`, `account_id`, `folder`, `key_kind`, `key_value`, `action` (null: every action), `destination`, `created_at` |

What an account keeps [Handled](#handled) as is `account_handled(user_id, account_id, mark,
follows)`, `follows` when the user's list gave it; no row for the star chosen for the account. The
list is `user.handled_order` (`text[]`, null for the default). Both go with the account or the
user. The per-account toggle is `account_filter_settings(user_id, account_id, run_filters bool default
false)`.

## API

Under `/api/v1`, signed-in user's own data only (another user's id is a 404).

| Route | Does |
| --- | --- |
| `GET /accounts/{id}/handled` | What the account keeps [Handled](#handled) as, whether it follows the user's list and what the list gives it (`following`), what its server can keep (`kinds`: `star`, `keyword`, `label`); both null when it could not be asked; and the rule sets whose meaning follows it: `{"mark", "follows", "following", "kinds", "rule_sets": [{"id", "account_id", "name", "enabled"}]}` |
| `PUT /accounts/{id}/handled` | `{"mark", "rule_sets": [ids]}`: the mark, null to follow the list, and the rule sets the user was shown; not for tokens |
| `GET /accounts/handled-order` | The user's list of Handled marks: `{"order": [marks], "accounts": [], "rule_sets": []}` |
| `POST /accounts/handled-order/plan` | `{"order"}`: what keeping it changes, as the save would: `accounts` (`{"account_id", "mark", "next"}`, `next` null where the server could not be asked) and `rule_sets`; not for tokens |
| `PUT /accounts/handled-order` | `{"order", "rule_sets": [ids]}`: keeps the list and the marks it gives; not for tokens |
| `GET /accounts/{id}/folders` | An account's folders, for the folder picker (`[{"path": [segments]}]`) |
| `GET`, `PUT /accounts/{id}/filter-settings` | Read, set *Run filters* (`{"run_filters": bool}`) |
| `GET /filters/schema` | The filter spec's JSON Schema (`json_schema()`), without `in_thread` |
| `POST /filters/draft-from-search` | A [draft](#filter-drafts) from a search's body: `{"spec", "dropped"}` |
| `POST /accounts/{id}/filters/import-draft` | What an [import](#import) would create; stores nothing; not for tokens |
| `POST /accounts/{id}/filters/import` | [Import](#import): a new disabled rule set on the account's INBOX; not for tokens |
| `GET`, `POST /accounts/{id}/rule-sets` | List (oldest first, each with its `filters` as `{"name", "enabled", "spec"}`, in order), create an account's rule sets; `{id}` `all`: the rule sets for all accounts (`account_id` `"all"` in the answer) |
| `GET`, `PATCH`, `DELETE /rule-sets/{id}` | Read (with its filters), edit, remove a rule set |
| `POST /rule-sets/{id}/filters` | Add a filter (at the end) |
| `PATCH`, `DELETE /filters/{id}` | Edit, remove a filter |
| `PUT /rule-sets/{id}/order` | Reorder: the rule set's filter ids, in the new order |
| `POST /rule-sets/{id}/dry-run` | Dry run, synchronous and bounded; returns the run, with its report; `?account_id=` for a rule set for all accounts, with `&folder=` (a segment each) on chosen folders |
| `POST /rule-sets/{id}/run` | Run now: enqueues a run, `202` with the queued run; for a rule set for all accounts, `202` with the list of runs queued (one per account without `?account_id=`); on chosen folders, one per folder named, every one by default |
| `GET /me/export/rule-sets` | [Export](#export) |
| `GET /rule-sets/{id}/runs` | Run history, newest first, each run with its `account_id`, `folder`, `cause`, `woken_by_rule_set`, `depth` and `chain_stopped` |
| `GET /suggestions` | The user's open [suggestions](#suggestions), best supported first |
| `GET /suggestions/{id}` | One suggestion, with `folder_path` (its folder split as the account lists it) and a move's folder split the same way in `spec` |
| `POST /suggestions/{id}/accept` | `{"rule_set_id"?}`: a `new` one's filter added to that rule set (a new disabled *Automatic* one on its folder without it), an `extend` one's senders added to its filter, a `disable` one's filter turned off; answers `{"rule_set_id", "filter_id"}`; `400` `not_acceptable` for a `review` |
| `POST /suggestions/{id}/accepted` | `{"filter_id"}`: the web's editor added the filter itself; marks the suggestion accepted |
| `POST /suggestions/{id}/dismiss` | `{"every_action"?}`: dismissed; with `every_action`, *Never for this sender* (or list, domain, senders) |
| `POST /suggestions/{id}/offered` | Claims the toast's offer, once: `{"claimed"}`, true for the first call only (that browser offers it; another tab does not) |
| `PUT /auth/me/learning` | `{"learn_from_triage": bool, "learn_from_agents": bool}`, answering the user (`GET /auth/me` has both) |
| `DELETE /auth/me/learning` | *Forget what was learned* |

An unknown or foreign id is a `404` with a plain `detail` (`"No such rule set"`). Refusals answer
`{"detail": {"code": …, "message": …}}`:

- `400` `invalid_spec`, carrying the filter engine's `SpecError` text, the schema's or the regular
  expression's complaint; `400` `hidden_criterion` for a spec naming `in_thread`;
- `400` `invalid_rule_set` (an `interval_minutes` exactly when `scheduled`), `invalid_order`;
- a rule set for all accounts on another folder than INBOX: `400` `all_accounts_inbox_only`;
  [chosen folders](#behaviour) (`sources`) outside `all`: `400` `sources_need_all_accounts`, on a
  rule set not on them `400` `not_on_chosen_folders`, a `folder` for one on them `400`
  `on_chosen_folders`, a folder of an account not the user's `404`;
  with a To sort action: `400` `to_sort_unsupported`;
- creating a rule set with the `handled` marker, or changing one to it, and adding a filter that
  marks or clears Handled, or changing one to: `400` `handled_unsupported` where the account's
  server cannot keep its mark (`to_sort_unsupported` for a To sort action), and the mailbox failures
  of the account's folder listing when it cannot be asked;
- adding a filter or changing its spec: `400` `public_provider_domain` for a `from_domain` on a
  [public mail provider](#filter-drafts);
- adding a filter or changing its spec: `400` `move_target_not_found`,
  `move_target_same_account` for a [`move_to_account`](#moves-to-another-account) to an account
  that is not another of the user's (or in a rule set for all accounts); turning a rule set on,
  the same for its enabled filters;
- adding a filter: `400` `too_many_filters` when the rule set already holds 100;
- an import: `400` `import_unreadable` for a text that is not the format named, `nothing_to_import`
  when none of its filters can be brought in;
- *Run now*: `400` `run_filters_off` while the account's *Run filters* is off (every account's,
  for a rule set for all accounts), `400` `rule_set_disabled`, `409` `run_pending` while a run of
  that rule set is still waiting on each account;
- dry run and *Run now*: `400` `wrong_account` for an account other than the rule set's own,
  `400` `account_required` for a dry run of a rule set for all accounts without one, `404` for
  an account that is not the user's; on chosen folders `400` `folder_required` (a dry run naming
  none of several), `folder_not_chosen`, and `not_on_chosen_folders` for a `folder` given another
  rule set;
- dry run: `404` `account_not_found`, `400` `invalid_spec` for a stored spec the filter engine no
  longer loads, `400` `match_timeout` when a pattern takes too long on a message, `504`
  `dry_run_timeout`, `429` `dry_run_busy` while another dry run of the user's is still going (not
  recorded), `500` `run_failed: <exception type>` for anything else (its text is neither kept nor
  logged), and mailbox failures as for the account's folder listing (mailroom-core's codes, as
  the mail client's: `auth_failed` 409, `mailbox_missing` 404 for a folder that is not there,
  `unreachable` 502, …).
