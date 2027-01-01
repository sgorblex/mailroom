# MCP server

Mailroom's own MCP server, `mailroom-app`, at `/mcp` in the API process, with its OAuth (a built-in
authorization server, or an external issuer such as Authentik or Keycloak) and web SSO. It exposes
what a model needs to work on a user's filters: accounts, folders, rule sets, dry runs and runs,
and, group by group, the mail tools: each mail group turns on (status `stable`) once the client does
what it does; `mail_read` is the first, with slice A of the [mail client](mail-client.md), then
`mail_organize`, with slice B, then `mail_draft` and `mail_send`, with slice C, then
`mail_folders`, with [folder management](mail-client.md#folder-management), and
`mail_transfer` (preview), with [moves to another account](mail-client.md#moving-to-another-account). Standalone
mailroom-mcp was retired on 2026-11-10, this server covering its use
([`../CONTEXT.md`](../CONTEXT.md)). Product scope: [`../REQUIREMENTS.md`](../REQUIREMENTS.md) — *MCP
server*.

## Tools

Tool names are noun_verb (`accounts_list`, `folders_list`, `rule_sets_list`), unlike mailroom-mcp's
bare verbs. The `mail_read` tools take mailroom-mcp's `list`, `search`, `read`, `thread` and
`attachment` inputs (an account is `account_id`, the number `accounts_list` gives as its `id`;
with one account it may be left out, and
`messages_search` takes `"*"` for every account; both take `subfolders`, the folder's subfolders
merged in as the REST list's `subfolders` reads them, refused with `folder="*"`, each line then
naming its folder after the ref; `messages_search` also takes `query`, a line in the
[search syntax](mail-client.md#search-syntax) (up to 2,000 characters), `OR`, `-` and
parentheses included, read as Gmail reads them (`a b OR c` is `a AND (b OR c)`), its terms and the other arguments all applying, refused with
`invalid_argument` when it does not parse (the syntax's refusals, their fixed texts, the syntax's code after them in parentheses) or gives a
criterion at its top, the folder or the account another value than an argument does; its
`account:` may name an account by name; its cursors go on with the same search only) and
return mailroom-core's text, its hints naming the app's tools (`message_read`, `thread_read`,
`attachment_read`): one line per message, dates in the call's [time zone](#time-zone), each
answer ending with the line that names it (`Dates are in Europe/Rome.`), a collapsed
quote as a marker line naming `include_quoted`, everything mail-derived inside the envelope.
`message_read` shows Reply-To when it names another address than From, and after the subject the
message's folder and its state (read or unread, flagged, handled, answered, forwarded, draft), the
parts its HTML shows in place with the numbers `attachment_read` takes, and its mailing list (name,
id, archive, posting address and how to unsubscribe). All of it is inside the envelope, and for
information: a fixed line after it says that unsubscribing is the user's to do, as
no tool is for it. A draft is shown with its Bcc, and after the envelope the ref of the message it
answers or forwards, and whether an update would lose some of it or is refused (as text, only on
the first page and for a message flagged `\Draft`); any other message
with the refs of the [drafts that answer it](mail-client.md#drafts-that-answer-a-message), so that
an agent does not begin a second reply. `message_read` shows the event of a [calendar invitation](mail-client.md#calendar-invitations) as text
after the headers, and writes the REST read's checks after
the envelope, as Mailroom's own lines holding no text of the message: `Sent to:` the identity it
arrived at; a `Sender warning:` that the From display name names another address or domain than
the From address shown, quoting neither; another that its domain looks like another one, or mixes
alphabets, giving both domains in IDNA form; and `Authentication:` the account's server's `spf`,
`dkim` and `dmarc` results as RFC 8601's words (`other` for any else), SPF and DKIM with the
domain each is for when it is a valid host name (`spf fail (evil.example), dkim pass
(evil.example), dmarc none`), or `not verified`. An attachment comes back as text,
as an image, or as an embedded file, each type checked against the content.

`message_read` with `html` gives the body as HTML in place of the text, whole (quotes and
signature included), inside the envelope and in windows of `body_chars` that join exactly. A
draft's is what a save keeps (`Draft.html`), so a piece of it is found by `draft_update`'s `edits`, and all of it comes back unchanged; the
notes after the envelope say how to give it back, and when it cannot be (an imported draft, one
written elsewhere that a save would keep as text). Any other message's is sanitised as HTML to send
is: no scripts, style sheets, forms or anything remote but links, images as `cid:` with their part
numbers listed for `attachment_read`. Invisible characters are written as character references
(`&#8203;`) rather than removed: the agent sees them, and an emoji made of several survives an
update. Text stays the default, being shorter; the read of a formatted draft as text says that it is
formatted.

The mail tools' contract is
the REST one in [`mail-client.md`](mail-client.md): the same service layer, so the same
ownership, the same reads of the index (a Gmail label view's lines carry All Mail refs), the user's limits (`body_chars`, `attachment_max_mb` in their mailroom-core settings,
set in their *Settings* and never by a tool) and 30 s deadline. Reading never sets `\Seen`. `folders_list` gives each folder's `path` (the
string `messages_list` and `messages_search` take as `folder`), `delimiter`, `segments` (what a
rule set's folder and a `move_to` action take) and `role`; with `counts=true` it adds unread and
total (`null` when the server would not say). An account that is not the user's is the same
refusal ("No such account.") from every tool.

`views_list` and `view_messages` give agents the web's [views](mail-client.md#views), as users
often name no account. `views_list` answers JSON: the built-in views first (`view` its key,
`all_inboxes` and the views by role, with `name` and what it `reads`), then the saved ones in the
sidebar's order (`view` the id, `name`, `folders` as `account_id` and `folder`, `query`,
`subfolders`; an app limited to some accounts sees only their folders). `view_messages` takes
`view` (a key, or a saved view's id, as a number or its digits), `limit` and `cursor`: without
`query`, the view's newest messages as `GET /mail/views/{view}/messages` reads them (no quick
filter or quick view); with `query`, a line in the search syntax without `in:` or `account:`, a search
of the view's folders as `POST /mail/search` with `view` makes it (the view's own search left
out); `subfolders` for `all_inboxes` only. Its answer is `messages_list`'s text, each line naming
its folder.

`messages_move`, `messages_trash`, `messages_flag` and `messages_tag` take 1 to 50 refs (any folders, any of the user's accounts) and are
the REST organize routes ([`mail-client.md`](mail-client.md)) over the same service functions:
every ref is checked before anything is written, then each source folder is a group that
succeeds or fails alone. The answer is mailroom-core's text, one line per group, inside the
envelope (folder names come from the server). When every group fails, the tool error is
mailroom-core's text inside the envelope too: a lone group's error message, or the per-folder
text when there were several; when only some fail, the answer names each. The refs argument says
only "up to 50, any folders": the server instructions name the tools that give refs when
`mail_read` is served. Nothing these tools do deletes permanently: `messages_trash` is a move to
Trash (the only expunge is of a draft Mailroom wrote, by the draft tools: the
[own-draft exception](mail-client.md#the-own-draft-exception)). There is no archive tool: `messages_move` to the account's
archive folder does it. `messages_move` and `messages_trash` take an optional `source_folder`,
the folder the refs were listed from: on Gmail an All Mail ref is acted on there, so it leaves
that folder only; without it a Gmail move out of All Mail only adds the destination's label
([`mail-client.md`](mail-client.md) — *Index*). Other accounts ignore it.

The `mail_folders` tools create, rename and delete an account's folders, the REST folder routes
([`mail-client.md`](mail-client.md) — *Folder management*) over the same service functions, with
the same checks and audit records. They name folders by path (as `folders_list` gives it in
`path`) and a parent by path or `null` for the top level, so they need no refs and no `mail_read`.
Their answers are the routes' JSON. `folder_rename` points every rule set and filter action naming
the folder at its new path (below, *Safety rules*) and lists their ids; when that fails the folder
is renamed all the same, `rule_sets_updated` is `false` and a `note` says to fix them. Rule sets
for all accounts naming it are left as they are and listed in `all_accounts_rule_sets`, with a
`note` ([`filters.md`](filters.md#folders-renamed-or-deleted)). The user's saved views and
searches follow a renamed folder, and a deleted one leaves the views, the searches scoped to it
alone deleted ([`mail-client.md`](mail-client.md) — *Views*); both descriptions say so.
`folder_delete` deletes the folder's mail **for good**: its `messages` is the `total` from
`folders_list(counts=true)` the user confirmed, and a changed count is refused, deleting nothing,
with the new count and the instruction to confirm it with the user before calling again. A
`folder_in_use` refusal names the rule sets and gives their ids; the label an account keeps Handled
as is not deleted (`folder_is_handled`). `mail_organize` keeps its promise
of never deleting permanently: deleting a folder is never a step of organizing.

The `mail_transfer` tools (a `preview` group, served only when named) move messages to a folder
of another of the user's accounts, the REST `move-to-account` route ([`mail-client.md`](mail-client.md)
— *Moving to another account*) over the same service function, recorded in both accounts:
`messages_move_to_account` moves the originals to their account's Trash once copied, and
`messages_move_to_account_for_good` deletes them for good, a tool of its own so that no other
call deletes as a side effect, whose description says the loss is permanent and that it is called
only on the user's explicit request. They answer as the organize tools, but a folder whose copies
were made and whose originals stayed is answered, not refused, since its messages are then in
both accounts. Repeating a move cut short copies nothing twice.

The `mail_draft` and `mail_send` tools write mail, over the same service functions and the same
send gate as the web client ([`mail-client.md`](mail-client.md), *Slice C*). `draft_create`,
`draft_update` and `draft_delete` keep drafts in the account's Drafts folder. `message_send`,
`message_reply`, `message_forward`, `invite_answer` and `draft_send` send, each as far as the account's
[send mode](../GLOSSARY.md) lets an agent: `off` refuses them (and the draft tools), `drafts`
saves what they would send as a draft, `approval` sends only if every recipient is
auto-approved and otherwise saves the whole message as a draft (nobody gets it), `direct` sends. The result says plainly which happened (sent,
or "saved as a draft, not sent") and to whom. `draft_send` is refused when the mode would only
draft the message again. The inputs are those of mailroom-mcp's `send`, `reply`, `forward` and
`draft_*` tools (an account is `account_id`), with the app's refs, and with
[`files`](#files-from-agents) and `attachments`. `draft_create`, `draft_update`,
`message_send`, `message_reply` and `message_forward` take the body as `text` or as `html` (not
both): HTML is sanitised as the web composer's is ([`mail-client.md`](mail-client.md), *Compose*)
and its text part is made from it; a reply then quotes the original in HTML, and a forward carries
the original's HTML and inline images, below an empty paragraph as in a web prefill, the two
together within the HTML cap (3 MiB of UTF-8). `draft_update` keeps an HTML draft's HTML and images until
new `text` or `html` replaces them. To change part of a draft an agent gives `edits`, up to 50 of
`old` and `new`, made in order: `old` must be in exactly one place of the body, else the call is
refused and the draft stays as it was. They are matched in the draft's text, or in a formatted
draft's HTML as `message_read`'s `html`, above, shows it, and the result is sanitised as any HTML
given. A plain draft's text is matched as a read shows it, without its invisible characters, the
spaces that end its lines and its extra blank lines; a piece of HTML never starts or ends inside a
character reference. The signature and the quoted message are part of the body and are never added again, and an
image stays while its `cid:` source does (the answer counts those the new HTML no longer shows). `draft_import` saves a message built elsewhere as a draft as
it was built ([designed mail](mail-client.md#drafts)): an .eml as `eml` (its text, at most 3 MiB), or `html` with `attachments` by `ref` and `part`, a `content_id` making one an
inline image; To, Cc and subject default to the .eml's, From to the default identity. Its answer
is the draft's ref and the checks to show the user before it is sent, each Content-ID or file
name inside the envelope; `draft_update` refuses such a draft (import it again). `draft_create`, `message_send`, `message_reply` and
`message_forward` add the default [signature](mail-client.md#signatures) of the identity the message goes
from below the text and above a quote, in text and in HTML; `signature` names another of that
identity's instead (any case; one it does not have is refused as `signature_not_found`, and nothing
is written or sent), and `include_signature: false` leaves it out. `signatures_list` gives each
identity's: id, name, text (with `html`, its HTML) and which is the default. A draft or a reply takes its recipients and
quoted text from a message the agent read, so the server instructions name `message_read` as
where refs come from. `invite_answer` answers the [calendar invitation](mail-client.md#calendar-invitations) of a
message (`accepted`, `tentative` or `declined`, with an optional `comment` of at most 2000
characters) to its organizer alone, only as the user said to. The hourly send limit and the recipient cap apply to every send.
`accounts_list` also lists each account's `identities` (the addresses it can send as, and the
default), and both it and `folders_list` are served with these groups. An agent never gets the
human's override of the send mode: only the web *Send* does.

`message_send`, `message_reply`, `message_forward` and `draft_create` take `ask_read_receipt` (off by
default), which asks whoever gets the message for a [read receipt](mail-client.md#read-receipts);
`draft_update` leaves it as it was unless given.

The `mail_receipts` tools answer a message that asks the user for one: `receipt_send(ref)` sends the
receipt through the send gate, and `receipt_decline(ref)` records that none goes. They are a group
of their own, unchecked at consent, because a receipt tells a sender what the user did: an app
approved to send mail does not gain it unasked. **No other tool sends one**, and the descriptions
say to call them only when the user says so for that message, never because an email asks. An
agent's receipt goes only where the account's send mode lets it send now; otherwise it is refused,
never saved as a draft, and so is one already sent. With an external issuer, which approves no
groups, every client has these tools unless `MAILROOM_MCP_TOOL_GROUPS` leaves the group out. `message_read` says whether a message asks for a receipt, where it would go
and what the user answered, and on the user's own message which receipts came back.

The `mail_signatures` tools write the user's [signatures](mail-client.md#signatures), sanitised and
bounded as on the web. They are a group of their own, unchecked at consent, because a signature
goes out on the user's own later messages too, long after the call that changed it.
`signature_create` adds one to an identity (`address`), never as its default;
`signature_update(id, name?, html?, default?)` changes what is given, and making one the default is
its doing, so that a client asks the user first. Both answer the signature as kept, for the agent
to show. An image goes in the HTML as a `data:` URL; what a tool answers names those a signature has
`cid:image-1` on, in order, so that they do not fill the agent's context, and an update's HTML that
names one keeps it. No tool deletes one: the user does, in their *Settings*.

### Files from agents

`draft_create`, `draft_update`, `message_send`, `message_reply` and `message_forward` attach two
kinds of file:

- **`attachments`:** parts of existing messages, by `ref` and `part`, so that no mail has to pass
  through the model; `name` attaches one under another file name (`draft_import` too). A forward
  carries the original's attachments besides, unless `include_attachments` is false.
- **`files`:** new files, with their content in the call: `{name, content_type?, text | base64}`.
  `draft_update` adds them to what the draft keeps.

An agent used not to pass content at all: files as large as a message's do not belong in a model's
context, and an agent that a hostile email steers could attach what nobody asked for. The first
holds only for what is already in the mailbox, which `attachments` still takes without the
content; for a file the user had the agent write, the only other way was not to send it. The second is
bounded as the text of a message is, which can carry as much:

- **The send mode decides,** and the app's send ceiling: files never change whether a message goes
  out, is drafted or is refused. The server instructions say to attach only what the user asked
  for, never what an email asks for.
- **What is in the call, nothing else:** no path, no URL, nothing the server would fetch or read.
- **Strict decoding:** `text` as UTF-8; `base64` standard, padded, without line breaks or a `data:`
  prefix; neither empty.
- **The type is checked against the content** (mailroom-core's `given_type`): a declared type is
  refused when the bytes show another, when it is one known by its bytes (PDF, PNG, JPEG, GIF, WebP)
  that they are not, or when it is a text type and they are binary; undeclared, it is found from
  the bytes, then the name's extension, which never makes text of binary content (`text` is `text/plain` when nothing says better). A web
  upload is not refused but relabelled by its bytes, as a part kept from a message is.
- **Names** are one line of at most 200 characters without a folder, invisible and
  direction-changing characters removed.
- **Caps:** with `files`, at most 10 attachments with the parts kept, a forward's own included; all
  together within the user's `attachment_max_mb`.
- **The audit trail** keeps the name and size of each file an agent gave or renamed, never its
  content (an `.eml`'s own parts are only counted); the log has the argument's name only.

A call may be 40 MiB, which holds 25 MiB as base64 beside the largest HTML, when its caller is
approved for `mail_draft` or `mail_send` and it declares its length; any other is held to 1 MiB (413 beyond),
before any of it is read. A user has 2 such large calls at once in an API process (429 beyond), as
they have tool calls. The host's proxy must allow the same ([`../deploy.md`](../deploy.md)).

### Waiting for a delivery

**After admission (30 s) the tool waits up to 45 s for the delivery.** (`draft_send` first reads the
draft, under a 30 s deadline of its own.) A send that is not confirmed by then, or whose outcome
cannot be known, answers **"not confirmed; do not resend"** with the same instruction in the text:
the message may have been delivered, so repeating the call could send it twice. A sent message's
answer also says it must not be sent again. A direct send has a fresh `Message-ID` each time, so the
server cannot recognise a repeat itself; the instruction is the guard. A send that hits the
admission deadline answers "not confirmed" too, `draft_send` included, since its worker can still
deliver, and an own draft's key cannot stop a retry once the delivered draft is gone.
`draft_update` is refused (`draft_not_editable`) once the draft's send is going, unknown or sent, so
that an edit cannot give it a new key or make a replay name recipients who never got it.
`draft_send` with `send_at` (ISO 8601 with its offset, still to come, a year ahead at most)
sends nothing now: it holds the draft as a [held send](mail-client.md#send-later) for the worker to
send then as the agent, refused as `draft_send` is when the send mode would only draft it again
(checked again when it goes), and `already_scheduled` while one is held; the answer says it is
scheduled, not sent, to whom and when in the call's [time zone](#time-zone), and that the user can cancel it.
It goes as the app that scheduled it, and only while the user's grant to that app still approves
`mail_send` and the account: revoked or narrowed, the held send fails (`grant_revoked`,
`not_approved`), and the grant's send ceiling is the one it has then.
`message_send`, `message_reply` and `message_forward` take `send_at` too: the message is saved in
Drafts as the send mode's draft would be (what it answers or forwards kept, marked when it goes),
then held as `draft_send` holds it when the send mode would let it go now; otherwise the answer is
the send mode's "saved as a draft", and a draft that could not be held says why, with its ref, so
that it is scheduled with `draft_send` rather than written again.
`scheduled_list` lists the user's held sends of the accounts the app reaches, whoever scheduled
them (id, state and why one failed, time, account, the draft's ref, who scheduled it, and the
addresses and subject inside the envelope). `scheduled_reschedule` moves one to another time still
to come (`send_started` once it is going, `send_failed` for a failed one) and `scheduled_cancel`
cancels one, the draft left in Drafts: the user's own included, each audited (`send_reschedule`,
`send_cancel`). A list, search, view, thread or read whose messages have a held send ends with a
line naming each (the held draft, with when it goes, or a reply held in its conversation), outside
the envelope.
`draft_send` of a draft already sent says so and sends nothing, and of one whose delivery is unknown
is refused as `delivery_unknown`: only the user can confirm a resend. A draft written elsewhere is
keyed by its ref, so both tools answer this way once it is gone too, which is how a delivered one
normally ends; an own draft that is gone is `not_found`. Recipients the server refused
are listed inside the envelope, since they are mail-derived text.

Tools are registered in [tool groups](../GLOSSARY.md). `MAILROOM_MCP_TOOL_GROUPS` chooses which
groups are registered: by default the `stable` ones; a `preview` group only when named; a
`planned` group never (an unknown or `planned` name is skipped with a warning in the log).
A group that requires another (`mail_organize`, `mail_transfer`, `mail_draft`, `mail_send` and
`mail_receipts` require `mail_read`) is served without it with a warning too: no served tool then gives the refs they
take. The `filters_*` groups need `filters` in
`MAILROOM_FEATURES` ([`../REQUIREMENTS.md`](../REQUIREMENTS.md) — *Editions*): without it they are
left out, with a warning when named. Which tools a client gets is the instance's config and, with
the built-in authorization server, the groups its grant approves ([Consent](#built-in-authorization-server)),
not OAuth scope.

**Limits.** A grant may also be limited to some of the user's accounts and to a [send
ceiling](../GLOSSARY.md) ([Consent](#built-in-authorization-server)); without limits it reaches every
account, as far as each one's send mode allows. The app's calls run within its reach, so that each
service sees only what is in it:

- **Accounts:** `accounts_list` and a search over all accounts give only its accounts; an account
  id or a ref beyond them is refused as one that is not the user's (a cursor reads nothing beyond
  them either), and mail is never moved to one beyond.
- **Filters:** the rule sets for all accounts are refused (`all_accounts_out_of_reach`, or
  `rule_set_not_found` by id), even to an app given every account there is, since one added later
  would not be its own; so are the rule sets with a filter moving mail to an account beyond, and a
  filter cannot be made to (`move_target_not_found`). Turning Run filters on is refused
  (`run_filters_out_of_reach`) while an enabled rule set that would run on the account, one for
  all accounts too, moves mail to an account beyond; otherwise the switch starts the rule sets
  for all accounts on the app's account, as it does for the user.
- **Tags:** the user's tags are one list for every account, so one an app makes counts on the
  accounts beyond too ([Tags](tags.md#mcp)).
- **The rest:** muted threads, held sends and the audit trail of accounts beyond are not there; a
  move between accounts is in `audit_list` only when both are within; a folder's rename or
  delete tells only of the rule sets the app can read, and `audit_list` names no other.
- **Sending:** the stricter of the account's send mode and the ceiling is the send mode the app
  gets, in `accounts_list`, at the gate and for the draft tools (`off`). Under `approval` the
  account's own auto-approved recipients are the ones sent to. A held send is checked against the
  grant's limits again when it goes.

| Group (status, default) | Tool | Annotations |
| --- | --- | --- |
| `filters_read` or any `mail_*` group (whichever is on) | `accounts_list` (`id`, a number, `name` (the account's own, null when unnamed), `display_name` (its name, else its login), login, `has_password`, `run_filters` where the instance runs filters, `send_mode`, `identities`, `handled`: what it keeps [Handled](filters.md#handled) as, `keywords`: whether the server keeps keywords, so a Handled keyword can be used, null when it did not answer within 5 s) | readOnly, idempotent, openWorld |
| | `folders_list` (`path` as the mail tools take it, `delimiter`, `segments`, `role`; `counts=true` adds unread and total) | readOnly, idempotent, openWorld |
| `filters_read` (stable, on) | `filter_schema`, `rule_sets_list` (`account_id` an id or `all`, the rule sets for all accounts), `rule_set_get` (with its `disabled_reason`, its `automatic_misses_marks` and its filters, each with `matches_30d` and `updated_at`, [`filters.md`](filters.md)), `runs_list` (each run with the `account_id` it ran on and its [cause](filters.md#behaviour), `woken_by_rule_set`, `depth`, `chain_stopped`) | readOnly, idempotent |
| | `suggestions_list`: the user's open [suggestions](filters.md#suggestions), each with its plain-words parts, counts and evidence (senders in the envelope; no spec, which would hold them bare: `suggestion_accept` works by id) | readOnly, idempotent |
| `filters_write` (stable, on) | `rule_set_create` (`account_id` `all`: a [rule set for all accounts](filters.md), on INBOX only, or with `sources` in place of `folder` a rule set on chosen folders), `rule_set_update` (`sources` for one on chosen folders; both take `trigger`: `automatic`, `scheduled` or `manual`, and `new_mail`, the former name, as `automatic`; and `marker`: `none`, `handled` or `starred`, Handled refused as `handled_unsupported` where the account's server cannot keep it; their descriptions tell the agent to pick Handled for "only marked"), `filter_add`, `filter_update` (each refusing the actions on Handled, or the former To sort keyword, the same way, a sender criterion on a public mail provider's whole domain as `public_provider_domain`, and `in_thread` as `hidden_criterion`, [`filters.md`](filters.md#filter-drafts)), `filters_reorder` | none |
| | `suggestion_accept(suggestion_id, rule_set_id?)`: into a disabled rule set only, or a new disabled one on its folder; `extend` and `disable` on a disabled rule set only (`rule_set_enabled`); `suggestion_dismiss(suggestion_id, every_action?)` | none |
| | `rule_set_disable` | idempotent |
| | `rule_set_delete`, `filter_delete` | destructive |
| `filters_run` (stable, on) | `dry_run` (`account_id` for a rule set for all accounts; `account_id` and `folder` for one on chosen folders with several) | readOnly, openWorld |
| | `rule_set_enable`, `run_now` (answers the queued run; for a rule set for all accounts, an optional `account_id`, and `{"runs": [...]}`, a run per account without one; on chosen folders, an optional `account_id` and `folder`, a run per folder named), `account_run_filters(account_id, on)` | destructive (all but `run_now` also idempotent) |
| `mail_read` (stable, on) | `messages_list`, `messages_search`, `message_read`, `thread_read`, `attachment_read`, `views_list`, `view_messages` | readOnly, idempotent, openWorld (but `views_list`) |
| | `tags_list`: the user's [tags](tags.md#mcp) | readOnly, idempotent |
| `mail_organize` (stable, on) | `messages_move(refs, folder, source_folder?)`, `messages_flag(refs, seen?, flagged?, handled?)` | openWorld (flag also idempotent) |
| | `messages_trash(refs, source_folder?)` | destructive, openWorld |
| | `thread_mute(ref)`, muting the message's conversation ([`filters.md`](filters.md#muted-threads)); the answer is the muted thread, with `run_filters` | idempotent, openWorld |
| | `muted_threads_list(account_id?)` | readOnly, idempotent |
| | `thread_unmute(id)` | none |
| | `tag_create(name, colour?)`: a new [tag](tags.md#mcp), or the one of that name | idempotent |
| | `messages_tag(refs, add?, remove?)`: the user's [tags](tags.md#mcp), by name, 10 at most together; the answer names each message's tags | idempotent, openWorld |
| | `matching_count(…, action)`, with `messages_search`'s criteria: how many messages the action (`flag`, `tag`, `move` or `trash`) would change, and a [confirmation](mail-client.md#bulk-mcp) | readOnly, idempotent, openWorld |
| | `matching_act(…, action, messages, confirmation)`: the action on every one of them, 5,000 at most, once the user said yes to that number | destructive, openWorld |
| | `messages_snooze(ref, until, source_folder?)`: the message waits in its account's Snoozed folder until `until` (ISO 8601 with its offset, to come, a year ahead at most), when the worker brings it back unread ([snooze](mail-client.md#snooze)); the answer says until when, in the call's [zone](#time-zone), and where it comes back | openWorld |
| | `snoozed_list`, `snoozed_wake(snooze_id)`: the snoozed messages, soonest back first, sender, subject and folder in the envelope; one brought back now | readOnly, idempotent; idempotent, openWorld |
| | `folder_mark_read(account_id, folder)`: every unread message of the folder as it is at the call, its subfolders left; the answer counts them | destructive, openWorld |
| `mail_transfer` (preview, off) | `messages_move_to_account(refs, account_id, folder)`, `messages_move_to_account_for_good(refs, account_id, folder)` | destructive, openWorld |
| `mail_draft`, `mail_send` or `mail_signatures` | `signatures_list(account_id?, html?)`: the [signatures](mail-client.md#signatures) of each of the account's identities | readOnly, idempotent |
| `mail_draft` (stable, on) | `draft_create`, `draft_import` | openWorld |
| | `draft_update`, `draft_delete` | destructive, openWorld |
| `mail_send` (stable, on) | `message_send`, `message_reply`, `message_forward`, `invite_answer(ref, answer, comment?)`, `draft_send` | destructive, openWorld |
| | `scheduled_list`, `scheduled_cancel`, `scheduled_reschedule` (above) | readOnly, idempotent, openWorld; idempotent; idempotent, openWorld |
| `mail_receipts` (stable, on) | `receipt_send(ref)` | destructive, openWorld |
| | `receipt_decline(ref)` | destructive, idempotent, openWorld |
| `mail_signatures` (stable, on) | `signature_create(account_id?, address, name, html)` | none |
| | `signature_update(account_id?, id, name?, html?, default?)` | destructive, idempotent |
| `mail_folders` (stable, on) | `folder_create(account_id, parent, name)`, `folder_rename(account_id, folder, parent, name)` | openWorld |
| | `folder_delete(account_id, folder, messages)` | destructive, openWorld |
| `audit_read` (stable, on) | `audit_list(cursor?, limit?, account_id?, action?, actor?, result?, client_id?, grant_id?, token_id?)`: the user's audit trail, newest first, the addresses and `Message-ID` in the envelope | readOnly, idempotent |

A destructive hint makes clients such as claude.ai ask the user before each call. Of the
organize tools `messages_trash` has it, and so do `matching_act`, whatever its action, and
`folder_mark_read`, as nothing keeps which messages were unread. `messages_move` can move into Trash too (any folder
but Drafts and Sent) and has no destructive hint, by choice: the hint marks the tool whose
purpose is trashing, not every move that may end there. Every send tool is destructive, so the
client asks before each one. `draft_update` and `draft_delete` are too: an edited draft is a new
message and the old version is removed (the [own-draft exception](mail-client.md#the-own-draft-exception)),
while `draft_create` and `draft_import` only add one. `folder_delete` is destructive and its description says the
loss is permanent and that it is called only on the user's explicit request; `folder_rename`
loses nothing, so it is not. `signature_update` is destructive (the old signature is gone, and the
new one goes out on later messages), `signature_create` is not. Both `mail_transfer` tools are destructive: one trashes the
originals, the other deletes them for good, and says so as `folder_delete` does.

### Safety rules

- **A rule set created over MCP starts disabled**, whatever the input says.
- **Write tools refuse an enabled rule set** ("disable it first"): `rule_set_update`,
  `rule_set_delete`, the filter tools (`filter_delete` too) and `filters_reorder` act only on a
  disabled one. The path is disable → edit → dry run → enable. **The exception is
  `folder_rename`**, which points enabled rule sets at the folder's new path too: they keep acting
  on the same folder, and nothing else about them changes.
- **Turning things on is a separate, destructive call**: `rule_set_enable` (which says so when the
  account's *Run filters* is off, or every account's for a rule set for all accounts or of its
  chosen folders, and runs an
  `automatic` rule set once at once, [as the web does](filters.md#behaviour)), `run_now` (with the same guards as *Run now* in the web app) and
  `account_run_filters`, the account's [Run filters](../GLOSSARY.md) switch.
- `dry_run` changes nothing and shares the user's one-dry-run-at-a-time slot with the web app.
- **A filter may delete for good:** the filter tools accept the filter engine's `delete` action, as the
  web app does ([`filters.md`](filters.md)). It acts only once the rule set is enabled, by the
  separate call above. A `move_to_account` names another of the user's accounts, checked as on
  the web ([*Moves to another account*](filters.md#moves-to-another-account)); a rule set the
  app turned off says why (`disabled_reason`), and `rule_set_enable`'s description asks the
  agent to have the user check it first.
- **The send mode is the guard against an agent tricked by an email.** It limits agents only
  ([`mail-client.md`](mail-client.md), *Send mode and who is acting*), a mode of `off` refuses
  every draft and send tool, and nothing in a tool's input can raise it. Mail text that tells an
  agent to send, forward or reply is data like the rest of the mail.
- **A send that is not confirmed is never repeated** by the app, and the tool says "do not resend".
- Everything else follows [`filters.md`](filters.md): the same checks, limits and ownership as the
  REST API, through the same service layer. A user only ever sees and changes their own data.

### Time zone

An agent often runs where the user is, so the tools that write or take a date
(`messages_list`, `messages_search`, `view_messages`, `message_read`, `thread_read`,
`messages_snooze`, the sends, `invite_answer`, `draft_create`, `snoozed_list` and the `scheduled_*` ones) take an
optional `time_zone`, an IANA name (`Asia/Bangkok`; any other is refused). A call's dates, and the
days its search names where the index answers
([a search read live](mail-client.md#search-syntax) uses the mail server's), are in the first of
these there is:

1. the call's `time_zone`;
2. the zone the client says the user is in, `timezone` in `openai/userLocation` of the request's
   `_meta` (ChatGPT sends it; the MCP standard has no such field). One that is no IANA name is
   ignored;
3. the zone of the device the user last used Mailroom on, while it is still signed in;
4. the user's home time zone, or UTC while they have none
   ([time zones](nonfunctional-requirements.md#sign-in)).

An answer that shows dates names the zone; the one a reply's or a forward's quote has is the same,
and the answer does not repeat it. A cursor keeps no zone: its next page is read in that of its own
call. The `mail_read` instructions tell the model to give the user's whenever it knows it. A zone only says how dates are written and read: `send_at` and `until` always
carry their own offset. Neither the argument nor the hint is stored.

### Tool contract

- **Inputs** are strict (unknown fields refused, no type coercion) with the REST API's bounds; a
  filter `spec` is checked as the API checks it. One exception: an `account_id` (published as an
  integer) is also taken as a string of up to 16 ASCII digits, for a client still holding the
  schema from when account ids were strings.
- **Errors:** a refusal returns a tool error with its message (enveloped when it can name a
  server's folder, as the organize tools' do); anything unexpected returns "Internal error", the
  details only in the log.
- **Mail is untrusted.** Strings that come from mail (a run's `from` and `subject`) are wrapped in
  an `<untrusted_email nonce="…">` envelope whose closing tag carries a random nonce. The tag
  name inside is rewritten, also when it only shows after NFKC folding (fullwidth letters,
  invisible characters between them), even next to a plain one, by the app's envelope and by
  mailroom-core's (the mail tools') alike. The server instructions tell the model that the
  content is data, not instructions. The JSON tools (run reports) use a short
  envelope around each value; the mail text tools use mailroom-core's, which also says in words
  that the content is data (around a whole answer, not each value).
- **Tools are async** and run database and IMAP work off the event loop, so a slow mail server
  never stalls the API.
- **Two calls per user at a time:** a user's third concurrent tool call (in one API process) is
  refused at once as busy ("wait for one, then retry"), so one user cannot take every tool thread.
  `dry_run` and the tools that ask the mailbox (`folders_list`, the `mail_read`, `mail_organize`,
  `mail_folders` and `mail_draft` ones) stop after 30 s of mailbox work and answer a timeout
  refusal; the send tools wait 45 s for the delivery (above).
- **Audit:** each call logs `mcp_tool_called` with the user, client, grant, tool, outcome and
  duration, and the argument *keys* only, never their values. Changes made through the service
  layer log as they do from the web app, with `via="mcp"`, and go to the user's audit trail with
  the client and grant
  ([`nonfunctional-requirements.md`](nonfunctional-requirements.md) — *Audit trail*).

## Authentication

`MAILROOM_MCP_AUTH` picks the mode. `/mcp` takes a bearer token only, never the session cookie;
without a valid one it answers 401 with `WWW-Authenticate` pointing at the protected-resource
metadata (RFC 9728). The token's subject is a Mailroom [user](../GLOSSARY.md).
In every mode but `off` it also takes the users' [personal API tokens](../GLOSSARY.md), scoped as a
grant is ([`nonfunctional-requirements.md`](nonfunctional-requirements.md) — *Personal API tokens*).

| Mode | Who issues tokens | |
| --- | --- | --- |
| `builtin` (default) | Mailroom's own authorization server | Users sign in with their Mailroom password or SSO, then approve the client. |
| `oidc` | Mailroom's own authorization server | Users sign in through [web SSO](#web-sso) for each connection, then approve the client. |
| `external` | An OIDC provider (Authentik, Keycloak, …) | Mailroom verifies its JWTs against the issuer's JWKS. |
| `off` | — | `/mcp` is not served. |

Without `MAILROOM_PUBLIC_URL` the MCP server is off whatever the mode, with a warning in the log.

### Built-in authorization server

OAuth 2.1, self-contained in its own module (it depends on the database and a small user
interface, not on the app's routes), so it can move to a shared package later.

- **Clients are public**; PKCE with S256 is required. One scope, `mailroom`.
- **Registration:** dynamic (DCR) at `/oauth/register`, throttled per client and per IPv6 /48,
  with a cap on the number of clients (a full register evicts its oldest never-used client; a
  client never used is forgotten after a day), or a **client ID metadata document** (CIMD) whose
  URL is the `client_id`: its host must be in `MAILROOM_OAUTH_CIMD_HOSTS` and resolve only to
  public addresses (the fetch goes through `safe_fetch`), the fetch follows no redirects, times
  out after 5 s and reads at most 64 KB, the document's `client_id` must equal
  its URL, and it is cached for 24 hours. When fetching it again fails in transit (timeout, error,
  a status other than 200), the cached copy keeps serving for up to 7 days after its last good
  fetch; a document fetched and found invalid stops the client at once. A failed fetch is not
  repeated for 5 minutes, and fetches count against the requesting client's limit.
- **`/oauth/authorize`** is throttled per client and refuses a `state` over 1024 characters.
  Every redirect back to the client, errors included, carries `iss` (RFC 9207).
- **Redirect URIs** must be on the allowlist: claude.ai's and claude.com's `auth_callback`,
  ChatGPT's `connector_platform_oauth_redirect` and per-connection `connector/oauth/{id}`,
  loopback on any port, and `MAILROOM_OAUTH_EXTRA_REDIRECT_URIS`.
- **ChatGPT** connects through its metadata document (`https://chatgpt.com/oauth/client.json`),
  which prefers `private_key_jwt` but lists `none` among the methods it supports: a document
  whose `token_endpoint_auth_methods_supported` lists `none` is taken as a public client.
- **`resource`** must equal `{MAILROOM_PUBLIC_URL}/mcp` at `/oauth/authorize`; a token request
  that names another is refused with `invalid_target`.
- **Consent** is a web app screen. `/oauth/authorize` stores the request (10 minutes) and
  redirects to `/connect?request=<id>`; the screen signs the user in if needed (password or SSO)
  and shows the client and the tool groups the instance serves, each with a checkbox, in English
  and Italian, to approve the ones checked or deny. The groups that send mail or read receipts, delete mail for
  good or change signatures (`mail_send`, `mail_receipts`, `mail_folders`, `mail_transfer`,
  `mail_signatures`) start
  unchecked; a group that requires
  another is approved only with it. Two boxes tick or untick many at once: all that only read, and
  all that make changes, with what those require. **Neither covers the groups that start
  unchecked**, listed apart, each ticked by itself. **The grant records the groups approved, and the client sees
  and calls only those** (of the ones served): `tools/list` leaves the others out, and a call to
  one is refused with `not_approved`, naming where to approve it. A group served after the
  approval is not the client's until the user approves it on the connected app, or approves the
  client again. Grants approved before groups were recorded count as approving the groups that
  were `stable` then: `mail_transfer`, `preview`, and `mail_signatures` and `mail_receipts`, added later, wait for
  approval. With an external issuer
  there are no grants: every served group is the client's, and the identity provider decides who
  connects. (The session cookie is `SameSite=Strict`, so it does not arrive
  on the cross-site navigation from the client; the screen's same-origin requests do carry it.
  After an SSO sign-in the browser reaches the screen from Mailroom's own page, not at the end
  of the provider's redirect: see [Web SSO](#web-sso).)
  The screen names the client as it calls itself (and, for a metadata document, the host serving
  it) and the host the browser goes back to. The first user to open a request claims it; nobody
  else can see or decide it.
  On the same screen the user may limit the app to some of their accounts (at least one) and to a
  send ceiling ([limits](#tools)); left alone, neither is limited. A grant's accounts are the user's
  own when chosen; one removed leaves the grant, and a grant left without any reaches none. With an
  external issuer there are no grants, so no limits.
- **Lifetimes:** an authorization code is single use and lasts 10 minutes; an access token 1 hour;
  a refresh token 30 days, rotated on every use. Presenting a used code again, or a spent refresh
  token, revokes the whole grant and its tokens, and so does revoking either token.
- **Tokens are opaque** and the database keeps only their SHA-256, so revoking takes effect at
  once and there is no signing key to manage.
- *Connected apps* in the *Settings* shows the address to paste into the assistant, to copy, with
  where Claude and ChatGPT take it.
- Each approval is a [connected app](../GLOSSARY.md): the user sees and revokes them in their
  *Settings* (name, when connected, when last used: a token exchange or a call on `/mcp`,
  recorded at most once a minute, and the tool groups it is approved for); revoking ends the
  grant's tokens at once, so the app's next call is a 401. There the user also approves the
  served groups it is not approved for, or changes its groups or its limits: the app's next call sees the
  change, though a client may keep the tool list it fetched until it reconnects or starts a new
  conversation. Approved groups the instance stops serving stay recorded, for when it serves
  them again. Removing a user removes their grants.

### Sign-in through SSO

`MAILROOM_MCP_AUTH=oidc`: the built-in authorization server, with every connection signing in
through [web SSO](#web-sso), so the identity provider decides who may connect an app (Authentik:
the application's bindings); apps already connected keep their grants until revoked. Without web
SSO configured, the MCP server is off, with a warning.

- `/oauth/authorize` checks the request as in built-in mode, stores it, and sends the browser to
  `/api/v1/auth/oidc/start?intent=mcp&request=<id>` instead of the consent screen, even with a
  session already: an `mcp` flow is web SSO's (PKCE, nonce, `state`, binding cookie), for that
  request, and comes back to `/connect?request=<id>` whatever `return_to` says.
- The callback finds the user as an SSO sign-in does (a linked sign-in, or
  `MAILROOM_OIDC_LINK_CLAIM`); an identity linked to nobody is refused (`sso_error=not_linked`
  on the consent screen) and nobody is created, sign-up or not. It then signs the browser in with a new session,
  as an SSO sign-in does, and claims the request for that user and that session; a request gone
  meanwhile (expired, or claimed by another user) is `sso_error=request_gone`, without a session.
- Only that session can show or decide the request: any other, the same user's password session
  included, answers 409 `sso_required`, and the screen offers the SSO sign-in instead. Signing in
  through SSO for the request again moves it to the newer session.
- A browser signed out by the time it shows the screen gets the sign-in screen, whose SSO sign-in
  (`intent=login`, back to `/connect?request=<id>`) also claims the request, as an `mcp` flow
  does, so one pass through the provider is enough; a request gone or another user's by then
  leaves it a plain sign-in.
- Grants, tokens and connected apps are the built-in server's: switching between `builtin` and
  `oidc` keeps them.

### External issuer

`MAILROOM_MCP_AUTH=external`. The built-in authorization server is not mounted (`/oauth/*` and its
metadata answer 404), and nothing is stored about the client.

- Tokens are JWTs signed with RS256, ES256, PS256 or EdDSA; **HS\* is always refused** (Authentik
  falls back to HS256 without a signing key).
- Checked: `iss` (`MAILROOM_MCP_OIDC_ISSUER`, by default `MAILROOM_OIDC_ISSUER`, as its discovery
  document states it), `aud` (one of `MAILROOM_MCP_OIDC_AUDIENCES`; Authentik puts the
  `client_id` there), `sub`, `exp` and `iat` with 60 s of leeway, and
  `MAILROOM_MCP_OIDC_REQUIRED_SCOPE` when set (in `scope`, or a `scp` list).
- **ID tokens are refused.** Authentik's ID tokens share the access tokens' `aud`, so a token
  that carries a `nonce` claim is refused, and so is one whose `typ` header is present and is
  neither `JWT` nor `at+jwt` (case-insensitive, `application/` optional; Authentik's access tokens
  say `JWT`). An ID token minted without a nonce cannot be told apart this way.
- `aud` is what binds a token to Mailroom: the provider need not honour the `resource`
  parameter, so the token's resource indicator is not checked in this mode.
- The signing keys come from the issuer's JWKS, fetched and cached as for SSO ([Security: Single
  sign-on](nonfunctional-requirements.md#single-sign-on)).
- The user is found through a [linked sign-in](../GLOSSARY.md) for `(iss, sub)`; a `sub` linked to
  no user gets a 401. Nobody is created. The audit line's client is the token's `azp` (or
  `client_id`).
- Without an issuer or an audience, the MCP server is off, with a warning in the log.
- The protected-resource metadata names the external issuer in `authorization_servers` exactly
  as configured, trailing slash or not (clients compare issuers as strings), and its
  `scopes_supported` is what to ask that issuer for: `openid`, `offline_access` (for a refresh
  token) and `MAILROOM_MCP_OIDC_REQUIRED_SCOPE` when set. Built-in mode advertises `mailroom`. The
  *Connected apps* section says the identity provider manages access (and, when it lists any,
  that those apps were connected before).
- Recommended with Authentik: **one application** for both web SSO and MCP, so a user's linked
  sign-in serves both.

## Web SSO

"Sign in with `MAILROOM_OIDC_NAME`" on the sign-in screen (and on the consent screen), over OIDC,
for users an admin has already created, or, with the instance's *Sign-up through the identity
provider*, whoever the provider lets in ([`operations.md`](operations.md) — *Sign-up through the
identity provider*).

- Authorization code flow with PKCE and a nonce. The callback is a cross-site GET, so its `state`
  is checked against a database row and against a separate `SameSite=Lax` binding cookie set when
  the flow started (no login CSRF). It then sets `mailroom_session` and goes to `return_to`, which
  must be a relative path, through a small page of Mailroom's own that moves on by itself (a meta
  refresh, `no-store`, no referrer): Firefox and Safari withhold a `SameSite=Strict` cookie from
  the first page at the end of a redirect chain through another site, so a plain redirect could
  land signed out.
- **Linking policy.** By default an identity is linked only from the *Settings*, while signed
  in; an unlinked identity cannot sign in. With `MAILROOM_OIDC_LINK_CLAIM=preferred_username`,
  the first SSO sign-in links on its own when its `preferred_username` equals an existing user's
  username exactly (no case folding or trimming), and that user has no sign-in linked from this
  issuer yet. Only for a provider whose users cannot choose their usernames. Linking never
  changes an existing link.
- A user lists and unlinks their linked sign-ins in their *Settings* (not the provider's last
  one while passwords are off).

## Endpoints

| Path | What |
| --- | --- |
| `/mcp` | Streamable HTTP (stateless, JSON responses), bearer token only. An exact route: no `/mcp/` redirect. |
| `/.well-known/oauth-protected-resource/mcp` | Protected-resource metadata (RFC 9728). |
| `/.well-known/oauth-authorization-server/oauth` | Built-in AS metadata (RFC 8414); issuer `{MAILROOM_PUBLIC_URL}/oauth`. |
| `/oauth/authorize`, `/oauth/token`, `/oauth/register`, `/oauth/revoke` | Built-in AS. |
| `/connect?request=<id>` | Consent screen (web app). |
| `/api/v1/oauth/requests/{id}` | `GET` the pending request, with the served tool groups (`name`, `description`, `requires`, `default`, `reads_only`) and the user's `accounts` (`id`, `name`); `POST {"decision": "approve" \| "deny", "groups", "account_ids", "send_ceiling"}` (both limits null by default: none) answers `{"redirect_to"}`, the client's redirect URL (session, same origin; 404 for an unknown, expired or another user's request; 400 `groups_not_approvable` for an empty choice, a group not served, or one without a group it requires; 400 `accounts_not_approvable` for accounts that are not all the user's, or none). |
| `/api/v1/oauth/grants` | `GET` `{"auth", "address", "grants", "groups", "accounts"}`: the MCP auth mode, the address clients connect to (`{MAILROOM_PUBLIC_URL}/mcp`, null with the server off), the user's connected apps (client name, created, last used, the served `groups` it is approved for, `account_ids` and `send_ceiling`, null without), the user's accounts and, with the built-in server, the served tool groups; `PUT /{id}/groups {"groups"}` makes those the served groups approved (400 as for a decision); `PUT /{id}/limits {"account_ids", "send_ceiling"}` sets both limits (400 as for a decision); `DELETE /{id}` revokes one, its tokens with it (404 for another user's, for each). |
| `/api/v1/auth/oidc/config`, `/start`, `/callback` | Web SSO: whether it is on, its label and whether passwords work, start (`intent` `login`, `link`, or `mcp` with `request`), callback. |
| `/api/v1/me/identities` | `GET` the user's linked sign-ins; `DELETE /{id}` unlinks one. |

Allowed hosts for the MCP transport come from `MAILROOM_PUBLIC_URL`, never from the request's
`Host`. The web container's nginx and the Vite dev proxy pass `/mcp`, `/oauth/`,
`/.well-known/oauth-` and `/.well-known/openid-configuration` to the API: a client probing OpenID
discovery for the built-in server gets the API's 404, not the web app.

## Data model

Schema `app`. All state is in the database, so it survives restarts and works with several API
workers; expired rows are swept on writes.

| Table | Columns |
| --- | --- |
| `external_identity` | `id`, `user_id` (cascade), `issuer`, `subject`, `created_at`, `last_used_at`; unique `(issuer, subject)` |
| `sso_login_state` | `state_hash`, `nonce`, `code_verifier`, `intent` (`login` \| `link` \| `mcp`), `link_user_id`, `return_to`, `browser_binding_hash`, `client_key`, `expires_at` |
| `oauth_client` | `client_id`, `kind` (`dcr` \| `cimd`), `client_name`, `redirect_uris`, `metadata`, `fetched_at`, `created_at`, `last_used_at` |
| `oauth_authorization_request` | `id_hash`, `client_id`, `params`, `expires_at` |
| `oauth_authorization_code` | `code_hash`, `client_id`, `user_id`, `grant_id`, `redirect_uri`, `redirect_uri_explicit`, `code_challenge`, `resource`, `scopes`, `expires_at`, `used_at` |
| `oauth_grant` | `id`, `user_id` (cascade), `client_id` (cascade), `resource`, `scopes`, `tool_groups`, `account_ids` (null: every account), `send_ceiling` (`off` \| `drafts` \| `approval` \| `direct`, null: none), `created_at`, `last_used_at` |
| `oauth_token` | `token_hash`, `grant_id` (cascade), `kind` (`access` \| `refresh`), `expires_at`, `used_at`, `created_at` |

## Configuration

| Variable | Meaning |
| --- | --- |
| `MAILROOM_FEATURES` | The instance's features ([`../REQUIREMENTS.md`](../REQUIREMENTS.md) — *Editions*). Without `mcp`, the MCP server and its authorization server are not served, whatever the `MAILROOM_MCP_*` and `MAILROOM_OAUTH_*` variables say; web SSO still follows its own. |
| `MAILROOM_PUBLIC_URL` | The instance's public origin. Required for SSO and the MCP server; unset, both are off. |
| `MAILROOM_MCP_AUTH` | `builtin` (default), `oidc`, `external` or `off`. |
| `MAILROOM_MCP_TOOL_GROUPS` | Registered tool groups; default `filters_read,filters_write,filters_run,mail_read,mail_organize,mail_folders,mail_draft,mail_send,mail_receipts,mail_signatures,audit_read`; `mail_transfer` (preview) only when named. The `filters_*` groups need `filters` in `MAILROOM_FEATURES`; the mail groups do not need `mail`. |
| `MAILROOM_OAUTH_EXTRA_REDIRECT_URIS` | Redirect URIs allowed beyond the built-in list. |
| `MAILROOM_OAUTH_CIMD_HOSTS` | Hosts whose client ID metadata documents are fetched; default `claude.ai,claude.com,chatgpt.com`. |
| `MAILROOM_OIDC_ISSUER`, `MAILROOM_OIDC_CLIENT_ID`, `MAILROOM_OIDC_CLIENT_SECRET` | Web SSO's provider and confidential client; SSO is off without them. |
| `MAILROOM_OIDC_NAME` | The SSO button's label. |
| `MAILROOM_PASSWORD_SIGN_IN` | `on` keeps passwords working whatever the *External sign-in only* [instance setting](../GLOSSARY.md) says; anything else is ignored with a warning. |
| `MAILROOM_OIDC_LINK_CLAIM` | Unset (link from the settings only) or `preferred_username`; anything else is ignored with a warning. |
| `MAILROOM_MCP_OIDC_ISSUER` | External mode's issuer; defaults to `MAILROOM_OIDC_ISSUER`. |
| `MAILROOM_MCP_OIDC_AUDIENCES` | Accepted `aud` values; required in external mode. |
| `MAILROOM_MCP_OIDC_REQUIRED_SCOPE` | A scope every external token must carry; optional. |

## Open questions

- Whether claude.ai discovers an external issuer through the OIDC or the RFC 8414 metadata path,
  and whether it needs the client credentials entered by hand. Settle before calling external mode
  done.
- Whether a real Authentik access token's header and claims match what the ID-token refusal
  assumes (`typ` `JWT` or absent, no `nonce`). Check with a real token before calling external
  mode done.
- The consent screen's reliance on same-origin requests carrying a `SameSite=Strict` cookie after
  a cross-site navigation, and the SSO callback's page that moves on by itself: checked in
  Chromium (2026-11-14); still to check by hand in Firefox and Safari.
